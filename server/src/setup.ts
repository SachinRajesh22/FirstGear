import fs from 'node:fs';
import type pg from 'pg';
import { pool } from './db.js';
import { modules } from './modules/index.js';
import { insertReference } from './reference.js';

const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const exists = async (table: string) => (await pool.query('SELECT to_regclass($1) AS t', [`public.${table}`])).rows[0].t !== null;

/** Tables whose presence proves each module schema was applied. */
const MODULE_MARKER: Record<string, string> = { engine: 'schedule_versions', comms: 'message_logs', finance: 'operating_costs', ops: 'disruptions' };

/**
 * Creates the schema on a brand-new database and inserts reference data only (courses, skills checklist).
 * It never touches an existing database, so it is safe to call on every start.
 * No sample learners, instructors, vehicles, lessons or payments are created.
 */
export async function ensureSchema(): Promise<boolean> {
  let created = false;
  if (!(await exists('users'))) {
    await pool.query(read('./schema.sql'));
    await insertReference(pool as unknown as pg.Pool);
    created = true;
  }
  for (const m of modules) {
    if (!(await exists(MODULE_MARKER[m]))) await pool.query(read(`./modules/${m}/schema.sql`));
  }
  await upgrade();
  return created;
}

/** Idempotent upgrades for databases created by an older version. Never deletes learner data. */
async function upgrade() {
  // evaluation scores are 1 to 10 (older versions used 1 to 5)
  const { rows: cons } = await pool.query(`SELECT conname FROM pg_constraint WHERE conrelid='lesson_ratings'::regclass AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%score%'`);
  for (const c of cons) await pool.query(`ALTER TABLE lesson_ratings DROP CONSTRAINT "${c.conname}"`);
  if (cons.length) await pool.query('ALTER TABLE lesson_ratings ADD CONSTRAINT lesson_ratings_score_1_10 CHECK (score BETWEEN 1 AND 10)');
  // lesson average rating must be able to hold 10.0 and 1 to 10 values
  const { rows: lcons } = await pool.query(`SELECT conname FROM pg_constraint WHERE conrelid='lessons'::regclass AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%overall_rating%'`);
  for (const c of lcons) await pool.query(`ALTER TABLE lessons DROP CONSTRAINT "${c.conname}"`);
  await pool.query('ALTER TABLE lessons ALTER COLUMN overall_rating TYPE NUMERIC(3,1)');
  if (lcons.length) await pool.query('ALTER TABLE lessons ADD CONSTRAINT lessons_overall_rating_1_10 CHECK (overall_rating IS NULL OR overall_rating BETWEEN 1 AND 10)');
  // learner calendar: the days a learner picked and the slot start times on each
  await pool.query(`CREATE TABLE IF NOT EXISTS learner_availability (
    learner_id INT NOT NULL REFERENCES learners(id) ON DELETE CASCADE, day DATE NOT NULL, slots TEXT[] NOT NULL,
    PRIMARY KEY (learner_id, day))`);
  // instructor tells admin a learner is ready for the RTO test
  await pool.query(`CREATE TABLE IF NOT EXISTS test_ready_notices (
    id SERIAL PRIMARY KEY, learner_id INT NOT NULL REFERENCES learners(id), instructor_id INT REFERENCES instructors(id),
    points INT NOT NULL, max_points INT NOT NULL, pct NUMERIC(5,1) NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','booked','dismissed')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  // new evaluation checklist: only swap it while no ratings exist yet
  const { rows: [r] } = await pool.query(`SELECT (SELECT count(*) FROM lesson_ratings)::int AS ratings, (SELECT count(*) FROM skills WHERE code='h_test')::int AS has_new`);
  if (!r.has_new && !r.ratings) { await pool.query('DELETE FROM skills'); await insertReference(pool as unknown as pg.Pool); }
}

/** Drops everything and rebuilds an empty system. Used by `npm run reset`. */
export async function resetAll() {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  return ensureSchema();
}
