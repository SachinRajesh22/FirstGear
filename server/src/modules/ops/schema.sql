-- ops module schema (applied after the base schema; must be re-runnable: DROP TABLE IF EXISTS ... CASCADE first)

DROP TABLE IF EXISTS change_log, vehicle_eta, disruptions, kpi_snapshots CASCADE;

CREATE TABLE disruptions (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('traffic','breakdown','instructor_absence','student_cancellation','delay','road_closure')),
  vehicle_id INT REFERENCES vehicles(id),
  instructor_id INT REFERENCES instructors(id),
  lesson_id INT REFERENCES lessons(id) ON DELETE SET NULL,
  area TEXT,
  delay_minutes INT NOT NULL DEFAULT 0,
  severity TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high')),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','handled','resolved')),
  impact JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by TEXT
);
CREATE INDEX disruptions_started ON disruptions(started_at DESC);

-- predicted arrival of a vehicle at the pickup of a lesson, refreshed whenever a disruption is processed
CREATE TABLE vehicle_eta (
  vehicle_id INT NOT NULL REFERENCES vehicles(id),
  lesson_id INT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  eta_ts TIMESTAMPTZ NOT NULL,
  delay_minutes INT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (vehicle_id, lesson_id)
);

-- every change to an already published booking, with its schedule-stability penalty
CREATE TABLE change_log (
  id SERIAL PRIMARY KEY,
  disruption_id INT REFERENCES disruptions(id) ON DELETE SET NULL,
  lesson_id INT REFERENCES lessons(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK (action IN ('vehicle_swap','instructor_swap','delay','move','unresolved','student_cancel','admin_override')),
  actor TEXT NOT NULL DEFAULT 'system',
  reason TEXT,
  moved_from JSONB NOT NULL DEFAULT '{}'::jsonb,
  moved_to JSONB NOT NULL DEFAULT '{}'::jsonb,
  penalty NUMERIC(6,2) NOT NULL DEFAULT 0,
  notified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX change_log_created ON change_log(created_at);

CREATE TABLE kpi_snapshots (
  date DATE PRIMARY KEY,
  data JSONB NOT NULL
);
