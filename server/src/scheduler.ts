import type { PoolClient } from 'pg';
import { q } from './db.js';
import { DAY_START_HOUR, DAY_END_HOUR, istDate, lessonMinutes, withinOperatingWindow, withinShift, ymdIST, isLateCancel } from './rules.js';
import { notify, emit } from './events.js';

export class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }
const LIVE = `('scheduled','in_progress','completed','late_cancelled','no_show')`;   // counts toward the course
const BUSY = `('scheduled','in_progress','completed','no_show')`;                    // occupies instructor + car

/** True when an hour-based instructor calendar covers [startMin, endMin). */
const coversHours = (slots: string[] | null | undefined, startMin: number, endMin: number) => {
  if (!slots) return false; const set = new Set(slots.map(s => +s.slice(0, 2)));
  for (let h = Math.floor(startMin / 60); h * 60 < endMin; h++) if (!set.has(h)) return false; return true;
};
/** Instructors who keep a calendar are free only at the hours they marked; instructors without one follow their shift. */
export async function instructorCalendars(run: (sql: string, p: any[]) => Promise<any[]>, date: string) {
  const rows = await run('SELECT instructor_id, day::text AS d, slots FROM instructor_availability WHERE day >= $1::date', [ymdIST(new Date())]);
  const has = new Set<number>(rows.map((r: any) => r.instructor_id)); const day = new Map<number, string[]>(rows.filter((r: any) => r.d === date).map((r: any) => [r.instructor_id, r.slots]));
  return { fits: (id: number, startMin: number, endMin: number) => !has.has(id) || coversHours(day.get(id), startMin, endMin) };
}
const minOfDay = (d: Date) => { const t = new Date(d.getTime() + 5.5 * 3600e3); return t.getUTCHours() * 60 + t.getUTCMinutes(); };

export interface SlotQuery { date: string; vehicle: 'car' | 'scooter'; minutes: number; genderPref?: 'F' | 'M' | null; instructorId?: number | null; ignoreLessonId?: number; }

/** All free (start, instructors[], vehicles[]) combinations for a day, on a 15 min grid. */
export async function freeSlots(sq: SlotQuery) {
  const dayStart = istDate(sq.date, '00:00'), dayEnd = new Date(dayStart.getTime() + 86400e3);
  const [instr, vehs, busy, leaves] = await Promise.all([
    q(`SELECT * FROM instructors WHERE active ${sq.genderPref ? 'AND gender=$1' : ''}`, sq.genderPref ? [sq.genderPref] : []),
    q(`SELECT * FROM vehicles WHERE type=$1 AND status='available'`, [sq.vehicle]),
    q(`SELECT id, instructor_id, vehicle_id, start_ts, end_ts FROM lessons WHERE status IN ${BUSY} AND start_ts < $2 AND end_ts > $1`, [dayStart, dayEnd]),
    q(`SELECT instructor_id FROM leave WHERE $1::date BETWEEN from_date AND to_date`, [sq.date]),
  ]);
  const onLeave = new Set(leaves.map((l: any) => l.instructor_id));
  const cals = await instructorCalendars((s, p) => q(s, p), sq.date);
  const iList = instr.filter((i: any) => !onLeave.has(i.id) && (!sq.instructorId || i.id === sq.instructorId));
  const out: any[] = [];
  const now = Date.now();
  for (let m = DAY_START_HOUR * 60; m + sq.minutes <= DAY_END_HOUR * 60; m += 15) {
    const hm = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const start = istDate(sq.date, hm), end = new Date(start.getTime() + sq.minutes * 60e3);
    if (start.getTime() < now) continue;
    const overlaps = (b: any) => new Date(b.start_ts) < end && new Date(b.end_ts) > start && b.id !== sq.ignoreLessonId;
    const iFree = iList.filter((i: any) => withinShift(i.shift, start, end) && cals.fits(i.id, m, m + sq.minutes) && !busy.some((b: any) => b.instructor_id === i.id && overlaps(b)));
    const vFree = vehs.filter((v: any) => !busy.some((b: any) => b.vehicle_id === v.id && overlaps(b)));
    if (iFree.length && vFree.length) out.push({ start: start.toISOString(), end: end.toISOString(), label: hm, instructors: iFree.map((i: any) => ({ id: i.id, name: i.name, gender: i.gender })), vehicles: vFree.map((v: any) => ({ id: v.id, label: v.label })) });
  }
  return out;
}

/** Remaining (non-extra) lessons in the course. Derived from lesson rows, never a hand-edited counter. */
export async function lessonBalance(c: PoolClient | { query: any }, enrollmentId: number) {
  const { rows } = await c.query(`SELECT e.id, e.lessons_total, e.course_code, c.price, c.extra_lesson_price, c.lesson_minutes, c.vehicle_type, e.learner_id, e.primary_instructor_id,
     (SELECT count(*) FROM lessons l WHERE l.enrollment_id=e.id AND NOT l.is_extra AND NOT l.is_trial AND l.status IN ${LIVE})::int AS used
     FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.id=$1`, [enrollmentId]);
  if (!rows[0]) throw new HttpError(404, 'Enrollment not found');
  const r = rows[0]; return { ...r, remaining: r.lessons_total - r.used };
}

export interface BookInput { enrollmentId: number; start: Date; instructorId?: number | null; vehicleId?: number | null; pickup?: string | null; trial?: boolean; actor?: string; }

export async function bookLesson(c: PoolClient, b: BookInput) {
  await c.query('SELECT pg_advisory_xact_lock(7001)');   // serialise schedule changes; DB exclusion constraints remain the safety net
   const bal = await lessonBalance(c, b.enrollmentId);
  const minutes = lessonMinutes(bal.vehicle_type);
  const end = new Date(b.start.getTime() + minutes * 60e3);
  if (b.start.getTime() < Date.now()) throw new HttpError(422, 'Cannot book a lesson in the past');
  if (!withinOperatingWindow(b.start, end)) throw new HttpError(422, 'Lessons run only between 6 AM and 8 PM');
  const { rows: [learner] } = await c.query('SELECT * FROM learners WHERE id=$1', [bal.learner_id]);
  const isExtra = !b.trial && bal.remaining <= 0;
  const { rows: instr } = await c.query('SELECT * FROM instructors WHERE active ORDER BY (id=$1) DESC, id', [bal.primary_instructor_id ?? 0]);
  const date = ymdIST(b.start);
  const { rows: lv } = await c.query('SELECT instructor_id FROM leave WHERE $1::date BETWEEN from_date AND to_date', [date]);
  const onLeave = new Set(lv.map((l: any) => l.instructor_id));
  const cals = await instructorCalendars(async (s, p) => (await c.query(s, p)).rows, date); const sm = minOfDay(b.start);
  if (bal.primary_instructor_id && b.instructorId && b.instructorId !== bal.primary_instructor_id && !b.trial) throw new HttpError(409, 'This learner keeps the same instructor for the whole course');
  let candidates = instr.filter((i: any) => !onLeave.has(i.id) && withinShift(i.shift, b.start, end) && cals.fits(i.id, sm, sm + minutes) && (b.trial || !bal.primary_instructor_id || i.id === bal.primary_instructor_id));
  if (b.instructorId) candidates = candidates.filter((i: any) => i.id === b.instructorId);
  else if (learner.preferred_instructor_gender) candidates = candidates.filter((i: any) => i.gender === learner.preferred_instructor_gender);
  if (!candidates.length) throw new HttpError(409, bal.primary_instructor_id ? 'The learner\'s instructor is not free at that time' : 'No instructor works that shift / is available at that time');
  const { rows: vs } = await c.query(`SELECT * FROM vehicles WHERE type=$1 AND status='available' ${b.vehicleId ? 'AND id=$2' : ''} ORDER BY id`, b.vehicleId ? [bal.vehicle_type, b.vehicleId] : [bal.vehicle_type]);
  if (!vs.length) throw new HttpError(409, 'No vehicle available');
  // The DB exclusion constraints are the real guard: try combinations, a clash simply raises 23P01.
  for (const i of candidates) for (const v of vs) {
    await c.query('SAVEPOINT try_book');
    try {
      const { rows: [l] } = await c.query(`INSERT INTO lessons(enrollment_id,learner_id,instructor_id,vehicle_id,start_ts,end_ts,is_extra,is_trial,pickup_address)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [b.enrollmentId, bal.learner_id, i.id, v.id, b.start, end, isExtra, !!b.trial, b.pickup ?? learner.pickup_address]);
      await c.query('RELEASE SAVEPOINT try_book');
      if (isExtra) await issueExtraLessonInvoice(c, bal, l.id);
      return { ...l, instructor_name: i.name, vehicle_label: v.label, extra_charge: isExtra ? Number(bal.extra_lesson_price) : 0 };
    } catch (e: any) {
      await c.query('ROLLBACK TO SAVEPOINT try_book');
      if (e.code !== '23P01') throw e;
    }
  }
  throw new HttpError(409, 'That slot was just taken. Please pick another time.');
}

async function issueExtraLessonInvoice(c: any, bal: any, lessonId: number) {
  const price = Number(bal.extra_lesson_price); const taxable = +(price / 1.18).toFixed(2);
  await c.query(`INSERT INTO invoices(number,learner_id,enrollment_id,lines,school_total,gst_total,govt_total,grand_total,kind,due_on)
    VALUES($1,$2,$3,$4,$5,$6,0,$7,'extra_lesson', CURRENT_DATE)`, [`INV-X${lessonId}-${Date.now() % 100000}`, bal.learner_id, bal.id ?? null, JSON.stringify([{ desc: 'Extra lesson (school fee)', kind: 'school', amount: taxable, gst_rate: 18 }]), taxable, +(price - taxable).toFixed(2), price]);
}

export async function cancelLesson(c: PoolClient, lessonId: number, actor = 'system', waive = false) {
  const { rows: [l] } = await c.query('SELECT * FROM lessons WHERE id=$1 FOR UPDATE', [lessonId]);
  if (!l) throw new HttpError(404, 'Lesson not found');
  if (l.status !== 'scheduled') throw new HttpError(409, `Lesson is ${l.status}, cannot cancel`);
  const late = !waive && isLateCancel(new Date(l.start_ts));
  const status = late ? 'late_cancelled' : 'cancelled';
  // a late cancellation keeps its slot occupied (it still counts) but is flagged
  const { rows: [u] } = await c.query('UPDATE lessons SET status=$2, cancelled_at=now() WHERE id=$1 RETURNING *', [lessonId, status]);
  return { ...u, counts_as_used: late, message: late ? 'Cancelled less than 3 hours before: this lesson still counts.' : (waive ? 'Cancelled by the school: lesson returned to the learner balance.' : 'Cancelled in time: lesson returned to your balance.') };
}

export async function rescheduleLesson(c: PoolClient, lessonId: number, newStart: Date, force = false) {
  await c.query('SELECT pg_advisory_xact_lock(7001)');   // serialise schedule changes; DB exclusion constraints remain the safety net
    const { rows: [l] } = await c.query(`SELECT l.*, v.type AS vtype FROM lessons l LEFT JOIN vehicles v ON v.id=l.vehicle_id WHERE l.id=$1 FOR UPDATE OF l`, [lessonId]);
  if (!l) throw new HttpError(404, 'Lesson not found');
  if (l.status !== 'scheduled' && l.status !== 'needs_reschedule') throw new HttpError(409, `Lesson is ${l.status}`);
  if (!force && l.status === 'scheduled' && isLateCancel(new Date(l.start_ts))) throw new HttpError(409, 'Within 3 hours of the lesson: it cannot be moved and counts as used. Staff can override.');
  const { rows: [en] } = await c.query('SELECT c.vehicle_type FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.id=$1', [l.enrollment_id]);
  const end = new Date(newStart.getTime() + lessonMinutes(en.vehicle_type) * 60e3);
  if (newStart.getTime() < Date.now()) throw new HttpError(422, 'Cannot move to the past');
  if (!withinOperatingWindow(newStart, end)) throw new HttpError(422, 'Lessons run only between 6 AM and 8 PM');
  const { rows: [ins] } = await c.query('SELECT shift FROM instructors WHERE id=$1', [l.instructor_id]);
  { const cals = await instructorCalendars(async (s, p) => (await c.query(s, p)).rows, ymdIST(newStart)); const sm = minOfDay(newStart); if (!cals.fits(l.instructor_id, sm, sm + lessonMinutes(en.vehicle_type))) throw new HttpError(409, 'The instructor is not free at that time'); }
  if (!withinShift(ins.shift, newStart, end)) throw new HttpError(409, `Instructor works the ${ins.shift} shift only`);
  const vehicleId = l.vehicle_id;
  try {
    const { rows: [u] } = await c.query(`UPDATE lessons SET start_ts=$2,end_ts=$3,status='scheduled',reminder_sent=false WHERE id=$1 RETURNING *`, [lessonId, newStart, end]);
    return u;
  } catch (e: any) { if (e.code === '23P01') throw new HttpError(409, 'Instructor or car is busy at that time'); throw e; }
}

/** Put flagged lessons back on the calendar when their car is usable again (skips any that now clash). */
export async function restoreFlagged(c: PoolClient) {
  const { rows } = await c.query(`SELECT l.id FROM lessons l JOIN vehicles v ON v.id=l.vehicle_id WHERE l.status='needs_reschedule' AND l.start_ts > now() AND v.status='available' ORDER BY l.start_ts`);
  let restored = 0;
  for (const r of rows) {
    await c.query('SAVEPOINT rs');
    try { await c.query(`UPDATE lessons SET status='scheduled', reminder_sent=false WHERE id=$1`, [r.id]); await c.query('RELEASE SAVEPOINT rs'); restored++; }
    catch (e: any) { await c.query('ROLLBACK TO SAVEPOINT rs'); if (e.code !== '23P01') throw e; }
  }
  return restored;
}

/** Move future lessons off a broken vehicle or absent instructor. Unmovable ones are flagged and learners notified. */
export async function reassign(c: PoolClient, by: { vehicleId?: number; instructorId?: number; fromDate?: string; toDate?: string }) {
  await c.query('SELECT pg_advisory_xact_lock(7001)');   // serialise schedule changes; DB exclusion constraints remain the safety net
    const where = by.vehicleId ? 'l.vehicle_id=$1' : 'l.instructor_id=$1';
  const extra = by.instructorId ? `AND l.start_ts::date >= $2::date AND l.start_ts::date <= $3::date` : '';
  const params: any[] = [by.vehicleId ?? by.instructorId]; if (by.instructorId) params.push(by.fromDate, by.toDate);
  const { rows: affected } = await c.query(`SELECT l.*, le.name AS learner_name, le.preferred_instructor_gender, e.course_code, co.vehicle_type
      FROM lessons l JOIN learners le ON le.id=l.learner_id JOIN enrollments e ON e.id=l.enrollment_id JOIN courses co ON co.code=e.course_code
      WHERE ${where} AND l.status='scheduled' AND l.start_ts > now() ${extra} ORDER BY l.start_ts`, params);
  const result = { moved: [] as any[], unresolved: [] as any[] };
  for (const l of affected) {
    let done = false;
    const { rows: vs } = await c.query(`SELECT id,label FROM vehicles WHERE type=$1 AND status='available' AND id <> COALESCE($2,0) ORDER BY id`, [l.vehicle_type, by.vehicleId ?? null]);
    const { rows: is } = await c.query(`SELECT i.* FROM instructors i WHERE i.active AND i.id <> $1 ${l.preferred_instructor_gender ? `AND i.gender='${l.preferred_instructor_gender}'` : ''}
        AND NOT EXISTS (SELECT 1 FROM leave lv WHERE lv.instructor_id=i.id AND $2::date BETWEEN lv.from_date AND lv.to_date) ORDER BY i.id`, [by.instructorId ?? 0, ymdIST(new Date(l.start_ts))]);
    const iOpts = by.vehicleId ? [{ id: l.instructor_id, shift: null }] : [];   // a learner keeps one instructor, so lessons are never handed to someone else
    const vOpts = by.instructorId ? [{ id: l.vehicle_id, label: 'same car' }] : vs;
    for (const i of iOpts) { if (done) break; for (const v of vOpts) {
      if (i.shift && !withinShift(i.shift, new Date(l.start_ts), new Date(l.end_ts))) continue;
      await c.query('SAVEPOINT mv');
      try {
        await c.query('UPDATE lessons SET instructor_id=$2, vehicle_id=$3, reminder_sent=false WHERE id=$1', [l.id, i.id, v.id]);
        await c.query('RELEASE SAVEPOINT mv'); done = true;
        result.moved.push({ lessonId: l.id, learner: l.learner_name, start: l.start_ts, instructorId: i.id, vehicleId: v.id });
        break;
      } catch (e: any) { await c.query('ROLLBACK TO SAVEPOINT mv'); if (e.code !== '23P01') throw e; }
    } }
    if (!done) {
      await c.query(`UPDATE lessons SET status='needs_reschedule' WHERE id=$1`, [l.id]);
      result.unresolved.push({ lessonId: l.id, learner: l.learner_name, start: l.start_ts });
    }
  }
  return result;
}



