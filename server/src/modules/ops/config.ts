import { z } from 'zod';
import { HttpError } from '../../scheduler.js';
import { getSettings, setSetting, DEFAULTS } from '../../settings.js';

const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'use HH:MM');
const toMin = (s: string) => +s.slice(0, 2) * 60 + +s.slice(3);
const pair = z.tuple([hm, hm]).refine(([a, b]) => toMin(b) > toMin(a), 'end must be after start');
const money = z.number().min(0).max(1e7);
const sumsToOne = (o: Record<string, number>) => Math.abs(Object.values(o).reduce((s, x) => s + x, 0) - 1) <= 0.02;

export const MODES = {
  automatic: { label: 'Automatic', text: 'The system generates, publishes and repairs schedules by itself using the configured rules. Disruptions are applied immediately and learners are notified. Best for a stable school with trusted rules.' },
  assisted: { label: 'Assisted', text: 'The system recommends schedules and fixes; an admin approves before anything is published or changed. Disruptions are simulated first and applied on confirmation. Recommended starting mode.' },
  manual: { label: 'Manual', text: 'The admin assigns students, instructors and vehicles by hand. The system only validates hard constraints and reports conflicts; it never changes bookings on its own.' },
} as const;

/** One zod validator per editable key. Unknown keys are rejected. */
export const SETTING_SCHEMAS: Record<string, z.ZodTypeAny> = {
  mode: z.enum(['automatic', 'assisted', 'manual']),
  operating_days: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(a => new Set(a).size === a.length, 'duplicate day'),
  day_start: hm, day_end: hm,
  shifts: z.object({ morning: pair, evening: pair }),
  break_minutes: z.number().int().min(0).max(120),
  pickup_buffer_minutes: z.number().int().min(0).max(60),
  confirm_deadline_hours: z.number().min(0).max(72),
  offer_expiry_minutes: z.number().int().min(1).max(1440),
  reminder_hours_before: z.number().min(0).max(72),
  priority_weights: z.object({ T: z.number().min(0).max(1), L: z.number().min(0).max(1), W: z.number().min(0).max(1), G: z.number().min(0).max(1), C: z.number().min(0).max(1), R: z.number().min(0).max(1) })
    .refine(sumsToOne, 'priority weights must sum to 1 (+/- 0.02)'),
  objective_weights: z.record(z.string(), z.number().min(0).max(10)).refine(o => Object.keys(o).length > 0, 'at least one weight'),
  revenue_per_lesson: z.record(z.string(), money),
  variable_cost_per_lesson: z.record(z.string(), money),
  fixed_costs_monthly: z.record(z.string(), money),
  school: z.object({ name: z.string().min(2), lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), city: z.string().min(1) }),
  kpi_targets: z.record(z.string(), z.number()),
  disruption_policy: z.object({ tolerance_minutes: z.number().int().min(0).max(30), max_delay_minutes: z.number().int().min(0).max(120), traffic_factor: z.number().min(1).max(4) }),
};

export const KPI_TARGETS = { completion: 0.9, slot_fill: 0.7, waiting_days: 5, instructor_util: 0.65, vehicle_util: 0.45, empty_km: 3, recovery: 0.6, preference: 0.9, stability: 0.95, margin_pct: 0.45, net_profit: 0, test_readiness: 0.85 };
export const POLICY = { tolerance_minutes: 5, max_delay_minutes: 20, traffic_factor: 1.6 };

export function validateSetting(key: string, value: unknown) {
  const s = SETTING_SCHEMAS[key]; if (!s) throw new HttpError(404, `Unknown setting "${key}"`);
  const r = s.safeParse(value);
  if (!r.success) throw new HttpError(400, `${key}: ` + r.error.issues.map(i => `${i.path.join('.') || 'value'} ${i.message}`).join('; '));
  return r.data;
}

export async function opsSettings() {
  const s: any = await getSettings();
  s.kpi_targets = { ...KPI_TARGETS, ...(s.kpi_targets ?? {}) };
  s.disruption_policy = { ...POLICY, ...(s.disruption_policy ?? {}) };
  return s as typeof DEFAULTS & { kpi_targets: typeof KPI_TARGETS; disruption_policy: typeof POLICY };
}

export async function saveSetting(key: string, value: unknown) {
  const v = validateSetting(key, value); await setSetting(key, v); return v;
}
