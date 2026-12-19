-- engine module schema (applied after the base schema; must be re-runnable: DROP TABLE IF EXISTS ... CASCADE first)
CREATE EXTENSION IF NOT EXISTS btree_gist;
DROP TABLE IF EXISTS scheduling_unserved, scheduling_decisions, proposed_lessons, schedule_versions, vehicle_usage_history CASCADE;

ALTER TABLE courses ADD COLUMN IF NOT EXISTS transmission TEXT CHECK (transmission IS NULL OR transmission IN ('manual','automatic'));
ALTER TABLE learners ADD COLUMN IF NOT EXISTS preferred_transmission TEXT CHECK (preferred_transmission IS NULL OR preferred_transmission IN ('manual','automatic'));
ALTER TABLE learners ADD COLUMN IF NOT EXISTS prefers_instructor_id INT REFERENCES instructors(id);

CREATE TABLE schedule_versions (
  id SERIAL PRIMARY KEY,
  for_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','superseded','rejected')),
  mode TEXT NOT NULL DEFAULT 'assisted' CHECK (mode IN ('automatic','assisted','manual')),
  objective_score NUMERIC(12,4),
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at TIMESTAMPTZ,
  stats JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX schedule_versions_date ON schedule_versions(for_date, status);

CREATE TABLE proposed_lessons (
  id SERIAL PRIMARY KEY,
  version_id INT NOT NULL REFERENCES schedule_versions(id) ON DELETE CASCADE,
  enrollment_id INT NOT NULL REFERENCES enrollments(id),
  learner_id INT NOT NULL REFERENCES learners(id),
  instructor_id INT NOT NULL REFERENCES instructors(id),
  vehicle_id INT NOT NULL REFERENCES vehicles(id),
  start_ts TIMESTAMPTZ NOT NULL,
  end_ts TIMESTAMPTZ NOT NULL,
  period TSTZRANGE GENERATED ALWAYS AS (tstzrange(start_ts, end_ts)) STORED,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','approved','rejected','booked')),
  locked BOOLEAN NOT NULL DEFAULT FALSE,               -- admin pinned: the engine will not move it on a re-plan
  consent_needed BOOLEAN NOT NULL DEFAULT FALSE,       -- learner asked for a woman instructor but none was feasible
  consent_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  travel_minutes INT NOT NULL DEFAULT 0,
  lesson_id INT REFERENCES lessons(id) ON DELETE SET NULL,
  booking_error TEXT,
  CHECK (end_ts > start_ts),
  -- a version can never hold two students on the same instructor / vehicle / slot
  CONSTRAINT proposed_no_instructor_overlap EXCLUDE USING gist (version_id WITH =, instructor_id WITH =, period WITH &&) WHERE (status <> 'rejected'),
  CONSTRAINT proposed_no_vehicle_overlap EXCLUDE USING gist (version_id WITH =, vehicle_id WITH =, period WITH &&) WHERE (status <> 'rejected')
);
CREATE UNIQUE INDEX proposed_one_per_learner ON proposed_lessons(version_id, learner_id) WHERE status <> 'rejected';

CREATE TABLE scheduling_decisions (
  id SERIAL PRIMARY KEY,
  version_id INT NOT NULL REFERENCES schedule_versions(id) ON DELETE CASCADE,
  proposed_lesson_id INT REFERENCES proposed_lessons(id) ON DELETE CASCADE,
  learner_id INT NOT NULL REFERENCES learners(id),
  instructor_id INT NOT NULL REFERENCES instructors(id),
  vehicle_id INT REFERENCES vehicles(id),
  start_ts TIMESTAMPTZ NOT NULL,
  score JSONB NOT NULL DEFAULT '{}'::jsonb,            -- score breakdown (weighted terms)
  priority JSONB NOT NULL DEFAULT '{}'::jsonb,         -- learner priority factors at generation time
  reasons TEXT[] NOT NULL DEFAULT '{}',
  rejected_alternatives JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX scheduling_decisions_version ON scheduling_decisions(version_id);

CREATE TABLE scheduling_unserved (
  id SERIAL PRIMARY KEY,
  version_id INT NOT NULL REFERENCES schedule_versions(id) ON DELETE CASCADE,
  learner_id INT NOT NULL REFERENCES learners(id),
  reason_code TEXT NOT NULL, reason TEXT NOT NULL,
  priority JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE vehicle_usage_history (
  id SERIAL PRIMARY KEY,
  learner_id INT NOT NULL REFERENCES learners(id),
  vehicle_id INT NOT NULL REFERENCES vehicles(id),
  lesson_id INT NOT NULL UNIQUE REFERENCES lessons(id) ON DELETE CASCADE,
  used_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX vehicle_usage_learner ON vehicle_usage_history(learner_id, used_at DESC);
