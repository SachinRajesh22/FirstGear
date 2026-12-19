import type pg from 'pg';
import { ymdIST, addDays } from '../../rules.js';
import { backfillUsage, buildPlan } from './service.js';
import { persistPlan } from './routes.js';

/** Seed demo data for this module (runs after base seed and after this module's schema.sql). Idempotent. */
export default async function seed(pool: pg.Pool) {
  await backfillUsage();
  // a few learners with transmission / instructor preferences (deterministic picks: first learners on car courses)
  const { rows: carL } = await pool.query(`SELECT DISTINCT ON (l.id) l.id, e.primary_instructor_id FROM learners l JOIN enrollments e ON e.learner_id=l.id JOIN courses c ON c.code=e.course_code
     WHERE c.vehicle_type='car' AND e.status='active' ORDER BY l.id LIMIT 12`);
  const auto = carL.slice(0, 3).map((r: any) => r.id);
  await pool.query(`UPDATE learners SET preferred_transmission='automatic' WHERE id = ANY($1)`, [auto]);
  const withPrim = carL.slice(3, 8).filter((r: any) => r.primary_instructor_id);
  for (const r of withPrim.slice(0, 3)) await pool.query(`UPDATE learners SET prefers_instructor_id=$2 WHERE id=$1`, [r.id, r.primary_instructor_id]);
  // draft schedule for the next Monday (the 7 AM rush day in the base seed)
  const today = ymdIST(new Date()); const dow = new Date(today + 'T00:00:00Z').getUTCDay();
  const monday = addDays(today, new Date(addDays(today, 1) + 'T12:00:00').getDay() === 0 ? 2 : 1);   // demo day = tomorrow (matches base seed)
  try {
    const plan = await buildPlan(monday);
    await persistPlan(plan, { date: monday, mode: 'assisted', by: 'seed' });
    console.log(`engine: draft for ${monday}: ${plan.stats.lessons_proposed} lessons, ${plan.stats.learners_unserved} unserved, ${plan.stats.runtime_ms} ms`);
  } catch (e: any) { console.log('engine: demo draft skipped:', e.message); }
}


