// Learner priority score:  P = wT*T + wL*L + wW*W + wG*G + wC*C + wR*R   (every factor normalised to 0..1)
export type Weights = { T: number; L: number; W: number; G: number; C: number; R: number };
export interface PrioInput {
  date: string;                 // the day being planned (YYYY-MM-DD)
  testDate: string | null; llExpires: string | null;
  remaining: number;            // lessons still to be booked
  daysSinceBooking: number;     // days since the learner last asked for / got a booking
  daysSinceDone: number;        // days since last completed lesson
  reschedules: number;          // lessons displaced by the school (needs_reschedule)
}
export interface PrioResult {
  score: number;
  factors: Weights;             // normalised 0..1
  weighted: Weights;            // w*factor
  raw: { daysToTest: number | null; daysToLL: number | null; daysSinceBooking: number; daysSinceDone: number; remaining: number; daysLeft: number; reschedules: number };
  explanation: string;
}
export const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const dayDiff = (a: string, b: string) => Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);

export function computePriority(i: PrioInput, w: Weights): PrioResult {
  const dTest = i.testDate ? dayDiff(i.testDate, i.date) : null;
  const dLL = i.llExpires ? dayDiff(i.llExpires, i.date) : null;
  const T = dTest !== null && dTest >= 0 ? clamp01(1 - dTest / 45) : 0;       // test inside 45 days starts to matter, same day = 1
  const L = dLL !== null && dLL >= 0 ? clamp01(1 - dLL / 60) : 0;             // learner licence expiring within 60 days
  const W = clamp01(i.daysSinceBooking / 14);
  const G = clamp01(i.daysSinceDone / 10);
  const horizon = [dTest, dLL].filter((x): x is number => x !== null && x > 0);
  const daysLeft = Math.min(90, ...horizon);
  const C = clamp01(i.remaining / Math.max(1, daysLeft * 5 / 7));              // lessons needed per working day left
  const R = clamp01(i.reschedules / 2);
  const factors = { T, L, W, G, C, R };
  const weighted = Object.fromEntries((Object.keys(factors) as (keyof Weights)[]).map(k => [k, +(w[k] * factors[k]).toFixed(4)])) as Weights;
  const score = +(Object.values(weighted).reduce((s, x) => s + x, 0)).toFixed(4);
  const raw = { daysToTest: dTest, daysToLL: dLL, daysSinceBooking: i.daysSinceBooking, daysSinceDone: i.daysSinceDone, remaining: i.remaining, daysLeft, reschedules: i.reschedules };
  const phrase: Record<keyof Weights, string> = {
    T: dTest === null ? '' : `driving test in ${dTest} day${dTest === 1 ? '' : 's'}`,
    L: dLL === null ? '' : dLL < 0 ? `learner licence expired ${-dLL} days ago` : `learner licence expires in ${dLL} days`,
    W: `${i.daysSinceBooking} days since the last booking`,
    G: `${i.daysSinceDone} days since the last completed lesson`,
    C: `${i.remaining} lessons left with ${daysLeft} days of runway`,
    R: `${i.reschedules} lesson${i.reschedules === 1 ? '' : 's'} displaced by the school`,
  };
  const top = (Object.keys(weighted) as (keyof Weights)[]).filter(k => weighted[k] > 0.005 && phrase[k]).sort((a, b) => weighted[b] - weighted[a]).slice(0, 3);
  const explanation = top.length ? `Priority ${score.toFixed(2)}: driven by ${top.map(k => `${phrase[k]} (${k} ${factors[k].toFixed(2)})`).join(', ')}.` : `Priority ${score.toFixed(2)}: no urgent factors, routine learner.`;
  return { score, factors, weighted, raw, explanation };
}
