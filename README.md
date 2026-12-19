# FirstGear Driving School

Smart scheduling and management platform for a driving school (Pune).

## This commit: scheduling core
- `server/src/schema.sql`: database schema. Instructor and vehicle double-booking is rejected by PostgreSQL exclusion constraints.
- `server/src/rules.ts`, `scheduler.ts`: lesson rules (6 AM to 8 PM, 45 / 30 min lessons, 3-hour late-cancel rule, 30-day / 6-month licence window), booking, rescheduling and reassignment.
- `server/src/modules/engine/`: smart scheduling engine (priority score, instructor continuity, vehicle rotation, travel feasibility, explained decisions).
- `client/src/pages/AutoSchedule.tsx`: Smart planner screen.

Stack: React + Vite + Tailwind, Node + Express + TypeScript, PostgreSQL.

## Part 2: API server and WhatsApp slot recovery
- `server/src/index.ts`: Express API (auth, learners, lessons, billing, licences, fleet) and module loader.
- `server/src/seed.ts`: demo data (120 learners, 12 cars, 6 scooters, 10 instructors).
- `server/src/modules/comms/`: simulated WhatsApp confirmations, vacant-slot recovery, waitlist.
- `client/src/pages/Whatsapp.tsx`: WhatsApp and slot recovery screen.
- `server/src/progress.ts`: 1-5 progress rating used by the API.


## Part 3: Finance and Operations
- `server/src/modules/finance/`: cost model, break-even, 7-day demand forecast, demand-based fleet plan (low days are never cancelled on revenue alone).
- `server/src/modules/ops/`: admin settings, total vs available resources, partial rescheduling for traffic, breakdowns and absences, KPIs, conflict checks.
- `client/src/pages/Finance.tsx`, `Operations.tsx`: finance cockpit and operations control room.

