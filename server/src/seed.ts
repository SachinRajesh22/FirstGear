import fs from 'node:fs'; import bcrypt from 'bcryptjs'; import { pool } from './db.js';
import { AREAS, SCHOOL } from './geo.js'; import { modules } from './modules/index.js';
import { buildInvoiceLines, ymdIST, istDate, addDays, lessonMinutes, SHIFTS } from './rules.js';

let seedN = 42; const rnd = () => (seedN = (seedN * 1664525 + 1013904223) % 4294967296) / 4294967296;
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const ri = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));

await pool.query(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
const hash = bcrypt.hashSync('demo1234', 8);
const today = ymdIST(new Date());
const dow = new Date(today + 'T00:00:00Z').getUTCDay();             // 0 Sun
const monday = addDays(today, new Date(addDays(today, 1) + 'T12:00:00').getDay() === 0 ? 2 : 1);                                       // DEMO DAY = tomorrow (busy morning, one instructor sick)

const user = async (role: string, name: string, email: string, phone = '') =>
  (await pool.query('INSERT INTO users(role,name,email,phone,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING id', [role, name, email, phone, hash])).rows[0].id as number;
await user('owner', 'Anand Kulkarni (Owner)', 'owner@firstgear.in');
await user('staff', 'Pooja Deshmukh (Front desk)', 'staff@firstgear.in');

// Courses
for (const c of [
  ['TW', 'Two-Wheeler', 3500, 10, 30, 'scooter', false, false],
  ['CL', 'Car Learner', 7500, 20, 45, 'car', false, false],
  ['CLL', 'Car + Licence', 10500, 20, 45, 'car', true, false],
  ['RF', 'Refresher', 700, 1, 60, 'car', false, true]] as any[])
  await pool.query('INSERT INTO courses(code,name,price,lessons,lesson_minutes,vehicle_type,includes_licence_help,per_lesson,extra_lesson_price) VALUES($1,$2,$3,$4,$5,$6,$7,$8,450)', c);

// Instructors: 10, three women, 6 morning / 4 evening
const ALL_INSTRUCTORS: [string, 'F' | 'M', 'morning' | 'evening'][] = [['Ramesh Patil', 'M', 'morning'], ['Meera Joshi', 'F', 'morning'], ['Sanjay More', 'M', 'morning'], ['Kavita Pawar', 'F', 'morning'], ['Amit Shinde', 'M', 'morning'], ['Vikram Jadhav', 'M', 'morning'],
  ['Sunita Kale', 'F', 'evening'], ['Rahul Gaikwad', 'M', 'evening'], ['Nitin Bhosale', 'M', 'evening'], ['Dinesh Chavan', 'M', 'evening']];
const instNames = [0, 1, 2, 6, 7].map(i => ALL_INSTRUCTORS[i]);   // demo: 5 instructors (Ramesh, Meera, Sanjay, Sunita, Rahul)
const instIds: number[] = [];
for (let i = 0; i < instNames.length; i++) {
  const [n, g, s] = instNames[i];
  const uid = await user('instructor', n, `instructor${i + 1}@firstgear.in`);
  instIds.push((await pool.query('INSERT INTO instructors(user_id,name,gender,shift,hourly_rate) VALUES($1,$2,$3,$4,$5) RETURNING id', [uid, n, g, s, ri(220, 320)])).rows[0].id);
}
const sickId = instIds[0];
await pool.query('INSERT INTO leave(instructor_id,from_date,to_date,reason) VALUES($1,$2,$2,$3)', [instIds[2], monday, 'Called in sick']);

// Vehicles: 12 cars + 6 scooters
const carIds: number[] = [], scIds: number[] = [];
for (let i = 1; i <= 9; i++) {
  const car = i <= 6;
  const ins = addDays(today, i === 8 ? 6 : ri(40, 300)), svc = addDays(today, i === 4 ? 3 : ri(5, 80));
  const st = i === 5 ? 'in_service' : 'available';
  const id = (await pool.query(`INSERT INTO vehicles(label,reg_no,type,status,insurance_expiry,puc_expiry,next_service_on,odometer_km,service_every_km,last_service_km)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, [car ? `Car ${i}` : `Scooter ${i - 6}`, `MH12-${car ? 'CA' : 'SC'}-${1000 + i * 37}`, car ? 'car' : 'scooter', st, ins, addDays(today, ri(20, 200)), svc, ri(8000, 40000), car ? 5000 : 3000, 0])).rows[0].id;
  (car ? carIds : scIds).push(id);
}

// Skills
// code, name, vehicle, sort, stage, question, tip, drill
const SK: [string, string, string, number, number, string, string, string][] = [
  ['seat', 'Seat, mirrors and seatbelt', 'car', 1, 1, 'Sets seat, mirrors and seatbelt before moving?', 'Make the 3-step check a habit: seat, mirrors, belt, every single time.', 'Park, exit, re-enter and run the full cockpit check in 30 seconds. Repeat 5 times.'],
  ['indicator', 'Indicator use', 'car', 2, 1, 'Indicates early and cancels it after the turn?', 'Signal at least 3 seconds before turning. Check the stalk is back to centre after.', 'Drive a block with 6 turns, calling out "signal, mirror, turn" aloud each time.'],
  ['horn', 'Horn use', 'car', 3, 1, 'Uses the horn sensibly (blind corners, not in silent zones)?', 'Horn is a warning, not a scold. Short tap at blind bends and near cyclists.', 'Practise tapping the horn at 3 marked blind corners, then a no-horn zone drill.'],
  ['half_clutch', 'Half clutch (biting point)', 'car', 4, 2, 'Finds the half-clutch biting point and holds it smoothly?', 'Lift the clutch slowly until the engine note dips, then hold your foot still.', 'In an empty lot, creep forward on half clutch only (no accelerator) 10 times.'],
  ['gears', 'Gear shifting', 'car', 5, 2, 'Changes gears smoothly without looking down?', 'Clutch fully down, shift, release smoothly. Keep eyes on the road.', 'Shift 1-2-3-4 and back down on a straight road, 5 runs.'],
  ['steering', 'Steering control', 'car', 6, 2, 'Steers smoothly with correct hand position?', 'Hands at 9 and 3. Push-pull steering, do not cross arms.', 'Slow figure-of-eight around two cones.'],
  ['braking', 'Smooth braking', 'car', 7, 2, 'Brakes progressively and stops in the planned spot?', 'Squeeze the brake early and release slightly just before stopping to avoid a jerk.', 'Stop at 5 marked lines from 20 km/h with no jerk.'],
  ['junction', 'Junctions and signals', 'car', 8, 3, 'Handles junctions, signals and right of way correctly?', 'Observe, slow, give way, then go. Never rush a yellow light.', 'Do 8 junctions in a quiet area narrating who has right of way.'],
  ['lane', 'Lane discipline', 'car', 9, 3, 'Holds the lane and keeps safe following distance?', 'Look far ahead, not at the bonnet. Keep a 3-second gap.', 'A 10-minute straight-road drive holding the lane centre.'],
  ['speed', 'Speed and distance control', 'car', 10, 3, 'Matches speed to the road and keeps a safe gap?', 'Ease off early instead of braking late. Read traffic 3 cars ahead.', 'Follow a slow vehicle for 5 minutes keeping a steady gap.'],
  ['reverse', 'Reverse parking', 'car', 11, 4, 'Reverse-parks straight without touching the markers?', 'Use reference points: align the side mirror with the bay line, then turn the wheel fully.', 'Reverse into a marked bay 6 times, mirror-first.'],
  ['hill', 'Hill start', 'car', 12, 4, 'Does a hill start without rolling back?', 'Handbrake up, find the biting point, add a little throttle, then release the handbrake.', 'Practise 8 hill starts on a gentle slope with handbrake only.'],
  ['parallel', 'Parallel parking', 'car', 13, 4, 'Parallel-parks within 3 attempts?', 'Stop alongside the front car, reverse until at 45 degrees, straighten, then tuck in.', 'Park between two cones 5 times.'],
  ['traffic', 'Heavy traffic handling', 'car', 14, 4, 'Stays calm and in control in dense traffic?', 'Keep your gap and use the clutch smoothly. Stay patient.', 'A 15-minute peak-hour drive on a main road.'],
  ['helmet', 'Helmet and posture', 'scooter', 1, 1, 'Wears the helmet properly and sits with correct posture?', 'Strap tight. Elbows slightly bent, eyes level.', 'Mount, check posture, dismount, repeat 5 times.'],
  ['indicator_s', 'Indicator use', 'scooter', 2, 1, 'Indicates early and switches it off after the turn?', 'Signal early, cancel after. Check the dash light.', 'Ride a loop with 6 turns signalling every time.'],
  ['horn_s', 'Horn use', 'scooter', 3, 1, 'Uses the horn sensibly?', 'Short tap at blind spots. Avoid constant honking.', 'Practise at 3 blind corners.'],
  ['balance', 'Balance and start', 'scooter', 4, 2, 'Balances well at low speed and starts smoothly?', 'Look ahead, not down. Smooth throttle at start.', 'Slow ride in a straight line between two rows of cones.'],
  ['braking_s', 'Braking', 'scooter', 5, 2, 'Uses both brakes together and stops in a straight line?', 'Apply both brakes together, rear a little firmer on loose roads.', '10 stops from 20 km/h at a marked line.'],
  ['turns', 'Turns', 'scooter', 6, 3, 'Takes turns at a safe speed with correct lean?', 'Slow before the turn, lean gently, do not brake mid-turn.', 'Ride 10 left and right turns.'],
  ['uturn', 'U-turn', 'scooter', 7, 4, 'Completes a U-turn within the lane without a foot down?', 'Look through the turn and use a little rear brake with steady throttle.', 'Practise U-turns between two lines 8 times.'],
  ['traffic_s', 'Traffic sense', 'scooter', 8, 4, 'Reads traffic and keeps safe spacing?', 'Keep clear of the blind spots of trucks. Watch car doors.', 'A 15-minute ride on a busy road.']];
for (const s of SK) await pool.query('INSERT INTO skills(code,name,vehicle_type,sort,stage,question,tip,drill) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', s);

// Learners
const first = ['Aarav', 'Vivaan', 'Aditya', 'Ishaan', 'Rohan', 'Kabir', 'Arjun', 'Sai', 'Om', 'Yash', 'Priya', 'Ananya', 'Diya', 'Isha', 'Neha', 'Sneha', 'Riya', 'Kavya', 'Pooja', 'Tanvi', 'Siddharth', 'Rahul', 'Mihir', 'Pranav', 'Shruti', 'Aditi', 'Nikhil', 'Varun', 'Manasi', 'Gauri'];
const last = ['Kulkarni', 'Deshpande', 'Patil', 'Joshi', 'Sharma', 'Iyer', 'Kamble', 'Naik', 'Gupta', 'Mehta', 'Rane', 'Bhide', 'Apte', 'Phadke', 'Khan', 'Singh', 'Pawar', 'More', 'Shinde', 'Thakur'];
const areas = ['Kothrud', 'Baner', 'Aundh', 'Viman Nagar', 'Hadapsar', 'Wakad', 'Karve Nagar', 'Shivajinagar', 'Pimple Saurabh', 'Kharadi'];
const N = 24;
type L = { id: number; vt: 'car' | 'scooter'; code: string; enr: number; total: number; done: number; created: string; pref: string | null };
const learners: L[] = [];
for (let i = 0; i < N; i++) {
  const nm = `${pick(first)} ${pick(last)}`; const female = ['Priya', 'Ananya', 'Diya', 'Isha', 'Neha', 'Sneha', 'Riya', 'Kavya', 'Pooja', 'Tanvi', 'Shruti', 'Aditi', 'Manasi', 'Gauri'].includes(nm.split(' ')[0]);
  const r = rnd(); const code = r < 0.25 ? 'TW' : r < 0.58 ? 'CL' : r < 0.9 ? 'CLL' : 'RF';
  const vt = code === 'TW' ? 'scooter' : 'car'; const area = pick(areas);
  const phone = `98${String(ri(10000000, 99999999))}`;
  const hasLL = code !== 'RF' && rnd() < 0.5; const age = ri(18, 40);
  const pref = female && rnd() < 0.5 ? 'F' : null;
  const parent = age < 22 ? await user('parent', `Parent of ${nm}`, `parent${i + 1}@mail.in`) : null;
  const lu = i === 0 ? await user('learner', nm, 'learner@firstgear.in') : null;
  const lid = (await pool.query(`INSERT INTO learners(user_id,name,phone,email,dob,gender,address,pickup_address,has_learner_licence,preferred_instructor_gender,guardian_name,guardian_phone,parent_user_id,docs,signed_at,signature)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
    [lu, nm, phone, `${nm.split(' ')[0].toLowerCase()}${i}@mail.in`, `${2026 - age}-0${ri(1, 9)}-1${ri(0, 9)}`, female ? 'F' : 'M', `${ri(1, 99)}, ${area}, Pune`, `${ri(1, 99)} ${area}, Pune`, hasLL, pref,
      parent ? `Parent of ${nm.split(' ')[0]}` : null, parent ? `97${ri(10000000, 99999999)}` : null, parent, JSON.stringify({ id: true, address_proof: rnd() < 0.9, photo: true }), new Date(), nm])).rows[0].id;
  if (i === 1) { /* demo parent links to learner 2 */ }
  const course = (await pool.query('SELECT * FROM courses WHERE code=$1', [code])).rows[0];
  const total = code === 'RF' ? ri(1, 4) : course.lessons;
  const created = addDays(today, -ri(2, 26));
  const fee = code === 'RF' ? 700 * total : Number(course.price);
  const prim = pick(instIds);
  const enr = (await pool.query('INSERT INTO enrollments(learner_id,course_code,fee,lessons_total,primary_instructor_id,created_at) VALUES($1,$2,$3,$4,$5,$6) RETURNING id', [lid, code, fee, total, prim, istDate(created, '10:00')])).rows[0].id;
  // invoice and payments
  const inv = buildInvoiceLines(fee, !!course.includes_licence_help, course.name);
  const invId = (await pool.query(`INSERT INTO invoices(number,learner_id,enrollment_id,lines,school_total,gst_total,govt_total,grand_total,status,issued_on,due_on)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'issued',$9,$9::date + 30) RETURNING id`, [`INV-${2026}${String(i + 1).padStart(4, '0')}`, lid, enr, JSON.stringify(inv.lines), inv.school_total, inv.gst_total, inv.govt_total, inv.grand_total, created])).rows[0].id;
  const pr = rnd(); let paid = 0;
  const pay = async (amt: number, dayOff: number) => { amt = +amt.toFixed(2); paid += amt; await pool.query('INSERT INTO payments(invoice_id,amount,mode,paid_at) VALUES($1,$2,$3,$4)', [invId, amt, pick(['cash', 'upi', 'upi', 'card']), istDate(addDays(created, dayOff), '11:00')]); };
  if (pr < 0.45) await pay(inv.grand_total, 0); else if (pr < 0.85) await pay(Math.round(inv.grand_total / 2), 0);
  await pool.query('UPDATE invoices SET status=$2 WHERE id=$1', [invId, paid >= inv.grand_total ? 'paid' : paid > 0 ? 'part_paid' : 'issued']);
  const done = Math.min(total, Math.floor(rnd() * (total + 1)));
  learners.push({ id: lid, vt: vt as any, code, enr, total, done, created, pref });
  await pool.query('INSERT INTO leads(name,phone,source,vehicle_interest,has_learner_licence,status,learner_id,created_at,follow_up_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)', [nm, phone, pick(['call', 'walk-in', 'whatsapp', 'web']), vt, hasLL, 'converted', lid, istDate(addDays(created, -ri(1, 5)), '12:00'), null]);
}
// unconverted leads
for (let i = 0; i < 10; i++) await pool.query('INSERT INTO leads(name,phone,source,vehicle_interest,status,created_at,follow_up_on,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
  [`${pick(first)} ${pick(last)}`, `99${ri(10000000, 99999999)}`, pick(['call', 'walk-in', 'whatsapp', 'web']), pick(['car', 'scooter']), pick(['new', 'new', 'contacted', 'trial_booked', 'lost']), istDate(addDays(today, -ri(0, 40)), '15:00'), addDays(today, ri(-2, 5)), 'Asked about fees']);

// ---------- in-memory allocator for lessons ----------
const busyI = new Map<number, [number, number][]>(), busyV = new Map<number, [number, number][]>();
const free = (m: Map<number, [number, number][]>, id: number, s: number, e: number) => !(m.get(id) ?? []).some(([a, b]) => a < e && b > s);
const take = (m: Map<number, [number, number][]>, id: number, s: number, e: number) => { const a = m.get(id) ?? []; a.push([s, e]); m.set(id, a); };
const shiftOf = new Map(instIds.map((id, i) => [id, instNames[i][2]]));
const genderOf = new Map(instIds.map((id, i) => [id, instNames[i][1]]));
const lessonRows: any[] = [];
function place(L: L, ymd: string, startMin: number, status: string, instId?: number) {
  const mins = lessonMinutes(L.vt), hm = `${String(Math.floor(startMin / 60)).padStart(2, '0')}:${String(startMin % 60).padStart(2, '0')}`;
  const s = istDate(ymd, hm), e = new Date(s.getTime() + mins * 60e3);
  const pool_ = L.vt === 'car' ? carIds.filter(c => c !== carIds[4]) : scIds;
  const iList = (instId ? [instId] : instIds.slice().sort(() => rnd() - 0.5)).filter(i => !(ymd === monday && i === instIds[2]));
  for (const i of iList) {
    const [a, b] = SHIFTS[shiftOf.get(i)!]; if (startMin < a * 60 || startMin + mins > b * 60) continue;
    if (L.pref && genderOf.get(i) !== L.pref) continue;
    if (!free(busyI, i, +s, +e)) continue;
    for (const v of pool_.slice().sort(() => rnd() - 0.5)) if (free(busyV, v, +s, +e)) {
      take(busyI, i, +s, +e); take(busyV, v, +s, +e);
      lessonRows.push([L.enr, L.id, i, v, s, e, status]); return true;
    }
  }
  return false;
}
// past completed lessons
for (const L of learners) {
  const days: string[] = []; const span = Math.max(1, Math.round((new Date(today).getTime() - new Date(L.created).getTime()) / 864e5));
  for (let k = 0; k < L.done; k++) days.push(addDays(L.created, Math.min(span - 1, Math.floor(((k + 1) * span) / (L.done + 1)))));
  for (const d of days) { if (d >= today) continue; for (let t = 0; t < 40; t++) if (place(L, d, 6 * 60 + 15 * ri(0, 52), 'completed')) break; }
}
// Monday 7 AM rush: 15 scheduled lessons 6:00-8:30; plus other upcoming
const upcoming = learners.filter(l => l.code !== 'RF' && l.done < l.total);
let rush = 0; const used = new Set<number>();
for (const L of upcoming) { if (rush >= 6) break; if (used.has(L.id)) continue; if (place(L, monday, 6 * 60 + 15 * ri(0, 6), 'scheduled')) { rush++; used.add(L.id); } }
for (const d of [addDays(today, 1), addDays(monday, 1), addDays(monday, 2), addDays(monday, 3)])
  for (const L of upcoming.slice(0, 40)) if (rnd() < 0.35) for (let t = 0; t < 30; t++) if (place(L, d, 6 * 60 + 15 * ri(0, 52), 'scheduled')) break;

const lessonIds: number[] = [];
for (const r of lessonRows) lessonIds.push((await pool.query('INSERT INTO lessons(enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts,status,pickup_address) VALUES($1,$2,$3,$4,$5,$6,$7,(SELECT pickup_address FROM learners WHERE id=$2)) RETURNING id', r)).rows[0].id);
// ratings for completed lessons: 1-5 scores that improve with each lesson (stage by stage)
const byLearner2 = new Map<number, number[]>();
lessonRows.forEach((r, i) => { if (r[6] === 'completed') { const a = byLearner2.get(r[1]) ?? []; a.push(lessonIds[i]); byLearner2.set(r[1], a); } });
for (const L of learners) {
  const ls = byLearner2.get(L.id) ?? []; const skills = SK.filter(s => s[2] === L.vt); const talent = 0.7 + rnd() * 0.6;
  for (let k = 0; k < ls.length; k++) {
    const prog = (k + 1) / Math.max(1, L.total);
    const unlockedStage = Math.min(4, 1 + Math.floor(prog * 4.4));
    const todays = skills.filter(s => s[4] <= unlockedStage).slice(-5); const parts: string[] = []; const sc: number[] = [];
    for (const s of todays) {
      const hard = s[4] >= 4 ? 0.5 : s[4] === 3 ? 0.2 : 0;
      const base = 1.6 + 3.2 * prog * talent - hard + (rnd() - 0.5) * 1.1 + (s[4] < unlockedStage ? 0.5 : -0.3);
      const score = Math.max(1, Math.min(5, Math.round(base))); sc.push(score);
      await pool.query('INSERT INTO lesson_ratings(lesson_id,learner_id,skill_code,rating,score) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING', [ls[k], L.id, s[0], score >= 4 ? 'good' : 'needs_work', score]);
      parts.push(`${s[1]} ${score}/5`);
    }
    const overall = sc.length ? Math.round((sc.reduce((a, b) => a + b, 0) / sc.length) * 10) / 10 : null;
    await pool.query('UPDATE lessons SET actual_start=start_ts, actual_end=end_ts, smoothness_score=$2, distance_km=$3, summary=$4, overall_rating=$5 WHERE id=$1', [ls[k], ri(60, 95), ri(6, 18), 'Practised: ' + parts.join(', ') + '.', overall]);
  }
}// Licences
const Cars = learners.filter(l => l.vt === 'car' && l.code !== 'RF');
const profiles = [
  { stage: 'docs_pending', off: null }, { stage: 'll_issued', off: -12 }, { stage: 'll_issued', off: -38 }, { stage: 'll_issued', off: -170 }, { stage: 'll_issued', off: -195 },
  { stage: 'test_booked', off: -50 }, { stage: 'passed', off: -90 }, { stage: 'failed', off: -80 }, { stage: 'll_applied', off: null }, { stage: 'docs_collected', off: null }];
for (let i = 0; i < Cars.length; i++) {
  const p = profiles[i % profiles.length]; const L = Cars[i];
  const issued = p.off === null ? null : addDays(today, p.off);
  let testDate: string | null = null;
  if (p.stage === 'test_booked') testDate = addDays(issued!, 60);
  if (p.stage === 'passed' || p.stage === 'failed') testDate = addDays(issued!, 35);
  await pool.query('INSERT INTO licences(learner_id,stage,ll_number,ll_issued_on,test_date,test_attempts) VALUES($1,$2,$3,$4,$5,$6)',
    [L.id, p.stage, issued ? `MH12/${ri(100000, 999999)}/2026` : null, issued, testDate, p.stage === 'passed' ? (i % 3 === 0 ? 2 : 1) : p.stage === 'failed' ? 1 : 0]);
}
// Costs, breakdowns, fines
const allV = [...carIds, ...scIds];
for (const v of allV) for (let k = 0; k < 3; k++) await pool.query("INSERT INTO vehicle_costs(vehicle_id,kind,amount,on_date) VALUES($1,'fuel',$2,$3)", [v, ri(900, 2200), addDays(today, -ri(0, 45))]);
for (const v of allV) if (rnd() < 0.6) await pool.query("INSERT INTO vehicle_costs(vehicle_id,kind,amount,on_date,note) VALUES($1,'service',$2,$3,'Routine service')", [v, ri(1800, 5500), addDays(today, -ri(5, 50))]);
for (let k = 0; k < 3; k++) { await pool.query("INSERT INTO breakdowns(vehicle_id,reported_at,description,resolved_at,cost) VALUES($1,$2,'Starter motor failure',$3,$4)", [carIds[2], istDate(addDays(today, -ri(3, 25)), '06:30'), istDate(addDays(today, -ri(1, 2)), '16:00'), ri(1200, 4200)]); }
await pool.query("INSERT INTO breakdowns(vehicle_id,reported_at,description,resolved_at,cost) VALUES($1,$2,'Battery dead',$3,1800)", [carIds[1], istDate(addDays(today, -20), '06:15'), istDate(addDays(today, -19), '12:00')]);
const done1 = lessonRows.map((r, i) => ({ r, id: lessonIds[i] })).find(x => x.r[6] === 'completed');
if (done1) await pool.query("INSERT INTO fines(vehicle_id,offence_at,amount,description,lesson_id,instructor_id,learner_id) VALUES($1,$2,1000,'Red light violation',$3,$4,$5)", [done1.r[3], new Date(+done1.r[4] + 600e3), done1.id, done1.r[2], done1.r[1]]);
for (const L of learners.slice(0, 14)) await pool.query('INSERT INTO mock_tests(learner_id,score,total) VALUES($1,$2,20)', [L.id, ri(9, 20)]);
for (const L of learners.slice(0, 8)) await pool.query('INSERT INTO reviews(learner_id,stars,comment) VALUES($1,$2,$3)', [L.id, ri(3, 5), pick(['Patient instructor', 'Great pick-up service', 'Helped me get over my fear', 'Good course'])]);
// ---- blueprint fields: coordinates, transmission, qualifications, availability ----
await pool.query(`UPDATE learners SET lat=NULL`);
for (const L of (await pool.query('SELECT id, pickup_address FROM learners')).rows) { const nm = Object.keys(AREAS).find(a => (L.pickup_address ?? '').includes(a)) ?? 'Kothrud'; const c = AREAS[nm]; await pool.query('UPDATE learners SET lat=$2, lng=$3 WHERE id=$1', [L.id, c.lat + (rnd() - 0.5) * 0.012, c.lng + (rnd() - 0.5) * 0.012]); }
await pool.query('UPDATE vehicles SET lat=$1, lng=$2', [SCHOOL.lat, SCHOOL.lng]);
await pool.query(`UPDATE vehicles SET transmission='automatic' WHERE label IN ('Car 3','Car 6')`);
await pool.query(`UPDATE learners SET availability = jsonb_build_object('days', '[1,2,3,4,5,6,0]'::jsonb, 'from', (ARRAY['06:00','06:00','07:00','16:00'])[1 + (id % 4)], 'to', (ARRAY['20:00','12:00','20:00','20:00'])[1 + (id % 4)])`);

// ---- demo cast: clear story for each login ----
await (await import('./demo-cast.js')).default(pool, monday);

// ---- feature modules: schema then seed ----
for (const m of modules) {
  await pool.query(fs.readFileSync(new URL(`./modules/${m}/schema.sql`, import.meta.url), 'utf8'));
  await (await import(`./modules/${m}/seed.js`)).default(pool);
}
const { rows: [cnt] } = await pool.query("SELECT (SELECT count(*) FROM learners) l,(SELECT count(*) FROM lessons) ls,(SELECT count(*) FROM lessons WHERE status='scheduled') sched");
console.log('seeded', cnt, 'monday rush booked:', rush, 'monday =', monday, 'sick instructor today id', sickId);
await pool.end();







