import { q } from '../../db.js';
import { SCHOOL, travelMinutes } from '../../geo.js';
import { addDays, istDate, ymdIST, withinShift } from '../../rules.js';
import { opsSettings } from './config.js';

const BUSY = `('scheduled','in_progress','completed','no_show')`;
const coord = (r: any) => (r?.lat != null && r?.lng != null ? { lat: +r.lat, lng: +r.lng } : SCHOOL);
const hhmm = (d: any) => new Date(d).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: false });
const dd = (d: any) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' });

export interface Conflict { type: string; severity: 'error' | 'warning' | 'info'; message: string; lessonId?: number; lessonIds?: number[]; vehicleId?: number; instructorId?: number }

export async function conflicts(days = 7, now = new Date()): Promise<Conflict[]> {
  const st = await opsSettings(), to = istDate(addDays(ymdIST(now), days));
  const out: Conflict[] = [];
  const lessons = await q(`SELECT l.id, l.status, l.start_ts, l.end_ts, l.vehicle_id, l.instructor_id, l.learner_id, le.name AS learner, le.lat, le.lng, i.name AS instructor, i.shift, v.label AS vehicle, v.status AS vstatus, l.reminder_sent
      FROM lessons l JOIN learners le ON le.id=l.learner_id JOIN instructors i ON i.id=l.instructor_id LEFT JOIN vehicles v ON v.id=l.vehicle_id
      WHERE l.status IN ('scheduled','in_progress','needs_reschedule') AND l.start_ts >= $1 AND l.start_ts < $2 ORDER BY l.start_ts`, [new Date(now.getTime() - 3600e3), to]);
  const live = lessons.filter((l: any) => l.status !== 'needs_reschedule');
  for (const l of lessons) if (l.status === 'needs_reschedule') out.push({ type: 'needs_reschedule', severity: 'error', message: `${l.learner}: lesson on ${dd(l.start_ts)} ${hhmm(l.start_ts)} needs a new slot`, lessonId: l.id });
  for (const l of live) if (l.vehicle_id && l.vstatus !== 'available') out.push({ type: 'unavailable_vehicle', severity: 'error', message: `${l.learner} on ${dd(l.start_ts)} ${hhmm(l.start_ts)} is booked on ${l.vehicle}, which is ${l.vstatus === 'in_service' ? 'in maintenance' : 'unavailable'}`, lessonId: l.id, vehicleId: l.vehicle_id });
  const leaves = await q(`SELECT instructor_id, from_date::text f, to_date::text t FROM leave WHERE to_date >= $1::date AND from_date < $2::date`, [ymdIST(now), ymdIST(to)]);
  for (const l of live) { const d = ymdIST(new Date(l.start_ts)); if (leaves.some((x: any) => x.instructor_id === l.instructor_id && x.f <= d && x.t >= d)) out.push({ type: 'instructor_on_leave', severity: 'error', message: `${l.instructor} is on leave on ${dd(l.start_ts)} but has ${l.learner} at ${hhmm(l.start_ts)}`, lessonId: l.id, instructorId: l.instructor_id }); }
  for (const l of live) if (!withinShift(l.shift, new Date(l.start_ts), new Date(l.end_ts))) out.push({ type: 'outside_shift', severity: 'warning', message: `${l.learner} ${dd(l.start_ts)} ${hhmm(l.start_ts)} is outside ${l.instructor}'s ${l.shift} shift`, lessonId: l.id, instructorId: l.instructor_id });
  // overlaps: instructor, vehicle (DB prevents) and learner (not guarded by the DB)
  for (const key of ['instructor_id', 'vehicle_id', 'learner_id'] as const) {
    const g = new Map<number, any[]>(); for (const l of live) if (l[key]) (g.get(l[key]) ?? g.set(l[key], []).get(l[key])!).push(l);
    for (const arr of g.values()) for (let i = 1; i < arr.length; i++) for (let j = i - 1; j >= 0 && +new Date(arr[j].end_ts) > +new Date(arr[i].start_ts); j--)
      out.push({ type: 'overlap', severity: 'error', message: `Overlap on ${key.replace('_id', '')}: ${arr[j].learner} and ${arr[i].learner} at ${dd(arr[i].start_ts)} ${hhmm(arr[i].start_ts)}`, lessonIds: [arr[j].id, arr[i].id] });
  }
  // travel feasibility between consecutive lessons of the same car / instructor
  for (const key of ['vehicle_id', 'instructor_id'] as const) {
    const g = new Map<string, any[]>(); for (const l of live) if (l[key]) { const k = `${l[key]}|${ymdIST(new Date(l.start_ts))}`; (g.get(k) ?? g.set(k, []).get(k)!).push(l); }
    for (const arr of g.values()) for (let i = 1; i < arr.length; i++) {
      const gap = (+new Date(arr[i].start_ts) - +new Date(arr[i - 1].end_ts)) / 60e3; if (gap < 0) continue;
      const need = travelMinutes(coord(arr[i - 1]), coord(arr[i]));
      if (gap < need) out.push({ type: 'travel_infeasible', severity: 'error', message: `${key === 'vehicle_id' ? arr[i].vehicle : arr[i].instructor}: only ${Math.round(gap)} min between ${arr[i - 1].learner} and ${arr[i].learner} on ${dd(arr[i].start_ts)}, travel needs ${need} min`, lessonIds: [arr[i - 1].id, arr[i].id] });
      else if (gap < need + st.pickup_buffer_minutes) out.push({ type: 'tight_buffer', severity: 'warning', message: `${key === 'vehicle_id' ? arr[i].vehicle : arr[i].instructor}: ${Math.round(gap)} min gap before ${arr[i].learner} at ${hhmm(arr[i].start_ts)} is under travel + ${st.pickup_buffer_minutes} min buffer`, lessonIds: [arr[i - 1].id, arr[i].id] });
    }
  }
  // unconfirmed: starting within the confirmation deadline x 6 and no reminder / confirmation recorded yet
  const horizon = now.getTime() + Math.max(24, st.confirm_deadline_hours * 6) * 3600e3;
  for (const l of live) if (l.status === 'scheduled' && !l.reminder_sent && +new Date(l.start_ts) > now.getTime() && +new Date(l.start_ts) < horizon)
    out.push({ type: 'unconfirmed', severity: 'info', message: `${l.learner}: ${dd(l.start_ts)} ${hhmm(l.start_ts)} has no confirmation or reminder yet`, lessonId: l.id });
  const vh = await q(`SELECT label, insurance_expiry::text ie, puc_expiry::text pe FROM vehicles WHERE status<>'retired' AND (insurance_expiry < CURRENT_DATE + 7 OR puc_expiry < CURRENT_DATE + 7)`);
  for (const v of vh) out.push({ type: 'vehicle_documents', severity: 'warning', message: `${v.label}: insurance ${v.ie ?? '-'} / PUC ${v.pe ?? '-'} expires within 7 days` });
  const order = { error: 0, warning: 1, info: 2 }; return out.sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 300);
}

export async function today(date?: string, now = new Date()) {
  const day = date ?? ymdIST(now), from = istDate(day), to = istDate(addDays(day, 1));
  const rows = await q(`SELECT l.id, l.status, l.start_ts, l.end_ts, l.actual_start, l.actual_end, l.pickup_address, l.vehicle_id, l.instructor_id, le.name AS learner, c.name AS course, i.name AS instructor, v.label AS vehicle, v.status AS vstatus,
      eta.eta_ts, COALESCE(eta.delay_minutes,0) AS eta_delay
    FROM lessons l JOIN learners le ON le.id=l.learner_id JOIN instructors i ON i.id=l.instructor_id JOIN enrollments e ON e.id=l.enrollment_id JOIN courses c ON c.code=e.course_code
    LEFT JOIN vehicles v ON v.id=l.vehicle_id LEFT JOIN vehicle_eta eta ON eta.lesson_id=l.id
    WHERE l.start_ts >= $1 AND l.start_ts < $2 ORDER BY l.start_ts, l.id`, [from, to]);
  const t = now.getTime();
  const feed = rows.map((l: any) => {
    const s = +new Date(l.start_ts), e = +new Date(l.end_ts);
    let live = l.status as string;
    if (l.status === 'scheduled') live = l.eta_delay > 5 ? 'running_late' : s <= t && e > t ? 'should_be_running' : e <= t ? 'overdue' : s - t < 3600e3 ? 'starting_soon' : 'upcoming';
    return { ...l, live, delay: l.eta_delay };
  });
  const count = (k: string) => feed.filter((x: any) => x.live === k).length;
  return { date: day, now: now.toISOString(), counts: { total: feed.length, completed: count('completed'), in_progress: count('in_progress') + count('should_be_running'), upcoming: count('upcoming') + count('starting_soon'), late: count('running_late') + count('overdue'), cancelled: feed.filter((x: any) => ['cancelled', 'late_cancelled'].includes(x.status)).length, needs_reschedule: count('needs_reschedule') }, lessons: feed };
}
