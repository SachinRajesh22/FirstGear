import type pg from 'pg';
import { DEFAULTS } from '../../settings.js';
import { ymdIST } from '../../rules.js';
/** Seed demo data: monthly fixed costs (settings.fixed_costs_monthly spread over vehicles), instructor pay (hourly_rate x 4.5 paid hours x 26 days),
 *  per-lesson variable costs (settings.variable_cost_per_lesson), a service history and a few planned maintenance jobs. */
export default async function seed(pool: pg.Pool) {
  const s: any = structuredClone(DEFAULTS);
  for (const r of (await pool.query('SELECT key, value FROM settings')).rows) s[r.key] = r.value;
  const fc = s.fixed_costs_monthly, vc = s.variable_cost_per_lesson;
  const today = ymdIST(new Date()); const monthStart = today.slice(0, 8) + '01';
  const veh = (await pool.query('SELECT id, type, label FROM vehicles ORDER BY id')).rows;
  const ins = (await pool.query('SELECT id, hourly_rate::float AS rate FROM instructors ORDER BY id')).rows;
  const add = (category: string, name: string, amount: number, period: string, vehicle_id: number | null = null, instructor_id: number | null = null, on = monthStart, note: string | null = null) =>
    pool.query('INSERT INTO operating_costs(category,name,amount,period,vehicle_id,instructor_id,incurred_on,note) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [category, name, Math.round(amount), period, vehicle_id, instructor_id, on, note]);
  await add('fixed', 'rent', fc.rent, 'monthly', null, null, monthStart, 'Training ground + office, Pune');
  await add('fixed', 'admin_salaries', fc.admin_salaries, 'monthly', null, null, monthStart, 'Front desk + accountant');
  await add('mixed', 'utilities', 8500, 'monthly', null, null, monthStart, 'Electricity, internet, water; partly usage-linked');
  // vehicle EMI and insurance: settings totals spread across vehicles (a car carries more than a scooter: 1.2 vs 0.8 weight)
  const w = (t: string) => (t === 'car' ? 1.2 : 0.8); const wsum = veh.reduce((a, v) => a + w(v.type), 0);
  for (const v of veh) {
    await add('fixed', 'vehicle_emi', fc.vehicle_emi * w(v.type) / wsum, 'monthly', v.id, null, monthStart, v.label);
    await add('fixed', 'insurance', fc.insurance / veh.length, 'monthly', v.id, null, monthStart, v.label);
  }
  for (const i of ins) await add('mixed', 'instructor_pay', i.rate * 4.5 * 26, 'monthly', null, i.id, monthStart, `Rs ${i.rate}/h x 4.5 paid hours x 26 days (paid only for rostered days)`);
  await add('variable', 'fuel_car', vc.fuel_car, 'per_lesson'); await add('variable', 'fuel_scooter', vc.fuel_scooter, 'per_lesson');
  await add('variable', 'wear_car', vc.wear_car, 'per_lesson', null, null, monthStart, 'Tyres, brake pads, oil: usage-related'); await add('variable', 'wear_scooter', vc.wear_scooter, 'per_lesson');
  const d = (n: number) => { const x = new Date(today + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  await add('fixed', 'signage_and_marketing', 12000, 'one_off', null, null, d(-12), 'New hoarding near Kothrud');
  await add('mixed', 'maintenance', 4500, 'one_off', veh[0]?.id ?? null, null, d(-20), 'Tyre set (booked as part of maintenance records)');
  // maintenance history (done) and upcoming jobs (planned)
  const mr = (vid: number, kind: string, sched: string | null, done: string | null, cost: number, note: string, status: string) =>
    pool.query('INSERT INTO maintenance_records(vehicle_id,kind,scheduled_on,done_on,cost,note,status) VALUES($1,$2,$3,$4,$5,$6,$7)', [vid, kind, sched, done, cost, note, status]);
  for (let k = 0; k < veh.length; k++) {
    const v = veh[k]; const car = v.type === 'car';
    if (k % 3 !== 2) await mr(v.id, 'service', d(-30 - k * 3), d(-30 - k * 3), car ? 2800 + (k % 4) * 450 : 1200 + (k % 3) * 200, 'Periodic service: oil, filters, brake check', 'done');
    if (k % 5 === 1) await mr(v.id, 'repair', d(-9 - k), d(-9 - k), car ? 3600 : 1800, 'Clutch / brake repair', 'done');
    if (k % 4 === 0) await mr(v.id, 'cleaning', d(-3 - k), d(-3 - k), 250, 'Interior + exterior wash', 'done');
  }
  await mr(veh[3].id, 'service', d(4), null, 3200, 'Scheduled periodic service', 'planned');
  await mr(veh[7].id, 'inspection', d(6), null, 500, 'Pre-RTO-test fitness check', 'planned');
  await pool.query(`INSERT INTO productive_tasks(date,kind,instructor_id,reason) VALUES($1,'training',$2,'Defensive-driving refresher (seeded example)')`, [d(5), ins[0]?.id ?? null]);
}

