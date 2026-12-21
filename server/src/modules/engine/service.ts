// Data loading + plan building (DB side of the engine). The algorithm itself lives in core.ts (pure).
import { q } from '../../db.js';
import { getSettings } from '../../settings.js';
import { HttpError } from '../../scheduler.js';
import { SCHOOL } from '../../geo.js';
import { DAY_START_HOUR, DAY_END_HOUR, istDate, ymdIST, lessonMinutes, addDays } from '../../rules.js';
import { computePriority, dayDiff, type Weights } from './priority.js';
import { generateSchedule, explain, diagnose, objective, travel, need, State, type Ctx, type Lrn, type Instr, type Veh, type Item } from './core.js';

const LIVE = ['scheduled', 'in_progress', 'completed', 'late_cancelled', 'no_show'];
const BUSY = ['scheduled', 'in_progress', 'completed', 'no_show'];
const toMin = (hmStr: string) => { const [h, m] = hmStr.split(':').map(Number); return h * 60 + (m || 0); };
const istMinutes = (d: Date) => { const t = new Date(d.getTime() + 5.5 * 3600e3); return t.getUTCHours() * 60 + t.getUTCMinutes(); };
export const MIN_GAP_DAYS = 2;

/** Engine-facing slice of settings (also what GET /api/engine/config returns). */
export async function engineConfig() {
  const s: any = await getSettings();
  return {
    mode: s.mode, operating_days: s.operating_days, day_start: s.day_start, day_end: s.day_end, shifts: s.shifts,
    break_minutes: s.break_minutes, pickup_buffer_minutes: s.pickup_buffer_minutes, priority_weights: s.priority_weights, objective_weights: s.objective_weights,
    revenue_per_lesson: s.revenue_per_lesson, variable_cost_per_lesson: s.variable_cost_per_lesson, school: s.school,
    min_gap_days: s.engine?.min_gap_days ?? MIN_GAP_DAYS,
    lexicographic: ['hard constraints', 'priority-weighted lessons served', 'soft objective (margin, continuity, preference, travel, idle, balance)'],
  };
}

/** Keep vehicle_usage_history in step with completed lessons (idempotent). */
export async function backfillUsage() {
  await q(`INSERT INTO vehicle_usage_history(learner_id,vehicle_id,lesson_id,used_at)
    SELECT learner_id, vehicle_id, id, start_ts FROM lessons WHERE status='completed' AND vehicle_id IS NOT NULL ON CONFLICT (lesson_id) DO NOTHING`);
}

export interface Loaded { ctx: Ctx; fixed: Item[]; all: Lrn[]; settings: any; minGap: number }

export async function loadContext(date: string, o: { now?: Date } = {}): Promise<Loaded> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'date must be YYYY-MM-DD');
  const now = o.now ?? new Date(), today = ymdIST(now);
  if (date < today) throw new HttpError(400, 'Cannot plan a day in the past');
  const s: any = await getSettings();
  const minGap: number = s.engine?.min_gap_days ?? MIN_GAP_DAYS;
  const dayStart = istDate(date, '00:00'), dayEnd = new Date(dayStart.getTime() + 86400e3);
  const dow = new Date(date + 'T00:00:00Z').getUTCDay();
  await backfillUsage();
  const [instrs, leaves, vehs, enr, lrs, lessons, usage] = await Promise.all([
    q(`SELECT * FROM instructors`), q(`SELECT instructor_id FROM leave WHERE $1::date BETWEEN from_date AND to_date`, [date]),
    q(`SELECT v.*, (SELECT count(*) FROM lessons l WHERE l.vehicle_id=v.id AND l.status IN ('scheduled','in_progress') AND l.start_ts > now())::int AS load FROM vehicles v`),
    q(`SELECT DISTINCT ON (l.id) l.id, l.name, l.pickup_address, l.lat::float AS lat, l.lng::float AS lng, l.availability, l.preferred_instructor_gender AS pg, l.accepts_other_gender AS aog, l.preferred_transmission AS ptrans, l.prefers_instructor_id AS pinst,
        e.id AS enrollment_id, e.course_code, e.lessons_total, e.primary_instructor_id, e.created_at AS enr_created, c.vehicle_type, c.transmission AS ctrans,
        (SELECT count(*) FROM lessons x WHERE x.enrollment_id=e.id AND NOT x.is_extra AND NOT x.is_trial AND x.status = ANY($1))::int AS used,
        li.test_date::text AS test_date, li.ll_expires_on::text AS ll_expires, li.stage
       FROM enrollments e JOIN learners l ON l.id=e.learner_id JOIN courses c ON c.code=e.course_code LEFT JOIN licences li ON li.learner_id=l.id
       WHERE e.status='active' ORDER BY l.id, e.id DESC`, [LIVE]),
    q(`SELECT id,name,lat::float AS lat,lng::float AS lng FROM learners`),
    q(`SELECT id, learner_id, instructor_id, vehicle_id, start_ts, end_ts, status, created_at FROM lessons WHERE start_ts >= now() - interval '240 days' OR status='needs_reschedule'`),
    q(`SELECT learner_id, vehicle_id FROM vehicle_usage_history ORDER BY used_at DESC`),
  ]);
  const onLeave = new Set(leaves.map((l: any) => l.instructor_id));
  const icalRows = await q(`SELECT instructor_id, day::text AS d, slots FROM instructor_availability WHERE day >= $1::date`, [ymdIST(new Date())]);
  const icalAny = new Set<number>(icalRows.map((r: any) => r.instructor_id));
  const icalDay = new Map<number, number[]>(icalRows.filter((r: any) => r.d === date).map((r: any) => [r.instructor_id, r.slots.map((s: string) => toMin(s))]));
  const instr = new Map<number, Instr>(instrs.map((i: any) => [i.id, { id: i.id, name: i.name, gender: i.gender, shift: i.shift, rate: Number(i.hourly_rate), quals: i.qualifications ?? ['car', 'scooter'], weeklyDays: i.weekly_days ?? [1, 2, 3, 4, 5, 6], onLeave: onLeave.has(i.id), active: i.active, cal: icalAny.has(i.id), calSlots: icalDay.get(i.id) ?? null }]));
  const veh = new Map<number, Veh>(vehs.map((v: any) => [v.id, { id: v.id, label: v.label, type: v.type, transmission: v.transmission, status: v.status, load: v.load ?? 0 }]));
  const locOf = new Map<number, { name: string; loc: { lat: number; lng: number } }>(lrs.map((l: any) => [l.id, { name: l.name, loc: l.lat != null ? { lat: l.lat, lng: l.lng } : { ...SCHOOL } }]));
  const byLearner = new Map<number, any[]>(); for (const l of lessons) { const a = byLearner.get(l.learner_id) ?? []; a.push(l); byLearner.set(l.learner_id, a); }
  const vUse = new Map<number, number[]>(); for (const u of usage) { const a = vUse.get(u.learner_id) ?? []; if (a.length < 6) a.push(u.vehicle_id); vUse.set(u.learner_id, a); }
  const pw = s.priority_weights as Weights;
  const fixed: Item[] = [];
  for (const l of lessons) if (BUSY.includes(l.status) && new Date(l.start_ts) >= dayStart && new Date(l.start_ts) < dayEnd) {
    const li = locOf.get(l.learner_id)!;
    fixed.push({ key: `F${l.id}`, learnerId: l.learner_id, name: li?.name ?? `#${l.learner_id}`, instructorId: l.instructor_id, vehicleId: l.vehicle_id, start: Math.round((new Date(l.start_ts).getTime() - dayStart.getTime()) / 60000), end: Math.round((new Date(l.end_ts).getTime() - dayStart.getTime()) / 60000), loc: li?.loc ?? { ...SCHOOL }, fixed: true, lessonId: l.id });
  }
  // learner calendars: days the learner picked (with the slot start times), looking forward from today
  const calRows = await q(`SELECT learner_id, day::text AS d, slots FROM learner_availability WHERE day >= $1::date`, [ymdIST(now)]);
  const hasCal = new Set<number>(calRows.map((r: any) => r.learner_id));
  const dayCal = new Map<number, string[]>(calRows.filter((r: any) => r.d === date).map((r: any) => [r.learner_id, r.slots]));
  const lrn = new Map<number, Lrn>();
  for (const e of enr) {
    const mine = byLearner.get(e.id) ?? [];
    const done = mine.filter(x => x.status === 'completed').sort((a, b) => +new Date(b.start_ts) - +new Date(a.start_ts));
    const remaining = e.lessons_total - e.used;
    const enrDay = ymdIST(new Date(e.enr_created));
    const lastDoneDay = done.length ? ymdIST(new Date(done[0].start_ts)) : enrDay;
    const booked = mine.filter(x => x.status !== 'cancelled').map(x => +new Date(x.created_at)); booked.push(+new Date(e.enr_created));
    const lastBookingDay = ymdIST(new Date(Math.max(...booked)));
    const resched = mine.filter(x => x.status === 'needs_reschedule').length;
    const av = e.availability ?? {}; const availDays: number[] = av.days ?? [0, 1, 2, 3, 4, 5, 6];
    const prio = computePriority({ date, testDate: e.stage === 'passed' ? null : e.test_date, llExpires: e.ll_expires, remaining, daysSinceBooking: Math.max(0, dayDiff(date, lastBookingDay)), daysSinceDone: Math.max(0, dayDiff(date, lastDoneDay)), reschedules: resched }, pw);
    const minutes = lessonMinutes(e.vehicle_type);   // scheduler.bookLesson uses 45/30 min, so the plan must match
    const hasToday = fixed.some(f => f.learnerId === e.id);
    // RTO test rule: 5 lessons must fall in the 14 days before the test date
    const testOn: string | null = e.stage === 'passed' || e.stage === 'failed' ? null : e.test_date;
    const prepFrom = testOn ? addDays(testOn, -14) : null;
    const prepBooked = testOn ? mine.filter(x => LIVE.includes(x.status)).map(x => ymdIST(new Date(x.start_ts))).filter(d => d >= prepFrom! && d < testOn).length : 0;
    const inPrep = !!testOn && date >= prepFrom! && date < testOn;
    const rtoReserved = !!testOn && date < prepFrom! && remaining <= Math.max(0, 5 - prepBooked);
    const prepUrgent = inPrep && prepBooked < 5;
    const urgent = prio.factors.T >= 0.5 || prio.factors.L >= 0.5 || resched > 0 || prepUrgent;
    let due = true, dueReason = 'needs a lesson';
    if (remaining <= 0) { due = false; dueReason = 'course complete (no lessons left)'; }
    else if (hasToday) { due = false; dueReason = 'already booked this day'; }
    else if (hasCal.has(e.id) && !dayCal.has(e.id)) { due = false; dueReason = 'did not pick this day on their calendar'; }
    else if (!hasCal.has(e.id) && !availDays.includes(dow)) { due = false; dueReason = 'not available on this weekday'; }
    else if (rtoReserved) { due = false; dueReason = 'last 5 lessons are kept for the 14 days before the RTO test'; }
    else if (resched > 0) dueReason = 'lesson was displaced by the school';
    else if (prepUrgent) dueReason = `RTO test on ${testOn}: ${prepBooked} of 5 pre-test lessons booked`;
    else if (urgent) dueReason = 'urgent (test or licence deadline)';
    const usualList = done.slice(0, 5).map(x => istMinutes(new Date(x.start_ts)));
    lrn.set(e.id, {
      id: e.id, name: e.name, enrollmentId: e.enrollment_id, courseCode: e.course_code, vtype: e.vehicle_type, minutes, remaining,
      loc: locOf.get(e.id)!.loc, pickup: e.pickup_address,
      // a day the learner picked on their calendar overrides the weekday and time window on their profile
      availDays: dayCal.has(e.id) ? [0, 1, 2, 3, 4, 5, 6] : availDays, availFrom: dayCal.has(e.id) ? toMin('06:00') : toMin(av.from ?? '06:00'), availTo: dayCal.has(e.id) ? toMin('20:00') : toMin(av.to ?? '20:00'),
      availSlots: dayCal.has(e.id) ? dayCal.get(e.id)!.map(toMin) : null,
      prefGender: e.aog ? null : (e.pg ?? null), needTrans: e.ctrans ?? e.ptrans ?? null, prefInstructor: e.pinst ?? null, primaryInstructor: e.primary_instructor_id ?? null,
      histInstr: done.slice(0, 4).map(x => x.instructor_id), histVeh: vUse.get(e.id) ?? [], done: done.length,
      usualMin: usualList.length ? Math.round(usualList.reduce((a, b) => a + b, 0) / usualList.length) : null, prio, due, dueReason,
    });
  }
  const nowMin = date === today ? Math.ceil((istMinutes(now) + 60) / 15) * 15 : 0;
  const ow = s.objective_weights;
  const ctx: Ctx = {
    date, dow, dayStartMs: dayStart.getTime(), open: (s.operating_days as number[]).includes(dow),
    openMin: Math.max(DAY_START_HOUR * 60, toMin(s.day_start)), closeMin: Math.min(DAY_END_HOUR * 60, toMin(s.day_end)), notBefore: nowMin,
    buffer: s.pickup_buffer_minutes, breakMin: s.break_minutes, ow, pw: { ...pw, priority: ow.priority }, rev: s.revenue_per_lesson, vc: s.variable_cost_per_lesson, instr, veh, lrn,
  };
  return { ctx, fixed, all: [...lrn.values()], settings: s, minGap };
}

export const toTs = (ctx: Ctx, min: number) => new Date(ctx.dayStartMs + min * 60000);

export interface PlanOpts { maxLessons?: number; includeNotDue?: boolean; learnerIds?: number[]; carry?: Item[]; deadlineMs?: number }
export async function buildPlan(date: string, o: PlanOpts = {}) {
  const loaded = await loadContext(date);
  const { ctx, all } = loaded;
  const carryIds = new Set((o.carry ?? []).map(i => i.learnerId));
  const fixed = [...loaded.fixed, ...(o.carry ?? []).map(c => ({ ...c, fixed: true }))];
  const eligible = all.filter(l => !carryIds.has(l.id) && (o.learnerIds ? o.learnerIds.includes(l.id) : (o.includeNotDue ? l.remaining > 0 && !fixed.some(f => f.learnerId === l.id) : l.due)));
  const res = generateSchedule(ctx, eligible, fixed, { maxLessons: o.maxLessons, deadlineMs: o.deadlineMs });
  const st = res.state;
  const ranked = [...eligible].sort((a, b) => b.prio.score - a.prio.score || a.id - b.id);
  const rankOf = new Map(ranked.map((l, i) => [l.id, i + 1]));
  const placed = st.proposed().sort((a, b) => a.start - b.start || a.instructorId - b.instructorId);
  const decisions = placed.map(it => {
    const L = ctx.lrn.get(it.learnerId)!, ex = explain(ctx, st, it, rankOf.get(L.id) ?? 0, ranked.length);
    const prev = (st.byI.get(it.instructorId) ?? []).filter(x => x.end <= it.start).pop();
    const travelMin = prev ? travel(prev.loc, it.loc) : travel(SCHOOL, it.loc);
    return { item: it, learner: L, ...ex, travelMin };
  });
  const unserved = res.unserved.map(L => ({ learner: L, ...diagnose(ctx, st, L) }));
  // day stats: only for instructors that got proposed lessons
  let travelMin = 0, idleMin = 0; const instrUsed = new Set<number>(), vehUsed = new Set<number>();
  for (const [iid, list] of st.byI) {
    if (!list.some(i => !i.fixed)) continue; instrUsed.add(iid);
    travelMin += travel(SCHOOL, list[0].loc) + travel(list[list.length - 1].loc, SCHOOL);
    for (let k = 0; k + 1 < list.length; k++) { travelMin += travel(list[k].loc, list[k + 1].loc); idleMin += Math.max(0, list[k + 1].start - list[k].end - need(ctx, list[k].loc, list[k + 1].loc)); }
  }
  placed.forEach(p => p.vehicleId != null && vehUsed.add(p.vehicleId));
  const marginTotal = decisions.reduce((s, d) => s + d.score.raw.marginInr, 0);
  const obj = objective(ctx, st);
  const stats = {
    lessons_proposed: placed.length, learners_unserved: unserved.length, learners_due: eligible.length, learners_deferred: all.filter(l => l.remaining > 0 && !l.due).length,
    consent_needed: decisions.filter(d => d.item.consent).length, existing_lessons_that_day: loaded.fixed.length,
    travel_minutes: travelMin, idle_minutes: idleMin,
    continuity_pct: placed.length ? Math.round(100 * decisions.filter(d => d.score.raw.contShare > 0).length / placed.length) : 0,
    margin_estimate: Math.round(marginTotal), revenue_estimate: Math.round(decisions.reduce((s, d) => s + (ctx.rev[d.learner.courseCode === 'RF' ? 'refresher' : d.learner.vtype] ?? 0), 0)),
    instructors_used: instrUsed.size, vehicles_used: vehUsed.size,
    objective: { served_weight: +obj.served.toFixed(3), soft: +obj.soft.toFixed(3), parts: Object.fromEntries(Object.entries(obj.parts).map(([k, v]) => [k, +(v as number).toFixed(3)])), greedy_soft: +res.greedyObjective.soft.toFixed(3) },
    runtime_ms: res.ms, iterations: res.iterations, unserved_reasons: unserved.reduce((m: any, u) => (m[u.code] = (m[u.code] ?? 0) + 1, m), {}),
  };
  return { loaded, state: st, decisions, unserved, stats, ranked };
}
export { State };
