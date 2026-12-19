import { q } from './db.js';
/** School-wide configuration. Stored as key/value JSON in `settings`; DEFAULTS fill any missing key. */
export const DEFAULTS = {
  mode: 'assisted' as 'automatic' | 'assisted' | 'manual',
  test_ready_pct: 90,                               // evaluation score (percent of 150) at which an instructor may tell admin a learner is ready for the RTO test
  operating_days: [1, 2, 3, 4, 5, 6, 0],          // 0 = Sunday
  day_start: '06:00', day_end: '20:00',
  shifts: { morning: ['06:00', '13:00'], evening: ['13:00', '20:00'] },
  break_minutes: 15, pickup_buffer_minutes: 10,
  confirm_deadline_hours: 4, offer_expiry_minutes: 30, reminder_hours_before: 24,
  priority_weights: { T: 0.30, L: 0.20, W: 0.15, G: 0.15, C: 0.10, R: 0.10 },
  objective_weights: { margin: 1.0, priority: 1.5, continuity: 0.6, utilization: 0.5, travel: 0.4, idle: 0.3, operating: 0.3, preference: 0.8, stability: 1.0 },
  revenue_per_lesson: { car: 375, scooter: 350, refresher: 700 },
  variable_cost_per_lesson: { fuel_car: 90, fuel_scooter: 30, wear_car: 45, wear_scooter: 15 },
  fixed_costs_monthly: { rent: 0, insurance: 0, vehicle_emi: 0, admin_salaries: 0 },   // enter your real figures in Operations > Settings
  school: { name: 'FirstGear Driving School', lat: 18.5074, lng: 73.8077, city: 'Pune' },
};
export type Settings = typeof DEFAULTS;
export async function getSettings(): Promise<Settings> {
  const rows = await q('SELECT key, value FROM settings').catch(() => []);
  const s: any = structuredClone(DEFAULTS); for (const r of rows) s[r.key] = r.value; return s;
}
export async function setSetting(key: string, value: any) { await q(`INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [key, JSON.stringify(value)]); }
