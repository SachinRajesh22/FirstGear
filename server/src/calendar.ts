import type express from 'express';
import { z } from 'zod';
import { q, tx } from './db.js';
import { auth, STAFF, type Req } from './authz.js';
import { HttpError } from './scheduler.js';
import { addDays, lessonMinutes, ymdIST, istDate } from './rules.js';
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

export default function calendarRoutes(app: express.Express) {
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
    const out: { date: string; booked: number; unserved: number; note?: string }[] = [];
    for (let i = 0; i < b.days; i++) {
      const date = addDays(b.from, i);
      try {
        const plan = await buildPlan(date, {});
        if (!plan.decisions.length) { out.push({ date, booked: 0, unserved: plan.unserved.length }); continue; }
        const vid = await persistPlan(plan, { date, mode: 'automatic', by: req.user?.name ?? 'planner', carryRows: [] });
        const r = await approveVersion(vid, { actor: req.user?.name, override: true });
        out.push({ date, booked: r.booked.length, unserved: plan.unserved.length });
      } catch (e: any) {
        out.push({ date, booked: 0, unserved: 0, note: e.message });
      }
    }
    res.json({ from: b.from, days: b.days, booked: out.reduce((s, d) => s + d.booked, 0), perDay: out });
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
