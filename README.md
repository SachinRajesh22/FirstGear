# FirstGear Driving School Management System

One platform from first enquiry to licence in hand. It handles enquiries, enrolment with e-signature, availability calendars for learners and instructors, a Smart planner that builds conflict-free schedules, an instructor app, learner portal, progress tracking, licence and RTO tracking, fleet and breakdowns, GST billing, messaging and a finance cockpit.

Stack: React + Vite + Tailwind, Node + Express + TypeScript, PostgreSQL (embedded, no Docker needed), JWT + bcrypt, Zod, Server-Sent Events.

## Run (Windows)
Three terminals from the repo root (or double-click `start-all.cmd`):
1. `cd server` then `npm run db` (embedded PostgreSQL on port 5433, data in `pgdata/`)
2. `cd server` then `npm start` (API on port 4000; creates the schema and applies upgrades on start)
3. `cd client` then `npm run dev` (the app, normally http://localhost:5173, or the port Vite prints)

Set `JWT_SECRET` in production. Otherwise a random key is created once in `server/.jwt-secret` (git-ignored).

## First use
The system starts empty. Open the site, choose Sign in, and create the admin account. Then:
1. **Team**: add instructors (each gets a login) and staff.
2. **Fleet**: add cars and scooters.
3. **Operations > Settings**: hours, rates, school location, monthly fixed costs.
4. **Enquiries**: callback requests from the landing page arrive here. Enrol the learner.
5. Learners and instructors fill their availability calendars. Staff run the **Smart planner**.

## Roles
| Role | Can do |
|---|---|
| Admin | Everything, including team, courses, settings, finance and deleting or editing learners |
| Staff | Enquiries, enrolment, walk-ins, scheduling, planner, billing, fleet, messages |
| Instructor | Own day, start and complete lessons, attendance, scores, own free days, messages |
| Learner (or parent) | Own portal: upcoming and past lessons, cancel, free days, progress, invoices, messages |

There is no public sign-up. Learners sign in with credentials issued by the school, and must change the password at first login. Signing out cancels the token on the server and signs out every open tab.

## Features

### Enquiry to enrolment
- Public landing page with an animated hero and an enquiry form ("Reach out to us").
- Enquiries list for staff, with follow-up status, enrol and delete.
- Enrol form fills from the enquiry; one submit creates the learner, enrolment, GST invoice, licence tracker and a portal login, with an e-signature.
- Walk-in enrolment for learners who arrive in person.
- Course cards: Two-wheeler, Car, Car with Learner Licence, Refresher (per-lesson), editable by admin.
- Learner profile edit and delete; preferred instructor gender; option to record that a learner agrees to an instructor of the other gender.

### Availability calendars
- **Learner calendar**: the learner picks days and the time slots (one lesson long) on each day. A picked day overrides the profile's usual weekdays and time window. "Apply to all" fills a date range by weekday and time grid.
- **Instructor calendar**: instructors mark the days and hours they can work, limited to their shift. Days not marked count as days off once any day is set. Instructors without a calendar follow their shift. Saving reports lessons that fall outside the new hours but does not move them.
- Saving a calendar never books lessons. Only the planner books.

### Smart planner and scheduling
- Three steps: choose a day, review the proposal, approve and book. Plain-language reasons explain each placement and each learner who could not be fitted.
- **Plan a month**: books many days at once and returns the list of learners not booked with reasons. Learners who need to agree to a different instructor gender are held until agreed.
- Priority ranking of learners (test date, lessons left, waiting time, gaps, course type, RTO rules).
- **One instructor per learner for the whole course**: enforced by the planner and by a database trigger. Staff can change the course instructor on the learner profile.
- Travel time and pickup buffer between lessons; pickup address routing; vehicle load balancing so cars wear evenly.
- Learners cannot book directly. Staff and the planner build the plan. Learners see upcoming lessons and can cancel.
- Schedule board with daily and weekly views, manual booking, reschedule and cancel (staff cancels waive the late penalty).

### Lesson day (instructor app)
- Today and Tomorrow views with pickup details, start, complete and notes.
- Attendance: present in uniform, present without uniform, absent (absent sets no-show and notifies the learner).
- Skill scoring (1 to 10), smoothness score, voice notes, learner ratings.
- A lesson can only be started, completed or marked on its own date.

### Learner portal
- Overview with next lessons, upcoming list with Cancel, past lessons, progress by skill, readiness for the licence test, invoices, messages, and the free-days calendar.
- Lessons flagged for rescheduling show "school is rescheduling".

### Fleet and breakdowns
- Cars and scooters with insurance, PUC and service dates, running cost and breakdown counts.
- Report breakdown: upcoming lessons move to other free cars; lessons that cannot move are flagged. Resolve restores flagged lessons.
- Sick or on-leave instructors: lessons are reassigned or flagged and learners are notified.

### Licence and RTO tracker
- Stages from learner licence to test booked; test date at least 30 days after learner licence and before the 6-month expiry; test booking blocked when a balance is due; mock tests; test-ready gating.

### Billing and finance
- GST invoices with government fees listed separately; payments by cash, card or UPI; extra lessons billed automatically when the course balance is zero.
- Finance cockpit: revenue, contribution, net profit, cost per lesson, vehicle and instructor utilisation, break-even and a 7-day demand forecast.
- Admin overview and operations pages for settings, audit and fines (traced to the driver by time and car).

### Messaging and notifications
- In-app messages between staff, instructors and learners, notifications and live updates over Server-Sent Events.
- Command palette for quick search and actions, dark mode.

## Hard rules and where they live
| Rule | Enforced by |
|---|---|
| Instructor, car or learner never in two lessons at once | PostgreSQL exclusion constraints on time ranges (`no_instructor_overlap`, `no_vehicle_overlap`, `no_learner_overlap`) plus a global advisory lock. `npm test` runs concurrent bookings: exactly one wins |
| One instructor per enrolment | trigger `fg_one_instructor_t` on lessons plus planner filter |
| Lessons 6 AM to 8 PM, 45 min car, 30 min scooter, shifts morning 6 to 13 and evening 13 to 20 | rules.ts, scheduler.ts |
| Cancel under 3 hours counts as late | `isLateCancel` |
| Lesson counter | derived from lesson rows, never a stored number |
| Test date 30 days after learner licence, before expiry | rules.ts and DB CHECK constraints |
| Role access | `auth(...roles)` middleware on every route, and ownership guards for learner data |

## Demo data (large dataset)
`server/scripts/seed-large.mjs` builds a demo school through the real API and database: 15 cars, 6 scooters, 20+ instructors with 60-day calendars, 120 learners with calendars, backdated admissions, licence stages, about 300 completed lessons with scores, payments, and a roughly 45-day schedule built by the planner.

```
cd server
node scripts/seed-large.mjs            # add what is missing
RESET=1 node scripts/seed-large.mjs    # clear seeded learners' future lessons and re-plan
```
The API must be running on port 4000. `PLAN_DAYS` sets how many days to plan (default 45). Other commands in `server`: `npm run setup` (create or upgrade schema, never deletes), `npm run reset -- --yes` (wipe everything), `npm run seed:demo` (replaces the database with the small sample set, for demos and tests only).

## Performance
Indexes cover instructor, vehicle and learner time lookups, enrolment and status filters, invoices, payments, ratings, and both availability tables. The month planner books about 1,400 lessons for 120 learners in under 30 seconds.

## Tests
`cd server` then `npm test` (rules), and `node node_modules/tsx/dist/cli.mjs src/tests/concurrency.test.ts` with the API running.

## Assumptions
GST 18%, price inclusive; government fees Rs 200 + 300 + 200 on Car + Licence; instructor hourly rates 220 to 320; test-ready threshold 90% of skills (the brief says 100%, to be confirmed).

## Repository layout
- `client/src`: pages (Landing, Portal, InstructorApp, Schedule, AutoSchedule, Calendar, Learners, LearnerDetail, Enquiries, Fleet, Finance, Team, Courses, Messages), shell, auth
- `server/src`: index.ts (routes), scheduler.ts, calendar.ts, chat.ts, rules.ts, authz.ts, schema.sql, setup.ts, `modules/engine` (planner), `modules/finance`, `modules/ops`, `modules/comms`
- `server/scripts`: demo seed
