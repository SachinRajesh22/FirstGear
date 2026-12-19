import { z } from 'zod';
import { pool } from '../../db.js';
import { HttpError, cancelLesson, reassign } from '../../scheduler.js';
import { notify, emit } from '../../events.js';
import { AREAS, SCHOOL, haversineKm, travelMinutes } from '../../geo.js';
import { istDate, ymdIST, withinOperatingWindow, withinShift } from '../../rules.js';
import { opsSettings } from './config.js';

const BUSY = `('scheduled','in_progress','completed','no_show')`;
export const KINDS = ['traffic', 'breakdown', 'instructor_absence', 'student_cancellation', 'delay', 'road_closure'] as const;

export const disruptionInput = z.object({
  kind: z.enum(KINDS),
  vehicle_id: z.number().int().optional(), instructor_id: z.number().int().optional(), lesson_id: z.number().int().optional(),
  area: z.string().optional(), delay_minutes: z.number().int().min(0).max(480).default(0),
  traffic_factor: z.number().min(1).max(4).optional(), severity: z.enum(['low', 'medium', 'high']).optional(),
  from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  horizon_hours: z.number().min(1).max(72).default(8), as_of: z.string().optional(),
  reason: z.string().optional(), dryRun: z.boolean().default(false),
}).superRefine((b, ctx) => {
  const need = (ok: boolean, msg: string) => { if (!ok) ctx.addIssue({ code: 'custom', message: msg }); };
  if (b.kind === 'traffic' || b.kind === 'road_closure') need(!!(b.vehicle_id || b.area), 'vehicle_id or area is required');
  if (b.kind === 'breakdown') need(!!b.vehicle_id, 'vehicle_id is required');
  if (b.kind === 'instructor_absence') need(!!b.instructor_id, 'instructor_id is required');
  if (b.kind === 'student_cancellation') need(!!b.lesson_id, 'lesson_id is required');
  if (b.kind === 'delay') { need(!!b.lesson_id, 'lesson_id is required'); need(b.delay_minutes > 0, 'delay_minutes must be > 0'); }
});
export type DisruptionInput = z.infer<typeof disruptionInput>;

interface Decision { lessonId: number; learner: string; action: 'absorbed' | 'vehicle_swap' | 'instructor_swap' | 'delay' | 'unresolved' | 'cancelled'; lateness: number; penalty: number; note: string; from: any; to: any; newEnd?: number }
interface Notice { learnerId: number | null; role?: string; who: string; message: string; kind: string }
interface Ctx { c: any; now: Date; st: any; disruptionId: number; decisions: Map<number, Decision>; notices: Notice[]; avoid: Set<number>; stabW: number; reason: string; etas: any[]; horizonH: number }

const hhmm = (d: Date | string) => new Date(d).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const coord = (r: any) => (r?.lat != null && r?.lng != null ? { lat: +r.lat, lng: +r.lng } : SCHOOL);
const ceil5 = (m: number) => Math.ceil(m / 5) * 5;

const LESSON_SQL = `SELECT l.*, le.name AS learner_name, le.lat, le.lng, le.preferred_instructor_gender AS pref, co.vehicle_type, e.primary_instructor_id,
    i.name AS instructor_name, i.shift, i.gender AS instructor_gender, v.label AS vehicle_label, v.transmission
  FROM lessons l JOIN learners le ON le.id=l.learner_id JOIN enrollments e ON e.id=l.enrollment_id JOIN courses co ON co.code=e.course_code
  JOIN instructors i ON i.id=l.instructor_id LEFT JOIN vehicles v ON v.id=l.vehicle_id`;

const snap = (l: any) => ({ start: new Date(l.start_ts).toISOString(), end: new Date(l.end_ts).toISOString(), instructorId: l.instructor_id, instructor: l.instructor_name, vehicleId: l.vehicle_id, vehicle: l.vehicle_label });

async function logChange(x: Ctx, d: Decision, action: string) {
  await x.c.query(`INSERT INTO change_log(disruption_id,lesson_id,action,actor,reason,moved_from,moved_to,penalty,notified) VALUES($1,$2,$3,'system',$4,$5,$6,$7,true)`,
    [x.disruptionId, d.lessonId, action, x.reason, JSON.stringify(d.from), JSON.stringify(d.to), d.penalty]);
}
function notice(x: Ctx, l: any, message: string, kind = 'reschedule') {
  x.notices.push({ learnerId: l.learner_id, who: l.learner_name, message, kind });
  x.notices.push({ learnerId: null, role: 'instructor', who: `Instructor ${l.instructor_name}`, message: `${l.learner_name}: ${message}`, kind });
}

/** Is a resource's neighbouring lesson reachable in time (travel + pickup buffer) if `l` is put on it? */
async function neighboursOk(x: Ctx, col: 'vehicle_id' | 'instructor_id', id: number, l: any, start = new Date(l.start_ts), end = new Date(l.end_ts)) {
  const buf = x.st.pickup_buffer_minutes, cur = coord(l);
  const { rows: [p] } = await x.c.query(`SELECT l.end_ts, le.lat, le.lng FROM lessons l JOIN learners le ON le.id=l.learner_id WHERE l.${col}=$1 AND l.status IN ${BUSY} AND l.id<>$4 AND l.end_ts <= $2 AND l.end_ts > $3 ORDER BY l.end_ts DESC LIMIT 1`, [id, start, new Date(start.getTime() - 6 * 3600e3), l.id]);
  if (p && (start.getTime() - new Date(p.end_ts).getTime()) / 60e3 < travelMinutes(coord(p), cur) + buf) return false;
  const { rows: [n] } = await x.c.query(`SELECT l.start_ts, le.lat, le.lng FROM lessons l JOIN learners le ON le.id=l.learner_id WHERE l.${col}=$1 AND l.status IN ${BUSY} AND l.id<>$4 AND l.start_ts >= $2 AND l.start_ts < $3 ORDER BY l.start_ts LIMIT 1`, [id, end, new Date(end.getTime() + 6 * 3600e3), l.id]);
  if (n && (new Date(n.start_ts).getTime() - end.getTime()) / 60e3 < travelMinutes(cur, coord(n)) + buf) return false;
  return true;
}

async function findVehicle(x: Ctx, l: any) {
  const { rows } = await x.c.query(`SELECT v.* FROM vehicles v WHERE v.type=$1 AND v.status='available' AND v.id <> ALL($2::int[])
     AND NOT EXISTS (SELECT 1 FROM lessons y WHERE y.vehicle_id=v.id AND y.status IN ${BUSY} AND y.start_ts < $4 AND y.end_ts > $3)
     ORDER BY (v.transmission = $5) DESC, v.id`, [l.vehicle_type, [...x.avoid], l.start_ts, l.end_ts, l.transmission ?? 'manual']);
  for (const v of rows) if (await neighboursOk(x, 'vehicle_id', v.id, l)) return v;
  return null;
}
async function findInstructor(x: Ctx, l: any, forbid: number) {
  const date = ymdIST(new Date(l.start_ts)), dow = new Date(date + 'T00:00:00Z').getUTCDay();
  const { rows } = await x.c.query(`SELECT i.* FROM instructors i WHERE i.active AND i.id<>$1 AND $2 = ANY(i.qualifications) AND $3 = ANY(i.weekly_days)
     ${l.pref ? `AND i.gender='${l.pref === 'F' ? 'F' : 'M'}'` : ''}
     AND NOT EXISTS (SELECT 1 FROM leave lv WHERE lv.instructor_id=i.id AND $4::date BETWEEN lv.from_date AND lv.to_date)
     AND NOT EXISTS (SELECT 1 FROM lessons y WHERE y.instructor_id=i.id AND y.status IN ${BUSY} AND y.start_ts < $6 AND y.end_ts > $5)
     ORDER BY (i.id = $7) DESC, i.id`, [forbid, l.vehicle_type, dow, date, l.start_ts, l.end_ts, l.primary_instructor_id ?? 0]);
  for (const i of rows) if (withinShift(i.shift, new Date(l.start_ts), new Date(l.end_ts)) && await neighboursOk(x, 'instructor_id', i.id, l)) return i;
  return null;
}

/** Walk the remaining lessons of one resource in time order, compute predicted arrival, and repair only what no longer works. */
async function planChain(x: Ctx, col: 'vehicle_id' | 'instructor_id', resId: number, tf: number, firstDelay: number, anchor?: { loc: any; end: Date } | null, onlyIds?: Set<number>) {
  const hEnd = new Date(x.now.getTime() + x.horizonH * 3600e3);
  const { rows: lessons } = await x.c.query(`${LESSON_SQL} WHERE l.${col}=$1 AND l.status='scheduled' AND l.start_ts >= $2 AND l.start_ts < $3 ORDER BY l.start_ts`, [resId, x.now, hEnd]);
  let loc: any, prevEnd: number, baseEnd: number;
  if (anchor) { loc = anchor.loc; prevEnd = baseEnd = anchor.end.getTime(); }
  else {
    const { rows: [p] } = await x.c.query(`${LESSON_SQL} WHERE l.${col}=$1 AND l.status IN ${BUSY} AND l.start_ts < $2 AND l.end_ts > $2::timestamptz - interval '3 hours' ORDER BY l.start_ts DESC LIMIT 1`, [resId, x.now]);
    if (p) { loc = coord(p); prevEnd = baseEnd = Math.max(new Date(p.end_ts).getTime(), x.now.getTime()); }
    else { const { rows: [v] } = col === 'vehicle_id' ? await x.c.query('SELECT lat,lng FROM vehicles WHERE id=$1', [resId]) : { rows: [null] }; loc = v ? coord(v) : SCHOOL; prevEnd = baseEnd = x.now.getTime(); }
  }
  prevEnd += firstDelay * 60e3;
  if (col === 'vehicle_id') await x.c.query('DELETE FROM vehicle_eta WHERE vehicle_id=$1', [resId]);
  const buf = x.st.pickup_buffer_minutes, tol = x.st.disruption_policy.tolerance_minutes, maxDelay = x.st.disruption_policy.max_delay_minutes;
  for (const l of lessons) {
    if (onlyIds && !onlyIds.has(l.id)) continue;
    const prior = x.decisions.get(l.id);
    if (prior && prior.action !== 'absorbed') { if (prior.action === 'delay' && prior.newEnd) { prevEnd = prior.newEnd; baseEnd = new Date(l.end_ts).getTime(); loc = coord(l); } continue; }
    const cur = coord(l), start = new Date(l.start_ts).getTime(), end = new Date(l.end_ts).getTime();
    const baseLate = Math.max(0, (baseEnd + (travelMinutes(loc, cur, 1) + buf) * 60e3 - start) / 60e3);
    const disLate = Math.max(0, (prevEnd + (travelMinutes(loc, cur, tf) + buf) * 60e3 - start) / 60e3);
    const eff = Math.max(0, Math.round(disLate - baseLate));
    const from = snap(l);
    if (eff <= tol) {
      if (col === 'vehicle_id') await x.c.query(`INSERT INTO vehicle_eta(vehicle_id,lesson_id,eta_ts,delay_minutes) VALUES($1,$2,$3,$4) ON CONFLICT (vehicle_id,lesson_id) DO UPDATE SET eta_ts=EXCLUDED.eta_ts, delay_minutes=EXCLUDED.delay_minutes, updated_at=now()`, [resId, l.id, new Date(start + eff * 60e3), eff]);
      if (eff > 0) { x.decisions.set(l.id, { lessonId: l.id, learner: l.learner_name, action: 'absorbed', lateness: eff, penalty: 0, note: `Runs ${eff} min late, within tolerance. Booking untouched.`, from, to: from }); }
      prevEnd = end + eff * 60e3; baseEnd = end; loc = cur; continue;
    }
    // 1) swap the affected resource: the learner keeps the exact time, so it is the cheapest change
    let d: Decision | null = null;
    if (col === 'vehicle_id') {
      const nv = await findVehicle(x, l);
      if (nv) { await x.c.query('UPDATE lessons SET vehicle_id=$2, reminder_sent=false WHERE id=$1', [l.id, nv.id]);
        d = { lessonId: l.id, learner: l.learner_name, action: 'vehicle_swap', lateness: eff, penalty: 2 * x.stabW, note: `Would arrive ${eff} min late; moved to ${nv.label} which is free and close enough. Time unchanged.`, from, to: { ...from, vehicleId: nv.id, vehicle: nv.label } };
        notice(x, l, `Your lesson at ${hhmm(l.start_ts)} will use ${nv.label} instead of ${l.vehicle_label} because of ${x.reason}. Time is unchanged.`); }
    } else {
      const ni = await findInstructor(x, l, resId);
      if (ni) { await x.c.query('UPDATE lessons SET instructor_id=$2, reminder_sent=false WHERE id=$1', [l.id, ni.id]);
        d = { lessonId: l.id, learner: l.learner_name, action: 'instructor_swap', lateness: eff, penalty: (l.primary_instructor_id === l.instructor_id ? 3 : 2) * x.stabW, note: `Instructor would be ${eff} min late; ${ni.name} takes the lesson. Time unchanged.`, from, to: { ...from, instructorId: ni.id, instructor: ni.name } };
        notice(x, { ...l, instructor_name: ni.name }, `Your lesson at ${hhmm(l.start_ts)} will be taken by ${ni.name} because of ${x.reason}. Time is unchanged.`); }
    }
    // 2) small delay of the lesson itself; cascades through prevEnd to the next lessons of this resource
    if (!d && eff <= maxDelay) {
      const dm = ceil5(eff), ns = new Date(start + dm * 60e3), ne = new Date(end + dm * 60e3);
      if (withinOperatingWindow(ns, ne) && withinShift(l.shift, ns, ne)) {
        await x.c.query('SAVEPOINT dl');
        try {
          await x.c.query('UPDATE lessons SET start_ts=$2, end_ts=$3, reminder_sent=false WHERE id=$1', [l.id, ns, ne]); await x.c.query('RELEASE SAVEPOINT dl');
          d = { lessonId: l.id, learner: l.learner_name, action: 'delay', lateness: eff, penalty: (3 + dm / 10) * x.stabW, note: `No spare resource; lesson starts ${dm} min later (${hhmm(ns)}).`, from, to: { ...from, start: ns.toISOString(), end: ne.toISOString() }, newEnd: ne.getTime() };
          notice(x, l, `Your lesson is delayed by ${dm} min and now starts at ${hhmm(ns)} because of ${x.reason}.`);
        } catch (e: any) { await x.c.query('ROLLBACK TO SAVEPOINT dl'); if (e.code !== '23P01') throw e; }
      }
    }
    // 3) cannot be saved: flag for reschedule (proposal, learner picks a new time)
    if (!d) {
      await x.c.query(`UPDATE lessons SET status='needs_reschedule' WHERE id=$1`, [l.id]);
      d = { lessonId: l.id, learner: l.learner_name, action: 'unresolved', lateness: eff, penalty: 8 * x.stabW, note: `Would be ${eff} min late, no free car/instructor and the delay is too big. Needs a new slot.`, from, to: { ...from, status: 'needs_reschedule' } };
      notice(x, l, `Your lesson at ${hhmm(l.start_ts)} cannot run because of ${x.reason}. We will offer you a new slot shortly.`, 'reschedule');
    } else if (d.action !== 'delay') { /* resource swapped, chain position unchanged */ }
    x.decisions.set(l.id, d); await logChange(x, d, d.action === 'unresolved' ? 'unresolved' : d.action);
    if (d.action === 'delay') { prevEnd = d.newEnd!; baseEnd = end; loc = cur; }
  }
}

async function affectedVehicles(x: Ctx, area: string) {
  const ctr = AREAS[area]; if (!ctr) throw new HttpError(422, `Unknown area "${area}". Known: ${Object.keys(AREAS).join(', ')}`);
  const { rows } = await x.c.query(`SELECT DISTINCT l.vehicle_id, le.lat, le.lng, le.pickup_address FROM lessons l JOIN learners le ON le.id=l.learner_id
    WHERE l.status='scheduled' AND l.vehicle_id IS NOT NULL AND l.start_ts >= $1 AND l.start_ts < $2`, [x.now, new Date(x.now.getTime() + x.horizonH * 3600e3)]);
  return [...new Set<number>(rows.filter((r: any) => (r.lat != null && haversineKm(ctr, coord(r)) <= 4) || (r.pickup_address ?? '').includes(area)).map((r: any) => r.vehicle_id))];
}
async function scheduledCount(x: Ctx, hours: number) {
  const { rows: [r] } = await x.c.query(`SELECT count(*)::int n FROM lessons WHERE status='scheduled' AND start_ts >= $1 AND start_ts < $2`, [x.now, new Date(x.now.getTime() + hours * 3600e3)]); return r.n as number;
}

export async function handleDisruption(raw: unknown, actor = 'admin') {
  const b = disruptionInput.parse(raw);
  const c = await pool.connect(); let committed = false;
  const sendAfter: Notice[] = []; let report: any;
  try {
    await c.query('BEGIN'); await c.query('SELECT pg_advisory_xact_lock(7001)');
    const st = await opsSettings(); const now = b.as_of ? new Date(b.as_of) : new Date();
    const kindLabel: Record<string, string> = { traffic: 'heavy traffic', road_closure: 'a road closure', breakdown: 'a vehicle breakdown', instructor_absence: 'instructor absence', student_cancellation: 'a student cancellation', delay: 'a delayed lesson' };
    const { rows: [dr] } = await c.query(`INSERT INTO disruptions(kind,vehicle_id,instructor_id,lesson_id,area,delay_minutes,severity,started_at,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'handled',$9) RETURNING id`,
      [b.kind, b.vehicle_id ?? null, b.instructor_id ?? null, b.lesson_id ?? null, b.area ?? null, b.delay_minutes, b.severity ?? (b.delay_minutes >= 30 ? 'high' : b.delay_minutes >= 10 ? 'medium' : 'low'), now, actor]);
    const x: Ctx = { c, now, st, disruptionId: dr.id, decisions: new Map(), notices: [], avoid: new Set(), stabW: Number(st.objective_weights?.stability ?? 1), reason: b.reason ?? kindLabel[b.kind], etas: [], horizonH: b.horizon_hours };
    let totalBefore = 0, explanationHead = '', recovery: any = null;

    if (b.kind === 'traffic' || b.kind === 'road_closure' || b.kind === 'delay') {
      const tf = b.traffic_factor ?? (b.kind === 'road_closure' ? 2.2 : b.kind === 'traffic' ? st.disruption_policy.traffic_factor : 1);
      totalBefore = await scheduledCount(x, x.horizonH);
      if (b.kind === 'delay') {
        const { rows: [dl] } = await c.query(`${LESSON_SQL} WHERE l.id=$1`, [b.lesson_id]); if (!dl) throw new HttpError(404, 'Lesson not found');
        if (!['scheduled', 'in_progress'].includes(dl.status)) throw new HttpError(409, `Lesson is ${dl.status}`);
        x.horizonH = Math.max(x.horizonH, (new Date(dl.end_ts).getTime() - now.getTime()) / 3600e3 + 8);
        totalBefore = await scheduledCount(x, x.horizonH);
        x.avoid = new Set(dl.vehicle_id ? [dl.vehicle_id] : []);
        const anchor = { loc: coord(dl), end: new Date(dl.end_ts) };
        // everything after the delayed lesson for the same car and the same instructor
        const only = async (col: 'vehicle_id' | 'instructor_id', id: number) => (await c.query(`SELECT id FROM lessons WHERE ${col}=$1 AND status='scheduled' AND start_ts >= $2 AND id<>$3`, [id, dl.end_ts, dl.id])).rows.map((r: any) => r.id);
        if (dl.vehicle_id) await planChain(x, 'vehicle_id', dl.vehicle_id, 1, b.delay_minutes, anchor, new Set(await only('vehicle_id', dl.vehicle_id)));
        await planChain(x, 'instructor_id', dl.instructor_id, 1, b.delay_minutes, anchor, new Set(await only('instructor_id', dl.instructor_id)));
        explanationHead = `Lesson #${dl.id} (${dl.learner_name}) runs ${b.delay_minutes} min over. Only later lessons of ${dl.vehicle_label ?? 'its car'} and ${dl.instructor_name} were checked.`;
      } else {
        const vids = b.vehicle_id ? [b.vehicle_id] : await affectedVehicles(x, b.area!);
        x.avoid = new Set(vids);
        if (!vids.length) explanationHead = `No lessons in the next ${x.horizonH} h touch ${b.area}.`;
        else explanationHead = `${b.kind === 'traffic' ? 'Heavy traffic' : 'Road closure'} ${b.area ? 'around ' + b.area : ''} slows ${vids.length} car(s) (travel x${tf}${b.delay_minutes ? `, +${b.delay_minutes} min stuck` : ''}).`;
        for (const v of vids) await planChain(x, 'vehicle_id', v, tf, b.delay_minutes);
      }
    } else if (b.kind === 'breakdown') {
      const { rows: [v] } = await c.query('SELECT * FROM vehicles WHERE id=$1', [b.vehicle_id]); if (!v) throw new HttpError(404, 'Vehicle not found');
      totalBefore = await scheduledCount(x, 24 * 7);
      const { rows: before } = await c.query(`${LESSON_SQL} WHERE l.vehicle_id=$1 AND l.status='scheduled' AND l.start_ts > now() ORDER BY l.start_ts`, [v.id]);
      await c.query(`UPDATE vehicles SET status='broken_down' WHERE id=$1`, [v.id]);
      await c.query(`INSERT INTO breakdowns(vehicle_id,description) VALUES($1,$2)`, [v.id, b.reason ?? 'Reported via operations console']);
      const r = await reassign(c, { vehicleId: v.id });
      await absorbReassign(x, before, r, 'vehicle_swap');
      explanationHead = `${v.label} is out of service. ${before.length} upcoming lesson(s) were on it; other cars' bookings were not touched.`;
    } else if (b.kind === 'instructor_absence') {
      const { rows: [ins] } = await c.query('SELECT * FROM instructors WHERE id=$1', [b.instructor_id]); if (!ins) throw new HttpError(404, 'Instructor not found');
      totalBefore = await scheduledCount(x, 24 * 7);
      const from = b.from_date ?? ymdIST(now), to = b.to_date ?? from;
      await c.query('INSERT INTO leave(instructor_id,from_date,to_date,reason) VALUES($1,$2,$3,$4)', [ins.id, from, to, b.reason ?? 'Absence reported via operations console']);
      const { rows: before } = await c.query(`${LESSON_SQL} WHERE l.instructor_id=$1 AND l.status='scheduled' AND l.start_ts > now() AND l.start_ts::date >= $2::date AND l.start_ts::date <= $3::date ORDER BY l.start_ts`, [ins.id, from, to]);
      const r = await reassign(c, { instructorId: ins.id, fromDate: from, toDate: to });
      await absorbReassign(x, before, r, 'instructor_swap');
      explanationHead = `${ins.name} is absent ${from === to ? from : from + ' to ' + to}. ${before.length} lesson(s) were hers/his; everyone else's lessons were left alone.`;
    } else if (b.kind === 'student_cancellation') {
      totalBefore = await scheduledCount(x, x.horizonH);
      const { rows: [l] } = await c.query(`${LESSON_SQL} WHERE l.id=$1`, [b.lesson_id]); if (!l) throw new HttpError(404, 'Lesson not found');
      const out: any = await cancelLesson(c, l.id, actor);
      const freed = out.status === 'cancelled';
      const from = snap(l);
      const d: Decision = { lessonId: l.id, learner: l.learner_name, action: 'cancelled', lateness: 0, penalty: 0, note: out.message, from, to: { ...from, status: out.status } };
      x.decisions.set(l.id, d); await logChange(x, d, 'student_cancel');
      x.notices.push({ learnerId: l.learner_id, who: l.learner_name, message: out.message, kind: 'cancellation' });
      x.notices.push({ learnerId: null, role: 'instructor', who: `Instructor ${l.instructor_name}`, message: `${l.learner_name} cancelled ${hhmm(l.start_ts)}${freed ? '; slot is free for a refill' : ' (late cancellation, slot stays blocked)'}.`, kind: 'cancellation' });
      recovery = { freed, window: freed ? { start: l.start_ts, end: l.end_ts, instructorId: l.instructor_id, vehicleId: l.vehicle_id, minutes: Math.round((new Date(l.end_ts).getTime() - new Date(l.start_ts).getTime()) / 60e3) } : null, late: !freed };
      explanationHead = freed ? `Slot ${hhmm(l.start_ts)}-${hhmm(l.end_ts)} with ${l.instructor_name} and ${l.vehicle_label ?? 'car'} is released and offered for refill.` : 'Cancelled less than 3 h before: the lesson still counts and the slot stays blocked.';
    }

    const plan = [...x.decisions.values()];
    const moved = plan.filter(d => ['vehicle_swap', 'instructor_swap', 'delay'].includes(d.action)).length;
    const unresolved = plan.filter(d => d.action === 'unresolved').length;
    const changed = moved + unresolved + plan.filter(d => d.action === 'cancelled').length;
    const penalty = +plan.reduce((s, d) => s + d.penalty, 0).toFixed(2);
    const notices = dedupe(x.notices);
    const explanation = `${explanationHead} ${moved} moved, ${unresolved} unresolved, ${Math.max(0, totalBefore - changed)} other bookings preserved. Change penalty ${penalty} (swapping a resource costs least, delaying a lesson more, a forced reschedule most).`.trim();
    report = { disruptionId: b.dryRun ? null : dr.id, kind: b.kind, dryRun: b.dryRun, mode: st.mode, affected: plan.length, preserved: Math.max(0, totalBefore - changed), moved, notified: notices.length, unresolved, penalty, explanation, plan, notices: notices.map(n => ({ who: n.who, message: n.message })), recovery };
    await c.query('UPDATE disruptions SET impact=$2, status=$3 WHERE id=$1', [dr.id, JSON.stringify({ ...report, plan: undefined, notices: undefined }), unresolved ? 'active' : 'handled']);
    if (b.dryRun) await c.query('ROLLBACK'); else { await c.query('COMMIT'); committed = true; sendAfter.push(...notices); }
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
  finally { c.release(); }
  if (committed) {
    for (const n of sendAfter) await notify(n.learnerId, n.message, n.kind, 'sms', n.role).catch(() => {});
    if (report.recovery?.freed) emit('slot_freed', { lessonId: b.lesson_id, ...report.recovery.window, source: 'ops' });
    emit('ops', { action: 'disruption', kind: b.kind, id: report.disruptionId, moved: report.moved, unresolved: report.unresolved, penalty: report.penalty });
    emit('lesson', { action: 'rescheduled', source: 'ops' });
  }
  return report;
}

function dedupe(n: Notice[]) { const seen = new Set<string>(); return n.filter(x => { const k = `${x.learnerId}|${x.role}|${x.who}|${x.message}`; if (seen.has(k)) return false; seen.add(k); return true; }); }

async function absorbReassign(x: Ctx, before: any[], r: any, action: 'vehicle_swap' | 'instructor_swap') {
  const by = new Map(before.map(l => [l.id, l]));
  for (const m of r.moved) {
    const l = by.get(m.lessonId); if (!l) continue;
    const { rows: [nv] } = await x.c.query('SELECT label FROM vehicles WHERE id=$1', [m.vehicleId]); const { rows: [ni] } = await x.c.query('SELECT name FROM instructors WHERE id=$1', [m.instructorId]);
    const d: Decision = { lessonId: l.id, learner: l.learner_name, action, lateness: 0, penalty: (action === 'vehicle_swap' ? 2 : 3) * x.stabW, note: `Moved to ${action === 'vehicle_swap' ? nv.label : ni.name}, same time.`, from: snap(l), to: { ...snap(l), vehicleId: m.vehicleId, vehicle: nv?.label, instructorId: m.instructorId, instructor: ni?.name } };
    x.decisions.set(l.id, d); await logChange(x, d, action);
    notice(x, { ...l, instructor_name: ni?.name ?? l.instructor_name }, `Your lesson at ${hhmm(l.start_ts)} on ${new Date(l.start_ts).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' })} now uses ${action === 'vehicle_swap' ? nv.label : 'instructor ' + ni.name} because of ${x.reason}. Time is unchanged.`);
  }
  for (const u of r.unresolved) {
    const l = by.get(u.lessonId); if (!l) continue;
    const d: Decision = { lessonId: l.id, learner: l.learner_name, action: 'unresolved', lateness: 0, penalty: 8 * x.stabW, note: 'No free car/instructor at that time. Needs a new slot.', from: snap(l), to: { ...snap(l), status: 'needs_reschedule' } };
    x.decisions.set(l.id, d); await logChange(x, d, 'unresolved');
    notice(x, l, `Your lesson at ${hhmm(l.start_ts)} cannot run because of ${x.reason}. We will offer you a new slot shortly.`);
  }
}

export async function listDisruptions(status?: string, limit = 50) {
  const { rows } = await pool.query(`SELECT d.*, v.label AS vehicle_label, i.name AS instructor_name FROM disruptions d LEFT JOIN vehicles v ON v.id=d.vehicle_id LEFT JOIN instructors i ON i.id=d.instructor_id
    WHERE ($1::text IS NULL OR d.status=$1) ORDER BY d.started_at DESC LIMIT $2`, [status ?? null, limit]);
  return rows;
}
export async function resolveDisruption(id: number, restoreVehicle = false) {
  const { rows: [d] } = await pool.query(`UPDATE disruptions SET status='resolved', resolved_at=now() WHERE id=$1 RETURNING *`, [id]);
  if (!d) throw new HttpError(404, 'Disruption not found');
  if (restoreVehicle && d.vehicle_id && d.kind === 'breakdown') {
    await pool.query(`UPDATE vehicles SET status='available' WHERE id=$1 AND status='broken_down'`, [d.vehicle_id]);
    await pool.query(`UPDATE breakdowns SET resolved_at=now() WHERE vehicle_id=$1 AND resolved_at IS NULL`, [d.vehicle_id]);
  }
  emit('ops', { action: 'resolved', id }); return d;
}
export { istDate };
