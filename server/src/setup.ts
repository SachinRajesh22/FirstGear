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
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE');
  await pool.query('ALTER TABLE leads ADD COLUMN IF NOT EXISTS email TEXT');
await pool.query("ALTER TABLE lessons ADD COLUMN IF NOT EXISTS attendance TEXT CHECK (attendance IN ('present_uniform','present_no_uniform','absent'))");
  await pool.query(`CREATE TABLE IF NOT EXISTS instructor_availability (instructor_id INT NOT NULL REFERENCES instructors(id) ON DELETE CASCADE, day DATE NOT NULL, slots TEXT[] NOT NULL, PRIMARY KEY (instructor_id, day))`);
  // one instructor for the whole course: remember the first instructor, then refuse any other
  await pool.query(`UPDATE enrollments e SET primary_instructor_id = x.instructor_id FROM (SELECT DISTINCT ON (enrollment_id) enrollment_id, instructor_id FROM lessons WHERE status <> 'cancelled' AND NOT is_trial ORDER BY enrollment_id, start_ts) x WHERE x.enrollment_id = e.id AND e.primary_instructor_id IS NULL`);
  await pool.query(`CREATE OR REPLACE FUNCTION fg_one_instructor() RETURNS trigger AS $f$
    DECLARE p INT;
    BEGIN
      IF NEW.is_trial OR NEW.status = 'cancelled' THEN RETURN NEW; END IF;
      SELECT primary_instructor_id INTO p FROM enrollments WHERE id = NEW.enrollment_id;
      IF p IS NULL THEN UPDATE enrollments SET primary_instructor_id = NEW.instructor_id WHERE id = NEW.enrollment_id;
      ELSIF p <> NEW.instructor_id THEN RAISE EXCEPTION 'A learner keeps the same instructor for the whole course' USING ERRCODE = 'FG001';
      END IF;
      RETURN NEW;
    END $f$ LANGUAGE plpgsql`);
  await pool.query('DROP TRIGGER IF EXISTS fg_one_instructor_t ON lessons');
  await pool.query('CREATE TRIGGER fg_one_instructor_t BEFORE INSERT OR UPDATE OF instructor_id ON lessons FOR EACH ROW EXECUTE FUNCTION fg_one_instructor()');
  // a learner can never be in two live lessons at once (instructor and car overlap are already blocked)
  try { await pool.query(`ALTER TABLE lessons ADD CONSTRAINT no_learner_overlap EXCLUDE USING gist (learner_id WITH =, period WITH &&) WHERE (status IN ('scheduled','in_progress','completed','no_show'))`); }
  catch (e: any) { if (e.code !== '42710' && e.code !== '42P07') console.warn('Could not add no_learner_overlap (existing overlapping lessons?):', e.message); }
  await pool.query('ALTER TABLE learners ADD COLUMN IF NOT EXISTS accepts_other_gender BOOLEAN NOT NULL DEFAULT FALSE');
  // indexes for the hot paths (planner, calendars, learner and instructor views, finance) so the app stays fast with large data
  for (const sql of [
    'CREATE INDEX IF NOT EXISTS lessons_instructor_start ON lessons(instructor_id, start_ts)',
    'CREATE INDEX IF NOT EXISTS lessons_vehicle_start ON lessons(vehicle_id, start_ts)',
    'CREATE INDEX IF NOT EXISTS lessons_enrollment_status ON lessons(enrollment_id, status)',
    'CREATE INDEX IF NOT EXISTS lessons_status_start ON lessons(status, start_ts)',
    'CREATE INDEX IF NOT EXISTS enrollments_learner ON enrollments(learner_id)',
    'CREATE INDEX IF NOT EXISTS invoices_learner ON invoices(learner_id)',
    'CREATE INDEX IF NOT EXISTS payments_invoice ON payments(invoice_id)',
    'CREATE INDEX IF NOT EXISTS lesson_ratings_learner ON lesson_ratings(learner_id)',
    'CREATE INDEX IF NOT EXISTS learner_avail_day ON learner_availability(day)',
    'CREATE INDEX IF NOT EXISTS instructor_avail_day ON instructor_availability(day)',
    'CREATE INDEX IF NOT EXISTS chat_learner ON chat_messages(learner_id, id)',
  ]) { try { await pool.query(sql); } catch { /* table or column not present in this build */ } }
  // learners enrolled from an enquiry keep the email given at enquiry
  await pool.query(`UPDATE learners l SET email = lower(s.email) FROM leads s WHERE s.learner_id = l.id AND l.email IS NULL AND s.email IS NOT NULL`);
  // roles were renamed: owner -> admin
  const { rows: rc } = await pool.query(`SELECT conname FROM pg_constraint WHERE conrelid='users'::regclass AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%role%'`);
  for (const c of rc) await pool.query(`ALTER TABLE users DROP CONSTRAINT "${c.conname}"`);
  await pool.query("UPDATE users SET role='admin' WHERE role='owner'");
  if (rc.length) await pool.query("ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin','staff','instructor','learner','parent'))");
  // evaluation scores are 1 to 10 (older versions used 1 to 5)
  const { rows: cons } = await pool.query(`SELECT conname FROM pg_constraint WHERE conrelid='lesson_ratings'::regclass AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%score%'`);
  for (const c of cons) await pool.query(`ALTER TABLE lesson_ratings DROP CONSTRAINT "${c.conname}"`);
  if (cons.length) await pool.query('ALTER TABLE lesson_ratings ADD CONSTRAINT lesson_ratings_score_1_10 CHECK (score BETWEEN 1 AND 10)');
  // lesson average rating must be able to hold 10.0 and 1 to 10 values
  const { rows: lcons } = await pool.query(`SELECT conname FROM pg_constraint WHERE conrelid='lessons'::regclass AND contype='c' AND pg_get_constraintdef(oid) ILIKE '%overall_rating%'`);
  for (const c of lcons) await pool.query(`ALTER TABLE lessons DROP CONSTRAINT "${c.conname}"`);
  await pool.query('ALTER TABLE lessons ALTER COLUMN overall_rating TYPE NUMERIC(3,1)');
  if (lcons.length) await pool.query('ALTER TABLE lessons ADD CONSTRAINT lessons_overall_rating_1_10 CHECK (overall_rating IS NULL OR overall_rating BETWEEN 1 AND 10)');
  // in-app messaging: one conversation per learner with the school
  await pool.query(`CREATE TABLE IF NOT EXISTS chat_messages (
    id SERIAL PRIMARY KEY, learner_id INT NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
    sender_user_id INT REFERENCES users(id), sender_name TEXT NOT NULL, sender_role TEXT NOT NULL,
    from_learner BOOLEAN NOT NULL, body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), read_at TIMESTAMPTZ)`);
  await pool.query('CREATE INDEX IF NOT EXISTS chat_messages_learner ON chat_messages(learner_id, id)');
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
