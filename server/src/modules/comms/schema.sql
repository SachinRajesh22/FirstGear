-- comms module schema (re-runnable). WhatsApp is simulated; the provider is swappable (see provider.ts).
DROP TABLE IF EXISTS availability_responses, slot_offers, vacant_slots, waitlist, availability_requests, message_logs CASCADE;

-- one row per WhatsApp message (in or out). status 'skipped' = no consent, nothing was sent.
CREATE TABLE message_logs (
  id SERIAL PRIMARY KEY,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  learner_id INT REFERENCES learners(id),
  phone TEXT, body TEXT NOT NULL, template TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sent','delivered','read','failed','skipped')),
  request_id INT, offer_id INT,                 -- related availability request / slot offer
  provider TEXT NOT NULL DEFAULT 'simulator', provider_msg_id TEXT, error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), read_at TIMESTAMPTZ
);
CREATE INDEX message_logs_learner ON message_logs(learner_id, created_at);

-- A proposal of ONE concrete lesson to ONE learner. Availability != confirmation != booking: only lesson_id means booked.
CREATE TABLE availability_requests (
  id SERIAL PRIMARY KEY,
  learner_id INT NOT NULL REFERENCES learners(id),
  enrollment_id INT REFERENCES enrollments(id),
  instructor_id INT REFERENCES instructors(id), vehicle_id INT REFERENCES vehicles(id),
  start_ts TIMESTAMPTZ NOT NULL, end_ts TIMESTAMPTZ NOT NULL, pickup TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','declined','alternative','expired','booked','failed','cancelled')),
  deadline TIMESTAMPTZ NOT NULL, reminder_sent BOOLEAN NOT NULL DEFAULT FALSE,
  lesson_id INT REFERENCES lessons(id),
  alternatives JSONB NOT NULL DEFAULT '[]'::jsonb,   -- options offered after a "different time" / failed validation
  note TEXT, created_by TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), responded_at TIMESTAMPTZ
);
CREATE INDEX availability_requests_learner ON availability_requests(learner_id, status);

CREATE TABLE availability_responses (
  id SERIAL PRIMARY KEY,
  request_id INT REFERENCES availability_requests(id) ON DELETE CASCADE, offer_id INT,
  learner_id INT REFERENCES learners(id),
  raw_text TEXT NOT NULL,
  intent TEXT NOT NULL CHECK (intent IN ('YES','NO','DIFFERENT_TIME','DIFFERENT_DATE','UNKNOWN')),
  alt_time TEXT, alt_date DATE, response_seconds INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- a freed instructor + vehicle window
CREATE TABLE vacant_slots (
  id SERIAL PRIMARY KEY,
  source_lesson_id INT REFERENCES lessons(id),
  source TEXT NOT NULL DEFAULT 'cancellation',  -- cancellation | request_expired | manual
  instructor_id INT NOT NULL REFERENCES instructors(id), vehicle_id INT NOT NULL REFERENCES vehicles(id),
  start_ts TIMESTAMPTZ NOT NULL, end_ts TIMESTAMPTZ NOT NULL,           -- the freed lesson time
  window_start TIMESTAMPTZ NOT NULL, window_end TIMESTAMPTZ NOT NULL,   -- free gap incl. neighbours' limits
  usable_minutes INT NOT NULL, lesson_minutes INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','offered','filled','expired','closed')),
  filled_lesson_id INT REFERENCES lessons(id),
  detected_at TIMESTAMPTZ NOT NULL DEFAULT now(), closed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX vacant_slots_source ON vacant_slots(source_lesson_id) WHERE source_lesson_id IS NOT NULL;

-- sequential offers: one row per learner the slot was offered to
CREATE TABLE slot_offers (
  id SERIAL PRIMARY KEY,
  vacant_slot_id INT NOT NULL REFERENCES vacant_slots(id) ON DELETE CASCADE,
  instructor_id INT NOT NULL REFERENCES instructors(id), vehicle_id INT NOT NULL REFERENCES vehicles(id),
  start_ts TIMESTAMPTZ NOT NULL, end_ts TIMESTAMPTZ NOT NULL, usable_minutes INT NOT NULL,
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('open','held','accepted','declined','expired','filled')),
  offered_to INT NOT NULL REFERENCES learners(id), enrollment_id INT REFERENCES enrollments(id),
  expires_at TIMESTAMPTZ NOT NULL, rank INT NOT NULL DEFAULT 1, sequence INT NOT NULL DEFAULT 1,
  score NUMERIC(6,3), reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  lesson_id INT REFERENCES lessons(id), response_text TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(), responded_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- never two live offers for the same slot (sequential offering is enforced by the DB, not just app code)
CREATE UNIQUE INDEX slot_offers_one_held ON slot_offers(vacant_slot_id) WHERE status = 'held';

CREATE TABLE waitlist (
  id SERIAL PRIMARY KEY,
  learner_id INT NOT NULL REFERENCES learners(id),
  wants TEXT NOT NULL DEFAULT 'additional' CHECK (wants IN ('earlier','additional')),
  earliest_on DATE, latest_on DATE, note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','fulfilled','removed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX waitlist_active ON waitlist(learner_id, wants) WHERE status = 'active';
