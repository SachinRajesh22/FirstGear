-- finance module schema (applied after the base schema; re-runnable)
DROP TABLE IF EXISTS fleet_plans, demand_forecasts, productive_tasks, maintenance_records, operating_costs CASCADE;

CREATE TABLE operating_costs (
  id SERIAL PRIMARY KEY,
  category TEXT NOT NULL CHECK (category IN ('fixed','variable','mixed')),
  name TEXT NOT NULL,                       -- salaries, rent, insurance, vehicle_emi, fuel_car, wear_car, utilities, instructor_pay ...
  amount NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  period TEXT NOT NULL CHECK (period IN ('monthly','per_lesson','one_off')),
  vehicle_id INT REFERENCES vehicles(id) ON DELETE SET NULL,
  instructor_id INT REFERENCES instructors(id) ON DELETE SET NULL,
  incurred_on DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT
);
CREATE INDEX operating_costs_on ON operating_costs(incurred_on);

CREATE TABLE maintenance_records (
  id SERIAL PRIMARY KEY,
  vehicle_id INT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('service','repair','inspection','cleaning')),
  scheduled_on DATE, done_on DATE,
  cost NUMERIC(10,2) NOT NULL DEFAULT 0,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','done'))
);

CREATE TABLE productive_tasks (
  id SERIAL PRIMARY KEY,
  date DATE NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('service','inspection','cleaning','training','admin')),
  vehicle_id INT REFERENCES vehicles(id) ON DELETE CASCADE,
  instructor_id INT REFERENCES instructors(id) ON DELETE CASCADE,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','dropped')),
  maintenance_id INT REFERENCES maintenance_records(id) ON DELETE SET NULL
);

CREATE TABLE demand_forecasts (
  id SERIAL PRIMARY KEY,
  for_date DATE NOT NULL, expected_lessons NUMERIC(8,2) NOT NULL, expected_revenue NUMERIC(12,2) NOT NULL,
  confidence NUMERIC(4,2) NOT NULL, method TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE fleet_plans (
  id SERIAL PRIMARY KEY,
  for_date DATE NOT NULL, vehicles_active INT NOT NULL, instructors_active INT NOT NULL,
  reason TEXT, expected_margin NUMERIC(12,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','applied','superseded')),
  demand_level TEXT, detail JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX fleet_plans_date ON fleet_plans(for_date);
