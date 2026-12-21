import type { Express } from 'express';
import { z } from 'zod';
import { q, tx } from '../../db.js';
import { auth, STAFF, type Req } from '../../authz.js';
import { HttpError, bookLesson, lessonBalance } from '../../scheduler.js';
import { notify, emit, audit } from '../../events.js';
import { istDate, ymdIST } from '../../rules.js';
import { SCHOOL } from '../../geo.js';
import { engineConfig, loadContext, buildPlan, toTs } from './service.js';
import { checkAll, scoreOption, State, hm, type Item, type Violation } from './core.js';

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD');
const BUSY_SQL = `('scheduled','in_progress','completed','no_show')`;

/** Validate any candidate assignment against every hard constraint, given the real lessons + the other lessons of a draft. */
export async function validateCandidate(c: { learnerId: number; instructorId: number; vehicleId: number; start: Date; versionId?: number; proposedLessonId?: number }) {
  const date = ymdIST(c.start);
  const loaded = await loadContext(date);
  const { ctx } = loaded;
  const L = ctx.lrn.get(c.learnerId), I = ctx.instr.get(c.instructorId), V = ctx.veh.get(c.vehicleId);
  if (!L) throw new HttpError(404, 'Learner has no active enrollment');
  if (!I) throw new HttpError(404, 'Instructor not found'); if (!V) throw new HttpError(404, 'Vehicle not found');
  const st = new State(); loaded.fixed.forEach(f => st.add(f));
  let original: Item | undefined;
  if (c.versionId) {
    const rows = await q(`SELECT id, learner_id, instructor_id, vehicle_id, start_ts, end_ts FROM proposed_lessons WHERE version_id=$1 AND status <> 'rejected'`, [c.versionId]);
    for (const r of rows) {
      const it: Item = { key: `P${r.id}`, learnerId: r.learner_id, name: ctx.lrn.get(r.learner_id)?.name ?? `#${r.learner_id}`, instructorId: r.instructor_id, vehicleId: r.vehicle_id,
        start: Math.round((+new Date(r.start_ts) - ctx.dayStartMs) / 60000), end: Math.round((+new Date(r.end_ts) - ctx.dayStartMs) / 60000), loc: ctx.lrn.get(r.learner_id)?.loc ?? { ...SCHOOL }, fixed: false, lessonId: undefined };
      if (r.id === c.proposedLessonId) { original = it; continue; }
      st.add({ ...it, fixed: true });
    }
  }
  const startMin = Math.round((c.start.getTime() - ctx.dayStartMs) / 60000);
  const violations: Violation[] = checkAll(ctx, st, L, I, V, startMin);
  if (L.remaining <= 0) violations.push({ code: 'no_balance', severity: 'override', message: `${L.name} has no lessons left (would be billed as an extra lesson)` });
  if (!ctx.lrn.get(c.learnerId)!.due && L.dueReason.startsWith('already booked')) { /* learner overlap already reported */ }
  const after = scoreOption(ctx, st, L, I, V, startMin);
  const consequences: string[] = []; let before = null as ReturnType<typeof scoreOption> | null;
  if (original) {
    const oI = ctx.instr.get(original.instructorId)!, oV = ctx.veh.get(original.vehicleId!)!;
    before = scoreOption(ctx, st, L, oI, oV, original.start);
    const dTravel = Math.round(after.t.raw.travelMin - before.t.raw.travelMin), dIdle = Math.round(after.t.raw.idleMin - before.t.raw.idleMin);
    if (I.id !== oI.id) {
      if (after.t.raw.contShare < before.t.raw.contShare) consequences.push(`Breaks continuity: ${oI.name} taught ${Math.round(before.t.raw.contShare * L.histInstr.length)} of the last ${L.histInstr.length} lessons, ${I.name} taught ${Math.round(after.t.raw.contShare * L.histInstr.length)}`);
      else if (after.t.raw.contShare > before.t.raw.contShare) consequences.push('Improves continuity with the learner\'s usual instructor');
    }
    if (dTravel) consequences.push(`${dTravel > 0 ? 'Adds' : 'Saves'} ${Math.abs(dTravel)} min travel`);
    if (dIdle) consequences.push(`${dIdle > 0 ? 'Adds' : 'Removes'} ${Math.abs(dIdle)} min instructor idle time`);
    const dm = Math.round(after.t.raw.marginInr - before.t.raw.marginInr); if (dm) consequences.push(`Margin ${dm > 0 ? '+' : '-'}Rs ${Math.abs(dm)} per lesson`);
    if (V.id !== oV.id && after.t.vfit < before.t.vfit - 1e-6) consequences.push('Worse vehicle fit for the learner\'s stage');
    if (V.id !== oV.id && after.t.vfit > before.t.vfit + 1e-6) consequences.push('Better vehicle fit for the learner\'s stage');
    if (after.t.consent && !before.t.consent) consequences.push('Learner asked for a woman instructor: consent is now required');
    if (!after.t.consent && before.t.consent) consequences.push('Satisfies the learner\'s woman-instructor preference');
    if (after.start !== before.start) consequences.push(`Time moves ${hm(before.start)} to ${hm(after.start)}`);
  } else if (after.t.consent) consequences.push('Learner asked for a woman instructor: consent is required');
  const hard = violations.filter(v => v.severity === 'hard');
  return {
    ok: hard.length === 0, clean: violations.length === 0, violations: hard, warnings: violations.filter(v => v.severity === 'override'), consequences,
    score: { soft: +after.t.soft.toFixed(3), before: before ? +before.t.soft.toFixed(3) : null, travel_minutes: Math.round(after.t.raw.travelMin), idle_minutes: Math.round(after.t.raw.idleMin), margin: Math.round(after.t.raw.marginInr), consent_needed: after.t.consent },
    _ctx: { ctx, L, I, V, after, startMin },
  };
}

async function versionDetail(id: number) {
  const [v] = await q('SELECT * FROM schedule_versions WHERE id=$1', [id]); if (!v) throw new HttpError(404, 'Version not found');
  const lessons = await q(`SELECT p.*, l.name AS learner_name, i.name AS instructor_name, i.gender AS instructor_gender, vh.label AS vehicle_label, vh.transmission,
      d.id AS decision_id, d.score, d.priority, d.reasons, d.rejected_alternatives, to_char(p.start_ts AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS start_hm, to_char(p.end_ts AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS end_hm
    FROM proposed_lessons p JOIN learners l ON l.id=p.learner_id JOIN instructors i ON i.id=p.instructor_id JOIN vehicles vh ON vh.id=p.vehicle_id
    LEFT JOIN scheduling_decisions d ON d.proposed_lesson_id=p.id WHERE p.version_id=$1 ORDER BY p.start_ts, i.id`, [id]);
  const unserved = await q(`SELECT u.*, l.name AS learner_name FROM scheduling_unserved u JOIN learners l ON l.id=u.learner_id WHERE u.version_id=$1 ORDER BY (u.priority->>'score')::float DESC`, [id]);
  const existing = await q(`SELECT l.id, l.instructor_id, l.vehicle_id, l.learner_id, l.start_ts, l.end_ts, le.name AS learner_name, to_char(l.start_ts AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS start_hm, to_char(l.end_ts AT TIME ZONE 'Asia/Kolkata','HH24:MI') AS end_hm
    FROM lessons l JOIN learners le ON le.id=l.learner_id WHERE l.status IN ${BUSY_SQL} AND (l.start_ts AT TIME ZONE 'Asia/Kolkata')::date = $1::date ORDER BY l.start_ts`, [ymdOf(v.for_date)]);
  return { version: { ...v, for_date: ymdOf(v.for_date) }, lessons, decisions: lessons.filter((x: any) => x.decision_id).map((x: any) => ({ id: x.decision_id, proposed_lesson_id: x.id, learner_id: x.learner_id, instructor_id: x.instructor_id, vehicle_id: x.vehicle_id, start_ts: x.start_ts, score: x.score, priority: x.priority, reasons: x.reasons, rejected_alternatives: x.rejected_alternatives })), unserved, existing };
}
const ymdOf = (d: any) => d instanceof Date ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : String(d).slice(0, 10);

/** Persist a built plan as a draft version (in one transaction). */
export async function persistPlan(plan: Awaited<ReturnType<typeof buildPlan>>, o: { date: string; mode: string; by: string; carryRows?: any[] }) {
  const { ctx } = plan.loaded;
  return tx(async c => {
    await c.query(`UPDATE schedule_versions SET status='superseded' WHERE for_date=$1 AND status='draft'`, [o.date]);
    const { rows: [v] } = await c.query(`INSERT INTO schedule_versions(for_date,status,mode,objective_score,created_by,stats) VALUES($1,'draft',$2,$3,$4,$5) RETURNING id`,
      [o.date, o.mode, plan.stats.objective.soft, o.by, JSON.stringify(plan.stats)]);
    for (const d of plan.decisions) {
      const it = d.item, L = d.learner;
      const { rows: [p] } = await c.query(`INSERT INTO proposed_lessons(version_id,enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts,consent_needed,flags,travel_minutes)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [v.id, L.enrollmentId, L.id, it.instructorId, it.vehicleId, toTs(ctx, it.start), toTs(ctx, it.end), !!it.consent, JSON.stringify({ pickup: L.pickup }), d.travelMin]);
      await c.query(`INSERT INTO scheduling_decisions(version_id,proposed_lesson_id,learner_id,instructor_id,vehicle_id,start_ts,score,priority,reasons,rejected_alternatives) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [v.id, p.id, L.id, it.instructorId, it.vehicleId, toTs(ctx, it.start), JSON.stringify(d.score), JSON.stringify({ ...L.prio, due_reason: L.dueReason }), d.reasons, JSON.stringify(d.alternatives)]);
    }
    for (const r of o.carryRows ?? []) {   // admin-locked lessons survive a re-plan
      const { rows: [p] } = await c.query(`INSERT INTO proposed_lessons(version_id,enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts,status,locked,consent_needed,consent_confirmed,flags,travel_minutes)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,$11,$12) RETURNING id`, [v.id, r.enrollment_id, r.learner_id, r.instructor_id, r.vehicle_id, r.start_ts, r.end_ts, r.status, r.consent_needed, r.consent_confirmed, JSON.stringify(r.flags), r.travel_minutes]);
      await c.query(`INSERT INTO scheduling_decisions(version_id,proposed_lesson_id,learner_id,instructor_id,vehicle_id,start_ts,score,priority,reasons,rejected_alternatives)
        SELECT $1,$2,learner_id,instructor_id,vehicle_id,start_ts,score,priority,reasons || ARRAY['Carried over from the previous draft (locked by admin)'],rejected_alternatives FROM scheduling_decisions WHERE proposed_lesson_id=$3`, [v.id, p.id, r.id]);
    }
    for (const u of plan.unserved) await c.query(`INSERT INTO scheduling_unserved(version_id,learner_id,reason_code,reason,priority) VALUES($1,$2,$3,$4,$5)`, [v.id, u.learner.id, u.code, u.text, JSON.stringify(u.learner.prio)]);
    return v.id as number;
  });
}

class ApproveConflict extends HttpError { constructor(msg: string, public conflicts: any[]) { super(409, msg); } }

/** Atomically book every proposed lesson of a draft (global advisory lock 7001; DB exclusion constraints stay the safety net). */
export async function approveVersion(id: number, o: { allOrNothing?: boolean; actor?: string; override?: boolean } = {}) {
  const outcome = await tx(async c => {
    await c.query('SELECT pg_advisory_xact_lock(7001)');
    const { rows: [v] } = await c.query('SELECT * FROM schedule_versions WHERE id=$1 FOR UPDATE', [id]);
    if (!v) throw new HttpError(404, 'Version not found');
    if (v.status !== 'draft') throw new HttpError(409, `Version is ${v.status}, only a draft can be approved`);
    if (v.mode === 'manual' && !o.override) throw new HttpError(409, 'Manual mode: this plan is suggestions only. Book lessons yourself or approve with override.');
    const { rows: pls } = await c.query(`SELECT * FROM proposed_lessons WHERE version_id=$1 AND status IN ('proposed','approved') ORDER BY start_ts, id`, [id]);
    const booked: any[] = [], conflicts: any[] = [], skipped: any[] = [];
    for (const p of pls) {
      const { rows: [ln] } = await c.query('SELECT name FROM learners WHERE id=$1', [p.learner_id]);
      if (p.consent_needed && !p.consent_confirmed) { skipped.push({ proposed_lesson_id: p.id, learner_id: p.learner_id, consent: true, learner: ln.name, reason: 'Learner has not consented to a different-gender instructor' }); continue; }
      await c.query('SAVEPOINT eng_item');
      try {
        const { rows: dup } = await c.query(`SELECT id FROM lessons WHERE learner_id=$1 AND status IN ${BUSY_SQL} AND tstzrange(start_ts,end_ts) && $2::tstzrange LIMIT 1`, [p.learner_id, `[${new Date(p.start_ts).toISOString()},${new Date(p.end_ts).toISOString()})`]);
        if (dup.length) throw new HttpError(409, 'Learner now has another lesson at that time');
        const sameDay = await c.query(`SELECT 1 FROM lessons WHERE learner_id=$1 AND status IN ${BUSY_SQL} AND (start_ts AT TIME ZONE 'Asia/Kolkata')::date=(($2::timestamptz) AT TIME ZONE 'Asia/Kolkata')::date`, [p.learner_id, p.start_ts]);
        if (sameDay.rowCount) throw new HttpError(409, 'Learner already booked a lesson that day');
        const bal = await lessonBalance(c, p.enrollment_id);
        if (bal.remaining <= 0) throw new HttpError(409, 'No lessons left in the course (would become a billable extra lesson)');
        const l = await bookLesson(c, { enrollmentId: p.enrollment_id, start: new Date(p.start_ts), instructorId: p.instructor_id, vehicleId: p.vehicle_id, pickup: p.flags?.pickup ?? null, actor: o.actor });
        await c.query('RELEASE SAVEPOINT eng_item');
        await c.query(`UPDATE proposed_lessons SET status='booked', lesson_id=$2, booking_error=NULL WHERE id=$1`, [p.id, l.id]);
        booked.push({ proposed_lesson_id: p.id, lesson_id: l.id, learner_id: p.learner_id, learner: ln.name, start: p.start_ts, instructor: l.instructor_name, vehicle: l.vehicle_label });
      } catch (e: any) {
        await c.query('ROLLBACK TO SAVEPOINT eng_item');
        if (!(e instanceof HttpError) && e.code !== '23P01') throw e;
        const reason = e instanceof HttpError ? e.message : 'Instructor or vehicle was taken by another booking';
        await c.query(`UPDATE proposed_lessons SET booking_error=$2 WHERE id=$1`, [p.id, reason]);
        conflicts.push({ proposed_lesson_id: p.id, learner_id: p.learner_id, learner: ln.name, start: p.start_ts, reason });
      }
    }
    if (o.allOrNothing && conflicts.length) throw new ApproveConflict(`${conflicts.length} lesson(s) conflict; nothing was booked`, conflicts);
    if (booked.length) {
      await c.query(`UPDATE schedule_versions SET status='published', published_at=now(), stats = stats || $2::jsonb WHERE id=$1`, [id, JSON.stringify({ booked: booked.length, conflicts: conflicts.length, skipped: skipped.length })]);
      await c.query(`UPDATE schedule_versions SET status='superseded' WHERE for_date=$1 AND id<>$2 AND status='draft'`, [v.for_date, id]);
      await c.query(`UPDATE proposed_lessons SET status='rejected' WHERE version_id=$1 AND status IN ('proposed','approved') AND booking_error IS NOT NULL`, [id]);
    }
    return { version_id: id, status: booked.length ? 'published' : 'draft', booked, conflicts, skipped };
  });
  for (const b of outcome.booked) { await notify(b.learner_id, `Your driving lesson is scheduled for ${new Date(b.start).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} with ${b.instructor} (${b.vehicle}).`, 'lesson_scheduled').catch(() => {}); }
  if (outcome.booked.length) { await audit(o.actor ?? 'engine', 'approve_schedule', 'schedule_version', id, { booked: outcome.booked.length, conflicts: outcome.conflicts.length }).catch(() => {}); emit('schedule', { versionId: id, booked: outcome.booked.length }); }
  return outcome;
}

export default function mount(app: Express) {
  const S = auth(...STAFF);

  app.get('/api/engine/config', S, async (_req, res) => res.json({ ...(await engineConfig()),
    instructors: await q(`SELECT id,name,gender,shift,active,qualifications FROM instructors WHERE active ORDER BY id`),
    vehicles: await q(`SELECT id,label,type,transmission,status FROM vehicles ORDER BY id`) }));

  app.get('/api/engine/priorities', S, async (req, res) => {
    const date = dateStr.parse((req.query.date as string) || ymdIST(new Date()));
    const { ctx, all } = await loadContext(date);
    const rows = all.filter(l => l.remaining > 0 && (req.query.due ? l.due : true)).sort((a, b) => b.prio.score - a.prio.score || a.id - b.id)
      .map((l, i) => ({ rank: i + 1, learner_id: l.id, name: l.name, course: l.courseCode, remaining: l.remaining, score: l.prio.score, factors: l.prio.factors, weighted: l.prio.weighted, raw: l.prio.raw, explanation: l.prio.explanation, due: l.due, due_reason: l.dueReason,
        woman_instructor_preferred: l.prefGender === 'F', availability: `${hm(l.availFrom)}-${hm(l.availTo)}` }));
    res.json({ date, weights: (await engineConfig()).priority_weights, total: rows.length, learners: rows.slice(0, Number(req.query.limit) || 500), open: ctx.open });
  });

  app.post('/api/engine/generate', S, async (req: Req, res) => {
    const b = z.object({ date: dateStr, dryRun: z.boolean().optional(), mode: z.enum(['automatic', 'assisted', 'manual']).optional(), maxLessons: z.number().int().positive().optional(), includeNotDue: z.boolean().optional() }).parse(req.body);
    const cfg = await engineConfig(); const mode = b.mode ?? cfg.mode;
    const carryRows = b.dryRun ? [] : await q(`SELECT p.* FROM proposed_lessons p JOIN schedule_versions v ON v.id=p.version_id WHERE v.for_date=$1 AND v.status='draft' AND p.locked AND p.status IN ('proposed','approved')`, [b.date]);
    const ds = istDate(b.date, '00:00').getTime();
    const carry: Item[] = carryRows.map((r: any) => ({ key: `C${r.id}`, learnerId: r.learner_id, name: `#${r.learner_id}`, instructorId: r.instructor_id, vehicleId: r.vehicle_id, start: Math.round((+new Date(r.start_ts) - ds) / 60000), end: Math.round((+new Date(r.end_ts) - ds) / 60000), loc: { ...SCHOOL }, fixed: true }));
    if (carry.length) { const lr = await q(`SELECT id,name,lat::float AS lat,lng::float AS lng FROM learners WHERE id = ANY($1)`, [carry.map(c => c.learnerId)]); for (const c of carry) { const l = lr.find((x: any) => x.id === c.learnerId); if (l) { c.name = l.name; if (l.lat != null) c.loc = { lat: l.lat, lng: l.lng }; } } }
    const plan = await buildPlan(b.date, { maxLessons: b.maxLessons, includeNotDue: b.includeNotDue, carry });
    if (b.dryRun) {
      return res.json({ dryRun: true, mode, date: b.date, stats: plan.stats, lessons: plan.decisions.map(d => ({ learner_id: d.learner.id, learner_name: d.learner.name, instructor_id: d.item.instructorId, instructor_name: plan.loaded.ctx.instr.get(d.item.instructorId)!.name, vehicle_id: d.item.vehicleId, vehicle_label: plan.loaded.ctx.veh.get(d.item.vehicleId!)!.label,
        start_hm: hm(d.item.start), end_hm: hm(d.item.end), consent_needed: !!d.item.consent, reasons: d.reasons, score: d.score, rejected_alternatives: d.alternatives })),
        unserved: plan.unserved.map(u => ({ learner_id: u.learner.id, learner_name: u.learner.name, reason_code: u.code, reason: u.text })) });
    }
    const id = await persistPlan(plan, { date: b.date, mode, by: req.user?.name ?? 'engine', carryRows });
    let published: any = null;
    if (mode === 'automatic') published = await approveVersion(id, { actor: req.user?.name ?? 'engine' });
    res.status(201).json({ ...(await versionDetail(id)), published });
  });

  app.get('/api/engine/versions', S, async (req, res) => {
    const date = req.query.date as string | undefined;
    res.json((await q(`SELECT v.*, (SELECT count(*) FROM proposed_lessons p WHERE p.version_id=v.id AND p.status<>'rejected')::int AS lessons, (SELECT count(*) FROM scheduling_unserved u WHERE u.version_id=v.id)::int AS unserved
      FROM schedule_versions v ${date ? 'WHERE v.for_date=$1' : ''} ORDER BY v.id DESC LIMIT 100`, date ? [date] : [])).map((v: any) => ({ ...v, for_date: ymdOf(v.for_date) })));
  });
  app.get('/api/engine/versions/:id', S, async (req, res) => res.json(await versionDetail(+req.params.id)));

  app.post('/api/engine/versions/:id/approve', S, async (req: Req, res) => {
    const b = z.object({ allOrNothing: z.boolean().optional(), override: z.boolean().optional() }).parse(req.body ?? {});
    try { res.json(await approveVersion(+req.params.id, { ...b, actor: req.user?.name })); }
    catch (e) { if (e instanceof ApproveConflict) return res.status(409).json({ error: e.message, conflicts: e.conflicts }); throw e; }
  });
  app.post('/api/engine/versions/:id/reject', S, async (req: Req, res) => {
    const out = await tx(async c => {
      const { rows: [v] } = await c.query('SELECT status FROM schedule_versions WHERE id=$1 FOR UPDATE', [req.params.id]);
      if (!v) throw new HttpError(404, 'Version not found'); if (v.status !== 'draft') throw new HttpError(409, `Version is ${v.status}, only a draft can be rejected`);
      await c.query(`UPDATE schedule_versions SET status='rejected' WHERE id=$1`, [req.params.id]);
      await c.query(`UPDATE proposed_lessons SET status='rejected' WHERE version_id=$1 AND status<>'booked'`, [req.params.id]);
      return { version_id: +req.params.id, status: 'rejected' };
    });
    await audit(req.user?.name ?? 'staff', 'reject_schedule', 'schedule_version', +req.params.id).catch(() => {});
    res.json(out);
  });

  app.post('/api/engine/validate', S, async (req, res) => {
    const b = z.object({ learnerId: z.number().int(), instructorId: z.number().int(), vehicleId: z.number().int(), start: z.string(), versionId: z.number().int().optional(), proposedLessonId: z.number().int().optional() }).parse(req.body);
    const start = new Date(b.start); if (isNaN(+start)) throw new HttpError(400, 'start must be an ISO timestamp');
    const { _ctx, ...out } = await validateCandidate({ ...b, start }); res.json(out);
  });

  app.patch('/api/engine/versions/:id/lessons/:lid', S, async (req: Req, res) => {
    const b = z.object({ instructorId: z.number().int().optional(), vehicleId: z.number().int().optional(), start: z.string().optional(), locked: z.boolean().optional(), consentConfirmed: z.boolean().optional(),
      status: z.enum(['proposed', 'approved', 'rejected']).optional(), dryRun: z.boolean().optional() }).parse(req.body);
    const [p] = await q(`SELECT p.*, v.status AS vstatus FROM proposed_lessons p JOIN schedule_versions v ON v.id=p.version_id WHERE p.id=$1 AND p.version_id=$2`, [req.params.lid, req.params.id]);
    if (!p) throw new HttpError(404, 'Proposed lesson not found'); if (p.vstatus !== 'draft') throw new HttpError(409, 'Only lessons of a draft version can be edited');
    if (p.status === 'booked') throw new HttpError(409, 'Already booked');
    const start = b.start ? new Date(b.start) : new Date(p.start_ts), instructorId = b.instructorId ?? p.instructor_id, vehicleId = b.vehicleId ?? p.vehicle_id;
    const changed = instructorId !== p.instructor_id || vehicleId !== p.vehicle_id || +start !== +new Date(p.start_ts);
    if (isNaN(+start)) throw new HttpError(400, 'start must be an ISO timestamp');
    let validation: any = null;
    if (changed || b.dryRun) {
      const r = await validateCandidate({ learnerId: p.learner_id, instructorId, vehicleId, start, versionId: p.version_id, proposedLessonId: p.id });
      const { _ctx, ...v } = r; validation = v;
      if (!v.ok) return res.status(422).json({ error: 'Hard constraint violated, change not applied', validation: v });
      if (b.dryRun) return res.json({ applied: false, validation: v });
      const mins = Math.round((+new Date(p.end_ts) - +new Date(p.start_ts)) / 60000);
      try {
        await tx(async c => {
          await c.query(`UPDATE proposed_lessons SET instructor_id=$2, vehicle_id=$3, start_ts=$4, end_ts=$5, locked=true, consent_needed=$6, consent_confirmed=false, travel_minutes=$7,
              flags = flags || $8::jsonb WHERE id=$1`, [p.id, instructorId, vehicleId, start, new Date(+start + mins * 60000), v.score.consent_needed, Math.max(0, v.score.travel_minutes), JSON.stringify({ overridden: true, override_by: req.user?.name })]);
          await c.query(`UPDATE scheduling_decisions SET instructor_id=$2, vehicle_id=$3, start_ts=$4, reasons = reasons || $5::text[],
              score = score || $6::jsonb WHERE proposed_lesson_id=$1`, [p.id, instructorId, vehicleId, start, [`Admin override by ${req.user?.name ?? 'staff'}: ${v.consequences.join('; ') || 'no side effects'}${v.warnings.length ? ' | warnings: ' + v.warnings.map((w: Violation) => w.message).join('; ') : ''}`], JSON.stringify({ total: v.score.soft, overridden: true })]);
        });
      } catch (e: any) { if (e.code === '23P01' || e.code === '23505') return res.status(409).json({ error: 'Instructor, vehicle or learner already has a proposed lesson at that time', validation }); throw e; }
    }
    const upd: string[] = [], vals: any[] = [p.id];
    if (b.locked !== undefined) { vals.push(b.locked); upd.push(`locked=$${vals.length}`); }
    if (b.consentConfirmed !== undefined) { vals.push(b.consentConfirmed); upd.push(`consent_confirmed=$${vals.length}`); }
    if (b.status) { vals.push(b.status); upd.push(`status=$${vals.length}`); }
    if (upd.length) await q(`UPDATE proposed_lessons SET ${upd.join(',')} WHERE id=$1`, vals);
    const d = await versionDetail(p.version_id);
    res.json({ applied: true, validation, lesson: d.lessons.find((x: any) => x.id === p.id), consequences: validation?.consequences ?? [] });
  });
}
