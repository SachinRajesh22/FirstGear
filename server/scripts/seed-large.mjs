// Large demo data set: 15 cars (+6 scooters), 20 instructors, 120 learners, calendars for all of them,
// some lesson history, payments, then a ~6 week schedule built by the Smart planner.
// Run with the API up:  node scripts/seed-large.mjs      (safe to re-run: it skips what already exists)
import pg from 'pg'; import jwt from 'jsonwebtoken'; import fs from 'node:fs';

const DB = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5433/firstgear';
const API = process.env.API ?? 'http://localhost:4000/api';
const PLAN_DAYS = Number(process.env.PLAN_DAYS ?? 45);
const db = new pg.Client(DB); await db.connect();
const secret = fs.readFileSync(new URL('../.jwt-secret', import.meta.url), 'utf8').trim();
const token = jwt.sign({ id: 1, role: 'admin', name: 'Seeder', learnerId: null, instructorId: null }, secret, { expiresIn: '3h' });
const q = async (t, p) => (await db.query(t, p)).rows;
const api = async (m, p, b) => { const r = await fetch(API + p, { method: m, headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: b ? JSON.stringify(b) : undefined }); const j = await r.json().catch(() => ({})); return [r.status, j]; };
let seed = 20261220; const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1)); const pick = (a) => a[Math.floor(rnd() * a.length)];
const pad = (n) => String(n).padStart(2, '0');
const istNow = new Date(Date.now() + 5.5 * 3600e3); const today = istNow.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dow = (s) => new Date(s + 'T00:00:00Z').getUTCDay();
const istTs = (day, minutes) => new Date(new Date(day + 'T00:00:00+05:30').getTime() + minutes * 60e3);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------------------------------------------------------------- fleet
const carModels = ['Tata Punch', 'Hyundai Aura', 'Maruti Baleno', 'Kia Sonet', 'Hyundai Venue'];
const haveCars = (await q("SELECT count(*)::int n FROM vehicles WHERE type='car'"))[0].n;
for (let i = haveCars + 1; i <= 15; i++) {
  const m = carModels[(i - haveCars - 1) % carModels.length];
  await q(`INSERT INTO vehicles(label,reg_no,type,transmission,insurance_expiry,puc_expiry,next_service_on,odometer_km,last_service_km,lat,lng) VALUES($1,$2,'car',$3,$4,$5,$6,$7,$8,18.5074,73.8077) ON CONFLICT (reg_no) DO NOTHING`,
    [`Car${i} (${m})`, `MH12DS${1100 + i}`, i % 3 === 0 ? 'automatic' : 'manual', addDays(today, 240 + i * 5), addDays(today, 90 + i * 7), addDays(today, 20 + i * 4), 4000 + i * 900, 3000 + i * 900]);
}
await q("UPDATE vehicles SET status='in_service' WHERE label LIKE 'Car11%' AND status='available'");
log('cars', (await q("SELECT count(*)::int n FROM vehicles WHERE type='car'"))[0].n, 'scooters', (await q("SELECT count(*)::int n FROM vehicles WHERE type='scooter'"))[0].n);

// ---------------------------------------------------------------- instructors
const newIns = [['Meera Nair', 'F', 'morning', '{car,scooter}'], ['Arjun Menon', 'M', 'morning', '{car}'], ['Kavya Suresh', 'F', 'evening', '{car}'], ['Rohit Varma', 'M', 'evening', '{car,scooter}'], ['Nisha Thomas', 'F', 'evening', '{car}'],
  ['Abdul Rahman', 'M', 'evening', '{car}'], ['Divya Krishnan', 'F', 'morning', '{car,scooter}'], ['George Varghese', 'M', 'evening', '{car,scooter}'], ['Sreelakshmi P', 'F', 'evening', '{car,scooter}'], ['Faisal Ahmed', 'M', 'morning', '{car}']];
for (const [i, [name, g, shift, qual]] of newIns.entries()) {
  if ((await q('SELECT 1 FROM instructors WHERE name=$1', [name])).length) continue;
  await q('INSERT INTO instructors(name,gender,shift,hourly_rate,qualifications,phone,weekly_days) VALUES($1,$2,$3,$4,$5,$6,$7)', [name, g, shift, 250 + (i % 4) * 25, qual, '98460' + String(20001 + i), i % 5 === 4 ? '{1,2,3,4,5}' : '{1,2,3,4,5,6}']);
}
const instrs = await q('SELECT id,name,gender,shift,qualifications,weekly_days FROM instructors WHERE active ORDER BY id');
log('instructors', instrs.length);

// instructor calendars: next 60 days, inside their shift, some days off and some partial days
let calRows = 0;
for (const I of instrs) {
  if ((await q('SELECT 1 FROM instructor_availability WHERE instructor_id=$1 AND day>=$2 LIMIT 1', [I.id, today])).length) continue;
  const [a, b] = I.shift === 'morning' ? [6, 13] : [13, 20]; const style = ri(0, 3);
  for (let n = 0; n < 60; n++) {
    const day = addDays(today, n); if (!I.weekly_days.includes(dow(day))) continue; if (rnd() < 0.08) continue;
    let hours = []; for (let h = a; h < b; h++) hours.push(h);
    if (style === 1 && rnd() < 0.5) hours = hours.slice(1);                       // starts an hour late
    if (style === 2 && rnd() < 0.5) hours = hours.slice(0, -1);                   // finishes an hour early
    if (style === 3 && rnd() < 0.35) hours = hours.filter(h => h !== a + 3);      // a break in the middle
    if (!hours.length) continue;
    await q('INSERT INTO instructor_availability(instructor_id,day,slots) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [I.id, day, hours.map(h => pad(h) + ':00')]); calRows++;
  }
}
log('instructor calendar days added', calRows);

// ---------------------------------------------------------------- learners (through the real walk-in endpoint)
const male = ['Aarav', 'Vihaan', 'Arnav', 'Rohan', 'Karthik', 'Siddharth', 'Nikhil', 'Rahul', 'Aditya', 'Varun', 'Mohammed', 'Joel', 'Ashwin', 'Tejas', 'Pranav', 'Kabir', 'Dev', 'Harsh', 'Manav', 'Yash', 'Sanjay', 'Imran', 'Jithin', 'Akhil'];
const female = ['Ananya', 'Diya', 'Isha', 'Kavya', 'Meghna', 'Nandini', 'Priyanka', 'Riya', 'Sneha', 'Tanvi', 'Aisha', 'Anjali', 'Neha', 'Pooja', 'Shruti', 'Swathi', 'Anagha', 'Devika', 'Fathima', 'Gayathri', 'Hema', 'Jiya', 'Lekha', 'Mitali'];
const last = ['Sharma', 'Patil', 'Nair', 'Menon', 'Iyer', 'Kulkarni', 'Deshmukh', 'Joshi', 'Pillai', 'Khan', 'Thomas', 'George', 'Reddy', 'Shetty', 'Kapoor', 'Mehta', 'Bhat', 'Rao', 'Gupta', 'Naik', 'Jadhav', 'More', 'Das', 'Varma'];
const areas = ['Kothrud', 'Baner', 'Aundh', 'Viman Nagar', 'Hadapsar', 'Wakad', 'Karve Nagar', 'Shivajinagar', 'Pimple Saurabh', 'Kharadi'];
const streets = ['Lane 3', 'Main Road', 'Park Street', 'Temple Road', 'Garden Lane', 'Station Road', 'Lake View Road', 'Market Road'];
const haveLearners = (await q('SELECT count(*)::int n FROM learners'))[0].n;
const TARGET = 120; const need = Math.max(0, TARGET - haveLearners);
if (need > 0) {
  const plan = []; for (let i = 0; i < need; i++) plan.push(i < 36 ? 'CL' : i < 80 ? 'CLL' : i < 105 ? 'TW' : 'RF');
  plan.sort(() => rnd() - 0.5);
  let done = 0, failed = 0; const used = new Set((await q('SELECT phone FROM learners')).map(r => r.phone)); const queue = plan.map((course, i) => ({ course, i }));
  const worker = async () => {
    while (queue.length) {
      const { course, i } = queue.shift(); const isF = rnd() < 0.5; const first = pick(isF ? female : male), lastN = pick(last); const name = `${first} ${lastN}`;
      let phone; do { phone = '98' + String(ri(10000000, 99999999)); } while (used.has(phone)); used.add(phone);
      const area = pick(areas); const dob = `${ri(1985, 2007)}-${pad(ri(1, 12))}-${pad(ri(1, 28))}`;
      const body = { name, phone, email: `${first}.${lastN}${i + 10}@example.com`.toLowerCase(), address: `${ri(1, 99)}, ${pick(streets)}, ${area}, Pune`, pickup_address: `${ri(1, 120)}, ${pick(streets)}, ${area}, Pune`, has_learner_licence: course === 'RF' || rnd() < 0.3,
        preferred_instructor_gender: isF && rnd() < 0.4 ? 'F' : null, dob, course_code: course, signature: name, ...(course === 'RF' ? { lessons: ri(5, 10) } : {}) };
      const [st, j] = await api('POST', '/learners/walk-in', body); if (st === 201 || st === 200) done++; else { failed++; log('walk-in failed', st, JSON.stringify(j).slice(0, 120)); }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]); log('learners enrolled via API:', done, 'failed:', failed);
}
const seeded = await q(`SELECT l.id, l.name, l.preferred_instructor_gender AS pg, e.id AS enr, e.course_code, c.vehicle_type, c.lesson_minutes, e.lessons_total, e.primary_instructor_id
  FROM learners l JOIN enrollments e ON e.learner_id=l.id JOIN courses c ON c.code=e.course_code WHERE l.phone ~ '^98[0-9]{8}$' AND l.email LIKE '%@example.com' ORDER BY l.id`);
log('seeded learners found', seeded.length);

// ---------------------------------------------------------------- one instructor per learner, balanced, matching shift / gender / vehicle
const load = new Map(instrs.map(i => [i.id, 0]));
for (const r of await q('SELECT primary_instructor_id p, count(*)::int n FROM enrollments WHERE primary_instructor_id IS NOT NULL GROUP BY 1')) load.set(r.p, (load.get(r.p) ?? 0) + r.n);
const winM = [[6, 10], [6, 13], [8, 13], [7, 12]], winE = [[13, 18], [14, 20], [13, 20], [15, 20]], winA = [[6, 20], [9, 18], [8, 20]];
const info = new Map();
for (const L of seeded) {
  const kind = rnd() < 0.5 ? 'M' : rnd() < 0.7 ? 'E' : 'A'; const w = kind === 'M' ? pick(winM) : kind === 'E' ? pick(winE) : pick(winA);
  info.set(L.id, { kind, w });
  if (L.primary_instructor_id) continue;
  const cands = instrs.filter(i => i.qualifications.includes(L.vehicle_type) && (!L.pg || i.gender === L.pg) && (kind === 'A' || (kind === 'M' ? i.shift === 'morning' : i.shift === 'evening')));
  cands.sort((x, y) => load.get(x.id) - load.get(y.id) || x.id - y.id); const c = cands[0]; if (!c) continue;
  await q('UPDATE enrollments SET primary_instructor_id=$2 WHERE id=$1', [L.enr, c.id]); load.set(c.id, load.get(c.id) + 1);
}
// the learner's usual hours must overlap their one instructor's shift, otherwise nothing can ever be booked
const shiftOf = new Map((await q('SELECT e.id, i.shift FROM enrollments e JOIN instructors i ON i.id=e.primary_instructor_id')).map(r => [r.id, r.shift]));
for (const L of seeded) { const sh = shiftOf.get(L.enr); if (sh) { const o = info.get(L.id); o.w = sh === 'morning' ? pick(winM) : pick(winE); } }
log('learners per instructor', JSON.stringify([...load.entries()].map(([id, n]) => `${id}:${n}`)));

// RESET=1 clears the seeded learners' future lessons and calendars so the schedule can be rebuilt from scratch
if (process.env.RESET === '1') {
  const ids = seeded.map(s => s.id);
  await q("UPDATE proposed_lessons SET lesson_id=NULL WHERE lesson_id IN (SELECT id FROM lessons WHERE learner_id = ANY($1) AND status='scheduled' AND start_ts > now())", [ids]);
  const del = await db.query("DELETE FROM lessons WHERE learner_id = ANY($1) AND status='scheduled' AND start_ts > now()", [ids]);
  await q('DELETE FROM learner_availability WHERE learner_id = ANY($1)', [ids]); log('reset: removed', del.rowCount, 'future lessons');
}
// ---------------------------------------------------------------- learner calendars (20 days each within the next 45)
const primOf = new Map((await q('SELECT id, primary_instructor_id p FROM enrollments')).map(e => [e.id, e.p]));
const insDays = new Map(); for (const r of await q('SELECT instructor_id, day::text d FROM instructor_availability WHERE day >= $1', [today])) { const s = insDays.get(r.instructor_id) ?? new Set(); s.add(r.d); insDays.set(r.instructor_id, s); }
const grid = (min) => { const o = []; for (let m = 360; m + min <= 1200; m += min) o.push(m); return o; };
let learnerCal = 0;
for (const L of seeded) {
  if ((await q('SELECT 1 FROM learner_availability WHERE learner_id=$1 AND day>=$2 LIMIT 1', [L.id, today])).length) continue;
  const { w } = info.get(L.id); const len = L.lesson_minutes; const all = grid(len).filter(s => s >= w[0] * 60 && s + len <= w[1] * 60);
  const days = []; for (let n = 1; n <= 45; n++) { const d = addDays(today, n); if (dow(d) !== 0) days.push(d); }
  const mine = insDays.get(primOf.get(L.enr)); const withIns = days.filter(d => mine?.has(d)).sort(() => rnd() - 0.5), others = days.filter(d => !mine?.has(d)).sort(() => rnd() - 0.5);
  const chosen = [...withIns.slice(0, 16), ...others.slice(0, 4)]; for (const d of withIns.slice(16)) if (chosen.length < 20) chosen.push(d); for (const d of others.slice(4)) if (chosen.length < 20) chosen.push(d);
  for (const d of chosen) {
    let slots = all; if (rnd() < 0.3 && all.length > 4) { const s = ri(0, all.length - 4); slots = all.slice(s, s + ri(3, all.length - s)); }
    await q('INSERT INTO learner_availability(learner_id,day,slots) VALUES($1,$2,$3) ON CONFLICT DO NOTHING', [L.id, d, slots.map(m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`)]); learnerCal++;
  }
}
log('learner calendar days added', learnerCal);

// ---------------------------------------------------------------- realistic admission dates, licences with upcoming RTO tests
for (const L of seeded) { const back = ri(3, 30); await q(`UPDATE learners SET created_at = now() - ($2 || ' days')::interval WHERE id=$1`, [L.id, back]); await q(`UPDATE enrollments SET created_at = now() - ($2 || ' days')::interval WHERE id=$1`, [L.enr, back]); await q(`UPDATE invoices SET issued_on = CURRENT_DATE - $2::int WHERE enrollment_id=$1`, [L.enr, back]); info.get(L.id).back = back; }
const fresh = new Set((await q('SELECT learner_id FROM licences WHERE ll_number IS NULL')).map(r => r.learner_id));
const cll = seeded.filter(l => l.course_code === 'CLL' && fresh.has(l.id)).sort(() => rnd() - 0.5);
for (const L of cll.slice(0, 10)) await q(`UPDATE licences SET stage='test_booked', ll_number=$2, ll_issued_on=$3, test_date=$4 WHERE learner_id=$1`, [L.id, 'MH12-' + ri(100000, 999999), addDays(today, -40), addDays(today, ri(22, 32))]);
for (const L of cll.slice(10, 30)) await q(`UPDATE licences SET stage='ll_issued', ll_number=$2, ll_issued_on=$3 WHERE learner_id=$1`, [L.id, 'MH12-' + ri(100000, 999999), addDays(today, -ri(3, 20))]);
log('licences updated');

// ---------------------------------------------------------------- history: completed lessons in the past weeks, with 1-10 skill scores
if ((await q("SELECT count(*)::int n FROM lessons l JOIN learners le ON le.id=l.learner_id WHERE l.status='completed' AND le.email LIKE '%@example.com'"))[0].n === 0) {
  const skills = { car: await q("SELECT code, stage FROM skills WHERE vehicle_type='car' ORDER BY sort"), scooter: await q("SELECT code, stage FROM skills WHERE vehicle_type='scooter' ORDER BY sort") };
  const vehs = { car: await q("SELECT id FROM vehicles WHERE type='car' AND status<>'retired' ORDER BY id"), scooter: await q("SELECT id FROM vehicles WHERE type='scooter' AND status<>'retired' ORDER BY id") };
  const enr = new Map((await q('SELECT id, primary_instructor_id FROM enrollments')).map(e => [e.id, e.primary_instructor_id]));
  let made = 0; await db.query('BEGIN');
  for (const L of seeded.filter(() => rnd() < 0.65)) {
    const { w, back } = info.get(L.id); const iid = enr.get(L.enr); if (!iid) continue; const len = L.lesson_minutes; const slots = grid(len).filter(s => s >= w[0] * 60 && s + len <= w[1] * 60); if (!slots.length) continue;
    const span = Math.max(2, back); const k = Math.min(ri(2, 8), span); const dayset = new Set(); while (dayset.size < k) dayset.add(ri(1, span)); const days = [...dayset].sort((a, b) => b - a);
    const talent = 0.7 + rnd() * 0.6;
    for (const [j, ago] of days.entries()) {
      const day = addDays(today, -ago); if (dow(day) === 0) continue; const start = istTs(day, pick(slots)); const end = new Date(start.getTime() + len * 60e3);
      const status = rnd() < 0.05 ? 'cancelled' : 'completed'; const prog = (j + 1) / L.lessons_total * 2.2; const sc = [];
      await db.query('SAVEPOINT h');
      try {
        const v = pick(vehs[L.vehicle_type]).id;
        const [ls] = (await db.query(`INSERT INTO lessons(enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts,status,actual_start,actual_end,attendance,distance_km,smoothness_score,pickup_address) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,(SELECT pickup_address FROM learners WHERE id=$2)) RETURNING id`,
          [L.enr, L.id, iid, v, start, end, status, status === 'completed' ? start : null, status === 'completed' ? end : null, status === 'completed' ? (rnd() < 0.9 ? 'present_uniform' : 'present_no_uniform') : null, status === 'completed' ? ri(40, 140) / 10 : null, status === 'completed' ? ri(58, 95) : null])).rows;
        await db.query('RELEASE SAVEPOINT h'); made++;
        if (status === 'completed') {
          const unlocked = Math.min(4, 1 + Math.floor(prog * 3)); const pool = skills[L.vehicle_type].filter(s => s.stage <= unlocked).slice(-6).sort(() => rnd() - 0.5).slice(0, 4);
          for (const s of pool) { const score = Math.max(1, Math.min(10, Math.round(3 + 5 * prog * talent + (rnd() - 0.5) * 2.4))); sc.push(score); await db.query('INSERT INTO lesson_ratings(lesson_id,learner_id,skill_code,rating,score) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [ls.id, L.id, s.code, score >= 7 ? 'good' : 'needs_work', score]); }
          const overall = Math.round(sc.reduce((a, b) => a + b, 0) / sc.length * 10) / 10;
          await db.query('UPDATE lessons SET overall_rating=$2, summary=$3 WHERE id=$1', [ls.id, overall, `Lesson rating ${overall}/10.`]);
        }
      } catch (e) { await db.query('ROLLBACK TO SAVEPOINT h'); if (!['23P01', 'FG001'].includes(e.code)) throw e; }
    }
  }
  await db.query('COMMIT'); log('history lessons created', made);
}

// ---------------------------------------------------------------- payments
if ((await q("SELECT count(*)::int n FROM payments p JOIN invoices i ON i.id=p.invoice_id JOIN learners l ON l.id=i.learner_id WHERE l.email LIKE '%@example.com'"))[0].n === 0) {
  const invs = await q("SELECT i.id, i.grand_total::float AS total, i.issued_on FROM invoices i JOIN learners l ON l.id=i.learner_id WHERE l.email LIKE '%@example.com'");
  let paid = 0;
  for (const iv of invs) {
    const r = rnd(); if (r > 0.85) continue; const full = r < 0.6; const amt = full ? iv.total : Math.round(iv.total * (0.3 + rnd() * 0.4));
    await q('INSERT INTO payments(invoice_id,amount,mode,paid_at) VALUES($1,$2,$3,$4)', [iv.id, amt, pick(['upi', 'upi', 'cash', 'card']), new Date(new Date(iv.issued_on).getTime() + ri(0, 4) * 864e5 + 5 * 3600e3)]);
    await q('UPDATE invoices SET status=$2 WHERE id=$1', [iv.id, full ? 'paid' : 'part_paid']); paid++;
  }
  log('payments recorded', paid);
}

// ---------------------------------------------------------------- the schedule: Smart planner over the next PLAN_DAYS days, in chunks
if (PLAN_DAYS > 0) {
  const t0 = Date.now(); let booked = 0, skipped = 0; const start = addDays(today, 1);
  for (let off = 0; off < PLAN_DAYS; off += 3) {
    const n = Math.min(3, PLAN_DAYS - off); const t1 = Date.now();
    const [st, r] = await api('POST', '/engine/plan-month', { from: addDays(start, off), days: n });
    if (st !== 200) { log('plan failed', st, JSON.stringify(r).slice(0, 200)); break; }
    booked += r.booked; skipped += (r.notBooked ?? []).length;
    log(`planned ${addDays(start, off)} +${n}d: ${r.booked} lessons booked in ${((Date.now() - t1) / 1000).toFixed(1)}s (total ${booked})`);
  }
  log(`schedule done: ${booked} lessons, ${skipped} not booked, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}
await db.query('ANALYZE');
await db.end(); log('finished');
