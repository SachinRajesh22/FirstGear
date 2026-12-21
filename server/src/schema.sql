-- FirstGear schema. Core guarantees (no double-booking) live in the database, not just app code.
CREATE EXTENSION IF NOT EXISTS btree_gist;

DROP TABLE IF EXISTS settings, vehicle_costs, mock_tests, reviews, audit_log, notifications, fines, payments, invoices, breakdowns, lesson_ratings, skills,
  lessons, licences, enrollments, courses, leave, vehicles, learners, leads, instructors, users CASCADE;

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin','staff','instructor','learner','parent')),
  name TEXT NOT NULL, email TEXT UNIQUE NOT NULL, phone TEXT,
  password_hash TEXT NOT NULL,
  must_change_password BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE instructors (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  name TEXT NOT NULL,
  gender TEXT NOT NULL CHECK (gender IN ('F','M')),
  shift TEXT NOT NULL CHECK (shift IN ('morning','evening')),
  hourly_rate NUMERIC(8,2) NOT NULL DEFAULT 250,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE learners (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES users(id),
  name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT,
  dob DATE, gender TEXT,
  address TEXT, pickup_address TEXT,
  has_learner_licence BOOLEAN NOT NULL DEFAULT FALSE,
  preferred_instructor_gender TEXT CHECK (preferred_instructor_gender IN ('F','M')),
  accepts_other_gender BOOLEAN NOT NULL DEFAULT FALSE,   -- learner agreed to an instructor of the other gender
  guardian_name TEXT, guardian_phone TEXT, parent_user_id INT REFERENCES users(id),
  docs JSONB NOT NULL DEFAULT '{}'::jsonb,   -- {id:true, address_proof:true, photo:true}
  signed_at TIMESTAMPTZ, signature TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX learners_search ON learners (lower(name), phone);

CREATE TABLE leads (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT,
  source TEXT NOT NULL CHECK (source IN ('call','walk-in','whatsapp','web')),
  vehicle_interest TEXT CHECK (vehicle_interest IN ('car','scooter')),
  has_learner_licence BOOLEAN, pickup_address TEXT, notes TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','trial_booked','converted','lost')),
  follow_up_on DATE, learner_id INT REFERENCES learners(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE courses (
  code TEXT PRIMARY KEY, name TEXT NOT NULL,
  price NUMERIC(10,2) NOT NULL, lessons INT NOT NULL, lesson_minutes INT NOT NULL,
  vehicle_type TEXT NOT NULL CHECK (vehicle_type IN ('car','scooter')),
  includes_licence_help BOOLEAN NOT NULL DEFAULT FALSE,
  per_lesson BOOLEAN NOT NULL DEFAULT FALSE,
  extra_lesson_price NUMERIC(10,2) NOT NULL DEFAULT 450
);

CREATE TABLE vehicles (
  id SERIAL PRIMARY KEY,
  label TEXT NOT NULL, reg_no TEXT UNIQUE NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('car','scooter')),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','in_service','broken_down','retired')),
  insurance_expiry DATE, puc_expiry DATE, next_service_on DATE,
  odometer_km INT NOT NULL DEFAULT 0, service_every_km INT NOT NULL DEFAULT 5000, last_service_km INT NOT NULL DEFAULT 0
);

CREATE TABLE instructor_availability (
  instructor_id INT NOT NULL REFERENCES instructors(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  slots TEXT[] NOT NULL,           -- hour starts the instructor is free, e.g. {06:00,07:00}
  PRIMARY KEY (instructor_id, day)
);

CREATE TABLE leave (
  id SERIAL PRIMARY KEY,
  instructor_id INT NOT NULL REFERENCES instructors(id),
  from_date DATE NOT NULL, to_date DATE NOT NULL, reason TEXT,
  CHECK (to_date >= from_date)
);

CREATE TABLE enrollments (
  id SERIAL PRIMARY KEY,
  learner_id INT NOT NULL REFERENCES learners(id),
  course_code TEXT NOT NULL REFERENCES courses(code),
  fee NUMERIC(10,2) NOT NULL,
  lessons_total INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  primary_instructor_id INT REFERENCES instructors(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE lessons (
  id SERIAL PRIMARY KEY,
  enrollment_id INT NOT NULL REFERENCES enrollments(id),
  learner_id INT NOT NULL REFERENCES learners(id),
  instructor_id INT NOT NULL REFERENCES instructors(id),
  vehicle_id INT REFERENCES vehicles(id),
  start_ts TIMESTAMPTZ NOT NULL, end_ts TIMESTAMPTZ NOT NULL,
  period TSTZRANGE GENERATED ALWAYS AS (tstzrange(start_ts, end_ts)) STORED,
  status TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled','in_progress','completed','cancelled','late_cancelled','no_show','needs_reschedule')),
  is_extra BOOLEAN NOT NULL DEFAULT FALSE,
  is_trial BOOLEAN NOT NULL DEFAULT FALSE,
  is_test_day BOOLEAN NOT NULL DEFAULT FALSE,
  pickup_address TEXT,
  actual_start TIMESTAMPTZ, actual_end TIMESTAMPTZ,
  distance_km NUMERIC(6,1), smoothness_score INT,
  summary TEXT, overall_rating NUMERIC(3,1), reminder_sent BOOLEAN NOT NULL DEFAULT FALSE,
  cancelled_at TIMESTAMPTZ,
  attendance TEXT CHECK (attendance IN ('present_uniform','present_no_uniform','absent')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_ts > start_ts),
  -- the headline guarantee: an instructor or a vehicle can never be in two live lessons at once
  CONSTRAINT no_instructor_overlap EXCLUDE USING gist (instructor_id WITH =, period WITH &&)
    WHERE (status IN ('scheduled','in_progress','completed','no_show')),
  CONSTRAINT no_vehicle_overlap EXCLUDE USING gist (vehicle_id WITH =, period WITH &&)
    WHERE (status IN ('scheduled','in_progress','completed','no_show') AND vehicle_id IS NOT NULL)
);
CREATE INDEX lessons_learner ON lessons(learner_id, start_ts);
CREATE INDEX lessons_start ON lessons(start_ts);

CREATE TABLE skills (code TEXT PRIMARY KEY, name TEXT NOT NULL, vehicle_type TEXT NOT NULL, sort INT NOT NULL,
  stage INT NOT NULL DEFAULT 1,            -- 1 pre-drive, 2 vehicle control, 3 on the road, 4 advanced
  question TEXT, tip TEXT, drill TEXT);
CREATE TABLE lesson_ratings (
  id SERIAL PRIMARY KEY,
  lesson_id INT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
  learner_id INT NOT NULL REFERENCES learners(id),
  skill_code TEXT NOT NULL REFERENCES skills(code),
  rating TEXT NOT NULL CHECK (rating IN ('good','needs_work','not_practised')),   -- derived from score
  score INT CHECK (score BETWEEN 1 AND 10),                                         -- instructor's 1-10 answer
  
  UNIQUE (lesson_id, skill_code)
);

CREATE TABLE licences (
  id SERIAL PRIMARY KEY,
  learner_id INT UNIQUE NOT NULL REFERENCES learners(id),
  stage TEXT NOT NULL DEFAULT 'docs_pending'
    CHECK (stage IN ('docs_pending','docs_collected','ll_applied','ll_issued','test_booked','passed','failed')),
  ll_number TEXT, ll_issued_on DATE,
  earliest_test_on DATE GENERATED ALWAYS AS (ll_issued_on + 30) STORED,
  ll_expires_on DATE GENERATED ALWAYS AS ((ll_issued_on + INTERVAL '6 months')::date) STORED,
  test_date DATE, test_attempts INT NOT NULL DEFAULT 0, test_vehicle_id INT REFERENCES vehicles(id),
  CHECK (test_date IS NULL OR ll_issued_on IS NULL OR test_date >= ll_issued_on + 30),
  CHECK (test_date IS NULL OR ll_issued_on IS NULL OR test_date <= (ll_issued_on + INTERVAL '6 months')::date)
);

CREATE TABLE invoices (
  id SERIAL PRIMARY KEY, number TEXT UNIQUE NOT NULL,
  learner_id INT NOT NULL REFERENCES learners(id), enrollment_id INT REFERENCES enrollments(id),
  lines JSONB NOT NULL,            -- [{desc, kind:'school'|'govt', amount, gst_rate}]
  school_total NUMERIC(10,2) NOT NULL, gst_total NUMERIC(10,2) NOT NULL, govt_total NUMERIC(10,2) NOT NULL,
  grand_total NUMERIC(10,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','part_paid','paid','void')),
  issued_on DATE NOT NULL DEFAULT CURRENT_DATE, due_on DATE, kind TEXT NOT NULL DEFAULT 'course'
);
CREATE TABLE payments (
  id SERIAL PRIMARY KEY, invoice_id INT NOT NULL REFERENCES invoices(id),
  amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL CHECK (mode IN ('cash','card','upi')), paid_at TIMESTAMPTZ NOT NULL DEFAULT now(), note TEXT
);

CREATE TABLE breakdowns (
  id SERIAL PRIMARY KEY, vehicle_id INT NOT NULL REFERENCES vehicles(id),
  reported_at TIMESTAMPTZ NOT NULL DEFAULT now(), description TEXT,
  resolved_at TIMESTAMPTZ, cost NUMERIC(10,2) NOT NULL DEFAULT 0
);
CREATE TABLE fines (
  id SERIAL PRIMARY KEY, vehicle_id INT NOT NULL REFERENCES vehicles(id),
  offence_at TIMESTAMPTZ NOT NULL, amount NUMERIC(10,2) NOT NULL, description TEXT,
  lesson_id INT REFERENCES lessons(id), instructor_id INT REFERENCES instructors(id), learner_id INT REFERENCES learners(id)
);
CREATE TABLE notifications (
  id SERIAL PRIMARY KEY, to_learner_id INT REFERENCES learners(id), to_role TEXT,
  channel TEXT NOT NULL DEFAULT 'sms', message TEXT NOT NULL, kind TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE audit_log (
  id SERIAL PRIMARY KEY, actor TEXT, action TEXT NOT NULL, entity TEXT, entity_id INT, detail JSONB,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- extra tables
CREATE TABLE vehicle_costs (
  id SERIAL PRIMARY KEY, vehicle_id INT NOT NULL REFERENCES vehicles(id),
  kind TEXT NOT NULL CHECK (kind IN ('fuel','service','repair','insurance','fine')),
  amount NUMERIC(10,2) NOT NULL, on_date DATE NOT NULL DEFAULT CURRENT_DATE, note TEXT
);
CREATE TABLE mock_tests (
  id SERIAL PRIMARY KEY, learner_id INT NOT NULL REFERENCES learners(id),
  score INT NOT NULL, total INT NOT NULL, taken_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE reviews (
  id SERIAL PRIMARY KEY, learner_id INT NOT NULL REFERENCES learners(id), stars INT NOT NULL CHECK (stars BETWEEN 1 AND 5), comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);




-- ---- fields required by the smart-scheduling blueprint ----
CREATE TABLE settings (key TEXT PRIMARY KEY, value JSONB NOT NULL);
ALTER TABLE learners ADD COLUMN lat NUMERIC(9,6), ADD COLUMN lng NUMERIC(9,6),
  ADD COLUMN availability JSONB NOT NULL DEFAULT '{"days":[1,2,3,4,5,6,0],"from":"06:00","to":"20:00"}'::jsonb,   -- when the learner SAYS they can attend (not a confirmation)
  ADD COLUMN whatsapp_consent BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE instructors ADD COLUMN qualifications TEXT[] NOT NULL DEFAULT '{car,scooter}',                          -- permitted vehicle categories
  ADD COLUMN phone TEXT, ADD COLUMN weekly_days INT[] NOT NULL DEFAULT '{1,2,3,4,5,6}';
ALTER TABLE vehicles ADD COLUMN transmission TEXT NOT NULL DEFAULT 'manual' CHECK (transmission IN ('manual','automatic')),
  ADD COLUMN lat NUMERIC(9,6), ADD COLUMN lng NUMERIC(9,6);
