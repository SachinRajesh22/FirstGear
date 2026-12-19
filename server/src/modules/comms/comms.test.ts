// Run (needs a seeded DB; never run against the shared "firstgear" DB):
//   $env:DATABASE_URL='postgres://postgres:postgres@localhost:5433/fg_comms'; node node_modules/tsx/dist/cli.mjs src/modules/comms/comms.test.ts
import assert from 'node:assert/strict';
import { pool, q } from '../../db.js';
import { freeSlots } from '../../scheduler.js';
import { addDays, ymdIST } from '../../rules.js';
import { parseIntent } from './parse.js';
import * as E from './engine.js';

if (/\/firstgear$/.test(process.env.DATABASE_URL ?? 'firstgear')) { console.error('Refusing to run against the shared firstgear database. Set DATABASE_URL to your own db.'); process.exit(1); }
let passed = 0; const failures: string[] = [];
const test = async (name: string, fn: () => Promise<void> | void) => { try { await fn(); passed++; console.log('  ok   ' + name); } catch (e: any) { failures.push(name); console.log('  FAIL ' + name + '\n       ' + (e.message || e.code || String(e.errors?.[0]?.message) || e)); } };
const cleanup: (() => Promise<any>)[] = [];

/** two learners who can do 10:00-12:00, plus a free instructor+car for `date` at `label` */
async function fixture(dayOffset: number, label: string, learnersNeeded = 2) {
  const date = addDays(ymdIST(new Date()), dayOffset);
  const slot = (await freeSlots({ date, vehicle: 'car', minutes: 45 })).find(s => s.label === label);
  assert.ok(slot, `no free slot ${label} on ${date}`);
  const ins = slot.instructors.find((i: any) => i.name) as any, veh = slot.vehicles[0] as any;
  const ls = await q(`SELECT le.id, le.name, e.id AS enrollment_id FROM learners le JOIN enrollments e ON e.learner_id=le.id AND e.status='active' JOIN courses c ON c.code=e.course_code AND c.vehicle_type='car'
    WHERE le.whatsapp_consent AND le.preferred_instructor_gender IS NULL AND le.id > 60 AND (le.availability->>'from') <= '09:00' AND (le.availability->>'to') >= '13:00'
    AND NOT EXISTS (SELECT 1 FROM lessons l WHERE l.learner_id=le.id AND l.status='scheduled' AND l.start_ts::date BETWEEN $1::date - 1 AND $1::date + 1) ORDER BY le.id DESC LIMIT $2`, [date, learnersNeeded]);
  assert.equal(ls.length, learnersNeeded);
  return { slot, ins, veh, ls, start: new Date(slot.start) };
}
const lessonsAt = (start: Date, instructorId: number) => q(`SELECT * FROM lessons WHERE instructor_id=$1 AND start_ts=$2 AND status IN ('scheduled','in_progress','completed','no_show')`, [instructorId, start]);
const outbound = (learnerId: number) => q(`SELECT * FROM message_logs WHERE learner_id=$1 AND direction='out' ORDER BY id`, [learnerId]);
const tidy = (learnerIds: number[]) => cleanup.push(async () => {
  await q(`UPDATE slot_offers SET status='expired' WHERE offered_to = ANY($1) AND status='held'`, [learnerIds]);
  await q(`UPDATE availability_requests SET status='cancelled' WHERE learner_id = ANY($1) AND status IN ('pending','alternative')`, [learnerIds]);
});

console.log('intent parser');
await test('parses yes / no / hindi / time / date', () => {
  for (const t of ['YES', 'yes', 'Y', 'haan', 'Haan ji', 'ok', 'okay sure', 'theek hai']) assert.equal(parseIntent(t).intent, 'YES', t);
  for (const t of ['no', 'NO', 'nahi', 'nahin', 'cannot come', "can't make it", 'not available']) assert.equal(parseIntent(t).intent, 'NO', t);
  assert.deepEqual([parseIntent('can I come at 5pm?').intent, parseIntent('can I come at 5pm?').time], ['DIFFERENT_TIME', '17:00']);
  assert.equal(parseIntent('5:30 pm please').time, '17:30'); assert.equal(parseIntent('at 8').time, '08:00'); assert.equal(parseIntent('shaam ko').time, '17:00');
  assert.equal(parseIntent('tomorrow').intent, 'DIFFERENT_DATE'); assert.equal(parseIntent('kal 7am').time, '07:00'); assert.equal(parseIntent('kal 7am').intent, 'DIFFERENT_DATE');
  assert.equal(parseIntent('different time').intent, 'DIFFERENT_TIME'); assert.equal(parseIntent('banana').intent, 'UNKNOWN'); assert.equal(parseIntent('2').choice, 2);
});

console.log('availability != confirmation != booking');
await test('a YES never books without validation (slot taken in between -> no lesson, alternatives sent)', async () => {
  const f = await fixture(9, '10:00', 2); const [L1, L2] = f.ls; tidy([L1.id, L2.id]);
  const req = await E.createRequest({ learnerId: L1.id, start: f.start, instructorId: f.ins.id, vehicleId: f.veh.id, createdBy: 'test' });
  assert.equal(req.status, 'pending'); assert.equal((await lessonsAt(f.start, f.ins.id)).length, 0, 'proposal alone must not book');
  // a different learner "A different time" style message must not book either
  await E.handleInbound(L1.id, 'can I come at 5pm?'); assert.equal((await lessonsAt(f.start, f.ins.id)).length, 0, 'asking for another time must not book the original slot');
  const [r1] = await q('SELECT status FROM availability_requests WHERE id=$1', [req.id]); assert.equal(r1.status, 'alternative');
  // re-propose, then someone else takes the instructor before the YES arrives (staff books it directly)
  await q("UPDATE availability_requests SET status='cancelled' WHERE id=$1", [req.id]);
  const req2 = await E.createRequest({ learnerId: L1.id, start: f.start, instructorId: f.ins.id, vehicleId: f.veh.id, createdBy: 'test' });
  const [en2] = await q('SELECT id FROM enrollments WHERE learner_id=$1 AND status=\'active\'', [L2.id]);
  const [blocker] = await q(`INSERT INTO lessons(enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, [en2.id, L2.id, f.ins.id, f.veh.id, f.start, new Date(+f.start + 45 * 60e3)]);
  cleanup.push(() => q('DELETE FROM lessons WHERE id=$1', [blocker.id]));
  await E.handleInbound(L1.id, 'YES');
  const [r2] = await q('SELECT status, lesson_id FROM availability_requests WHERE id=$1', [req2.id]);
  assert.notEqual(r2.status, 'booked'); assert.equal(r2.lesson_id, null);
  assert.equal((await lessonsAt(f.start, f.ins.id)).length, 1, 'only the blocker owns the slot');
  const last = (await outbound(L1.id)).slice(-1)[0]; assert.match(last.body, /just taken/i); assert.match(last.body, /1\)/, 'next options offered');
});

await test('two simultaneous YES for one slot => exactly one booking, the other is told politely', async () => {
  const f = await fixture(10, '11:00', 2); const [L1, L2] = f.ls; tidy([L1.id, L2.id]);
  const a = await E.createRequest({ learnerId: L1.id, start: f.start, instructorId: f.ins.id, vehicleId: f.veh.id, createdBy: 'test' });
  const b = await E.createRequest({ learnerId: L2.id, start: f.start, instructorId: f.ins.id, vehicleId: f.veh.id, createdBy: 'test' });
  await Promise.all([E.handleInbound(L1.id, 'YES'), E.handleInbound(L2.id, 'haan')]);
  const booked = await lessonsAt(f.start, f.ins.id); assert.equal(booked.length, 1, 'exactly one lesson');
  cleanup.push(() => q('DELETE FROM lessons WHERE id=$1', [booked[0].id]));
  const rows = await q('SELECT learner_id, status FROM availability_requests WHERE id = ANY($1)', [[a.id, b.id]]);
  assert.equal(rows.filter((r: any) => r.status === 'booked').length, 1);
  const loser = booked[0].learner_id === L1.id ? L2 : L1;
  const msgs = (await outbound(loser.id)).map((m: any) => m.body).join('\n'); assert.match(msgs, /just taken/i);
  const winner = booked[0].learner_id === L1.id ? L1 : L2; assert.match((await outbound(winner.id)).slice(-1)[0].body, /Confirmed/);
});

console.log('deadlines, expiry and cascade');
await test('unanswered request expires and the slot cascades to the next candidate', async () => {
  const f = await fixture(11, '10:00', 1); const [L1] = f.ls; tidy([L1.id]);
  const req = await E.createRequest({ learnerId: L1.id, start: f.start, instructorId: f.ins.id, vehicleId: f.veh.id, createdBy: 'test' });
  await q(`UPDATE availability_requests SET deadline = now() - interval '1 minute', reminder_sent=true WHERE id=$1`, [req.id]);
  const out = await E.runJobs(); assert.ok(out.requests_expired >= 1);
  const [r] = await q('SELECT status FROM availability_requests WHERE id=$1', [req.id]); assert.equal(r.status, 'expired');
  const [slot] = await q(`SELECT * FROM vacant_slots WHERE instructor_id=$1 AND start_ts=$2`, [f.ins.id, f.start]); assert.ok(slot, 'slot opened');
  const [offer] = await q(`SELECT * FROM slot_offers WHERE vacant_slot_id=$1 AND status='held'`, [slot.id]);
  assert.ok(offer, 'offer sent to next candidate'); assert.notEqual(offer.offered_to, L1.id, 'not back to the person who just timed out');
  tidy([offer.offered_to]);
  // that offer expires too -> third person
  await q(`UPDATE slot_offers SET expires_at = now() - interval '1 minute' WHERE id=$1`, [offer.id]);
  const o2 = await E.runJobs(); assert.ok(o2.offers_expired >= 1);
  const offers = await q('SELECT * FROM slot_offers WHERE vacant_slot_id=$1 ORDER BY sequence', [slot.id]);
  assert.equal(offers[0].status, 'expired'); assert.equal(offers[1]?.status, 'held', 'offered to the next one'); assert.equal(new Set(offers.map((o: any) => o.offered_to)).size, offers.length, 'never the same person twice');
  tidy([offers[1].offered_to]);
  // YES on the second offer books exactly once; a late YES on the first does not
  await E.handleInbound(offers[0].offered_to, 'yes');
  assert.equal((await lessonsAt(f.start, f.ins.id)).length, 0, 'late YES on an expired offer books nothing');
  await E.handleInbound(offers[1].offered_to, 'yes');
  const l = await lessonsAt(f.start, f.ins.id); assert.equal(l.length, 1); cleanup.push(() => q('DELETE FROM lessons WHERE id=$1', [l[0].id]));
  const [sl] = await q('SELECT status FROM vacant_slots WHERE id=$1', [slot.id]); assert.equal(sl.status, 'filled');
});

console.log('consent');
await test('no consent => no message sent, logged as skipped', async () => {
  const f = await fixture(12, '10:00', 1); const [L1] = f.ls; tidy([L1.id]);
  await q('UPDATE learners SET whatsapp_consent=false WHERE id=$1', [L1.id]);
  cleanup.push(() => q('UPDATE learners SET whatsapp_consent=true WHERE id=$1', [L1.id]));
  const req = await E.createRequest({ learnerId: L1.id, start: f.start, instructorId: f.ins.id, vehicleId: f.veh.id, createdBy: 'test' });
  assert.equal(req.message_skipped, true); assert.equal(req.status, 'failed');
  const out = (await outbound(L1.id)).filter((m: any) => m.request_id === req.id); assert.ok(out.length >= 1); assert.ok(out.every((m: any) => m.status === 'skipped'), 'nothing sent');
  const cands = await E.sendMessage({ learnerId: L1.id, template: 'help' }); assert.equal(cands.skipped, true);
});

for (const c of cleanup.reverse()) await c().catch(() => {});
await pool.end();
console.log(`\n${passed} passed, ${failures.length} failed`); process.exit(failures.length ? 1 : 0);


