// Run: $env:DATABASE_URL='postgres://postgres:postgres@localhost:5433/fg_engine'; node node_modules/tsx/dist/cli.mjs src/modules/engine/engine.test.ts
// Needs a seeded database (never the main "firstgear" one: this test books lessons).
import assert from 'node:assert/strict';
import { pool, q } from '../../db.js';
import { SHIFTS, addDays, ymdIST } from '../../rules.js';
import { computePriority } from './priority.js';
import { buildPlan, loadContext } from './service.js';
import { persistPlan, approveVersion, validateCandidate } from './routes.js';
import { need } from './core.js';

let pass = 0; const ok = (name: string, fn: () => void | Promise<void>) => Promise.resolve(fn()).then(() => { pass++; console.log('  ok  ', name); }).catch(e => { console.error('  FAIL', name, '\n', e.message); process.exitCode = 1; });
if (!/fg_engine|test/.test(process.env.DATABASE_URL ?? '')) { console.error('Refusing to run on a non-test database'); process.exit(2); }

const today = ymdIST(new Date()); const dow0 = new Date(today + 'T00:00:00Z').getUTCDay();
const monday = addDays(today, ((8 - dow0) % 7) || 7);
const d2 = addDays(monday, 1), d3 = addDays(monday, 2), d4 = addDays(monday, 3);

console.log('priority');
await ok('urgent test + expiring licence outranks a relaxed learner', () => {
  const w = { T: .3, L: .2, W: .15, G: .15, C: .1, R: .1 };
  const base = { date: monday, testDate: null, llExpires: null, remaining: 10, daysSinceBooking: 2, daysSinceDone: 2, reschedules: 0 };
  const urgent = computePriority({ ...base, testDate: addDays(monday, 6), llExpires: addDays(monday, 20), remaining: 8, daysSinceDone: 9, reschedules: 1 }, w);
  const calm = computePriority(base, w);
  assert.ok(urgent.score > calm.score + 0.3, `${urgent.score} vs ${calm.score}`);
  assert.ok(urgent.explanation.includes('test in 6 days'));
  for (const f of Object.values(urgent.factors)) assert.ok(f >= 0 && f <= 1);
});
await ok('school-caused rescheduling raises priority', () => {
  const w = { T: .3, L: .2, W: .15, G: .15, C: .1, R: .1 };
  const a = computePriority({ date: monday, testDate: null, llExpires: null, remaining: 10, daysSinceBooking: 3, daysSinceDone: 3, reschedules: 0 }, w);
  const b = computePriority({ date: monday, testDate: null, llExpires: null, remaining: 10, daysSinceBooking: 3, daysSinceDone: 3, reschedules: 2 }, w);
  assert.ok(b.score > a.score);
});

console.log('generator on', monday);
const plan = await buildPlan(monday);
const { ctx } = plan.loaded; const placed = plan.state.proposed(); const everything = plan.state.all();
await ok('runtime under 3 s and lessons produced', () => { assert.ok(plan.stats.runtime_ms < 3000, `${plan.stats.runtime_ms} ms`); assert.ok(placed.length > 20, `${placed.length}`); });
await ok('no instructor, vehicle or learner is double-booked (incl. existing lessons)', () => {
  for (const key of ['instructorId', 'vehicleId', 'learnerId'] as const) {
    const by = new Map<number, typeof everything>(); for (const i of everything) { const k = i[key]!; by.set(k, [...(by.get(k) ?? []), i]); }
    for (const list of by.values()) { list.sort((a, b) => a.start - b.start); for (let k = 1; k < list.length; k++) assert.ok(list[k].start >= list[k - 1].end, `${key} overlap ${list[k - 1].key} / ${list[k].key}`); }
  }
});
await ok('travel + pickup buffer respected between consecutive lessons (instructor and vehicle)', () => {
  for (const m of [plan.state.byI, plan.state.byV]) for (const list of m.values()) for (let k = 1; k < list.length; k++) {
    if (list[k].fixed && list[k - 1].fixed) continue;
    assert.ok(list[k].start - list[k - 1].end >= need(ctx, list[k - 1].loc, list[k].loc), `gap ${list[k - 1].key} -> ${list[k].key}`);
  }
});
await ok('hard constraints: shift, leave, qualification, vehicle status/type/transmission, availability, hours, one lesson per learner', () => {
  const seen = new Set<number>();
  for (const it of placed) {
    const L = ctx.lrn.get(it.learnerId)!, I = ctx.instr.get(it.instructorId)!, V = ctx.veh.get(it.vehicleId!)!;
    const [a, b] = SHIFTS[I.shift]; assert.ok(it.start >= a * 60 && it.end <= b * 60, 'shift');
    assert.ok(!I.onLeave && I.active && I.quals.includes(L.vtype) && I.weeklyDays.includes(ctx.dow), 'instructor eligibility');
    assert.equal(V.status, 'available'); assert.equal(V.type, L.vtype); if (L.needTrans) assert.equal(V.transmission, L.needTrans, 'transmission');
    assert.ok(it.start >= L.availFrom && it.end <= L.availTo && L.availDays.includes(ctx.dow), 'availability');
    assert.ok(it.start >= 360 && it.end <= 1200, 'operating hours'); assert.ok(L.remaining > 0, 'balance');
    assert.ok(!seen.has(L.id), 'learner twice'); seen.add(L.id);
    assert.ok(!plan.loaded.fixed.some(f => f.learnerId === L.id), 'learner already booked that day');
    if (L.prefGender && I.gender !== L.prefGender) assert.ok(it.consent, 'woman preference must be flagged consent_needed');
  }
  const sick = [...ctx.instr.values()].filter(i => i.onLeave).map(i => i.id);
  assert.ok(sick.length > 0 && placed.every(p => !sick.includes(p.instructorId)), 'instructor on leave scheduled');
});
await ok('every decision carries reasons and alternatives; unserved carry a reason', () => {
  assert.ok(plan.decisions.every(d => d.reasons.length >= 4 && d.score.total !== undefined));
  assert.ok(plan.decisions.some(d => d.alternatives.length > 0));
  assert.ok(plan.unserved.every(u => u.text.length > 10));
});
await ok('priority ordering: the top-ranked due learner is served; served learners skew to higher priority', () => {
  const ranked = plan.ranked; const servedIds = new Set(placed.map(p => p.learnerId));
  assert.ok(servedIds.has(ranked[0].id), 'rank 1 not served');
  const avg = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / Math.max(1, xs.length);
  assert.ok(avg(ranked.filter(l => servedIds.has(l.id)).map(l => l.prio.score)) >= avg(ranked.filter(l => !servedIds.has(l.id)).map(l => l.prio.score)), 'served average priority lower than unserved');
});
await ok('deterministic: same input gives the same plan', async () => {
  const again = await buildPlan(monday); const sig = (p: typeof plan) => p.state.proposed().map(i => `${i.learnerId}:${i.instructorId}:${i.vehicleId}:${i.start}`).sort().join('|');
  assert.equal(sig(again), sig(plan));
});
await ok('validate rejects overlapping / out-of-shift candidates and explains', async () => {
  const p = placed[0]; const other = placed.find(x => x.learnerId !== p.learnerId && x.instructorId !== p.instructorId && ctx.lrn.get(x.learnerId)!.vtype === ctx.lrn.get(p.learnerId)!.vtype)!;
  const start = new Date(ctx.dayStartMs + p.start * 60000); const versionId = await persistPlan(plan, { date: monday, mode: 'assisted', by: 'test' });
  const r1 = await validateCandidate({ learnerId: other.learnerId, instructorId: p.instructorId, vehicleId: other.vehicleId!, start, versionId });
  assert.ok(r1.violations.length > 0 && !r1.ok, 'same instructor same slot should fail');
  const night = new Date(ctx.dayStartMs + 22 * 60 * 60000);
  const r2 = await validateCandidate({ learnerId: other.learnerId, instructorId: other.instructorId, vehicleId: other.vehicleId!, start: night, versionId });
  assert.ok(r2.violations.some(v => v.code === 'window' || v.code === 'shift'));
});

console.log('persist + approve');
const countLessons = async () => +(await q(`SELECT count(*)::int AS n FROM lessons`))[0].n;
await ok('DB refuses two proposed lessons on the same instructor slot', async () => {
  const vid = await persistPlan(await buildPlan(d2, { maxLessons: 4 }), { date: d2, mode: 'assisted', by: 'test' });
  const [a] = await q(`SELECT * FROM proposed_lessons WHERE version_id=$1 LIMIT 1`, [vid]);
  let err: any = null;
  try { await q(`INSERT INTO proposed_lessons(version_id,enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts) SELECT version_id,enrollment_id,learner_id+1000,instructor_id,vehicle_id,start_ts,end_ts FROM proposed_lessons WHERE id=$1`, [a.id]); } catch (e: any) { err = e; }
  assert.ok(err && ['23P01', '23503', '23505'].includes(err.code), String(err?.code));
});
await ok('approve books everything in one transaction, then is idempotent-safe', async () => {
  const id = await persistPlan(await buildPlan(d3, { maxLessons: 12 }), { date: d3, mode: 'assisted', by: 'test' });
  const [{ n }] = await q(`SELECT count(*)::int AS n FROM proposed_lessons WHERE version_id=$1 AND NOT (consent_needed AND NOT consent_confirmed)`, [id]);
  const before = await countLessons(); const res = await approveVersion(id, { actor: 'test' });
  assert.equal(res.conflicts.length, 0); assert.equal(res.booked.length, n); assert.equal(await countLessons(), before + n);
  assert.equal((await q(`SELECT status FROM schedule_versions WHERE id=$1`, [id]))[0].status, 'published');
  await assert.rejects(() => approveVersion(id), /only a draft/);
  assert.equal(await countLessons(), before + n);
});
await ok('all-or-nothing approve rolls back everything when one item conflicts', async () => {
  const id = await persistPlan(await buildPlan(d4, { maxLessons: 8 }), { date: d4, mode: 'assisted', by: 'test' });
  const ps = await q(`SELECT * FROM proposed_lessons WHERE version_id=$1 AND NOT consent_needed ORDER BY start_ts`, [id]);
  assert.ok(ps.length >= 3);
  const victim = ps[ps.length - 1];   // someone books this instructor at the same time behind our back
  const [other] = await q(`SELECT e.id eid, e.learner_id FROM enrollments e WHERE e.learner_id NOT IN (SELECT learner_id FROM proposed_lessons WHERE version_id=$1) LIMIT 1`, [id]);
  await q(`INSERT INTO lessons(enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts) VALUES($1,$2,$3,NULL,$4,$5)`, [other.eid, other.learner_id, victim.instructor_id, victim.start_ts, victim.end_ts]);
  const before = await countLessons();
  await assert.rejects(() => approveVersion(id, { allOrNothing: true }), /conflict/);
  assert.equal(await countLessons(), before, 'partial booking leaked');
  assert.equal((await q(`SELECT status FROM schedule_versions WHERE id=$1`, [id]))[0].status, 'draft');
  const res = await approveVersion(id);   // default: conflicts are reported, the rest still books in the same tx
  assert.equal(res.conflicts.length, 1); assert.equal(res.conflicts[0].proposed_lesson_id, victim.id); assert.equal(res.booked.length, ps.length - 1 + (await q(`SELECT 1 FROM proposed_lessons WHERE version_id=$1 AND consent_needed AND consent_confirmed`, [id])).length);
  assert.equal(await countLessons(), before + res.booked.length);
  assert.ok((await q(`SELECT booking_error FROM proposed_lessons WHERE id=$1`, [victim.id]))[0].booking_error);
});
console.log(`\n${pass} checks passed${process.exitCode ? ' (with failures)' : ''}`);
await pool.end();
