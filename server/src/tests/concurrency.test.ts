export {};
// Integration test: needs API on :4000. Proves the DB prevents double-booking under concurrency.
const B = 'http://localhost:4000/api';
const j = async (p: string, o: any = {}, t?: string) => { const r = await fetch(B + p, { ...o, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined }); return { s: r.status, d: await r.json() as any }; };
const { d: { token } } = await j('/auth/login', { method: 'POST', body: { email: 'staff@firstgear.in', password: 'demo1234' } });
const learners = (await j('/learners?search=', {}, token)).d.filter((l: any) => l.enrollment_id && l.used < l.lessons_total).slice(0, 30);
const day = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
const slots = (await j(`/slots?date=${day}&enrollment_id=${learners[0].enrollment_id}`, {}, token)).d;
const slot = slots.find((s: any) => s.label === '07:00'); const ins = slot.instructors[0].id, veh = slot.vehicles[0].id;
// 30 learners fight for the SAME instructor and the SAME car at the same time
const results = await Promise.all(learners.map((l: any) => j('/lessons', { method: 'POST', body: { enrollment_id: l.enrollment_id, start: slot.start, instructor_id: ins, vehicle_id: veh } }, token)));
console.log(JSON.stringify(results.reduce((a: any, r) => { const k = r.s + ' ' + (r.d.error ?? 'ok'); a[k] = (a[k] ?? 0) + 1; return a; }, {})));
const ok = results.filter(r => r.s === 201).length, clash = results.filter(r => r.s === 409).length;
console.log(`30 concurrent requests, same instructor+car+time -> ${ok} booked, ${clash} rejected`);
if (ok !== 1) { console.error('FAIL'); process.exit(1); }
console.log('concurrency test passed');


