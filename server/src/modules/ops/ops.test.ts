// Run: $env:DATABASE_URL='postgres://postgres:postgres@localhost:5433/fg_ops'; node node_modules/tsx/dist/cli.mjs src/modules/ops/ops.test.ts
// Needs a seeded database (base seed + ops schema). It creates its own fixture lessons ~40 days ahead and removes them afterwards.
import assert from 'node:assert/strict';
import { pool, q } from '../../db.js';
import { addDays, istDate, ymdIST } from '../../rules.js';
import { handleDisruption } from './engine.js';
import { validateSetting } from './config.js';
import { resources, setVehicleStatus } from './resources.js';
import { conflicts } from './feed.js';
import { kpis } from './kpi.js';

if (!process.env.DATABASE_URL || /\/firstgear$/.test(process.env.DATABASE_URL)) throw new Error('Refusing to run: set DATABASE_URL to a scratch database such as fg_ops');
let passed = 0; const ok = (name: string) => { passed++; console.log('  ok -', name); };
const day = addDays(ymdIST(new Date()), 40), at = (hm: string) => istDate(day, hm);

const fixtureIds: number[] = []; const savedCoords: any[] = []; const savedVeh: any[] = [];
async function main() {
  await q('DELETE FROM change_log WHERE lesson_id IN (SELECT id FROM lessons WHERE start_ts >= $1 AND start_ts < $2)', [at('00:00'), istDate(addDays(day, 2))]); await q('DELETE FROM lessons WHERE start_ts >= $1 AND start_ts < $2', [at('00:00'), istDate(addDays(day, 2))]);   // leftovers of a crashed run
  // ---- fixture: car X has L0 (Baner) 09:00 and L1 (Hadapsar) 11:30; car Y has an unrelated lesson; a lesson on another day is also untouched
  const cars = await q(`SELECT id,label FROM vehicles WHERE type='car' AND status='available' AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.vehicle_id=vehicles.id AND l.start_ts::date BETWEEN $1::date-1 AND $1::date+1) ORDER BY id LIMIT 3`, [day]);
  assert.ok(cars.length === 3, 'need 3 idle cars');
  const [X, Y] = cars; const [vx] = await q('SELECT id,lat,lng FROM vehicles WHERE id=$1', [X.id]); savedVeh.push(vx); await q('UPDATE vehicles SET lat=18.5074, lng=73.8077 WHERE id=$1', [X.id]);
  const instr = await q(`SELECT id FROM instructors WHERE active AND shift='morning' ORDER BY id LIMIT 3`);
  const enr = await q(`SELECT e.id, e.learner_id FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE c.vehicle_type='car' AND e.status='active' ORDER BY e.id LIMIT 4`);
  const where = [{ lat: 18.559, lng: 73.7868 }, { lat: 18.5089, lng: 73.926 }, { lat: 18.5308, lng: 73.8475 }, { lat: 18.5074, lng: 73.8077 }];
  for (let k = 0; k < 4; k++) { const [l] = await q('SELECT id,lat,lng FROM learners WHERE id=$1', [enr[k].learner_id]); savedCoords.push(l); await q('UPDATE learners SET lat=$2,lng=$3 WHERE id=$1', [l.id, where[k].lat, where[k].lng]); }
  const mk = async (k: number, ins: number, car: number, s: string, e: string, d = day) => { const [r] = await q(`INSERT INTO lessons(enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, [enr[k].id, enr[k].learner_id, ins, car, istDate(d, s), istDate(d, e)]); fixtureIds.push(r.id); return r.id as number; };
  const L0 = await mk(0, instr[0].id, X.id, '09:00', '09:45'), L1 = await mk(1, instr[1].id, X.id, '11:30', '12:15'), L2 = await mk(2, instr[2].id, Y.id, '10:00', '10:45'), L3 = await mk(3, instr[0].id, Y.id, '09:00', '09:45', addDays(day, 1));
  const snapshot = async () => JSON.stringify(await q(`SELECT id,instructor_id,vehicle_id,start_ts,end_ts,status FROM lessons ORDER BY id`));
  const counts = async () => (await q(`SELECT (SELECT count(*) FROM disruptions)::int d, (SELECT count(*) FROM change_log)::int c, (SELECT count(*) FROM notifications)::int n, (SELECT count(*) FROM vehicle_eta)::int e`))[0];
  const input = { kind: 'traffic', vehicle_id: X.id, delay_minutes: 30, traffic_factor: 3, as_of: istDate(day, '07:00').toISOString(), horizon_hours: 10 };

  // ---- 1. dry run changes nothing
  const before = await snapshot(), c0 = await counts();
  const sim = await handleDisruption({ ...input, dryRun: true });
  assert.equal(await snapshot(), before, 'dry-run must not touch lessons'); assert.deepEqual(await counts(), c0, 'dry-run must not write disruptions, change_log, notifications or ETAs');
  assert.equal(sim.dryRun, true); assert.equal(sim.moved, 1, 'simulation predicts one move'); assert.equal(sim.disruptionId, null); ok('dry-run changes nothing but reports the plan');

  // ---- 2. real run: only the affected lesson changes
  const rep = await handleDisruption(input);
  const after = await q(`SELECT id,instructor_id,vehicle_id,start_ts,end_ts,status FROM lessons ORDER BY id`);
  const was = JSON.parse(before) as any[];
  const changed = after.filter((a: any, i: number) => JSON.stringify({ ...a, start_ts: new Date(a.start_ts).toISOString(), end_ts: new Date(a.end_ts).toISOString() }) !== JSON.stringify(was[i]) && a.id === was[i].id).map((a: any) => a.id);
  assert.deepEqual(changed, [L1], `only lesson ${L1} may change, got ${changed}`);
  const l1 = after.find((a: any) => a.id === L1)!; assert.notEqual(l1.vehicle_id, X.id, 'affected lesson moved off the slow car'); assert.equal(+new Date(l1.start_ts), +at('11:30'), 'time preserved by a car swap');
  assert.equal(rep.moved, 1); assert.equal(rep.unresolved, 0); assert.ok(rep.preserved > 0 && rep.notified >= 2 && rep.explanation.length > 20); ok('traffic delay changes only the affected lesson; unaffected bookings untouched');
  for (const id of [L0, L2, L3]) assert.equal(after.find((a: any) => a.id === id)!.status, 'scheduled');

  // ---- 3. penalty recorded
  const log = await q('SELECT * FROM change_log WHERE disruption_id=$1', [rep.disruptionId]);
  assert.equal(log.length, 1); assert.equal(log[0].lesson_id, L1); assert.ok(Number(log[0].penalty) > 0 && log[0].notified);
  assert.equal(+Number(log[0].penalty).toFixed(2), rep.penalty); const [eta] = await q('SELECT count(*)::int n FROM vehicle_eta WHERE vehicle_id=$1', [X.id]); assert.ok(eta.n >= 1);
  const [nn] = await q(`SELECT count(*)::int n FROM notifications WHERE message LIKE '%will use%'`); assert.ok(nn.n >= 1); ok('penalty + change_log + ETA + notifications recorded');

  // ---- 4. a student cancellation uses cancelLesson and reports the freed window
  const can = await handleDisruption({ kind: 'student_cancellation', lesson_id: L3 });
  assert.equal(can.moved, 0); assert.equal(can.recovery.freed, true); assert.equal((await q('SELECT status FROM lessons WHERE id=$1', [L3]))[0].status, 'cancelled'); ok('student cancellation frees the slot and emits recovery info');

  // ---- 5. settings validation
  assert.throws(() => validateSetting('priority_weights', { T: 0.5, L: 0.5, W: 0.5, G: 0.1, C: 0.1, R: 0.1 }), /sum to 1/);
  assert.doesNotThrow(() => validateSetting('priority_weights', { T: 0.3, L: 0.2, W: 0.15, G: 0.15, C: 0.1, R: 0.1 }));
  assert.throws(() => validateSetting('shifts', { morning: ['13:00', '06:00'], evening: ['13:00', '20:00'] }), /end must be after/);
  assert.throws(() => validateSetting('mode', 'chaos')); assert.throws(() => validateSetting('nonsense', 1), /Unknown setting/); ok('settings validation rejects bad weights, shifts, mode and unknown keys');

  // ---- 6. total vs available
  const r0 = await resources(); const tot = r0.vehicles.total, sch = r0.vehicles.schedulable;
  const pick = r0.vehicles.list.find((v: any) => v.schedulable && v.lessonsToday === 0)!;
  await setVehicleStatus(pick.id, 'maintenance', false, 'test');
  const r1 = await resources(); assert.equal(r1.vehicles.total, tot, 'total unchanged'); assert.equal(r1.vehicles.schedulable, sch - 1); assert.equal(r1.vehicles.byStatus.maintenance, r0.vehicles.byStatus.maintenance + 1);
  await setVehicleStatus(pick.id, 'available', false, 'test'); const r2 = await resources(); assert.equal(r2.vehicles.schedulable, sch); ok(`total vs available: ${tot} owned, ${sch - 1} schedulable while one is in maintenance`);

  // ---- 7. read endpoints do not explode and look sane
  const cf = await conflicts(60); assert.ok(Array.isArray(cf)); const k = await kpis('7d'); assert.ok(k.kpis.length >= 12 && k.kpis.every((x: any) => 'interpretation' in x && 'target' in x)); ok('conflicts + KPI computation');
}
main().then(() => console.log(`\n${passed} checks passed`), e => { console.error('\nFAILED:', e); process.exitCode = 1; }).finally(async () => {
  try {
    await q('DELETE FROM change_log WHERE lesson_id = ANY($1)', [fixtureIds]); await q('DELETE FROM vehicle_eta WHERE lesson_id = ANY($1)', [fixtureIds]); await q("DELETE FROM disruptions WHERE created_by='admin'"); await q('DELETE FROM lessons WHERE id = ANY($1)', [fixtureIds]);
    for (const v of savedVeh) await q('UPDATE vehicles SET lat=$2,lng=$3 WHERE id=$1', [v.id, v.lat, v.lng]);
    for (const l of savedCoords) await q('UPDATE learners SET lat=$2,lng=$3 WHERE id=$1', [l.id, l.lat, l.lng]);
  } finally { await pool.end(); }
});
