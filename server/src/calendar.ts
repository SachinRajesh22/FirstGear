import type express from 'express';
import { z } from 'zod';
import { q, tx } from './db.js';
import { auth, STAFF, type Req } from './authz.js';
import { HttpError, instructorCalendars } from './scheduler.js';
import { addDays, lessonMinutes, ymdIST, istDate, SHIFTS } from './rules.js';
import { emit } from './events.js';
import { buildPlan } from './modules/engine/service.js';
import { persistPlan, approveVersion } from './modules/engine/routes.js';

export const MAX_PICKED_DAYS = 20;
const DAY_OPEN = 6 * 60, DAY_CLOSE = 20 * 60;
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** Slot start times for a day: 06:00 onwards in steps of the lesson length, last slot must end by 20:00. */
export const slotGrid = (minutes: number) => { const out: string[] = []; for (let m = DAY_OPEN; m + minutes <= DAY_CLOSE; m += minutes) out.push(hm(m)); return out; };

async function mayAccess(req: Req, learnerId: number) {
  const u = req.user;
  if (STAFF.includes(u.role)) return true;
  return (await q('SELECT 1 FROM learners WHERE id=$1 AND (user_id=$2 OR parent_user_id=$2)', [learnerId, u.id])).length > 0;
}

export const MAX_INSTRUCTOR_DAYS = 120;
const hourGrid = () => { const o: string[] = []; for (let h = 6; h < 20; h++) o.push(`${String(h).padStart(2, '0')}:00`); return o; };
async function mayEditInstructor(req: Req, id: number) { return STAFF.includes(req.user.role) || (req.user.role === 'instructor' && req.user.instructorId === id); }

export default function calendarRoutes(app: express.Express) {
  /** The instructor's own calendar: the days and hours they are free to teach. */
  app.get('/api/instructors/:id/availability', auth('instructor', ...STAFF), async (req: Req, res) => {
    const id = +req.params.id; if (!(await mayEditInstructor(req, id))) throw new HttpError(403, 'Not allowed');
    const days = await q('SELECT day::text AS day, slots FROM instructor_availability WHERE instructor_id=$1 ORDER BY day', [id]);
    const today = ymdIST(new Date()); const from = today.slice(0, 8) + '01'; const d = new Date(from + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 12);
    const [ins] = await q('SELECT shift FROM instructors WHERE id=$1', [id]); const sh = ins ? SHIFTS[ins.shift as 'morning' | 'evening'] : null;
    res.json({ slotMinutes: 60, grid: hourGrid(), max: MAX_INSTRUCTOR_DAYS, from, to: d.toISOString().slice(0, 10), today, days, shift: ins?.shift ?? null, shiftHours: sh ?? null });
  });
  app.put('/api/instructors/:id/availability', auth('instructor', ...STAFF), async (req: Req, res) => {
    const id = +req.params.id; if (!(await mayEditInstructor(req, id))) throw new HttpError(403, 'Not allowed');
    const b = z.object({ days: z.array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slots: z.array(z.string().regex(/^\d{2}:00$/)).min(1, 'Pick at least one hour for each day') })) }).parse(req.body);
    if (b.days.length > MAX_INSTRUCTOR_DAYS) throw new HttpError(422, `You can mark at most ${MAX_INSTRUCTOR_DAYS} days`);
    if (new Set(b.days.map(x => x.day)).size !== b.days.length) throw new HttpError(422, 'A day was picked twice');
    const grid = new Set(hourGrid()); const today = ymdIST(new Date()); const from = today.slice(0, 8) + '01'; const lim = new Date(from + 'T00:00:00Z'); lim.setUTCMonth(lim.getUTCMonth() + 12); const to = lim.toISOString().slice(0, 10);
    for (const d of b.days) { if (d.day < today || d.day >= to) throw new HttpError(422, `${d.day} is outside the next 12 months`); for (const s of d.slots) if (!grid.has(s)) throw new HttpError(422, `${s} is not a valid hour (06:00 to 19:00)`); }
    // hours outside the instructor's shift can never be scheduled, so they are left out rather than silently ignored later
    const [insRow] = await q('SELECT shift FROM instructors WHERE id=$1', [id]); const [sa, sb] = SHIFTS[insRow.shift as 'morning' | 'evening'];
    let trimmed = 0; const kept: { day: string; slots: string[] }[] = [];
    for (const d of b.days) { const ok = [...new Set(d.slots)].filter(s => +s.slice(0, 2) >= sa && +s.slice(0, 2) < sb).sort(); trimmed += d.slots.length - ok.length; if (ok.length) kept.push({ day: d.day, slots: ok }); }
    b.days = kept;
    await tx(async c => {
      await c.query('DELETE FROM instructor_availability WHERE instructor_id=$1 AND day >= $2', [id, today]);
      for (const d of b.days) await c.query('INSERT INTO instructor_availability(instructor_id,day,slots) VALUES($1,$2,$3)', [id, d.day, d.slots]);
    });
    // lessons already booked outside the new hours are left alone but reported, so nothing moves behind anyone's back
    const lessons = await q(`SELECT l.id, l.start_ts, l.end_ts, le.name AS learner FROM lessons l JOIN learners le ON le.id=l.learner_id WHERE l.instructor_id=$1 AND l.status='scheduled' AND l.start_ts > now() ORDER BY l.start_ts`, [id]);
    const map = new Map(b.days.map(d => [d.day, d.slots])); const outside: any[] = [];
    for (const l of lessons) { const day = ymdIST(new Date(l.start_ts)); const t0 = new Date(new Date(l.start_ts).getTime() + 5.5 * 3600e3), t1 = new Date(new Date(l.end_ts).getTime() + 5.5 * 3600e3);
      const sm = t0.getUTCHours() * 60 + t0.getUTCMinutes(), em = t1.getUTCHours() * 60 + t1.getUTCMinutes(); const sl = map.get(day);
      let ok = !!sl; if (sl) for (let h = Math.floor(sm / 60); h * 60 < em; h++) if (!sl.includes(`${String(h).padStart(2, '0')}:00`)) ok = false;
      if (b.days.length && !ok) outside.push({ id: l.id, when: l.start_ts, learner: l.learner }); }
    res.json({ saved: b.days.length, outside, trimmed, shift: insRow.shift, shiftHours: [sa, sb] });
  });

  /** Staff: record that a learner agrees to an instructor of the other gender, so the planner stops asking for consent each time. */
  app.put('/api/learners/:id/accepts-other-gender', auth(...STAFF), async (req: Req, res) => {
    const b = z.object({ accepts: z.boolean() }).parse(req.body);
    const r = await q('UPDATE learners SET accepts_other_gender=$2 WHERE id=$1 RETURNING id', [req.params.id, b.accepts]); if (!r.length) throw new HttpError(404, 'Learner not found');
    res.json({ ok: true, accepts: b.accepts });
  });

  /** Staff: choose or change the one instructor a learner keeps for the whole course. Future lessons follow if the new instructor is free. */
  app.put('/api/enrollments/:id/instructor', auth(...STAFF), async (req: Req, res) => {
    const b = z.object({ instructor_id: z.number().int() }).parse(req.body);
    const out = await tx(async c => {
      await c.query('SELECT pg_advisory_xact_lock(7001)');
      const { rows: [en] } = await c.query('SELECT e.id, e.learner_id, co.vehicle_type FROM enrollments e JOIN courses co ON co.code=e.course_code WHERE e.id=$1', [req.params.id]); if (!en) throw new HttpError(404, 'Enrolment not found');
      const { rows: [ins] } = await c.query('SELECT id, name, active, qualifications, shift FROM instructors WHERE id=$1', [b.instructor_id]); if (!ins || !ins.active) throw new HttpError(404, 'Instructor not found');
      if (!(ins.qualifications ?? []).includes(en.vehicle_type)) throw new HttpError(422, `${ins.name} is not qualified for ${en.vehicle_type} lessons`);
      await c.query('UPDATE enrollments SET primary_instructor_id=$2 WHERE id=$1', [en.id, ins.id]);
      const { rows: fut } = await c.query(`SELECT id, start_ts, end_ts FROM lessons WHERE enrollment_id=$1 AND status IN ('scheduled','needs_reschedule') AND start_ts > now() AND instructor_id <> $2 ORDER BY start_ts`, [en.id, ins.id]);
      let moved = 0, flagged = 0;
      for (const l of fut) {
        const cals = await instructorCalendars(async (s, p) => (await c.query(s, p)).rows, ymdIST(new Date(l.start_ts)));
        const t0 = new Date(new Date(l.start_ts).getTime() + 5.5 * 3600e3), sm = t0.getUTCHours() * 60 + t0.getUTCMinutes(), em = sm + Math.round((+new Date(l.end_ts) - +new Date(l.start_ts)) / 60000);
        const { rows: [lv] } = await c.query('SELECT 1 FROM leave WHERE instructor_id=$1 AND $2::date BETWEEN from_date AND to_date', [ins.id, ymdIST(new Date(l.start_ts))]);
        let done = false;
        if (cals.fits(ins.id, sm, em) && !lv) { await c.query('SAVEPOINT mv'); try { await c.query(`UPDATE lessons SET instructor_id=$2, status='scheduled', reminder_sent=false WHERE id=$1`, [l.id, ins.id]); await c.query('RELEASE SAVEPOINT mv'); done = true; } catch (e: any) { await c.query('ROLLBACK TO SAVEPOINT mv'); if (e.code !== '23P01') throw e; } }
        if (done) moved++; else { await c.query(`UPDATE lessons SET status='needs_reschedule' WHERE id=$1`, [l.id]); flagged++; }
      }
      return { instructor: ins.name, moved, flagged, learnerId: en.learner_id };
    });
    res.json(out);
  });

  /** The learner's calendar: up to 20 days (next 12 months from this month) with the slots they can attend. */
  app.get('/api/learners/:id/availability', auth(), async (req: Req, res) => {
    const id = +req.params.id;
    if (!(await mayAccess(req, id))) throw new HttpError(403, 'Not allowed');
    const [en] = await q(`SELECT c.vehicle_type FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.learner_id=$1 ORDER BY e.id DESC LIMIT 1`, [id]);
    const minutes = lessonMinutes((en?.vehicle_type ?? 'car') as 'car' | 'scooter');
    const days = await q(`SELECT day::text AS day, slots FROM learner_availability WHERE learner_id=$1 ORDER BY day`, [id]);
    const today = ymdIST(new Date()); const from = today.slice(0, 8) + '01';
    const d = new Date(from + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 12);
    res.json({ slotMinutes: minutes, grid: slotGrid(minutes), max: MAX_PICKED_DAYS, from, to: d.toISOString().slice(0, 10), today, days });
  });

  app.put('/api/learners/:id/availability', auth(), async (req: Req, res) => {
    const id = +req.params.id;
    if (!(await mayAccess(req, id))) throw new HttpError(403, 'Not allowed');
    const b = z.object({ days: z.array(z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slots: z.array(z.string().regex(/^\d{2}:\d{2}$/)).min(1, 'Pick at least one time slot for each day') })) }).parse(req.body);
    if (b.days.length > MAX_PICKED_DAYS) throw new HttpError(422, `You can pick at most ${MAX_PICKED_DAYS} days`);
    if (new Set(b.days.map(x => x.day)).size !== b.days.length) throw new HttpError(422, 'A day was picked twice');
    const [en] = await q(`SELECT c.vehicle_type FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.learner_id=$1 ORDER BY e.id DESC LIMIT 1`, [id]);
    const grid = new Set(slotGrid(lessonMinutes((en?.vehicle_type ?? 'car') as 'car' | 'scooter')));
    const today = ymdIST(new Date()); const from = today.slice(0, 8) + '01';
    const lim = new Date(from + 'T00:00:00Z'); lim.setUTCMonth(lim.getUTCMonth() + 12); const to = lim.toISOString().slice(0, 10);
    for (const d of b.days) {
      if (d.day < today || d.day >= to) throw new HttpError(422, `${d.day} is outside the next 12 months`);
      for (const s of d.slots) if (!grid.has(s)) throw new HttpError(422, `${s} is not a valid slot start (slots run 06:00 to 20:00 in steps of the lesson length)`);
    }
    await tx(async c => {
      await c.query('DELETE FROM learner_availability WHERE learner_id=$1 AND day >= $2', [id, today]);
      for (const d of b.days) await c.query('INSERT INTO learner_availability(learner_id,day,slots) VALUES($1,$2,$3)', [id, d.day, [...new Set(d.slots)].sort()]);
    });
    res.json({ saved: b.days.length });
  });

  /**
   * Plans a stretch of days in one go (default 30): for each day the smart scheduler picks learners by priority,
   * respecting calendars, the RTO-test rule, leave, one lesson at a time per instructor and per car, then books and notifies.
   */
  app.post('/api/engine/plan-month', auth(...STAFF), async (req: Req, res) => {
    const b = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), days: z.number().int().min(1).max(31).default(30) }).parse(req.body);
    const out: { date: string; booked: number; unserved: number; note?: string }[] = []; const notBooked: { date: string; learner: string; learnerId?: number; consent?: boolean; reason: string }[] = [];
    for (let i = 0; i < b.days; i++) {
      const date = addDays(b.from, i);
      try {
        const plan = await buildPlan(date, {});
        if (!plan.decisions.length) { out.push({ date, booked: 0, unserved: plan.unserved.length }); continue; }
        const vid = await persistPlan(plan, { date, mode: 'automatic', by: req.user?.name ?? 'planner', carryRows: [] });
        const r = await approveVersion(vid, { actor: req.user?.name, override: true });
        out.push({ date, booked: r.booked.length, unserved: plan.unserved.length });
        for (const s of r.skipped ?? []) notBooked.push({ date, learner: s.learner, learnerId: s.learner_id, consent: !!s.consent, reason: s.reason });
        for (const c of r.conflicts ?? []) notBooked.push({ date, learner: c.learner, reason: c.reason });
        for (const u of plan.unserved) notBooked.push({ date, learner: u.learner.name, reason: u.text });
      } catch (e: any) {
        out.push({ date, booked: 0, unserved: 0, note: e.message });
      }
    }
    emit('lesson', { action: 'planned' });
    res.json({ from: b.from, days: b.days, booked: out.reduce((s, d) => s + d.booked, 0), perDay: out, notBooked });
  });

  /** Month overview: how many lessons each instructor has on each day. */
  app.get('/api/schedule/month', auth(...STAFF), async (req, res) => {
    const m = z.string().regex(/^\d{4}-\d{2}$/).parse(req.query.month ?? ymdIST(new Date()).slice(0, 7));
    const from = `${m}-01`; const d = new Date(from + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + 1); const to = d.toISOString().slice(0, 10);
    const rows = await q(`SELECT (l.start_ts AT TIME ZONE 'Asia/Kolkata')::date::text AS day, l.instructor_id, count(*)::int AS n,
        min(to_char(l.start_ts AT TIME ZONE 'Asia/Kolkata','HH24:MI')) AS first
      FROM lessons l WHERE l.start_ts >= $1 AND l.start_ts < $2 AND l.status IN ('scheduled','in_progress','completed') GROUP BY 1,2 ORDER BY 1`, [istDate(from), istDate(to)]);
    const instructors = await q('SELECT id, name, shift, active FROM instructors WHERE active ORDER BY id');
    const leave = await q(`SELECT instructor_id, from_date::text AS f, to_date::text AS t FROM leave WHERE to_date >= $1 AND from_date < $2`, [from, to]);
    res.json({ month: m, from, to, instructors, lessons: rows, leave });
  });
}
