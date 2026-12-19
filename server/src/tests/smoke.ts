export {};
const B = 'http://localhost:4000/api';
const j = async (p: string, o: any = {}, t?: string) => { const r = await fetch(B + p, { ...o, headers: { 'Content-Type': 'application/json', ...(t ? { Authorization: 'Bearer ' + t } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined }); return { s: r.status, d: await r.json() as any }; };
const { d: { token } } = await j('/auth/login', { method: 'POST', body: { email: 'owner@firstgear.in', password: 'demo1234' } });
const mon = '2026-12-21';
const lessons = (await j('/lessons?date=' + mon, {}, token)).d; console.log('monday lessons', lessons.length);
const car = lessons.find((l: any) => l.vehicle_type === 'car'); console.log('breaking', car.vehicle_label, car.vehicle_id);
const r = await j(`/vehicles/${car.vehicle_id}/breakdown`, { method: 'POST', body: { description: 'Will not start' } }, token); console.log(r.s, JSON.stringify(r.d).slice(0, 300));
const l2 = await j('/instructors/4/leave', { method: 'POST', body: { from_date: mon, reason: 'Sick' } }, token); console.log('leave', l2.s, JSON.stringify(l2.d).slice(0, 300));
const d = await j('/dashboard?period=month', {}, token); console.log(d.s, JSON.stringify(d.d).slice(0, 700));
const a = await j('/alerts', {}, token); console.log(a.s, JSON.stringify(a.d).slice(0, 400));
const li = await j('/licences', {}, token); console.log(li.s, li.d.length, li.d.filter((x: any) => x.alert).map((x: any) => x.alert).join(','));

