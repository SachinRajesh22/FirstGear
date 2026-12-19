/** Pure financial model (no DB access) so the formulas can be unit tested.
 *  All money is INR. Everything here is documented in README-style comments next to the maths. */

export const GST_DIVISOR = 1.18;            // course price is GST-inclusive (README assumption) -> school revenue = price / 1.18
export const DAYS_PER_MONTH = 30.4;         // prorating monthly fixed costs per calendar day (365 / 12)
export const SHIFT_HOURS = 7;               // instructor shift length (morning 6-13, evening 13-20): availability basis for utilisation
export const PAID_HOURS = 4.5;              // paid hours per rostered shift = 6 lessons x 45 min contact time; idle shift time is unpaid (assumption: hourly pay)
export const LESSONS_PER_INSTRUCTOR = 6;    // practical capacity of one instructor in one 7 h shift (45 min + buffers)
export const FILL_TARGET = { High: 5.5, Medium: 6, Low: 6, 'Very low': 6 } as const; // lessons per instructor we plan for (lower = more slack)

export type Level = 'High' | 'Medium' | 'Low' | 'Very low';

/** Revenue per lesson (school fee, GST-exclusive) = course price / lessons / 1.18. Fee and lessons are summed over enrolments so the mix is respected. */
export const revenuePerLesson = (feeSum: number, lessonSum: number, fallback: number) => (lessonSum > 0 ? feeSum / lessonSum / GST_DIVISOR : fallback);

/** Contribution margin = revenue - variable costs. */
export const contribution = (revenue: number, variableCost: number) => revenue - variableCost;

/** Estimated net profit = revenue - ALL costs (variable + fixed/mixed prorated per day). */
export const netProfit = (revenue: number, variableCost: number, fixedAndMixed: number) => revenue - variableCost - fixedAndMixed;

/** BreakEvenLessons = OperatingCost / (RevenuePerLesson - VariableCostPerLesson). Infinity when each lesson loses money. */
export function breakEvenLessons(operatingCost: number, revenuePerLesson: number, variableCostPerLesson: number) {
  const unit = revenuePerLesson - variableCostPerLesson;
  return unit <= 0 ? Infinity : operatingCost / unit;
}

export const level = (expected: number, capacity: number): Level => {
  const r = capacity > 0 ? expected / capacity : 0;
  return r >= 0.7 ? 'High' : r >= 0.45 ? 'Medium' : r >= 0.2 ? 'Low' : 'Very low';
};

const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sd = (a: number[]) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Share of a day's final demand that is normally already booked `ahead` days before (assumption: 95% on the day, -10 points per day, floor 35%). */
export const bookedShare = (ahead: number) => clamp(0.95 - 0.1 * ahead, 0.35, 0.95);

export type ForecastIn = { date: string; ahead: number; booked: number; history: number[]; allHistory: number[]; pipelinePerDay: number; revenuePerLesson: number };
/** Statistical forecast (no ML):
 *   baseline  = mean of the same weekday over the last weeks (falls back to the mean of all days)
 *   blended   = w * (booked / f) + (1 - w) * baseline  where f = bookedShare(ahead), w = 0.6 f: near-term days lean on bookings, far days on history
 *   expected  = max(booked, blended) + pipeline (enquiries x conversion + needs_reschedule lessons waiting for a new slot, spread over the horizon)
 *   confidence = history depth x stability (coefficient of variation) x lead time. */
export function forecastDay(i: ForecastIn) {
  const base = i.history.length >= 3 ? mean(i.history) : i.allHistory.length ? mean(i.allHistory) : i.booked;
  const f = bookedShare(i.ahead);
  const w = 0.6 * f;   // never trust bookings fully: bookings arrive late and the booked count can lag history
  const blended = w * (i.booked / f) + (1 - w) * base;
  const expected = Math.max(i.booked, blended) + i.pipelinePerDay;
  const cv = base > 0 ? sd(i.history) / base : 1;
  const depth = clamp(i.history.length / 8, 0, 1);
  const confidence = clamp(0.35 + 0.3 * depth + 0.2 * (1 - clamp(cv, 0, 1)) + 0.15 * (1 - i.ahead / 7), 0.2, 0.95);
  const spread = sd(i.history) || base * 0.25;
  return {
    date: i.date, booked_lessons: i.booked, expected_lessons: +expected.toFixed(1), low: +Math.max(i.booked, expected - spread).toFixed(1), high: +(expected + spread).toFixed(1),
    expected_revenue: Math.round(expected * i.revenuePerLesson), confidence: +confidence.toFixed(2),
    method: `${i.history.length} same-weekday samples + booked/${f.toFixed(2)} lead-time blend + pipeline ${i.pipelinePerDay.toFixed(1)}/day`,
  };
}

export type DayEcon = {
  expected: number; booked: number; instructors: number; vehiclesCar: number; vehiclesScooter: number; carShare: number;
  revenuePerLesson: { car: number; scooter: number }; varPerLesson: { car: number; scooter: number };
  instructorDailyPay: number; vehicleDailyShare: number;
};
/** Economics of operating a given fleet on one day. Incremental view: only costs that change if we activate/deactivate (instructor pay + vehicle share). */
export function dayEconomics(e: DayEcon) {
  const cap = e.instructors * LESSONS_PER_INSTRUCTOR;
  const served = Math.min(e.expected, cap);
  const nCar = served * e.carShare, nSc = served - nCar;
  const revenue = nCar * e.revenuePerLesson.car + nSc * e.revenuePerLesson.scooter;
  const variable = nCar * e.varPerLesson.car + nSc * e.varPerLesson.scooter;
  const operating = e.instructors * e.instructorDailyPay + (e.vehiclesCar + e.vehiclesScooter) * e.vehicleDailyShare;
  return { served, revenue, variable, contribution: revenue - variable, operating_cost: operating, incremental_contribution: revenue - variable - operating };
}

export type DayInput = {
  date: string; level: Level; expected: number; booked: number; fixedBooked: number;
  mandatoryInstructors: number; mandatoryVehicles: number; availableInstructors: number; availableVehicles: number;
  econ: Omit<DayEcon, 'expected' | 'booked' | 'instructors' | 'vehiclesCar' | 'vehiclesScooter'>;
  fullCostPerDay: number;     // fully allocated daily cost (fixed prorated), only used to show why "revenue < allocated cost" is NOT a reason to cancel
};
/** Recommends how many instructors/vehicles to activate for one day. NEVER recommends cancelling lessons. */
export function planDay(d: DayInput) {
  const demandForPlan = d.level === 'Very low' ? d.booked : Math.max(d.expected, d.booked);
  const fill = FILL_TARGET[d.level];
  let instructors = Math.ceil(demandForPlan / fill);
  if (d.expected >= 1 && instructors < 1) instructors = 1;   // keep one pair on standby for walk-in / trial bookings
  instructors = Math.max(instructors, d.mandatoryInstructors);
  instructors = Math.min(instructors, d.availableInstructors);
  const vehicles = Math.min(d.availableVehicles, Math.max(d.mandatoryVehicles, Math.ceil(instructors * 0.6)  /* morning and evening shifts share cars */));
  const vehiclesCar = Math.round(vehicles * d.econ.carShare), vehiclesScooter = vehicles - vehiclesCar;
  const econ = dayEconomics({ ...d.econ, expected: d.expected, booked: d.booked, instructors, vehiclesCar, vehiclesScooter });
  const fullFleet = dayEconomics({ ...d.econ, expected: d.expected, booked: d.booked, instructors: d.availableInstructors, vehiclesCar: Math.round(d.availableVehicles * d.econ.carShare), vehiclesScooter: d.availableVehicles - Math.round(d.availableVehicles * d.econ.carShare) });
  const action = d.level === 'High' ? 'activate_more' : d.level === 'Medium' ? 'consolidate' : d.level === 'Low' ? 'smaller_fleet' : 'committed_only_plus_productive';
  return {
    date: d.date, level: d.level, action, cancel_lessons: false as const,
    instructors_active: instructors, vehicles_active: vehicles, vehicles_car: vehiclesCar, vehicles_scooter: vehiclesScooter,
    ...econ,
    full_fleet_incremental_contribution: fullFleet.incremental_contribution,
    saving_vs_full_fleet: econ.incremental_contribution - fullFleet.incremental_contribution,
    allocated_cost_per_day: d.fullCostPerDay, allocated_profit: econ.revenue - econ.variable - d.fullCostPerDay,
  };
}

/** Rolling horizon: judges the 7 days together. A day with negative incremental contribution is still operated (confirmed bookings are preserved)
 *  and the explanation is the horizon total, never "this day's revenue < allocated cost". */
export function horizonSummary(days: ReturnType<typeof planDay>[]) {
  const tot = (k: 'revenue' | 'variable' | 'operating_cost' | 'incremental_contribution' | 'contribution' | 'allocated_profit') => days.reduce((a, x) => a + x[k], 0);
  const total = tot('incremental_contribution');
  return {
    revenue: Math.round(tot('revenue')), variable_cost: Math.round(tot('variable')), operating_cost: Math.round(tot('operating_cost')),
    contribution: Math.round(tot('contribution')), incremental_contribution: Math.round(total), allocated_profit: Math.round(tot('allocated_profit')),
    horizon_positive: total > 0,
    note: total > 0
      ? 'Positive incremental contribution over the 7-day horizon: low days are kept running at reduced fleet (no cancellations); they pay down fixed costs that are due anyway.'
      : 'Horizon incremental contribution is not positive: review pricing, marketing or fleet size. Confirmed bookings are still preserved.',
  };
}





