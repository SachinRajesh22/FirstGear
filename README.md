# FirstGear Driving School

Smart scheduling and management platform for a driving school (Pune).

## This commit: scheduling core
- `server/src/schema.sql`: database schema. Instructor and vehicle double-booking is rejected by PostgreSQL exclusion constraints.
- `server/src/rules.ts`, `scheduler.ts`: lesson rules (6 AM to 8 PM, 45 / 30 min lessons, 3-hour late-cancel rule, 30-day / 6-month licence window), booking, rescheduling and reassignment.
- `server/src/modules/engine/`: smart scheduling engine (priority score, instructor continuity, vehicle rotation, travel feasibility, explained decisions).
- `client/src/pages/AutoSchedule.tsx`: Smart planner screen.

Stack: React + Vite + Tailwind, Node + Express + TypeScript, PostgreSQL.
