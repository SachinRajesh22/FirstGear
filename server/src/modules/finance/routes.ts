import type { Express } from 'express';
import { z } from 'zod';
import { auth, STAFF } from '../../authz.js';
import { q, tx } from '../../db.js';
import { getSettings } from '../../settings.js';
import { HttpError } from '../../scheduler.js';
import { addDays, istDate, ymdIST } from '../../rules.js';
import {
  DAYS_PER_MONTH, LESSONS_PER_INSTRUCTOR, SHIFT_HOURS, PAID_HOURS, GST_DIVISOR, breakEvenLessons, forecastDay, level, planDay, horizonSummary, revenuePerLesson, bookedShare,
} from './model.js';

const dateRe = /^\d{4}-\d{2}-\d{2}$/;
const dow = (ymd: string) => new Date(ymd + 'T00:00:00Z').getUTCDay();
const r0 = (n: number) => Math.round(n);
const LIVE = `('scheduled','in_progress','completed','no_show')`;

// ---------- shared loaders ----------
type Rates = { rev: { car: number; scooter: number }; varc: { car: number; scooter: number }; settingsRev: any; monthlyTotal: number; schoolMonthly: number; vehMonthly: Map<number, number>; insMonthly: Map<number, number> };
async function loadRates(): Promise<Rates> {
  const s = await getSettings();
  const enr = await q(`SELECT c.vehicle_type t, sum(e.fee)::float fee, sum(e.lessons_total)::float les FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE NOT c.per_lesson AND e.status<>'cancelled' GROUP BY 1`);
  const f = (t: 'car' | 'scooter') => { const r = enr.find((x: any) => x.t === t); return revenuePerLesson(r?.fee ?? 0, r?.les ?? 0, s.revenue_per_lesson[t] / GST_DIVISOR); };
  const costs = await q(`SELECT * FROM operating_costs`);
  const varc = { car: 0, scooter: 0 };
  for (const c of costs.filter((c: any) => c.period === 'per_lesson')) {
    const a = Number(c.amount); const n = String(c.name);
    if (n.endsWith('_car')) varc.car += a; else if (n.endsWith('_scooter')) varc.scooter += a; else { varc.car += a; varc.scooter += a; }
  }
  const vehMonthly = new Map<number, number>(), insMonthly = new Map<number, number>(); let school = 0, total = 0;
  for (const c of costs.filter((c: any) => c.period === 'monthly')) {
    const a = Number(c.amount); total += a;
    if (c.vehicle_id) vehMonthly.set(c.vehicle_id, (vehMonthly.get(c.vehicle_id) ?? 0) + a);
    else if (c.instructor_id) insMonthly.set(c.instructor_id, (insMonthly.get(c.instructor_id) ?? 0) + a);
    else school += a;
  }
  return { rev: { car: f('car'), scooter: f('scooter') }, varc, settingsRev: s.revenue_per_lesson, monthlyTotal: total, schoolMonthly: school, vehMonthly, insMonthly };
}
const vehShare = (R: Rates, id: number) => (R.vehMonthly.get(id) ?? 0) / DAYS_PER_MONTH;
const avgVehShare = (R: Rates) => (R.vehMonthly.size ? [...R.vehMonthly.values()].reduce((a, b) => a + b, 0) / R.vehMonthly.size / DAYS_PER_MONTH : 0);

async function loadResources(date: string) {
  const [vehicles, instructors, leave, planned] = await Promise.all([
    q(`SELECT id,label,type,status,next_service_on::text,odometer_km,last_service_km,service_every_km,insurance_expiry::text,puc_expiry::text FROM vehicles WHERE status<>'retired' ORDER BY id`),
    q(`SELECT id,name,gender,shift,hourly_rate::float rate,qualifications,weekly_days FROM instructors WHERE active ORDER BY id`),
    q(`SELECT instructor_id FROM leave WHERE $1::date BETWEEN from_date AND to_date`, [date]),
    q(`SELECT vehicle_id FROM maintenance_records WHERE status='planned' AND scheduled_on=$1::date AND kind IN ('service','repair')`, [date]),
  ]);
  const onLeave = new Set(leave.map((l: any) => l.instructor_id)), inShop = new Set(planned.map((p: any) => p.vehicle_id));
  return {
    vehicles: vehicles.filter((v: any) => v.status === 'available' && !inShop.has(v.id)),
    allVehicles: vehicles, allInstructors: instructors,
    instructors: instructors.filter((i: any) => (i.weekly_days ?? []).includes(dow(date)) && !onLeave.has(i.id)),
  };
}

// ---------- break-even ----------
async function breakEven(date: string) {
  const [R, res, booked] = await Promise.all([loadRates(), loadResources(date), q(`SELECT instructor_id i, vehicle_id v, count(*)::int n FROM lessons WHERE start_ts >= $1 AND start_ts < $2 AND status IN ${LIVE} GROUP BY 1,2`, [istDate(date), istDate(addDays(date, 1))])]);
  const combos: any[] = [];
  for (const i of res.instructors) for (const v of res.vehicles) {
    if (!(i.qualifications ?? []).includes(v.type)) continue;
    const t = v.type as 'car' | 'scooter'; const pay = i.rate * PAID_HOURS; const vs = vehShare(R, v.id); const op = pay + vs;
    const be = breakEvenLessons(op, R.rev[t], R.varc[t]); const bk = booked.find((b: any) => b.i === i.id && b.v === v.id)?.n ?? 0;
    combos.push({ instructor_id: i.id, instructor: i.name, vehicle_id: v.id, vehicle: v.label, type: t, instructor_daily_pay: r0(pay), vehicle_daily_share: r0(vs), operating_cost: r0(op),
      revenue_per_lesson: r0(R.rev[t]), variable_cost_per_lesson: r0(R.varc[t]), unit_margin: r0(R.rev[t] - R.varc[t]),
      break_even_lessons: Number.isFinite(be) ? +be.toFixed(2) : null, capacity: LESSONS_PER_INSTRUCTOR, achievable: Number.isFinite(be) && be <= LESSONS_PER_INSTRUCTOR, booked_lessons: bk });
  }
  combos.sort((a, b) => (a.break_even_lessons ?? 99) - (b.break_even_lessons ?? 99));
  const mix = await q(`SELECT count(*) FILTER (WHERE v.type='car')::float c, count(*)::float n FROM lessons l JOIN vehicles v ON v.id=l.vehicle_id WHERE l.status='completed'`);
  const carShare = mix[0]?.n ? mix[0].c / mix[0].n : 0.7;
  const rpl = carShare * R.rev.car + (1 - carShare) * R.rev.scooter, vpl = carShare * R.varc.car + (1 - carShare) * R.varc.scooter;
  const dailyAll = R.monthlyTotal / DAYS_PER_MONTH; const fullBE = breakEvenLessons(dailyAll, rpl, vpl);
  return {
    date, formula: 'BreakEvenLessons = OperatingCost / (RevenuePerLesson - VariableCostPerLesson)',
    revenue_basis: { car: r0(R.rev.car), scooter: r0(R.rev.scooter), settings_default_gst_inclusive: R.settingsRev,
      note: 'Revenue per lesson = (course fee / lessons in course) / 1.18, i.e. the GST-exclusive school fee averaged over actual enrolments. The settings default (Rs 375 / 350) is GST-inclusive, so using it directly would overstate revenue by 18%.' },
    variable_cost_per_lesson: { car: r0(R.varc.car), scooter: r0(R.varc.scooter) },
    combos, combo_count: combos.length,
    best: combos[0] ?? null, worst: combos[combos.length - 1] ?? null,
    operating_vs_full: {
      operating: { description: 'Incremental operating break-even for one vehicle + instructor pair for one day: (instructor shift pay + vehicle EMI/insurance share) / unit margin.',
        avg_lessons_per_pair: combos.length ? +(combos.reduce((a, c) => a + (c.break_even_lessons ?? 0), 0) / combos.length).toFixed(2) : null },
      full_business: { daily_cost_all_monthly_items: r0(dailyAll), blended_revenue_per_lesson: r0(rpl), blended_variable_per_lesson: r0(vpl), break_even_lessons_per_day: Number.isFinite(fullBE) ? +fullBE.toFixed(1) : null,
        break_even_lessons_per_month: Number.isFinite(fullBE) ? Math.ceil(fullBE * DAYS_PER_MONTH) : null,
        description: 'Whole-school break-even: every monthly cost (rent, admin salaries, EMI, insurance, utilities, instructor pay) prorated to a day, divided by the blended unit margin.' },
      explanation: 'The operating break-even only asks whether activating one more pair for a day pays for itself. The full-business break-even must also cover rent, admin salaries and every EMI whether or not a pair runs, so it needs many more lessons per day across the whole school. A pair can clear its operating break-even and the school can still be below full break-even: that is why low days run on a reduced fleet instead of being cancelled, while the 7-day total is what must clear the full requirement.',
    },
  };
}

// ---------- forecast ----------
async function forecast(days = 7, from = ymdIST(new Date())) {
  const R = await loadRates();
  const end = addDays(from, days);
  const [bookedRows, hist, pipe, resched, mix] = await Promise.all([
    q(`SELECT (start_ts AT TIME ZONE 'Asia/Kolkata')::date::text d, count(*)::int n FROM lessons WHERE start_ts >= $1 AND start_ts < $2 AND status IN ('scheduled','in_progress','completed') GROUP BY 1`, [istDate(from), istDate(end)]),
    q(`SELECT (start_ts AT TIME ZONE 'Asia/Kolkata')::date::text d, count(*)::int n FROM lessons WHERE start_ts >= $1 AND start_ts < $2 AND status IN ('completed','no_show','late_cancelled') GROUP BY 1`, [istDate(addDays(from, -56)), istDate(from)]),
    q(`SELECT count(*)::int n FROM leads WHERE status IN ('new','contacted','trial_booked')`),
    q(`SELECT count(*)::int n FROM lessons WHERE status='needs_reschedule'`),
    q(`SELECT count(*) FILTER (WHERE v.type='car')::float c, count(*)::float n FROM lessons l JOIN vehicles v ON v.id=l.vehicle_id WHERE l.start_ts >= $1 AND l.status IN ('completed','scheduled')`, [istDate(addDays(from, -56))]),
  ]);
  const carShare = mix[0]?.n ? mix[0].c / mix[0].n : 0.7; const rpl = carShare * R.rev.car + (1 - carShare) * R.rev.scooter;
  const histMap = new Map(hist.map((h: any) => [h.d, h.n])); const bookedMap = new Map(bookedRows.map((b: any) => [b.d, b.n]));
  const histAll: { d: string; n: number }[] = []; for (let k = 1; k <= 56; k++) { const d = addDays(from, -k); histAll.push({ d, n: histMap.get(d) ?? 0 }); }
  // days before the school had any lessons would drag averages down: keep history from the first real day onward
  let firstReal = -1; histAll.forEach((h, i) => { if (h.n > 0) firstReal = i; });
  const hs = firstReal < 0 ? [] : histAll.slice(0, firstReal + 1);
  const pipelineTotal = pipe[0].n * 0.15 * 4 + resched[0].n * 0.9;   // 15% of open enquiries convert, ~4 lessons each in week one; most needs_reschedule lessons get rebooked
  const out = [];
  for (let k = 0; k < days; k++) {
    const d = addDays(from, k); const same = hs.filter(h => dow(h.d) === dow(d)).map(h => h.n);
    const f = forecastDay({ date: d, ahead: k, booked: bookedMap.get(d) ?? 0, history: same, allHistory: hs.map(h => h.n), pipelinePerDay: (pipelineTotal / days) * Math.min(1, (k + 1) / 4), revenuePerLesson: rpl });
    out.push({ ...f, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow(d)], booked_share_expected: +bookedShare(k).toFixed(2) });
  }
  return { from, days: out, car_share: +carShare.toFixed(2), revenue_per_lesson: r0(rpl), pipeline: { open_enquiries: pipe[0].n, needs_reschedule: resched[0].n, extra_lessons_over_horizon: +pipelineTotal.toFixed(1) } };
}

// ---------- fleet plan ----------
async function fleetPlan(from = ymdIST(new Date()), nDays = 7) {
  const [R, fc] = await Promise.all([loadRates(), forecast(nDays, from)]);
  const now = Date.now();
  const lessonsAll = await q(`SELECT l.id,l.instructor_id,l.vehicle_id,l.start_ts,l.end_ts,l.status,l.is_test_day,l.is_trial,le.name learner_name, v.type vtype, (l.start_ts AT TIME ZONE 'Asia/Kolkata')::date::text d
    FROM lessons l JOIN learners le ON le.id=l.learner_id LEFT JOIN vehicles v ON v.id=l.vehicle_id WHERE l.start_ts >= $1 AND l.start_ts < $2 AND l.status IN ${LIVE}`, [istDate(from), istDate(addDays(from, nDays))]);
  const [leadsDue, overdue, cleaned, trained, existingTasks, planned, svcCosts, allIns] = await Promise.all([
    q(`SELECT count(*)::int n FROM leads WHERE status IN ('new','contacted') AND follow_up_on <= CURRENT_DATE + 7`),
    q(`SELECT count(*)::int n FROM invoices WHERE status IN ('issued','part_paid') AND due_on < CURRENT_DATE`),
    q(`SELECT DISTINCT vehicle_id FROM maintenance_records WHERE kind='cleaning' AND COALESCE(done_on,scheduled_on) >= $1::date - 14`, [from]),
    q(`SELECT DISTINCT instructor_id FROM productive_tasks WHERE kind='training' AND date >= $1::date - 14 AND status<>'dropped'`, [from]),
    q(`SELECT date::text d, kind, vehicle_id, instructor_id FROM productive_tasks WHERE date >= $1 AND status<>'dropped'`, [from]),
    q(`SELECT vehicle_id, kind, scheduled_on::text d FROM maintenance_records WHERE status='planned'`),
    q(`SELECT v.type, avg(m.cost)::float c FROM maintenance_records m JOIN vehicles v ON v.id=m.vehicle_id WHERE m.kind='service' AND m.status='done' GROUP BY 1`),
    q(`SELECT id, hourly_rate::float rate FROM instructors WHERE active`),
  ]);
  const svcCost = (t: string) => svcCosts.find((x: any) => x.type === t)?.c ?? (t === 'car' ? 3000 : 1200);
  const cleanedSet = new Set(cleaned.map((c: any) => c.vehicle_id)), trainedSet = new Set(trained.map((t: any) => t.instructor_id));
  const used = new Set<string>();   // vehicle|kind already proposed in this plan
  const days: any[] = [];
  const avgVs = avgVehShare(R);
  const adminSlots = [`Follow up ${leadsDue[0].n} enquiries with due follow-ups`, `Chase ${overdue[0].n} overdue invoices`, 'Update learner records and reconcile fuel/maintenance bills'];
  const avgPay = allIns.length ? allIns.reduce((a: number, i: any) => a + i.rate, 0) / allIns.length * PAID_HOURS : 1215;

  for (let k = 0; k < nDays; k++) {
    const date = addDays(from, k); const f = fc.days[k]; const res = await loadResources(date);
    const dl = lessonsAll.filter((l: any) => l.d === date);
    // instructors with confirmed lessons are committed even if their weekly roster says off (e.g. Sunday bookings)
    for (const id of new Set<number>(dl.map((l: any) => l.instructor_id))) if (!res.instructors.some((i: any) => i.id === id)) { const i = res.allInstructors.find((x: any) => x.id === id); if (i) res.instructors.push(i); }
    const isFixed = (l: any) => l.status !== 'scheduled' || l.is_test_day || l.is_trial || new Date(l.start_ts).getTime() - now < 24 * 3600e3;
    const fixed = dl.filter(isFixed), flex = dl.filter((l: any) => !isFixed(l));
    const insIds = new Set(res.instructors.map((i: any) => i.id)), vehIds = new Set(res.vehicles.map((v: any) => v.id));
    const mandI = new Set<number>(fixed.map((l: any) => l.instructor_id).filter((x: number) => insIds.has(x))), mandV = new Set<number>(fixed.map((l: any) => l.vehicle_id).filter((x: number) => x && vehIds.has(x)));
    const capacity = res.instructors.length * LESSONS_PER_INSTRUCTOR; const lv = level(f.expected_lessons, capacity);
    const carShare = dl.length >= 5 ? dl.filter((l: any) => l.vtype === 'car').length / dl.length : fc.car_share;
    const fullCostPerDay = R.monthlyTotal / DAYS_PER_MONTH;
    const plan = planDay({ date, level: lv, expected: f.expected_lessons, booked: dl.length, fixedBooked: fixed.length, mandatoryInstructors: mandI.size, mandatoryVehicles: mandV.size,
      availableInstructors: res.instructors.length, availableVehicles: res.vehicles.length,
      econ: { carShare, revenuePerLesson: R.rev, varPerLesson: R.varc, instructorDailyPay: avgPay, vehicleDailyShare: avgVs }, fullCostPerDay });
    // kept set: mandatory first (confirmed bookings are preserved), then most-booked, then cheapest instructors / vehicles not due for service
    const cnt = (key: 'instructor_id' | 'vehicle_id', id: number) => dl.filter((l: any) => l[key] === id).length;
    const keptI = new Set<number>(mandI); [...res.instructors].sort((a: any, b: any) => cnt('instructor_id', b.id) - cnt('instructor_id', a.id) || a.rate - b.rate).forEach((i: any) => { if (keptI.size < plan.instructors_active) keptI.add(i.id); });
    const due = (v: any) => (v.next_service_on && v.next_service_on <= addDays(date, 14) ? 1 : 0) + (v.odometer_km - v.last_service_km >= v.service_every_km ? 1 : 0);
    const keptV = new Set<number>(mandV);
    for (const t of ['car', 'scooter'] as const) {
      const want = t === 'car' ? plan.vehicles_car : plan.vehicles_scooter; let have = [...keptV].filter(id => res.vehicles.find((v: any) => v.id === id)?.type === t).length;
      for (const v of [...res.vehicles].filter((v: any) => v.type === t).sort((a: any, b: any) => cnt('vehicle_id', b.id) - cnt('vehicle_id', a.id) || due(a) - due(b))) { if (have >= want) break; if (!keptV.has(v.id)) { keptV.add(v.id); have++; } }
    }
    const planV = keptV.size, planI = keptI.size;   // mandatory bookings can push the real number above the recommendation
    const inactiveV = res.vehicles.filter((v: any) => !keptV.has(v.id)), inactiveI = res.instructors.filter((i: any) => !keptI.has(i.id));
    // consent candidates: flexible lessons on deactivated resources, with a free kept pair if one exists
    const busy = (key: 'instructor_id' | 'vehicle_id', id: number, l: any) => dl.some((o: any) => o.id !== l.id && o[key] === id && new Date(o.start_ts) < new Date(l.end_ts) && new Date(o.end_ts) > new Date(l.start_ts));
    const shiftOK = (i: any, l: any) => { const h = new Date(new Date(l.start_ts).getTime() + 5.5 * 3600e3).getUTCHours(); return i.shift === 'morning' ? h < 13 : h >= 13; };
    const cands = flex.filter((l: any) => !keptI.has(l.instructor_id) || (l.vehicle_id && !keptV.has(l.vehicle_id))).map((l: any) => {
      const ti = res.instructors.find((i: any) => keptI.has(i.id) && shiftOK(i, l) && !busy('instructor_id', i.id, l) && (i.qualifications ?? []).includes(l.vtype));
      const tv = res.vehicles.find((v: any) => keptV.has(v.id) && v.type === l.vtype && !busy('vehicle_id', v.id, l));
      return { lesson_id: l.id, learner: l.learner_name, start_ts: l.start_ts, from_instructor_id: l.instructor_id, from_vehicle_id: l.vehicle_id,
        to_instructor_id: ti?.id ?? null, to_instructor: ti?.name ?? null, to_vehicle_id: tv?.id ?? null, to_vehicle: tv?.label ?? null,
        consent: 'consent required', note: ti && tv ? 'Move only if the learner agrees (WhatsApp offer); the booking stays as is until then.' : 'No free kept pair at this time: lesson stays where it is.' };
    });
    // productive work on Low / Very low days
    const productive: any[] = [];
    if (lv === 'Low' || lv === 'Very low') {
      const taken = (kind: string, vid?: number) => existingTasks.some((t: any) => t.kind === kind && t.vehicle_id === vid) || planned.some((p: any) => p.vehicle_id === vid && p.kind === kind);
      const cap = lv === 'Very low' ? 4 : 2;
      for (const v of [...inactiveV].filter((v: any) => due(v) > 0).sort((a: any, b: any) => due(b) - due(a) || String(a.next_service_on).localeCompare(String(b.next_service_on)))) {
        if (productive.filter(p => p.kind === 'service').length >= cap) break; if (used.has(v.id + '|service') || taken('service', v.id)) continue;
        used.add(v.id + '|service'); const kmSince = v.odometer_km - v.last_service_km;
        productive.push({ kind: 'service', vehicle_id: v.id, vehicle: v.label, title: `Service ${v.label}`, est_cost: r0(svcCost(v.type)), reason: `${v.next_service_on && v.next_service_on <= addDays(date, 14) ? `service due ${v.next_service_on}` : `${kmSince} km since last logged service (every ${v.service_every_km} km)`}; idle on a low day, so the downtime costs no lessons.` });
      }
      for (const v of inactiveV) {
        if (productive.some(p => p.kind === 'inspection')) break; const soon = [v.puc_expiry, v.insurance_expiry].filter(Boolean).sort()[0];
        if (soon && soon <= addDays(date, 30) && !used.has(v.id + '|inspection') && !taken('inspection', v.id)) { used.add(v.id + '|inspection'); productive.push({ kind: 'inspection', vehicle_id: v.id, vehicle: v.label, title: `Inspection / PUC for ${v.label}`, est_cost: 500, reason: `PUC or insurance expires ${soon}; renew on a day the car is idle.` }); }
      }
      const cv = inactiveV.find((v: any) => !cleanedSet.has(v.id) && !used.has(v.id + '|cleaning') && !taken('cleaning', v.id));
      if (cv) { used.add(cv.id + '|cleaning'); productive.push({ kind: 'cleaning', vehicle_id: cv.id, vehicle: cv.label, title: `Deep clean ${cv.label}`, est_cost: 250, reason: 'No cleaning logged in the last 14 days.' }); }
      for (const i of inactiveI.filter((i: any) => !trainedSet.has(i.id)).slice(0, lv === 'Very low' ? 3 : 1)) { trainedSet.add(i.id); productive.push({ kind: 'training', instructor_id: i.id, instructor: i.name, title: `Training: ${i.name}`, est_cost: 0, reason: 'Not rostered today: use for a defensive-driving / feedback refresher.' }); }
      const a = adminSlots.shift(); if (a) productive.push({ kind: 'admin', title: a, est_cost: 0, reason: 'Back-office work that is hard to fit on busy days.' });
    }
    const reason = `Expected ${f.expected_lessons} lessons (${f.booked_lessons} booked, confidence ${Math.round(f.confidence * 100)}%) = ${capacity ? Math.round(f.expected_lessons / capacity * 100) : 0}% of the ${capacity} lessons our ${res.instructors.length} rostered instructors can teach, so ${lv}. ` +
      ({ High: `Activate ${planI} instructors / ${planV} vehicles with slack for late bookings.`, Medium: `Consolidate onto ${planI} instructors / ${planV} vehicles (about 5-6 lessons each).`, Low: `Run a smaller fleet of ${planI} instructors / ${planV} vehicles.`, 'Very low': `Keep only committed lessons (${mandI.size} instructors / ${mandV.size} vehicles needed for confirmed bookings) and use the rest for productive work.` } as any)[lv] +
      ` Incremental contribution Rs ${r0(plan.incremental_contribution)} (Rs ${r0(plan.full_fleet_incremental_contribution)} with everyone rostered). No lessons are cancelled.` +
      (plan.incremental_contribution < 0 ? ' This day alone does not cover its instructor pay and vehicle share, but confirmed bookings are honoured and the 7-day total decides, not this day vs allocated cost.' : '');
    days.push({ ...plan, instructors_active: planI, vehicles_active: planV, recommended_instructors: plan.instructors_active, recommended_vehicles: plan.vehicles_active, weekday: f.weekday, expected_lessons: f.expected_lessons, booked_lessons: f.booked_lessons, expected_revenue: f.expected_revenue, confidence: f.confidence,
      capacity, flexible_lessons: flex.length, fixed_lessons: fixed.length, reason, kept_instructors: res.instructors.filter((i: any) => keptI.has(i.id)).map((i: any) => ({ id: i.id, name: i.name })),
      kept_vehicles: res.vehicles.filter((v: any) => keptV.has(v.id)).map((v: any) => ({ id: v.id, label: v.label })), idle_vehicles: inactiveV.map((v: any) => ({ id: v.id, label: v.label })), idle_instructors: inactiveI.map((i: any) => ({ id: i.id, name: i.name })),
      consent_candidates: cands, productive, expected_margin: r0(plan.incremental_contribution) });
  }
  const horizon = horizonSummary(days);
  const plannedPay = days.reduce((a, d) => a + d.instructors_active * avgPay, 0);
  const fixedNoInstr = (R.schoolMonthly + [...R.vehMonthly.values()].reduce((a, b) => a + b, 0)) / DAYS_PER_MONTH;
  const net = days.reduce((a, d) => a + d.revenue - d.variable, 0) - fixedNoInstr * nDays - plannedPay;
  return { from, nDays, days, horizon: { ...horizon, forecast_net_profit: r0(net), note_net: 'Net = revenue - variable - (rent, admin, EMI, insurance prorated) - instructor pay for rostered instructors only.' },
    policy: 'Never cancels lessons. Confirmed, near-term (<24h), test-day and trial bookings are fixed. Flexible lessons (scheduled, >24h away) are only listed as candidates and need learner consent.' };
}

// ---------- overview ----------
async function overview(period: string) {
  const today = ymdIST(new Date()); const n = period === 'today' ? 1 : period === 'week' ? 7 : 30; const from = addDays(today, -(n - 1)); const f = istDate(from), t = istDate(addDays(today, 1));
  const [R, fc, plan] = await Promise.all([loadRates(), forecast(7), fleetPlan(today, 7)]);
  const [byDay, lost, util, vehRows, insRows, oneoffs, maint, brk, areaRows, bookedToday, monthlyByCat, items] = await Promise.all([
    q(`SELECT (l.start_ts AT TIME ZONE 'Asia/Kolkata')::date::text d, count(*) FILTER (WHERE COALESCE(v.type,'car')='car')::int car, count(*) FILTER (WHERE v.type='scooter')::int scooter FROM lessons l LEFT JOIN vehicles v ON v.id=l.vehicle_id WHERE l.start_ts >= $1 AND l.start_ts < $2 AND l.status IN ('completed','in_progress') GROUP BY 1`, [f, t]),
    q(`SELECT l.status, count(*) FILTER (WHERE v.type='scooter')::int scooter, count(*) FILTER (WHERE COALESCE(v.type,'car')='car')::int car FROM lessons l LEFT JOIN vehicles v ON v.id=l.vehicle_id WHERE l.start_ts >= $1 AND l.start_ts < $2 AND l.status IN ('cancelled','late_cancelled','no_show') GROUP BY 1`, [f, t]),
    q(`SELECT l.vehicle_id v, l.instructor_id i, sum(EXTRACT(EPOCH FROM (l.end_ts-l.start_ts))/60)::float mins, count(*)::int n FROM lessons l WHERE l.start_ts >= $1 AND l.start_ts < $2 AND l.status IN ${LIVE} GROUP BY 1,2`, [f, t]),
    q(`SELECT id,label,type,status FROM vehicles WHERE status<>'retired' ORDER BY id`), q(`SELECT id,name,hourly_rate::float rate,weekly_days FROM instructors WHERE active ORDER BY id`),
    q(`SELECT category, amount::float amount, name FROM operating_costs WHERE period='one_off' AND incurred_on BETWEEN $1::date AND $2::date`, [from, today]),
    q(`SELECT vehicle_id, cost::float cost FROM maintenance_records WHERE status='done' AND done_on BETWEEN $1::date AND $2::date`, [from, today]),
    q(`SELECT vehicle_id, cost::float cost FROM breakdowns WHERE reported_at >= $1 AND reported_at < $2`, [f, t]),
    q(`SELECT regexp_replace(split_part(le.pickup_address, ',', 1), '^[0-9]+ ', '') area, v.type, count(*)::int n FROM lessons l JOIN learners le ON le.id=l.learner_id LEFT JOIN vehicles v ON v.id=l.vehicle_id WHERE l.start_ts >= $1 AND l.start_ts < $2 AND l.status IN ('completed','in_progress') GROUP BY 1,2`, [f, t]),
    q(`SELECT count(*)::int n FROM lessons WHERE start_ts >= $1 AND start_ts < $2 AND status='scheduled'`, [istDate(today), istDate(addDays(today, 1))]),
    q(`SELECT category, sum(amount)::float a FROM operating_costs WHERE period='monthly' GROUP BY 1`),
    q(`SELECT category, name, period, sum(amount)::float amt FROM operating_costs GROUP BY 1,2,3 ORDER BY 1,2`),
  ]);
  const days: any[] = []; const tot = { rev: 0, varc: 0, lessons: 0 };
  const mFixed = monthlyByCat.find((x: any) => x.category === 'fixed')?.a ?? 0, mMixed = monthlyByCat.find((x: any) => x.category === 'mixed')?.a ?? 0;
  const oneFixed = oneoffs.filter((o: any) => o.category === 'fixed').reduce((a: number, o: any) => a + o.amount, 0), oneMixed = oneoffs.filter((o: any) => o.category !== 'fixed').reduce((a: number, o: any) => a + o.amount, 0);
  const maintCost = maint.reduce((a: number, m: any) => a + m.cost, 0) + brk.reduce((a: number, m: any) => a + m.cost, 0);
  for (let k = 0; k < n; k++) {
    const d = addDays(from, k); const r = byDay.find((x: any) => x.d === d) ?? { car: 0, scooter: 0 };
    const rev = r.car * R.rev.car + r.scooter * R.rev.scooter, varc = r.car * R.varc.car + r.scooter * R.varc.scooter, fixedDay = (mFixed + mMixed) / DAYS_PER_MONTH;
    days.push({ date: d, lessons: r.car + r.scooter, revenue: r0(rev), variable_cost: r0(varc), contribution: r0(rev - varc), fixed_cost: r0(fixedDay), net_profit: r0(rev - varc - fixedDay) });
    tot.rev += rev; tot.varc += varc; tot.lessons += r.car + r.scooter;
  }
  const fixedPart = mFixed * n / DAYS_PER_MONTH + oneFixed, mixedPart = mMixed * n / DAYS_PER_MONTH + oneMixed + maintCost;
  const totalCost = tot.varc + fixedPart + mixedPart; const net = tot.rev - totalCost;
  let vAvail = 0, iAvail = 0;
  for (let k = 0; k < n; k++) { const d = addDays(from, k); vAvail += vehRows.filter((v: any) => v.status !== 'broken_down').length * 14 * 60; iAvail += insRows.filter((i: any) => (i.weekly_days ?? []).includes(dow(d))).length * SHIFT_HOURS * 60; }
  const iMins = (id: number) => util.filter((u: any) => u.i === id).reduce((a: number, u: any) => a + u.mins, 0), vMins = (id: number) => util.filter((u: any) => u.v === id).reduce((a: number, u: any) => a + u.mins, 0);
  const allMins = util.reduce((a: number, u: any) => a + u.mins, 0);
  const vehicles = vehRows.map((v: any) => {
    const les = util.filter((u: any) => u.v === v.id).reduce((a: number, u: any) => a + u.n, 0); const t2 = v.type as 'car' | 'scooter';
    const direct = (R.vehMonthly.get(v.id) ?? 0) * n / DAYS_PER_MONTH + les * R.varc[t2] + maint.filter((m: any) => m.vehicle_id === v.id).reduce((a: number, m: any) => a + m.cost, 0) + brk.filter((m: any) => m.vehicle_id === v.id).reduce((a: number, m: any) => a + m.cost, 0);
    const rev = les * R.rev[t2]; return { id: v.id, label: v.label, type: v.type, lessons: les, revenue: r0(rev), cost: r0(direct), cost_per_lesson: les ? r0(direct / les) : null, margin: r0(rev - direct), utilisation: +Math.min(1, vMins(v.id) / (14 * 60 * n)).toFixed(2) };
  });
  const instructors = insRows.map((i: any) => { const hrs = iMins(i.id) / 60; const d2 = Array.from({ length: n }, (_, k) => addDays(from, k)).filter(d => (i.weekly_days ?? []).includes(dow(d))).length;
    return { id: i.id, name: i.name, hours: +hrs.toFixed(1), pay_cost: r0((R.insMonthly.get(i.id) ?? 0) * n / DAYS_PER_MONTH), utilisation: d2 ? +Math.min(1, hrs / (d2 * SHIFT_HOURS)).toFixed(2) : 0 }; });
  const areaMap = new Map<string, { area: string; lessons: number; revenue: number; variable: number }>();
  for (const a of areaRows) { const key = a.area || 'Unknown'; const e = areaMap.get(key) ?? { area: key, lessons: 0, revenue: 0, variable: 0 }; const t2 = (a.type ?? 'car') as 'car' | 'scooter'; e.lessons += a.n; e.revenue += a.n * R.rev[t2]; e.variable += a.n * R.varc[t2]; areaMap.set(key, e); }
  const areas = [...areaMap.values()].map(a => ({ ...a, revenue: r0(a.revenue), variable: r0(a.variable), contribution: r0(a.revenue - a.variable), cost_per_lesson: a.lessons ? r0(a.variable / a.lessons) : null })).sort((a, b) => b.contribution - a.contribution);
  const lostRows = lost.map((l: any) => ({ status: l.status, lessons: l.car + l.scooter, revenue: r0(l.car * R.rev.car + l.scooter * R.rev.scooter) }));
  const rplB = tot.lessons ? tot.rev / tot.lessons : R.rev.car * 0.7 + R.rev.scooter * 0.3, vplB = tot.lessons ? tot.varc / tot.lessons : R.varc.car * 0.7 + R.varc.scooter * 0.3;
  const dailyFull = R.monthlyTotal / DAYS_PER_MONTH; const be = breakEvenLessons(dailyFull, rplB, vplB); const week = days.slice(-7);
  return {
    period, from, to: today, days,
    kpi: { revenue: r0(tot.rev), variable_cost: r0(tot.varc), contribution_margin: r0(tot.rev - tot.varc), fixed_and_mixed_cost: r0(fixedPart + mixedPart), operating_costs: r0(totalCost), net_profit: r0(net), lessons: tot.lessons,
      cost_per_lesson: tot.lessons ? r0(totalCost / tot.lessons) : null, revenue_per_lesson: r0(rplB), variable_cost_per_lesson: r0(vplB), contribution_per_lesson: r0(rplB - vplB),
      vehicle_utilisation: vAvail ? +Math.min(1, allMins / vAvail).toFixed(3) : 0, instructor_utilisation: iAvail ? +Math.min(1, allMins / iAvail).toFixed(3) : 0, booked_today: bookedToday[0].n },
    weekly: { revenue: week.reduce((a, d) => a + d.revenue, 0), contribution: week.reduce((a, d) => a + d.contribution, 0), net_profit: week.reduce((a, d) => a + d.net_profit, 0), lessons: week.reduce((a, d) => a + d.lessons, 0) },
    break_even: { lessons_per_day: Number.isFinite(be) ? +be.toFixed(1) : null, lessons_per_month: Number.isFinite(be) ? Math.ceil(be * DAYS_PER_MONTH) : null, actual_lessons_per_day: +(tot.lessons / n).toFixed(1), met: Number.isFinite(be) && tot.lessons / n >= be,
      daily_cost: r0(dailyFull), note: 'Full-business break-even (all monthly costs prorated). The pair-level operating break-even is at /api/finance/breakeven.' },
    cost_breakdown: { fixed: r0(fixedPart), variable: r0(tot.varc), mixed: r0(mixedPart),
      items: items.filter((x: any) => x.period !== 'per_lesson').map((x: any) => ({ category: x.category, name: x.name, period: x.period, amount_in_window: r0(x.period === 'monthly' ? x.amt * n / DAYS_PER_MONTH : x.amt) })) },
    lost_revenue: { total: lostRows.reduce((a: number, l: any) => a + l.revenue, 0), lessons: lostRows.reduce((a: number, l: any) => a + l.lessons, 0), by_status: lostRows,
      note: "Lessons x GST-exclusive revenue per lesson. Late cancels and no-shows still use up the learner's lesson counter, so part of this is recovered; plain cancellations free the slot and can be refilled." },
    vehicles, instructors, areas,
    forecast: { days: fc.days.map((d: any) => ({ date: d.date, weekday: d.weekday, booked: d.booked_lessons, expected: d.expected_lessons, low: d.low, high: d.high, revenue: d.expected_revenue, confidence: d.confidence })), profitability: plan.horizon, car_share: fc.car_share, revenue_per_lesson: fc.revenue_per_lesson, variable_per_lesson: { car: r0(R.varc.car), scooter: r0(R.varc.scooter) } },
    plan_today: plan.days[0]?.action ?? null,
  };
}

// ---------- routes ----------
const costSchema = z.object({ category: z.enum(['fixed', 'variable', 'mixed']), name: z.string().min(1), amount: z.number().nonnegative(), period: z.enum(['monthly', 'per_lesson', 'one_off']),
  vehicle_id: z.number().int().nullish(), instructor_id: z.number().int().nullish(), incurred_on: z.string().regex(dateRe).optional(), note: z.string().nullish() });
const mSchema = z.object({ vehicle_id: z.number().int(), kind: z.enum(['service', 'repair', 'inspection', 'cleaning']), scheduled_on: z.string().regex(dateRe).nullish(), done_on: z.string().regex(dateRe).nullish(), cost: z.number().nonnegative().optional(), note: z.string().nullish(), status: z.enum(['planned', 'done']).optional() });

export default function mount(app: Express) {
  const A = auth(...STAFF);
  app.get('/api/finance/overview', A, async (req, res) => { const p = String(req.query.period ?? 'week'); if (!['today', 'week', 'month'].includes(p)) throw new HttpError(400, 'period must be today|week|month'); res.json(await overview(p)); });
  app.get('/api/finance/breakeven', A, async (req, res) => { const d = String(req.query.date ?? ymdIST(new Date())); if (!dateRe.test(d)) throw new HttpError(400, 'date must be YYYY-MM-DD'); res.json(await breakEven(d)); });
  app.get('/api/finance/forecast', A, async (_req, res) => res.json(await forecast(7)));
  app.get('/api/finance/fleet-plan', A, async (req, res) => { const d = String(req.query.date ?? ymdIST(new Date())); if (!dateRe.test(d)) throw new HttpError(400, 'date must be YYYY-MM-DD'); res.json(await fleetPlan(d, 7)); });
  app.post('/api/finance/fleet-plan/apply', A, async (req, res) => {
    const from = String(req.body?.date ?? ymdIST(new Date())); if (!dateRe.test(from)) throw new HttpError(400, 'date must be YYYY-MM-DD');
    const [plan, fc] = await Promise.all([fleetPlan(from, 7), forecast(7, from)]);
    const ids = await tx(async c => {
      await c.query(`UPDATE fleet_plans SET status='superseded' WHERE for_date >= $1::date AND for_date < $1::date + 7 AND status<>'superseded'`, [from]);
      await c.query(`DELETE FROM demand_forecasts WHERE for_date >= $1::date AND for_date < $1::date + 7`, [from]);
      const out: number[] = [];
      for (const d of plan.days) {
        const { rows: [r] } = await c.query(`INSERT INTO fleet_plans(for_date,vehicles_active,instructors_active,reason,expected_margin,status,demand_level,detail) VALUES($1,$2,$3,$4,$5,'applied',$6,$7) RETURNING id`,
          [d.date, d.vehicles_active, d.instructors_active, d.reason, d.expected_margin, d.level, JSON.stringify({ action: d.action, kept_instructors: d.kept_instructors, kept_vehicles: d.kept_vehicles, consent_candidates: d.consent_candidates.length, productive: d.productive.length })]);
        out.push(r.id);
      }
      for (const f of fc.days) await c.query(`INSERT INTO demand_forecasts(for_date,expected_lessons,expected_revenue,confidence,method) VALUES($1,$2,$3,$4,$5)`, [f.date, f.expected_lessons, f.expected_revenue, f.confidence, f.method]);
      return out;
    });
    res.status(201).json({ stored: ids.length, plan_ids: ids, lessons_cancelled: 0, lessons_moved: 0, consent_candidates: plan.days.reduce((a, d) => a + d.consent_candidates.length, 0), message: 'Plan stored. No lessons were cancelled or moved; consent-required candidates stay listed for the scheduler / WhatsApp flow.' });
  });
  app.get('/api/finance/plans', A, async (_req, res) => res.json(await q(`SELECT id,for_date::text,vehicles_active,instructors_active,reason,expected_margin::float,status,demand_level,created_at FROM fleet_plans ORDER BY created_at DESC, for_date LIMIT 50`)));

  app.get('/api/finance/costs', A, async (_req, res) => {
    const rows = await q(`SELECT c.id,c.category,c.name,c.amount::float,c.period,c.vehicle_id,c.instructor_id,c.incurred_on::text,c.note,v.label vehicle,i.name instructor FROM operating_costs c LEFT JOIN vehicles v ON v.id=c.vehicle_id LEFT JOIN instructors i ON i.id=c.instructor_id ORDER BY c.category,c.name,c.id`);
    const sum = (cat: string) => rows.filter((r: any) => r.category === cat && r.period === 'monthly').reduce((a: number, r: any) => a + r.amount, 0);
    res.json({ items: rows, monthly_totals: { fixed: sum('fixed'), mixed: sum('mixed') } });
  });
  app.post('/api/finance/costs', A, async (req, res) => { const b = costSchema.parse(req.body);
    const [r] = await q(`INSERT INTO operating_costs(category,name,amount,period,vehicle_id,instructor_id,incurred_on,note) VALUES($1,$2,$3,$4,$5,$6,COALESCE($7::date,CURRENT_DATE),$8) RETURNING *`, [b.category, b.name, b.amount, b.period, b.vehicle_id ?? null, b.instructor_id ?? null, b.incurred_on ?? null, b.note ?? null]); res.status(201).json(r); });
  app.delete('/api/finance/costs/:id', A, async (req, res) => { const r = await q('DELETE FROM operating_costs WHERE id=$1 RETURNING id', [req.params.id]); if (!r.length) throw new HttpError(404, 'Cost not found'); res.json({ deleted: r[0].id }); });

  app.get('/api/finance/maintenance', A, async (req, res) => {
    const st = req.query.status ? String(req.query.status) : null;
    res.json(await q(`SELECT m.id,m.vehicle_id,v.label vehicle,m.kind,m.scheduled_on::text,m.done_on::text,m.cost::float,m.note,m.status FROM maintenance_records m JOIN vehicles v ON v.id=m.vehicle_id WHERE ($1::text IS NULL OR m.status=$1) ORDER BY m.status DESC, COALESCE(m.scheduled_on,m.done_on) DESC LIMIT 200`, [st]));
  });
  app.post('/api/finance/maintenance', A, async (req, res) => { const b = mSchema.parse(req.body);
    const [v] = await q('SELECT id FROM vehicles WHERE id=$1', [b.vehicle_id]); if (!v) throw new HttpError(404, 'Vehicle not found');
    const status = b.status ?? (b.done_on ? 'done' : 'planned');
    const [r] = await q(`INSERT INTO maintenance_records(vehicle_id,kind,scheduled_on,done_on,cost,note,status) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [b.vehicle_id, b.kind, b.scheduled_on ?? null, b.done_on ?? null, b.cost ?? 0, b.note ?? null, status]); res.status(201).json(r); });
  app.patch('/api/finance/maintenance/:id', A, async (req, res) => {
    const b = mSchema.partial().omit({ vehicle_id: true }).parse(req.body); const [cur] = await q('SELECT * FROM maintenance_records WHERE id=$1', [req.params.id]); if (!cur) throw new HttpError(404, 'Record not found');
    const done = b.status === 'done' || (!!b.done_on && b.status !== 'planned'); const doneOn = done ? (b.done_on ?? cur.done_on ?? ymdIST(new Date())) : null;
    const [r] = await q(`UPDATE maintenance_records SET kind=COALESCE($2,kind), scheduled_on=COALESCE($3::date,scheduled_on), done_on=$4::date, cost=COALESCE($5,cost), note=COALESCE($6,note), status=$7 WHERE id=$1 RETURNING *`,
      [req.params.id, b.kind ?? null, b.scheduled_on ?? null, doneOn, b.cost ?? null, b.note ?? null, done ? 'done' : (b.status ?? cur.status)]);
    if (done) {
      if (r.kind === 'service') await q(`UPDATE vehicles SET next_service_on=($2::date + 90), last_service_km=odometer_km WHERE id=$1`, [r.vehicle_id, doneOn]);   // servicing resets the service clock
      await q(`UPDATE productive_tasks SET status='done' WHERE maintenance_id=$1`, [r.id]);
    }
    res.json(r);
  });

  // schedule a suggested productive task (vehicle jobs also create a planned maintenance record)
  app.post('/api/finance/productive-tasks', A, async (req, res) => {
    const b = z.object({ date: z.string().regex(dateRe), kind: z.enum(['service', 'inspection', 'cleaning', 'training', 'admin']), vehicle_id: z.number().int().nullish(), instructor_id: z.number().int().nullish(), reason: z.string().nullish(), est_cost: z.number().nonnegative().optional() }).parse(req.body);
    const out = await tx(async c => {
      let mid: number | null = null;
      if (b.vehicle_id && ['service', 'inspection', 'cleaning'].includes(b.kind)) {
        const { rows: [m] } = await c.query(`INSERT INTO maintenance_records(vehicle_id,kind,scheduled_on,cost,note,status) VALUES($1,$2,$3,$4,$5,'planned') RETURNING id`, [b.vehicle_id, b.kind, b.date, b.est_cost ?? 0, b.reason ?? 'Scheduled from low-demand day plan']); mid = m.id;
      }
      const { rows: [t] } = await c.query(`INSERT INTO productive_tasks(date,kind,vehicle_id,instructor_id,reason,maintenance_id) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [b.date, b.kind, b.vehicle_id ?? null, b.instructor_id ?? null, b.reason ?? null, mid]);
      return t;
    });
    res.status(201).json(out);
  });
  app.get('/api/finance/productive-tasks', A, async (_req, res) => res.json(await q(`SELECT t.id,t.date::text,t.kind,t.vehicle_id,t.instructor_id,t.reason,t.status,v.label vehicle,i.name instructor FROM productive_tasks t LEFT JOIN vehicles v ON v.id=t.vehicle_id LEFT JOIN instructors i ON i.id=t.instructor_id ORDER BY t.date DESC LIMIT 100`)));
}



