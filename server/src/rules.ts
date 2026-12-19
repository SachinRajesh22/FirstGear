// Pure business rules. No DB access, so they are trivially unit-testable.
export const IST = '+05:30';
export const DAY_START_HOUR = 6, DAY_END_HOUR = 20;       // lessons only between 06:00 and 20:00
export const LATE_CANCEL_HOURS = 3;                       // cancel < 3h before still counts
export const LL_WAIT_DAYS = 30;                           // min wait between learner licence and RTO test
export const LL_VALID_MONTHS = 6;
export const GST_RATE = 0.18;                             // assumption: listed course price is GST-inclusive
export const SHIFTS = { morning: [6, 13], evening: [13, 20] } as const;   // [start hour, end hour]
export const GOVT_FEES = [                               // pass-through, shown apart from school fee, no GST
  { desc: "Learner's licence fee (govt)", amount: 200 },
  { desc: 'Driving test fee (govt)', amount: 300 },
  { desc: 'Licence card fee (govt)', amount: 200 },
];
export const lessonMinutes = (vehicle: 'car' | 'scooter') => (vehicle === 'car' ? 45 : 30);

export const istDate = (ymd: string, hm = '00:00') => new Date(`${ymd}T${hm}:00${IST}`);
export const ymdIST = (d: Date) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const hourIST = (d: Date) => { const t = new Date(d.getTime() + 5.5 * 3600e3); return t.getUTCHours() + t.getUTCMinutes() / 60; };

export const hoursUntil = (start: Date, now = new Date()) => (start.getTime() - now.getTime()) / 3600e3;
/** A cancellation less than 3 hours before the lesson still counts as a used lesson. */
export const isLateCancel = (start: Date, now = new Date()) => hoursUntil(start, now) < LATE_CANCEL_HOURS;

export function withinOperatingWindow(start: Date, end: Date) {
  const s = hourIST(start), e = hourIST(end);
  return ymdIST(start) === ymdIST(end) && s >= DAY_START_HOUR && e <= DAY_END_HOUR;
}
export function withinShift(shift: 'morning' | 'evening', start: Date, end: Date) {
  const [a, b] = SHIFTS[shift]; return hourIST(start) >= a && hourIST(end) <= b;
}
export function addDays(ymd: string, n: number) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
export function addMonths(ymd: string, n: number) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() + n); return d.toISOString().slice(0, 10); }
export const earliestTestDate = (llIssued: string) => addDays(llIssued, LL_WAIT_DAYS);
export const llExpiry = (llIssued: string) => addMonths(llIssued, LL_VALID_MONTHS);
export function validateTestDate(llIssued: string, testDate: string) {
  if (testDate < earliestTestDate(llIssued)) return `Test must be on/after ${earliestTestDate(llIssued)} (30 days after learner's licence)`;
  if (testDate > llExpiry(llIssued)) return `Learner's licence expires ${llExpiry(llIssued)}; test must be before that`;
  return null;
}
/** Course price is GST-inclusive. Split it; government fees are added on top and carry no GST. */
export function buildInvoiceLines(coursePrice: number, includesLicence: boolean, courseName: string) {
  const taxable = +(coursePrice / (1 + GST_RATE)).toFixed(2);
  const gst = +(coursePrice - taxable).toFixed(2);
  const lines: any[] = [{ desc: `${courseName} (school fee)`, kind: 'school', amount: taxable, gst_rate: GST_RATE * 100 }];
  const govt = includesLicence ? GOVT_FEES : [];
  govt.forEach(g => lines.push({ desc: g.desc, kind: 'govt', amount: g.amount, gst_rate: 0 }));
  const govtTotal = govt.reduce((s, g) => s + g.amount, 0);
  return { lines, school_total: taxable, gst_total: gst, govt_total: govtTotal, grand_total: +(coursePrice + govtTotal).toFixed(2) };
}
export function readiness(p: { completedLessons: number; target: number; masteredPct: number; mockPassRate: number }) {
  const reasons: string[] = [];
  if (p.completedLessons < p.target * 0.75) reasons.push(`only ${p.completedLessons}/${p.target} lessons done`);
  if (p.masteredPct < 80) reasons.push(`only ${Math.round(p.masteredPct)}% of skills mastered`);
  if (p.mockPassRate < 70) reasons.push('mock test average below 70%');
  return { ready: reasons.length === 0, reasons };
}
