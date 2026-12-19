import { q } from '../../db.js';
import { roadKm, travelMinutes, SCHOOL } from '../../geo.js';
import { addDays, istDate, ymdIST } from '../../rules.js';
import { opsSettings } from './config.js';

const BUSY = new Set(['scheduled', 'in_progress', 'completed', 'no_show']);
const coord = (r: any) => (r?.lat != null && r?.lng != null ? { lat: +r.lat, lng: +r.lng } : SCHOOL);
const toH = (s: string) => +s.slice(0, 2) + +s.slice(3) / 60;
const PERIODS: Record<string, number> = { today: 1, '7d': 7, week: 7, '14d': 14, '30d': 30, month: 30 };

export function periodRange(period = '7d', now = new Date()) {
  const days = PERIODS[period]; if (!days) throw Object.assign(new Error('period must be one of ' + Object.keys(PERIODS).join(', ')), { status: 400 });
  const today = ymdIST(now), from = istDate(addDays(today, -(days - 1))), to = istDate(addDays(today, 1));
  return { days, from, to, prevFrom: istDate(addDays(today, -(2 * days - 1))), prevTo: from, today };
}

type Raw = Record<string, any>;

async function compute(from: Date, to: Date, days: number, st: any, now: Date): Promise<Raw> {
  const fromYmd = ymdIST(from), toYmd = ymdIST(new Date(to.getTime() - 1));
  const [lessons, instr, vehs, leaves, recov, changes, costs] = await Promise.all([
    q(`SELECT l.id,l.status,l.vehicle_id,l.instructor_id,l.start_ts,l.end_ts,l.is_extra, le.lat,le.lng, le.preferred_instructor_gender AS pref, i.gender AS ig, i.hourly_rate::float AS rate,
        e.primary_instructor_id, e.created_at AS enr_at, co.vehicle_type,
        (SELECT min(z.start_ts) FROM lessons z WHERE z.enrollment_id=l.enrollment_id AND z.status IN ('scheduled','in_progress','completed','no_show')) AS first_start
       FROM lessons l JOIN learners le ON le.id=l.learner_id JOIN instructors i ON i.id=l.instructor_id JOIN enrollments e ON e.id=l.enrollment_id JOIN courses co ON co.code=e.course_code
       WHERE l.start_ts >= $1 AND l.start_ts < $2`, [from, to]),
    q(`SELECT id, shift, weekly_days FROM instructors WHERE active`),
    q(`SELECT count(*)::int n FROM vehicles WHERE status='available'`),
    q(`SELECT instructor_id, from_date::text f, to_date::text t FROM leave WHERE to_date >= $1::date AND from_date <= $2::date`, [fromYmd, toYmd]),
    q(`SELECT count(*)::int total, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM lessons y WHERE y.status IN ('scheduled','in_progress','completed','no_show') AND y.created_at >= c.cancelled_at
        AND (y.instructor_id=c.instructor_id OR y.vehicle_id=c.vehicle_id) AND y.start_ts < c.end_ts AND y.end_ts > c.start_ts))::int refilled
       FROM lessons c WHERE c.status='cancelled' AND c.start_ts >= $1 AND c.start_ts < $2`, [from, to]),
    q(`SELECT count(DISTINCT lesson_id)::int n FROM change_log WHERE created_at >= $1 AND created_at < $2 AND action <> 'student_cancel'`, [from, to]),
    q(`SELECT COALESCE(sum(amount),0)::float s FROM vehicle_costs WHERE on_date >= $1::date AND on_date <= $2::date AND kind IN ('service','repair','fine')`, [fromYmd, toYmd]),
  ]);
  const isBusy = (l: any) => BUSY.has(l.status);
  const past = lessons.filter((l: any) => new Date(l.start_ts) < now);
  const completed = past.filter((l: any) => l.status === 'completed').length;
  const closed = past.filter((l: any) => ['completed', 'cancelled', 'late_cancelled', 'no_show', 'needs_reschedule'].includes(l.status)).length;
  const busy = lessons.filter(isBusy), mins = (l: any) => (new Date(l.end_ts).getTime() - new Date(l.start_ts).getTime()) / 60e3;
  const busyMin = busy.reduce((a: number, l: any) => a + mins(l), 0);
  // capacity
  let opDays = 0, iMin = 0;
  for (let d = 0; d < days; d++) {
    const ymd = addDays(fromYmd, d), dow = new Date(ymd + 'T00:00:00Z').getUTCDay(); if (!(st.operating_days as number[]).includes(dow)) continue; opDays++;
    for (const i of instr) { if (!(i.weekly_days as number[]).includes(dow)) continue; if (leaves.some((l: any) => l.instructor_id === i.id && l.f <= ymd && l.t >= ymd)) continue;
      const [s, e] = (st.shifts as any)[i.shift]; iMin += (toH(e) - toH(s)) * 60; }
  }
  const vMin = vehs[0].n * (toH(st.day_end) - toH(st.day_start)) * 60 * opDays;
  const avgLen = busy.length ? busyMin / busy.length : 45;
  const usable = Math.floor(Math.min(iMin, vMin) / avgLen);
  // empty travel between consecutive lessons of the same car on the same day
  let emptyKm = 0, legs = 0, tightLegs = 0; const byCar = new Map<string, any[]>();
  for (const l of busy.filter((x: any) => x.vehicle_id)) { const k = `${l.vehicle_id}|${ymdIST(new Date(l.start_ts))}`; (byCar.get(k) ?? byCar.set(k, []).get(k)!).push(l); }
  for (const arr of byCar.values()) { arr.sort((a, b) => +new Date(a.start_ts) - +new Date(b.start_ts)); for (let i = 1; i < arr.length; i++) { emptyKm += roadKm(coord(arr[i - 1]), coord(arr[i])); legs++;
    if ((+new Date(arr[i].start_ts) - +new Date(arr[i - 1].end_ts)) / 60e3 < travelMinutes(coord(arr[i - 1]), coord(arr[i])) + st.pickup_buffer_minutes) tightLegs++; } }
  // waiting
  const firsts = busy.filter((l: any) => +new Date(l.start_ts) === +new Date(l.first_start));
  const waits = firsts.map((l: any) => Math.max(0, (+new Date(l.start_ts) - +new Date(l.enr_at)) / 86400e3));
  // preference
  const live = lessons.filter((l: any) => !['cancelled'].includes(l.status));
  const prefL = live.filter((l: any) => l.pref), contL = live.filter((l: any) => l.primary_instructor_id);
  const prefOk = prefL.filter((l: any) => l.pref === l.ig).length + contL.filter((l: any) => l.primary_instructor_id === l.instructor_id).length;
  const prefN = prefL.length + contL.length;
  // money
  const real = lessons.filter((l: any) => new Date(l.start_ts) < now && ['completed', 'no_show', 'late_cancelled'].includes(l.status));
  const rev = real.reduce((a: number, l: any) => a + Number(st.revenue_per_lesson[l.vehicle_type] ?? 0), 0);
  const worked = real.filter((l: any) => l.status !== 'late_cancelled');
  const vc = st.variable_cost_per_lesson, varCost = worked.reduce((a: number, l: any) => a + Number(vc['fuel_' + l.vehicle_type] ?? 0) + Number(vc['wear_' + l.vehicle_type] ?? 0) + (l.rate * mins(l)) / 60, 0);
  const margin = rev - varCost, fixed = (Object.values(st.fixed_costs_monthly) as number[]).reduce((a, b) => a + Number(b), 0) * (days / 30);
  const fillN = busy.length;
  return {
    completion: closed ? completed / closed : null,
    slot_fill: usable ? Math.min(1, fillN / usable) : null,
    waiting_days: waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : null,
    instructor_util: iMin ? Math.min(1, busyMin / iMin) : null,
    vehicle_util: vMin ? Math.min(1, busyMin / vMin) : null,
    empty_km: legs ? emptyKm / legs : null,
    recovery: recov[0].total ? recov[0].refilled / recov[0].total : null,
    preference: prefN ? prefOk / prefN : null,
    stability: lessons.filter((l: any) => l.status !== 'cancelled').length ? 1 - Math.min(1, changes[0].n / lessons.filter((l: any) => l.status !== 'cancelled').length) : null,
    margin: real.length ? Math.round(margin) : null,
    margin_pct: rev ? margin / rev : null,
    net_profit: real.length ? Math.round(margin - fixed - costs[0].s) : null,
    _detail: { lessons: lessons.length, completed, closed, busyLessons: busy.length, usableSlots: usable, emptyKmTotal: Math.round(emptyKm * 10) / 10, legs, tightLegs, revenue: Math.round(rev), variableCost: Math.round(varCost), fixedCost: Math.round(fixed), prefN, prefOk, refilled: recov[0].refilled, cancelled: recov[0].total, changed: changes[0].n, firstLessons: waits.length },
  } as Raw;
}

async function testReadiness() {
  const rows = await q(`SELECT li.learner_id, e.lessons_total, (SELECT count(*) FROM lessons l WHERE l.enrollment_id=e.id AND l.status='completed' AND NOT l.is_trial)::int done
    FROM licences li JOIN LATERAL (SELECT * FROM enrollments WHERE learner_id=li.learner_id ORDER BY id DESC LIMIT 1) e ON true
    WHERE li.test_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 14 AND li.stage IN ('test_booked','ll_issued')`);
  const ready = rows.filter((r: any) => r.done >= Math.ceil(r.lessons_total * 0.8)).length;
  return { value: rows.length ? ready / rows.length : null, total: rows.length, ready };
}

type Def = { key: string; label: string; unit: '%' | '₹' | 'km' | 'days'; higher: boolean; target: number; read: (r: Raw) => number | null; say: (v: number, t: number, d: any) => string };
const pct = (v: number) => `${Math.round(v * 100)}%`;
const DEFS: Def[] = [
  { key: 'completion', label: 'Lesson completion rate', unit: '%', higher: true, target: 0.9, read: r => r.completion, say: (v, t, d) => `${d.completed} of ${d.closed} finished lessons were completed; ${v >= t ? 'on target' : 'cancellations and no-shows are dragging it down'}.` },
  { key: 'slot_fill', label: 'Slot fill rate', unit: '%', higher: true, target: 0.7, read: r => r.slot_fill, say: (v, t, d) => `${d.busyLessons} bookings against ${d.usableSlots} usable slots; ${v >= t ? 'healthy demand' : 'spare capacity: consider smaller fleet or promotions'}.` },
  { key: 'waiting_days', label: 'Avg student waiting time', unit: 'days', higher: false, target: 5, read: r => r.waiting_days, say: (v, t) => `Learners wait ${v.toFixed(1)} days from enrolment to first lesson; ${v <= t ? 'within target' : 'too slow, add early slots'}.` },
  { key: 'instructor_util', label: 'Instructor utilisation', unit: '%', higher: true, target: 0.65, read: r => r.instructor_util, say: v => `Instructors teach ${pct(v)} of their working time${v < 0.5 ? '; lots of idle time' : v > 0.85 ? '; close to burn-out levels' : ''}.` },
  { key: 'vehicle_util', label: 'Vehicle utilisation', unit: '%', higher: true, target: 0.45, read: r => r.vehicle_util, say: v => `Cars are in lessons ${pct(v)} of operating hours${v < 0.3 ? '; fleet is bigger than demand needs' : ''}.` },
  { key: 'empty_km', label: 'Empty travel per lesson', unit: 'km', higher: false, target: 3, read: r => r.empty_km, say: (v, t, d) => `${v.toFixed(1)} km between consecutive pickups (${d.emptyKmTotal} km over ${d.legs} legs); ${d.tightLegs} leg(s) are tighter than travel + buffer.` },
  { key: 'recovery', label: 'Cancellation recovery rate', unit: '%', higher: true, target: 0.6, read: r => r.recovery, say: (v, t, d) => `${d.refilled} of ${d.cancelled} freed slots were rebooked${v >= t ? '' : '; slot offers need to go out faster'}.` },
  { key: 'preference', label: 'Preference satisfaction', unit: '%', higher: true, target: 0.9, read: r => r.preference, say: (v, t, d) => `${d.prefOk} of ${d.prefN} instructor-gender / continuity preferences honoured.` },
  { key: 'stability', label: 'Schedule stability', unit: '%', higher: true, target: 0.95, read: r => r.stability, say: (v, t, d) => `${d.changed} published booking(s) were changed in this period; ${v >= t ? 'schedule is steady' : 'too many changes, check disruption causes'}.` },
  { key: 'margin', label: 'Contribution margin', unit: '₹', higher: true, target: 0, read: r => r.margin, say: (v, t, d) => `Revenue ₹${d.revenue.toLocaleString('en-IN')} minus variable cost ₹${d.variableCost.toLocaleString('en-IN')} (${Math.round((d.revenue ? v / d.revenue : 0) * 100)}% margin).` },
  { key: 'net_profit', label: 'Net profitability (est.)', unit: '₹', higher: true, target: 0, read: r => r.net_profit, say: (v, t, d) => `After ₹${d.fixedCost.toLocaleString('en-IN')} prorated fixed costs: ${v >= 0 ? 'profit' : 'loss'}; a rough estimate, finance has the exact figure.` },
];

export async function kpis(period = '7d', now = new Date()) {
  const st = await opsSettings(), r = periodRange(period, now), tg: any = st.kpi_targets;
  const [cur, prev, tr, hist] = await Promise.all([compute(r.from, r.to, r.days, st, now), compute(r.prevFrom, r.prevTo, r.days, st, now), testReadiness(),
    q(`SELECT date::text d, data FROM kpi_snapshots WHERE date >= CURRENT_DATE - 30 ORDER BY date`)]);
  const items = DEFS.map(d => {
    const value = d.read(cur), p = d.read(prev), target = Number(tg[d.key] ?? d.target);
    const delta = value != null && p != null ? value - p : null;
    const trend = delta == null || Math.abs(delta) < (d.unit === '%' ? 0.005 : 0.05) ? 'flat' : delta > 0 ? 'up' : 'down';
    const good = value == null ? null : d.higher ? value >= target : value <= target;
    const history = hist.map((h: any) => ({ date: h.d, value: h.data?.[d.key] ?? null })).filter((h: any) => h.value != null);
    return { key: d.key, label: d.label, unit: d.unit, value, target, higherIsBetter: d.higher, previous: p, delta, trend, trendGood: trend === 'flat' || delta == null ? null : (delta > 0) === d.higher, good, interpretation: value == null ? 'No data in this period yet.' : d.say(value, target, cur._detail), history };
  });
  const mp = cur.margin_pct;
  items.splice(10, 0, { key: 'margin_pct', label: 'Contribution margin %', unit: '%', value: mp, target: Number(tg.margin_pct ?? 0.45), higherIsBetter: true, previous: prev.margin_pct, delta: mp != null && prev.margin_pct != null ? mp - prev.margin_pct : null,
    trend: mp == null || prev.margin_pct == null || Math.abs(mp - prev.margin_pct) < 0.005 ? 'flat' : mp > prev.margin_pct ? 'up' : 'down', trendGood: null, good: mp == null ? null : mp >= Number(tg.margin_pct ?? 0.45),
    interpretation: mp == null ? 'No revenue yet.' : `Each rupee of lesson revenue leaves ${Math.round(mp * 100)} paise after fuel, wear and instructor pay.`, history: hist.map((h: any) => ({ date: h.d, value: h.data?.margin_pct ?? null })).filter((h: any) => h.value != null) } as any);
  const trT = Number(tg.test_readiness ?? 0.85);
  items.push({ key: 'test_readiness', label: 'Test readiness (next 14 days)', unit: '%', value: tr.value, target: trT, higherIsBetter: true, previous: null, delta: null, trend: 'flat', trendGood: null, good: tr.value == null ? null : tr.value >= trT,
    interpretation: tr.value == null ? 'No driving tests booked in the next 14 days.' : `${tr.ready} of ${tr.total} learners with a test in 14 days have finished at least 80% of their lessons.`, history: hist.map((h: any) => ({ date: h.d, value: h.data?.test_readiness ?? null })).filter((h: any) => h.value != null) } as any);
  if (period === '7d') {
    const data = Object.fromEntries(items.map(i => [i.key, i.value])); await q(`INSERT INTO kpi_snapshots(date,data) VALUES($1::date,$2) ON CONFLICT (date) DO UPDATE SET data=EXCLUDED.data`, [r.today, JSON.stringify(data)]).catch(() => {});
  }
  return { period, days: r.days, from: r.from, to: r.to, kpis: items };
}
