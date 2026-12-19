# FirstGear Driving School Management System

One platform from first enquiry to licence in hand: CRM, enrollment with e-sign, constraint-safe scheduling, instructor app, progress tracking,
licence/RTO tracker, fleet, GST billing and an owner dashboard.

Stack: React + Vite + Tailwind (PWA-friendly) · Node + Express + TypeScript · PostgreSQL · JWT + bcrypt · Zod · Server-Sent Events.

## Run (Windows, no Docker needed)
Three terminals, from `D:\firstgear` (or double-click `start-all.cmd`):
1. `cd server; npm run db`      (embedded PostgreSQL on :5433, data in `pgdata/`)
2. `cd server; npm start`       (API on :4000; builds an empty schema on first start, no sample data)
3. `cd client; npm run dev`     (http://localhost:5173)

## First use
The system starts empty. Open the site, go to **Sign in**, and the first screen asks you to create the owner account (school name, your name, email, password).
Then, in the app:
1. **Team**: add instructors (they get their own login) and front-desk staff.
2. **Fleet**: add your cars and scooters.
3. **Operations > Settings**: set hours, rates, school location and monthly fixed costs.
4. **Enquiries**: callback requests from the public page land here. Enrol a learner, then book lessons from **Schedule** or the **Smart planner**.
5. **Learners > a learner**: create a learner or parent portal login.

Other commands (in `server`): `npm run setup` (create schema if missing, never deletes), `npm run reset -- --yes` (wipe everything and start empty), `npm run seed:demo` (REPLACES the database with sample data, for demos and the test suite only).
Set `JWT_SECRET` in the environment for production; otherwise a random key is generated once in `server/.jwt-secret`.

## Hard rules and where they live
| Rule | Enforced by |
|---|---|
| Instructor or car never in two lessons at once | PostgreSQL `EXCLUDE USING gist` on `tstzrange` (schema.sql) + global advisory lock + retry. `npm test` runs 30 concurrent bookings: exactly 1 wins |
| Lessons 6 AM to 8 PM, 45 min car / 30 min scooter, instructor shifts | rules.ts, scheduler.ts |
| Cancel < 3 h before still counts | `isLateCancel` (unit tested at 2h59 / 3h01) |
| 20-lesson counter | derived from lesson rows (`lessonBalance`), never a stored number |
| Extra lessons charged Rs 450 | auto invoice when balance is 0 |
| Test date >= 30 days after LL, before 6-month expiry | rules.ts + DB CHECK on `licences` + generated columns |
| Cannot book test with balance due | /api/licences PATCH |
| GST invoice with govt fees apart | invoice lines `kind: school | govt`; price treated as GST-inclusive (assumption) |
| Breakdown / sick instructor | `reassign()` moves lessons to free car/instructor, flags the rest `needs_reschedule`, notifies learners |
| Fines traced to driver | /api/fines finds the lesson using that car at that instant |

## Tests
`cd server; npm test` (rules) and `node node_modules/tsx/dist/cli.mjs src/tests/concurrency.test.ts` (API must be running).

## Assumptions (not in the brief)
GST 18% on school fees, price inclusive; govt fees Rs 200 + 300 + 200 on Car + Licence; instructor shifts morning 6-13, evening 13-20; instructor hourly rates seeded 220-320.
