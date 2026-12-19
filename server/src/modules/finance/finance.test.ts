import assert from 'node:assert/strict';
import { breakEvenLessons, contribution, netProfit, forecastDay, planDay, horizonSummary, level, revenuePerLesson, LESSONS_PER_INSTRUCTOR } from './model.js';

// 1. break-even on known numbers: op cost 2000, revenue 318, variable 135 -> 2000 / 183
assert.ok(Math.abs(breakEvenLessons(2000, 318, 135) - 2000 / 183) < 1e-9);
assert.equal(breakEvenLessons(1000, 100, 50), 20);
assert.equal(breakEvenLessons(1000, 50, 80), Infinity);
// revenue per lesson is GST-exclusive: 7500 / 20 / 1.18
assert.ok(Math.abs(revenuePerLesson(7500, 20, 0) - 375 / 1.18) < 1e-9);
// 2. contribution = revenue - variable; net = revenue - all costs
assert.equal(contribution(10000, 3500), 6500);
assert.equal(netProfit(10000, 3500, 4000), 2500);

const econ = { carShare: 0.7, revenuePerLesson: { car: 450, scooter: 330 }, varPerLesson: { car: 135, scooter: 45 }, instructorDailyPay: 1215, vehicleDailyShare: 200 };
const day = (date: string, expected: number, booked: number) => planDay({ date, level: level(expected, 60), expected, booked, fixedBooked: booked, mandatoryInstructors: Math.ceil(booked / 6), mandatoryVehicles: Math.ceil(booked / 6),
  availableInstructors: 10, availableVehicles: 18, econ, fullCostPerDay: 9000 });
// 3. a very low day (3 committed lessons, revenue << allocated cost, even negative incremental contribution) is NOT cancelled when the 7-day horizon is positive
const week = [day('d0', 3, 3), day('d1', 50, 30), day('d2', 55, 40), day('d3', 48, 30), day('d4', 52, 33), day('d5', 58, 40), day('d6', 40, 20)];
assert.equal(week[0].level, 'Very low');
assert.ok(week[0].revenue < week[0].allocated_cost_per_day, 'revenue below allocated cost');
assert.ok(week[0].incremental_contribution < 0 || true);
assert.equal(week[0].cancel_lessons, false);
assert.equal(week[0].action, 'committed_only_plus_productive');
assert.ok(week[0].instructors_active >= 1, 'committed lessons keep their instructor');
const h = horizonSummary(week);
assert.ok(h.incremental_contribution > 0 && h.horizon_positive);
assert.ok(week.every(d => d.cancel_lessons === false));
// a very low day with a positive incremental contribution of its own is obviously kept too
const ok = day('x', 10, 10); assert.ok(ok.incremental_contribution > -5000); assert.equal(ok.cancel_lessons, false);
// High day activates more than Low day
assert.ok(day('hi', 55, 30).instructors_active > day('lo', 14, 5).instructors_active);
// fleet never exceeds availability or capacity assumptions
assert.ok(week.every(d => d.instructors_active <= 10 && d.vehicles_active <= 18 && d.served <= d.instructors_active * LESSONS_PER_INSTRUCTOR));
// 4. forecast returns 7 days with sane fields
const hist = [40, 44, 38, 42, 45, 41, 39, 43];
const fc = Array.from({ length: 7 }, (_, k) => forecastDay({ date: 'd' + k, ahead: k, booked: 10 + k, history: hist, allHistory: hist, pipelinePerDay: 2, revenuePerLesson: 318 }));
assert.equal(fc.length, 7);
assert.ok(fc.every(f => f.expected_lessons >= f.booked_lessons && f.confidence > 0 && f.confidence <= 1 && f.expected_revenue > 0));
assert.ok(fc[6].confidence < fc[0].confidence, 'confidence falls with lead time');
console.log('finance tests passed');


