// Communication engine: WhatsApp availability confirmation, vacant-slot recovery, waitlist.
// Three separate concepts (blueprint s4): availability (student says they can), confirmation (they accept a specific
// slot) and booking (instructor + car + route validated and the lesson row created atomically). A YES never books by itself.
import { pool, q, tx } from '../../db.js';
import { HttpError, bookLesson, cancelLesson, freeSlots } from '../../scheduler.js';
import { notify, emit, audit } from '../../events.js';
import { getSettings } from '../../settings.js';
import { SCHOOL, travelMinutes } from '../../geo.js';
import { SHIFTS, hourIST, istDate, lessonMinutes, withinOperatingWindow, withinShift, ymdIST } from '../../rules.js';
import { TEMPLATES, fill, parseIntent, type Parsed } from './parse.js';
import { getProvider } from './provider.js';

export type X = { query: (t: string, p?: any[]) => Promise<{ rows: any[] }> };
const BUSY = `('scheduled','in_progress','completed','no_show')`;
const LIVE = `('scheduled','in_progress','completed','late_cancelled','no_show')`;
const MIN = 60e3;
export const ping = (kind: string, data: any = {}) => emit('comms', { kind, ...data });

export class SlotUnavailable extends HttpError { constructor(msg: string, public kind: 'taken' | 'expired' | 'invalid' = 'taken') { super(409, msg); } }

// ---------- formatting ----------
export const fmtDate = (d: Date | string) => new Date(d).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
export const fmtTime = (d: Date | string) => new Date(d).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
const dow = (d: Date) => new Date(ymdIST(d) + 'T00:00:00Z').getUTCDay();
const hm = (d: Date) => { const h = hourIST(d); return h; };
const hhmmToHours = (s: string) => { const [h, m] = s.split(':').map(Number); return h + (m || 0) / 60; };
const first = (n: string) => (n ?? '').split(' ')[0];

// ---------- messaging ----------
export async function sendMessage(o: { learnerId: number; template: string; vars?: Record<string, any>; requestId?: number | null; offerId?: number | null; rawBody?: string }) {
  const [l] = await q('SELECT id,name,phone,whatsapp_consent FROM learners WHERE id=$1', [o.learnerId]);
  if (!l) throw new HttpError(404, 'Learner not found');
  const tpl = TEMPLATES[o.template] ?? TEMPLATES.staff_text;
  const body = o.rawBody ?? fill(tpl.body, { name: first(l.name), ...o.vars });
  const provider = getProvider();
  if (!l.whatsapp_consent) {
    const [m] = await q(`INSERT INTO message_logs(direction,learner_id,phone,body,template,status,request_id,offer_id,provider,error) VALUES('out',$1,$2,$3,$4,'skipped',$5,$6,$7,'No WhatsApp consent: message not sent') RETURNING *`,
      [l.id, l.phone, body, tpl.name, o.requestId ?? null, o.offerId ?? null, provider.name]);
    ping('message', { learnerId: l.id, skipped: true });
    return { sent: false, skipped: true, message: m };
  }
  const [m0] = await q(`INSERT INTO message_logs(direction,learner_id,phone,body,template,status,request_id,offer_id,provider) VALUES('out',$1,$2,$3,$4,'queued',$5,$6,$7) RETURNING *`,
    [l.id, l.phone, body, tpl.name, o.requestId ?? null, o.offerId ?? null, provider.name]);
  const r = await provider.send(l.phone, body, { template: o.template, templateName: tpl.name, vars: o.vars ?? {} }).catch((e: any) => ({ providerMsgId: '', status: 'failed' as const, error: String(e?.message ?? e) }));
  const [m] = await q('UPDATE message_logs SET status=$2, provider_msg_id=$3, error=$4 WHERE id=$1 RETURNING *', [m0.id, r.status, r.providerMsgId || null, r.error ?? null]);
  await notify(l.id, body, 'whatsapp', 'whatsapp').catch(() => {});
  ping('message', { learnerId: l.id });
  return { sent: r.status !== 'failed', skipped: false, message: m };
}

async function logInbound(learnerId: number | null, phone: string, text: string, providerMsgId?: string) {
  const [m] = await q(`INSERT INTO message_logs(direction,learner_id,phone,body,status,provider,provider_msg_id) VALUES('in',$1,$2,$3,'delivered',$4,$5) RETURNING *`, [learnerId, phone, text, getProvider().name, providerMsgId ?? null]);
  if (learnerId) await q(`UPDATE message_logs SET status='read', read_at=now() WHERE learner_id=$1 AND direction='out' AND status IN ('sent','delivered')`, [learnerId]);
  return m;
}

// ---------- slot validation (the "booking" half) ----------
const locOf = (r: any) => (r?.lat != null && r?.lng != null ? { lat: +r.lat, lng: +r.lng } : SCHOOL);
const gapMin = (a: any, b: any) => Math.max(5, Math.min(20, travelMinutes(a, b)));   // travel between pickups, bounded (city demo)

/** Neighbouring busy lessons of an instructor + vehicle around [start,end), plus clashes. */
export async function neighbours(x: X, p: { instructorId: number; vehicleId: number; learnerId?: number; start: Date; end: Date; ignoreLessonId?: number | null }) {
  const { rows } = await x.query(`SELECT l.id,l.instructor_id,l.vehicle_id,l.learner_id,l.start_ts,l.end_ts,le.lat,le.lng FROM lessons l JOIN learners le ON le.id=l.learner_id
    WHERE l.status IN ${BUSY} AND (l.instructor_id=$1 OR l.vehicle_id=$2 OR l.learner_id=$3) AND l.start_ts < $5 AND l.end_ts > $4 AND l.id <> COALESCE($6,0)`,
    [p.instructorId, p.vehicleId, p.learnerId ?? 0, new Date(p.start.getTime() - 5 * 3600e3), new Date(p.end.getTime() + 5 * 3600e3), p.ignoreLessonId ?? null]);
  const overlap = (r: any) => new Date(r.start_ts) < p.end && new Date(r.end_ts) > p.start;
  const conflicts = rows.filter(overlap);
  const res = rows.filter(r => !overlap(r) && (r.instructor_id === p.instructorId || r.vehicle_id === p.vehicleId));
  const prev = res.filter(r => new Date(r.end_ts) <= p.start).sort((a, b) => +new Date(b.end_ts) - +new Date(a.end_ts))[0];
  const next = res.filter(r => new Date(r.start_ts) >= p.end).sort((a, b) => +new Date(a.start_ts) - +new Date(b.start_ts))[0];
  return { conflicts, prev: prev ? { end: new Date(prev.end_ts), loc: locOf(prev) } : null, next: next ? { start: new Date(next.start_ts), loc: locOf(next) } : null };
}

export async function validateSlot(x: X, p: { learnerId: number; enrollmentId: number; instructorId: number; vehicleId: number; start: Date; end: Date; ignoreLessonId?: number | null }): Promise<{ ok: boolean; reason?: string }> {
  const no = (reason: string) => ({ ok: false, reason });
  if (p.start.getTime() <= Date.now()) return no('That time has already passed');
  if (!withinOperatingWindow(p.start, p.end)) return no('Lessons run only between 6 AM and 8 PM');
  const ins = (await x.query('SELECT * FROM instructors WHERE id=$1', [p.instructorId])).rows[0], veh = (await x.query('SELECT * FROM vehicles WHERE id=$1', [p.vehicleId])).rows[0];
  const en = (await x.query('SELECT e.*, c.vehicle_type FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.id=$1', [p.enrollmentId])).rows[0], le = (await x.query('SELECT * FROM learners WHERE id=$1', [p.learnerId])).rows[0];
  if (!ins || !ins.active) return no('The instructor is not available');
  if (!veh || veh.status !== 'available') return no('The vehicle is not available');
  if (!en || en.status !== 'active' || en.learner_id !== p.learnerId) return no('No active course for this learner');
  if (veh.type !== en.vehicle_type) return no(`Vehicle type (${veh.type}) does not match the course (${en.vehicle_type})`);
  if (!(ins.qualifications ?? ['car', 'scooter']).includes(en.vehicle_type)) return no(`Instructor is not qualified for ${en.vehicle_type}`);
  if (!withinShift(ins.shift, p.start, p.end)) return no(`Instructor works the ${ins.shift} shift only`);
  if (le.preferred_instructor_gender && ins.gender !== le.preferred_instructor_gender) return no('Learner prefers a different instructor');
  const { rows: lv } = await x.query('SELECT 1 FROM leave WHERE instructor_id=$1 AND $2::date BETWEEN from_date AND to_date', [p.instructorId, ymdIST(p.start)]);
  if (lv.length) return no('Instructor is on leave that day');
  const nb = await neighbours(x, { ...p });
  for (const c of nb.conflicts) {
    if (c.learner_id === p.learnerId) return no('The learner already has a lesson at that time');
    return no(c.instructor_id === p.instructorId ? 'The instructor is already booked then' : 'The vehicle is already booked then');
  }
  const me = locOf(le);
  if (nb.prev && p.start.getTime() < nb.prev.end.getTime() + gapMin(nb.prev.loc, me) * MIN) return no('Not enough travel time after the previous lesson');
  if (nb.next && p.end.getTime() + gapMin(me, nb.next.loc) * MIN > nb.next.start.getTime()) return no('Not enough travel time before the next lesson');
  return { ok: true };
}

/** Validate then book through the shared scheduler (advisory lock 7001 + exclusion constraints stay the safety net). */
async function bookValidated(c: any, p: { learnerId: number; enrollmentId: number; instructorId: number; vehicleId: number; start: Date; pickup?: string | null; ignoreLessonId?: number | null }) {
  await c.query('SELECT pg_advisory_xact_lock(7001)');
  const { rows: [en] } = await c.query('SELECT c.vehicle_type FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.id=$1', [p.enrollmentId]);
  if (!en) throw new SlotUnavailable('Enrollment not found', 'invalid');
  const end = new Date(p.start.getTime() + lessonMinutes(en.vehicle_type) * MIN);
  const v = await validateSlot(c, { ...p, end });
  if (!v.ok) throw new SlotUnavailable(v.reason!);
  try { return await bookLesson(c, { enrollmentId: p.enrollmentId, start: p.start, instructorId: p.instructorId, vehicleId: p.vehicleId, pickup: p.pickup, actor: 'whatsapp' }); }
  catch (e: any) { if (e instanceof HttpError && (e.status === 409 || e.status === 422)) throw new SlotUnavailable(e.message); if (e.code === '23P01') throw new SlotUnavailable('That slot was just taken'); throw e; }
}

// ---------- alternatives ----------
export interface Alt { start: string; end: string; instructor_id: number; instructor_name: string; vehicle_id: number; vehicle_label: string }
const availOk = (av: any, s: Date, e: Date) => {
  const a = av ?? { days: [0, 1, 2, 3, 4, 5, 6], from: '06:00', to: '20:00' };
  return (a.days ?? []).includes(dow(s)) && hm(s) >= hhmmToHours(a.from ?? '06:00') && hourIST(e) <= hhmmToHours(a.to ?? '20:00');
};
async function learnerCtx(x: X, learnerId: number, enrollmentId?: number | null) {
  const { rows: [le] } = await x.query('SELECT * FROM learners WHERE id=$1', [learnerId]);
  if (!le) throw new HttpError(404, 'Learner not found');
  const { rows: [en] } = await x.query(`SELECT e.*, c.vehicle_type, c.name AS course_name FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.learner_id=$1 AND e.status='active' ${enrollmentId ? 'AND e.id=$2' : ''} ORDER BY e.id DESC LIMIT 1`, enrollmentId ? [learnerId, enrollmentId] : [learnerId]);
  if (!en) throw new HttpError(422, `${le.name} has no active course`);
  return { le, en };
}

export async function findAlternatives(p: { learnerId: number; enrollmentId?: number | null; dates: string[]; targetMin: number; preferInstructorId?: number | null; excludeStart?: Date; limit?: number }): Promise<Alt[]> {
  const { le, en } = await learnerCtx(pool, p.learnerId, p.enrollmentId);
  const minutes = lessonMinutes(en.vehicle_type), limit = p.limit ?? 3, out: Alt[] = [], perDate = p.dates.length > 1 ? 2 : limit;
  for (const date of p.dates) {
    if (out.length >= limit) break;
    const slots = (await freeSlots({ date, vehicle: en.vehicle_type, minutes, genderPref: le.preferred_instructor_gender })).filter(s => availOk(le.availability, new Date(s.start), new Date(s.end)) && (!p.excludeStart || +new Date(s.start) !== +p.excludeStart));
    const tm = (s: any) => { const d = new Date(s.start); return hourIST(d) * 60; };
    slots.sort((a, b) => Math.abs(tm(a) - p.targetMin) - Math.abs(tm(b) - p.targetMin));
    let added = 0, tried = 0;
    for (const s of slots) {
      if (added >= perDate || out.length >= limit || tried++ > 14) break;
      const pref = [p.preferInstructorId, en.primary_instructor_id].find(id => id && s.instructors.some((i: any) => i.id === id));
      const instrs = [...s.instructors].sort((a: any, b: any) => (b.id === pref ? 1 : 0) - (a.id === pref ? 1 : 0)).slice(0, 3);
      let done = false;
      for (const i of instrs) { for (const v of s.vehicles.slice(0, 3)) {
        const ok = await validateSlot(pool, { learnerId: le.id, enrollmentId: en.id, instructorId: i.id, vehicleId: v.id, start: new Date(s.start), end: new Date(s.end) });
        if (ok.ok) { out.push({ start: s.start, end: s.end, instructor_id: i.id, instructor_name: i.name, vehicle_id: v.id, vehicle_label: v.label }); added++; done = true; break; }
      } if (done) break; }
    }
  }
  return out.sort((a, b) => +new Date(a.start) - +new Date(b.start)).slice(0, limit);
}
const altLines = (alts: Alt[]) => alts.map((a, i) => `${i + 1}) ${fmtDate(a.start)}, ${fmtTime(a.start)}-${fmtTime(a.end)} with ${a.instructor_name}`).join('\n');
const addDaysYmd = (ymd: string, n: number) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

// ---------- availability requests ----------
async function nameOf(table: 'instructors' | 'vehicles', id: number | null) { if (!id) return ''; const [r] = await q(`SELECT ${table === 'vehicles' ? 'label' : 'name'} AS n FROM ${table} WHERE id=$1`, [id]); return r?.n ?? ''; }

export async function createRequest(i: { learnerId: number; start: Date; instructorId?: number | null; vehicleId?: number | null; pickup?: string | null; enrollmentId?: number | null; createdBy?: string; deadlineHours?: number }) {
  const S = await getSettings();
  const { le, en } = await learnerCtx(pool, i.learnerId, i.enrollmentId);
  const end = new Date(i.start.getTime() + lessonMinutes(en.vehicle_type) * MIN);
  let instructorId = i.instructorId ?? null, vehicleId = i.vehicleId ?? null;
  if (!instructorId || !vehicleId) {
    const slots = await freeSlots({ date: ymdIST(i.start), vehicle: en.vehicle_type, minutes: lessonMinutes(en.vehicle_type), genderPref: le.preferred_instructor_gender, instructorId });
    const s = slots.find(s => +new Date(s.start) === +i.start);
    if (!s) throw new HttpError(409, 'No instructor and car are free at that time');
    const ordered = [...s.instructors].sort((a: any, b: any) => (b.id === en.primary_instructor_id ? 1 : 0) - (a.id === en.primary_instructor_id ? 1 : 0));
    outer: for (const ins of ordered) for (const v of s.vehicles) {
      if ((vehicleId && v.id !== vehicleId) || (instructorId && ins.id !== instructorId)) continue;
      if ((await validateSlot(pool, { learnerId: le.id, enrollmentId: en.id, instructorId: ins.id, vehicleId: v.id, start: i.start, end })).ok) { instructorId = ins.id; vehicleId = v.id; break outer; }
    }
    if (!instructorId || !vehicleId) throw new HttpError(409, 'No valid instructor + car combination for that time');
  }
  const v = await validateSlot(pool, { learnerId: le.id, enrollmentId: en.id, instructorId, vehicleId, start: i.start, end });
  if (!v.ok) throw new HttpError(409, v.reason!);
  const [dup] = await q(`SELECT id FROM availability_requests WHERE learner_id=$1 AND start_ts=$2 AND status IN ('pending','alternative')`, [le.id, i.start]);
  if (dup) throw new HttpError(409, `A request for this learner and time is already pending (#${dup.id})`);
  const hours = i.deadlineHours ?? S.confirm_deadline_hours;
  const deadline = new Date(Math.min(Date.now() + hours * 3600e3, i.start.getTime() - 10 * MIN));
  if (deadline.getTime() < Date.now() + 5 * MIN) throw new HttpError(422, 'That lesson starts too soon to wait for a reply. Pick a later time.');
  const [r] = await q(`INSERT INTO availability_requests(learner_id,enrollment_id,instructor_id,vehicle_id,start_ts,end_ts,pickup,deadline,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [le.id, en.id, instructorId, vehicleId, i.start, end, i.pickup ?? le.pickup_address, deadline, i.createdBy ?? 'staff']);
  const sent = await sendMessage({ learnerId: le.id, template: 'confirmation', requestId: r.id, vars: { course: en.course_name, date: fmtDate(i.start), start: fmtTime(i.start), end: fmtTime(end), pickup: r.pickup ?? 'your pickup address', deadline: `${fmtTime(deadline)}, ${fmtDate(deadline)}` } });
  if (sent.skipped) await q(`UPDATE availability_requests SET status='failed', note='No WhatsApp consent: nothing was sent' WHERE id=$1`, [r.id]);
  ping('request', { id: r.id, learnerId: le.id });
  return { ...(await getRequest(r.id)), message_skipped: sent.skipped };
}
export async function getRequest(id: number) { return (await listRequests({ id }))[0]; }
export async function listRequests(f: { status?: string; id?: number; learnerId?: number } = {}) {
  const w: string[] = [], p: any[] = [];
  if (f.id) { p.push(f.id); w.push(`r.id=$${p.length}`); } if (f.status) { p.push(f.status.split(',')); w.push(`r.status = ANY($${p.length})`); } if (f.learnerId) { p.push(f.learnerId); w.push(`r.learner_id=$${p.length}`); }
  return q(`SELECT r.*, le.name AS learner_name, le.phone, le.whatsapp_consent, i.name AS instructor_name, v.label AS vehicle_label,
    (SELECT intent FROM availability_responses a WHERE a.request_id=r.id ORDER BY id DESC LIMIT 1) AS last_intent
    FROM availability_requests r JOIN learners le ON le.id=r.learner_id LEFT JOIN instructors i ON i.id=r.instructor_id LEFT JOIN vehicles v ON v.id=r.vehicle_id
    ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY r.created_at DESC LIMIT 200`, p);
}

async function afterBooking(lesson: any, via: string, learnerId: number) {
  const [l] = await q('SELECT pickup_address FROM learners WHERE id=$1', [learnerId]);
  await sendMessage({ learnerId, template: 'booked', vars: { date: fmtDate(lesson.start_ts), start: fmtTime(lesson.start_ts), end: fmtTime(lesson.end_ts), instructor: lesson.instructor_name, vehicle: lesson.vehicle_label, pickup: lesson.pickup_address ?? l?.pickup_address ?? 'your pickup address' } });
  await audit('whatsapp', via, 'lesson', lesson.id, { learnerId }).catch(() => {});
  emit('lesson', { id: lesson.id, action: 'booked' }); ping('booked', { lessonId: lesson.id, learnerId });
}

async function confirmRequest(reqId: number, choice?: Alt | null) {
  const out = await tx(async c => {
    await c.query('SELECT pg_advisory_xact_lock(7001)');
    const { rows: [r] } = await c.query('SELECT * FROM availability_requests WHERE id=$1 FOR UPDATE', [reqId]);
    if (!r) throw new HttpError(404, 'Request not found');
    if (!['pending', 'alternative'].includes(r.status)) throw new SlotUnavailable(`Request is already ${r.status}`, 'expired');
    if (new Date(r.deadline).getTime() < Date.now()) throw new SlotUnavailable('This request has expired', 'expired');
    const t = choice ? { instructorId: choice.instructor_id, vehicleId: choice.vehicle_id, start: new Date(choice.start) } : { instructorId: r.instructor_id, vehicleId: r.vehicle_id, start: new Date(r.start_ts) };
    const lesson = await bookValidated(c, { learnerId: r.learner_id, enrollmentId: r.enrollment_id, ...t, pickup: r.pickup });
    await c.query(`UPDATE availability_requests SET status='booked', lesson_id=$2, responded_at=now() WHERE id=$1`, [reqId, lesson.id]);
    return { lesson, r };
  });
  await afterBooking(out.lesson, 'whatsapp_confirmed', out.r.learner_id);
  // If the student took a different slot than proposed, the originally proposed slot is free again: recover it.
  if (+new Date(out.lesson.start_ts) !== +new Date(out.r.start_ts) || out.lesson.instructor_id !== out.r.instructor_id) {
    await openSlot({ instructorId: out.r.instructor_id, vehicleId: out.r.vehicle_id, start: new Date(out.r.start_ts), end: new Date(out.r.end_ts), source: 'request_released' }).then(s => s && offerNext(s.id)).catch(() => {});
  }
  return out.lesson;
}

/** Alternative options after a failed validation / "different time" reply. Stores them on the request so "1/2/3" works. */
async function sendAlternatives(r: any, lead: string, p: { dates: string[]; targetMin: number; exclude?: Date }) {
  const alts = await findAlternatives({ learnerId: r.learner_id, enrollmentId: r.enrollment_id, dates: p.dates, targetMin: p.targetMin, preferInstructorId: r.instructor_id, excludeStart: p.exclude, limit: 3 });
  if (!alts.length) {
    await q(`UPDATE availability_requests SET status='failed', responded_at=now(), alternatives='[]' WHERE id=$1`, [r.id]);
    await sendMessage({ learnerId: r.learner_id, template: 'staff_text', requestId: r.id, rawBody: `${lead}\nWe could not find another free slot right now. Our team will contact you shortly.` });
    return alts;
  }
  const deadline = new Date(Math.min(Date.now() + 2 * 3600e3, new Date(alts[alts.length - 1].start).getTime() - 10 * MIN));
  await q(`UPDATE availability_requests SET status='alternative', alternatives=$2, deadline=GREATEST($3, now() + interval '30 minutes'), reminder_sent=false WHERE id=$1`, [r.id, JSON.stringify(alts), deadline]);
  await sendMessage({ learnerId: r.learner_id, template: 'alternative', requestId: r.id, vars: { lead, options: altLines(alts) } });
  return alts;
}

// ---------- inbound handling ----------
async function activeContext(learnerId: number) {
  const [req] = await q(`SELECT 'request' AS kind, id, created_at FROM availability_requests WHERE learner_id=$1 AND status IN ('pending','alternative') AND deadline > now() ORDER BY created_at DESC LIMIT 1`, [learnerId]);
  const [off] = await q(`SELECT 'offer' AS kind, id, sent_at AS created_at FROM slot_offers WHERE offered_to=$1 AND status='held' AND expires_at > now() ORDER BY sent_at DESC LIMIT 1`, [learnerId]);
  if (req && off) return new Date(req.created_at) > new Date(off.created_at) ? req : off;
  return req ?? off ?? null;
}

export async function handleInbound(learnerId: number, text: string, providerMsgId?: string) {
  const [le] = await q('SELECT id,phone FROM learners WHERE id=$1', [learnerId]); if (!le) throw new HttpError(404, 'Learner not found');
  if (providerMsgId) { const [d] = await q(`SELECT id FROM message_logs WHERE provider_msg_id=$1 AND direction='in'`, [providerMsgId]); if (d) return { duplicate: true, parsed: parseIntent(text) }; }
  const inbound = await logInbound(le.id, le.phone, text, providerMsgId);
  const parsed = parseIntent(text);
  const ctx = await activeContext(le.id);
  ping('message', { learnerId: le.id, inbound: true });
  if (!ctx) {
    await q('INSERT INTO availability_responses(learner_id,raw_text,intent,alt_time,alt_date) VALUES($1,$2,$3,$4,$5)', [le.id, text, parsed.intent, parsed.time ?? null, parsed.date ?? null]);
    const [recent] = await q(`SELECT 1 FROM slot_offers WHERE offered_to=$1 AND status IN ('expired','filled') AND responded_at IS NULL AND expires_at > now() - interval '12 hours' LIMIT 1`, [le.id]);
    await sendMessage({ learnerId: le.id, template: recent && parsed.intent === 'YES' ? 'offer_closed' : 'no_context' });
    return { parsed, context: null };
  }
  if (ctx.kind === 'offer') await handleOfferReply(ctx.id, le.id, text, parsed);
  else await handleRequestReply(ctx.id, le.id, text, parsed);
  return { parsed, context: ctx.kind, inbound_id: inbound.id };
}

async function recordResponse(learnerId: number, text: string, p: Parsed, ref: { requestId?: number; offerId?: number; since: Date }) {
  await q('INSERT INTO availability_responses(request_id,offer_id,learner_id,raw_text,intent,alt_time,alt_date,response_seconds) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
    [ref.requestId ?? null, ref.offerId ?? null, learnerId, text, p.intent, p.time ?? null, p.date ?? null, Math.max(0, Math.round((Date.now() - +ref.since) / 1000))]);
}

async function handleRequestReply(reqId: number, learnerId: number, text: string, p: Parsed) {
  const [r] = await q('SELECT * FROM availability_requests WHERE id=$1', [reqId]);
  await recordResponse(learnerId, text, p, { requestId: reqId, since: new Date(r.created_at) });
  const alts: Alt[] = r.alternatives ?? [];
  const origDate = ymdIST(new Date(r.start_ts)), origMin = hourIST(new Date(r.start_ts)) * 60;
  const tmin = (t?: string) => t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : undefined;
  let choice: Alt | null | undefined; let wantsBook = false;
  if (r.status === 'alternative' && alts.length) {
    if (p.choice && alts[p.choice - 1]) { choice = alts[p.choice - 1]; wantsBook = true; }
    else if (p.choice) { await sendMessage({ learnerId, template: 'help', requestId: reqId }); return; }
    else if (p.intent === 'YES') { choice = alts[0]; wantsBook = true; }
  } else if (p.intent === 'YES') wantsBook = true;
  if (wantsBook) {
    try { await confirmRequest(reqId, choice ?? null); }
    catch (e: any) {
      if (!(e instanceof SlotUnavailable)) throw e;
      if (e.kind === 'expired') { await sendMessage({ learnerId, template: 'expired', requestId: reqId, vars: { date: fmtDate(r.start_ts), start: fmtTime(r.start_ts), end: fmtTime(r.end_ts) } }); return; }
      const when = choice ? new Date(choice.start) : new Date(r.start_ts);
      await sendAlternatives(r, `Sorry ${first((await q('SELECT name FROM learners WHERE id=$1', [learnerId]))[0].name)}, that slot was just taken. Here are the next options:`, { dates: [ymdIST(when), addDaysYmd(ymdIST(when), 1), addDaysYmd(ymdIST(when), 2)], targetMin: hourIST(when) * 60, exclude: when });
      ping('request', { id: reqId });
    }
    return;
  }
  if (p.intent === 'NO') {
    await q(`UPDATE availability_requests SET status='declined', responded_at=now() WHERE id=$1`, [reqId]);
    await sendMessage({ learnerId, template: 'declined', requestId: reqId });
    await releaseRequestSlot(r); ping('request', { id: reqId }); return;
  }
  if (p.intent === 'DIFFERENT_TIME' || p.intent === 'DIFFERENT_DATE') {
    const base = p.date ?? origDate;
    const dates = p.intent === 'DIFFERENT_DATE' && !p.date ? [addDaysYmd(origDate, 1), addDaysYmd(origDate, 2), addDaysYmd(origDate, 3)] : p.date ? [base, addDaysYmd(base, 1)] : [base, addDaysYmd(base, 1), addDaysYmd(base, 2)];
    await sendAlternatives(r, p.time || p.date ? `No problem! Here is what we have around ${p.time ? fmtTimeStr(p.time) : 'that time'}${p.date ? ' on ' + fmtDate(istDate(p.date, '12:00')) : ''}:` : 'No problem! Here are some other options:', { dates, targetMin: tmin(p.time) ?? origMin, exclude: r.status === 'pending' ? new Date(r.start_ts) : undefined });
    ping('request', { id: reqId }); return;
  }
  await sendMessage({ learnerId, template: 'help', requestId: reqId });
}
const fmtTimeStr = (t: string) => fmtTime(istDate('2026-01-01', t));

async function releaseRequestSlot(r: any) {
  const s = await openSlot({ instructorId: r.instructor_id, vehicleId: r.vehicle_id, start: new Date(r.start_ts), end: new Date(r.end_ts), source: 'request_released' }).catch(() => null);
  if (s) await offerNext(s.id).catch(() => {});
}

async function handleOfferReply(offerId: number, learnerId: number, text: string, p: Parsed) {
  const [o] = await q('SELECT * FROM slot_offers WHERE id=$1', [offerId]);
  await recordResponse(learnerId, text, p, { offerId, since: new Date(o.sent_at) });
  if (p.intent === 'YES') {
    try {
      const lesson = await tx(async c => {
        await c.query('SELECT pg_advisory_xact_lock(7001)');
        const { rows: [o2] } = await c.query('SELECT * FROM slot_offers WHERE id=$1 FOR UPDATE', [offerId]);
        if (o2.status !== 'held' || new Date(o2.expires_at).getTime() < Date.now()) throw new SlotUnavailable('This offer is no longer open', 'expired');
        const { rows: [wl] } = await c.query(`SELECT * FROM waitlist WHERE learner_id=$1 AND status='active' ORDER BY (wants='earlier') DESC LIMIT 1`, [learnerId]);
        if (wl?.wants === 'earlier') {   // waitlist "earlier": move up = release the next lesson so the balance is not consumed twice
          const { rows: [later] } = await c.query(`SELECT id FROM lessons WHERE learner_id=$1 AND enrollment_id=$2 AND status='scheduled' AND start_ts > $3 AND start_ts > now() + interval '3 hours' ORDER BY start_ts LIMIT 1`, [learnerId, o2.enrollment_id, o2.end_ts]);
          if (later) await cancelLesson(c, later.id, 'whatsapp-waitlist');
        }
        const l = await bookValidated(c, { learnerId, enrollmentId: o2.enrollment_id, instructorId: o2.instructor_id, vehicleId: o2.vehicle_id, start: new Date(o2.start_ts) });
        await c.query(`UPDATE slot_offers SET status='accepted', lesson_id=$2, responded_at=now(), response_text=$3 WHERE id=$1`, [offerId, l.id, text]);
        await c.query(`UPDATE vacant_slots SET status='filled', filled_lesson_id=$2, closed_at=now() WHERE id=$1`, [o2.vacant_slot_id, l.id]);
        await c.query(`UPDATE waitlist SET status='fulfilled' WHERE learner_id=$1 AND status='active'`, [learnerId]);
        return l;
      });
      await afterBooking(lesson, 'slot_offer_accepted', learnerId); ping('offer', { id: offerId });
    } catch (e: any) {
      if (!(e instanceof SlotUnavailable)) throw e;
      await q(`UPDATE slot_offers SET status=CASE WHEN status='held' THEN $2 ELSE status END, responded_at=now(), response_text=$3 WHERE id=$1`, [offerId, e.kind === 'expired' ? 'expired' : 'filled', text]);
      if (e.kind === 'expired') { await sendMessage({ learnerId, template: 'offer_closed', offerId }); }
      else {
        // Lost the race: say so politely and send the next options (numbered, answerable via the request flow).
        const when = new Date(o.start_ts);
        const [le] = await q('SELECT name FROM learners WHERE id=$1', [learnerId]);
        const [rq] = await q(`INSERT INTO availability_requests(learner_id,enrollment_id,instructor_id,vehicle_id,start_ts,end_ts,pickup,status,deadline,created_by,note) VALUES($1,$2,$3,$4,$5,$6,(SELECT pickup_address FROM learners WHERE id=$1),'pending',now() + interval '2 hours','system','offer lost the race: ' || $7::text) RETURNING *`, [learnerId, o.enrollment_id, o.instructor_id, o.vehicle_id, o.start_ts, o.end_ts, e.message]);
        await sendAlternatives(rq, `Sorry ${first(le.name)}, that slot was just taken. Here are the next options:`, { dates: [ymdIST(when), addDaysYmd(ymdIST(when), 1), addDaysYmd(ymdIST(when), 2)], targetMin: hourIST(when) * 60, exclude: when });
        await syncSlotStatus(o.vacant_slot_id);
      }
      ping('offer', { id: offerId });
    }
    return;
  }
  if (p.intent === 'NO' || p.intent === 'DIFFERENT_TIME' || p.intent === 'DIFFERENT_DATE') {
    const [u] = await q(`UPDATE slot_offers SET status='declined', responded_at=now(), response_text=$2 WHERE id=$1 AND status='held' RETURNING *`, [offerId, text]);
    if (u) {
      await sendMessage({ learnerId, template: 'declined', offerId });
      ping('offer', { id: offerId });
      await offerNext(o.vacant_slot_id).catch(() => {});
    }
    return;
  }
  await sendMessage({ learnerId, template: 'help', offerId });
}

// ---------- vacant slots ----------
async function syncSlotStatus(slotId: number) {
  const [s] = await q('SELECT * FROM vacant_slots WHERE id=$1', [slotId]);
  if (!s || ['filled', 'expired', 'closed'].includes(s.status)) return;
  const nb = await neighbours(pool, { instructorId: s.instructor_id, vehicleId: s.vehicle_id, start: new Date(s.start_ts), end: new Date(s.end_ts), ignoreLessonId: s.source_lesson_id });
  if (nb.conflicts.length) await q(`UPDATE vacant_slots SET status='closed', closed_at=now() WHERE id=$1`, [slotId]);
}

/** Compute the free window around a freed instructor + vehicle time and store it as a vacant slot (idempotent per source lesson). */
export async function openSlot(p: { sourceLessonId?: number | null; instructorId: number; vehicleId: number; start: Date; end: Date; source: string }) {
  const S = await getSettings();
  if (p.start.getTime() < Date.now() + 25 * MIN) return null;
  const [ins] = await q('SELECT * FROM instructors WHERE id=$1', [p.instructorId]); const [veh] = await q('SELECT * FROM vehicles WHERE id=$1', [p.vehicleId]);
  if (!ins?.active || veh?.status !== 'available') return null;
  const { rows: lv } = await pool.query('SELECT 1 FROM leave WHERE instructor_id=$1 AND $2::date BETWEEN from_date AND to_date', [ins.id, ymdIST(p.start)]);
  if (lv.length) return null;
  const nb = await neighbours(pool, { instructorId: p.instructorId, vehicleId: p.vehicleId, start: p.start, end: p.end, ignoreLessonId: p.sourceLessonId });
  if (nb.conflicts.length) return null;                                   // someone already re-used the time
  const [sa, sb] = SHIFTS[ins.shift as 'morning' | 'evening']; const day = ymdIST(p.start);
  const shiftStart = istDate(day, `${String(sa).padStart(2, '0')}:00`), shiftEnd = istDate(day, `${String(sb).padStart(2, '0')}:00`);
  const winStart = new Date(Math.max(nb.prev?.end.getTime() ?? 0, shiftStart.getTime())), winEnd = new Date(Math.min(nb.next?.start.getTime() ?? Infinity, shiftEnd.getTime()));
  const buf = S.pickup_buffer_minutes;
  const usable = Math.floor((winEnd.getTime() - winStart.getTime()) / MIN) - (nb.prev ? buf : 0) - (nb.next ? buf : 0);
  const need = lessonMinutes(veh.type);
  if (usable < need) return null;
  const { rows: [s] } = await pool.query(`INSERT INTO vacant_slots(source_lesson_id,source,instructor_id,vehicle_id,start_ts,end_ts,window_start,window_end,usable_minutes,lesson_minutes)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (source_lesson_id) WHERE source_lesson_id IS NOT NULL DO NOTHING RETURNING *`,
    [p.sourceLessonId ?? null, p.source, p.instructorId, p.vehicleId, p.start, p.end, winStart, winEnd, usable, need]);
  if (s) ping('slot', { id: s.id });
  return s ?? null;
}

/** Find freed instructor+car windows from cancelled / late-cancelled / needs_reschedule future lessons. Idempotent. */
export async function detectVacantSlots(opts: { lessonId?: number } = {}) {
  const rows = await q(`SELECT l.* FROM lessons l WHERE l.status IN ('cancelled','late_cancelled','needs_reschedule') AND l.start_ts > now() + interval '25 minutes' AND l.vehicle_id IS NOT NULL
    AND l.start_ts < now() + interval '14 days' ${opts.lessonId ? 'AND l.id=$1' : ''} AND NOT EXISTS (SELECT 1 FROM vacant_slots v WHERE v.source_lesson_id=l.id) ORDER BY l.start_ts LIMIT 40`, opts.lessonId ? [opts.lessonId] : []);
  const created: any[] = [], skipped: any[] = [];
  for (const l of rows) {
    const s = await openSlot({ sourceLessonId: l.id, instructorId: l.instructor_id, vehicleId: l.vehicle_id, start: new Date(l.start_ts), end: new Date(l.end_ts), source: 'cancellation' });
    if (s) created.push(s); else skipped.push({ lesson_id: l.id, reason: 'instructor/vehicle unavailable, window too short or already re-used' });
  }
  return { created, skipped };
}

export interface Candidate { learner_id: number; name: string; enrollment_id: number; score: number; priority: number; start: Date; end: Date; reasons: string[]; wants?: string | null; remaining: number }
export async function rankCandidates(slotId: number, o: { limit?: number } = {}) {
  const S = await getSettings(); const W = S.priority_weights;
  const [s] = await q('SELECT s.*, v.type AS vtype, i.shift, i.gender AS igender, i.qualifications FROM vacant_slots s JOIN vehicles v ON v.id=s.vehicle_id JOIN instructors i ON i.id=s.instructor_id WHERE s.id=$1', [slotId]);
  if (!s) throw new HttpError(404, 'Slot not found');
  const slotStart = new Date(s.start_ts), slotEnd = new Date(s.end_ts), minutes = s.lesson_minutes;
  const nb = await neighbours(pool, { instructorId: s.instructor_id, vehicleId: s.vehicle_id, start: slotStart, end: slotEnd, ignoreLessonId: s.source_lesson_id });
  const [src] = s.source_lesson_id ? await q('SELECT learner_id FROM lessons WHERE id=$1', [s.source_lesson_id]) : [null];
  const tried = new Set([
    ...(await q('SELECT offered_to AS id FROM slot_offers WHERE vacant_slot_id=$1', [slotId])),
    ...(await q('SELECT learner_id AS id FROM availability_requests WHERE instructor_id=$1 AND vehicle_id=$2 AND start_ts=$3', [s.instructor_id, s.vehicle_id, s.start_ts]))].map((r: any) => r.id));   // people already asked about this exact slot
  const cands = await q(`SELECT le.id AS learner_id, le.name, le.lat, le.lng, le.availability, le.whatsapp_consent, le.preferred_instructor_gender, e.id AS enrollment_id, e.lessons_total, e.primary_instructor_id, e.created_at AS enrolled_at, c.extra_lesson_price,
      (e.lessons_total - (SELECT count(*) FROM lessons l WHERE l.enrollment_id=e.id AND NOT l.is_extra AND NOT l.is_trial AND l.status IN ${LIVE}))::int AS remaining,
      lic.test_date::text AS test_date, lic.ll_expires_on::text AS ll_expires_on,
      (SELECT max(end_ts) FROM lessons l WHERE l.learner_id=le.id AND l.status='completed') AS last_done,
      (SELECT count(*) FROM lessons l WHERE l.learner_id=le.id AND l.status='needs_reschedule' AND l.start_ts > now() - interval '30 days')::int AS school_resched,
      (SELECT min(start_ts) FROM lessons l WHERE l.learner_id=le.id AND l.status='scheduled' AND l.start_ts > $2) AS next_lesson,
      EXISTS (SELECT 1 FROM lessons l WHERE l.learner_id=le.id AND l.vehicle_id=$3 AND l.status='completed') AS used_car,
      w.wants, w.created_at AS waiting_since, w.earliest_on::text AS earliest_on, w.latest_on::text AS latest_on
    FROM learners le JOIN enrollments e ON e.learner_id=le.id AND e.status='active' JOIN courses c ON c.code=e.course_code AND c.vehicle_type=$1
    LEFT JOIN licences lic ON lic.learner_id=le.id
    LEFT JOIN LATERAL (SELECT * FROM waitlist w WHERE w.learner_id=le.id AND w.status='active' ORDER BY (wants='earlier') DESC LIMIT 1) w ON true
    WHERE le.id <> COALESCE($4,0)`, [s.vtype, slotEnd, s.vehicle_id, src?.learner_id ?? null]);
  const busy = await q(`SELECT learner_id,start_ts,end_ts FROM lessons WHERE status IN ${BUSY} AND start_ts < $2 AND end_ts > $1`, [new Date(slotStart.getTime() - 3 * 3600e3), new Date(slotEnd.getTime() + 3 * 3600e3)]);
  const dayStr = ymdIST(slotStart); const now = Date.now(); const daysTo = (d: any) => (+new Date(d + 'T00:00:00+05:30') - now) / 86400e3; const daysSince = (d: any) => (now - +new Date(d)) / 86400e3;
  const ranked: Candidate[] = [], excluded: { learner_id: number; name: string; reason: string }[] = [];
  const shiftOk = (a: Date, b: Date) => withinShift(s.shift, a, b) && withinOperatingWindow(a, b);
  for (const c of cands) {
    const ex = (reason: string) => { excluded.push({ learner_id: c.learner_id, name: c.name, reason }); };
    if (tried.has(c.learner_id)) { ex('already offered this slot'); continue; }
    if (!c.whatsapp_consent) { ex('no WhatsApp consent'); continue; }
    if (c.preferred_instructor_gender && c.preferred_instructor_gender !== s.igender) { ex(`prefers a ${c.preferred_instructor_gender === 'F' ? 'woman' : 'man'} instructor`); continue; }
    const wlOk = c.wants && (!c.earliest_on || dayStr >= String(c.earliest_on).slice(0, 10)) && (!c.latest_on || dayStr <= String(c.latest_on).slice(0, 10));
    const wants = wlOk ? c.wants : null;
    if (wants === 'earlier' && !c.next_lesson) { ex('waitlisted for earlier but has no later lesson to move'); continue; }
    if (c.remaining <= 0 && wants !== 'additional' && wants !== 'earlier') { ex('no lessons remaining in course'); continue; }
    if (!(s.qualifications ?? []).includes(s.vtype)) { ex('instructor not qualified'); continue; }
    const me = locOf(c); const mine = busy.filter((b: any) => b.learner_id === c.learner_id);
    let fit: { s: Date; e: Date; off: number } | null = null;
    for (const off of [0, 15, -15, 30, -30, 45, -45, 60, -60]) {
      const a = new Date(slotStart.getTime() + off * MIN), b = new Date(a.getTime() + minutes * MIN);
      if (a.getTime() < now + 25 * MIN || !shiftOk(a, b) || !availOk(c.availability, a, b)) continue;
      if (nb.prev && a.getTime() < nb.prev.end.getTime() + gapMin(nb.prev.loc, me) * MIN) continue;
      if (nb.next && b.getTime() + gapMin(me, nb.next.loc) * MIN > nb.next.start.getTime()) continue;
      if (mine.some((m: any) => new Date(m.start_ts) < b && new Date(m.end_ts) > a)) continue;
      fit = { s: a, e: b, off }; break;
    }
    if (!fit) { ex(availOk(c.availability, slotStart, slotEnd) ? 'busy or no travel time around that slot' : 'not available at that time'); continue; }
    const reasons: string[] = [];
    const T = c.test_date ? (daysTo(String(c.test_date).slice(0, 10)) >= 0 ? Math.max(0, 1 - daysTo(String(c.test_date).slice(0, 10)) / 30) : 0) : 0;
    if (T > 0) reasons.push(`Driving test in ${Math.max(0, Math.round(daysTo(String(c.test_date).slice(0, 10))))} days`);
    const L = c.ll_expires_on ? Math.max(0, 1 - Math.max(0, daysTo(String(c.ll_expires_on).slice(0, 10))) / 60) : 0;
    if (L > 0.3) reasons.push(`Learner's licence expires in ${Math.max(0, Math.round(daysTo(String(c.ll_expires_on).slice(0, 10))))} days`);
    const waitDays = daysSince(c.waiting_since ?? c.last_done ?? c.enrolled_at), gapDays = daysSince(c.last_done ?? c.enrolled_at);
    const Wt = Math.min(1, waitDays / 14), G = Math.min(1, gapDays / 14);
    if (G > 0.4) reasons.push(c.last_done ? `${Math.round(gapDays)} days since last lesson` : 'No lesson completed yet');
    const C = c.lessons_total ? Math.max(0, Math.min(1, 1 - c.remaining / c.lessons_total)) : 0;
    const R = Math.min(1, c.school_resched / 2); if (R > 0) reasons.push('Previously rescheduled by the school');
    const P = W.T * T + W.L * L + W.G * G + W.W * Wt + W.C * C + W.R * R;
    const near = [nb.prev?.loc, nb.next?.loc].filter(Boolean).map((l: any) => travelMinutes(l, me)); const best = near.length ? Math.min(...near) : travelMinutes(SCHOOL, me);
    const prox = 1 - Math.min(1, best / 30); reasons.push(near.length ? `${best} min travel from adjacent lesson` : `${best} min from the school`);
    const cont = c.primary_instructor_id === s.instructor_id ? 1 : 0; if (cont) reasons.push('Usual instructor');
    if (c.used_car) reasons.push('Has driven this car before');
    reasons.push(`${Math.max(0, c.remaining)} lessons remaining`);
    if (fit.off) reasons.push(`Start shifted ${fit.off > 0 ? '+' : ''}${fit.off} min to fit`);
    let boost = 0;
    if (wants === 'earlier') { boost = 0.25; reasons.unshift('Waitlist: wants an earlier lesson'); } else if (wants === 'additional') { boost = 0.2; reasons.unshift('Waitlist: wants an additional lesson'); }
    const score = 0.55 * P + 0.2 * prox + 0.1 * (fit.off === 0 ? 1 : 0.5) + 0.05 * cont + 0.03 * (c.used_car ? 1 : 0) + boost;
    ranked.push({ learner_id: c.learner_id, name: c.name, enrollment_id: c.enrollment_id, score: +score.toFixed(3), priority: +P.toFixed(3), start: fit.s, end: fit.e, reasons, wants, remaining: c.remaining });
    (ranked[ranked.length - 1] as any).extra_price = Number(c.extra_lesson_price);
    (ranked[ranked.length - 1] as any).moves_later = wants === 'earlier';
  }
  ranked.sort((a, b) => b.score - a.score);
  return { slot: s, ranked: ranked.slice(0, o.limit ?? 10), excluded: excluded.slice(0, 12), total_candidates: ranked.length };
}

/** Send the slot to the single best remaining candidate. Sequential: the unique "one held offer per slot" index guarantees it. */
export async function offerNext(slotId: number, o: { skipHeld?: boolean } = {}): Promise<{ offered: boolean; reason?: string; offer?: any }> {
  const S = await getSettings();
  for (let attempt = 0; attempt < 4; attempt++) {
    const [s] = await q('SELECT * FROM vacant_slots WHERE id=$1', [slotId]);
    if (!s) throw new HttpError(404, 'Slot not found');
    if (['filled', 'expired', 'closed'].includes(s.status)) return { offered: false, reason: `Slot is ${s.status}` };
    if (new Date(s.start_ts).getTime() < Date.now() + 25 * MIN) { await q(`UPDATE vacant_slots SET status='expired', closed_at=now() WHERE id=$1`, [slotId]); return { offered: false, reason: 'Too close to the start time to offer' }; }
    const [held] = await q(`SELECT id FROM slot_offers WHERE vacant_slot_id=$1 AND status='held'`, [slotId]);
    if (held) { if (!o.skipHeld) return { offered: false, reason: 'An offer is already out for this slot' }; await q(`UPDATE slot_offers SET status='expired', responded_at=now(), response_text='(skipped by staff)' WHERE id=$1`, [held.id]); }
    await syncSlotStatus(slotId); const [s2] = await q('SELECT status FROM vacant_slots WHERE id=$1', [slotId]); if (s2.status === 'closed') return { offered: false, reason: 'Slot was taken by another booking' };
    const [{ n }] = await q('SELECT count(*)::int n FROM slot_offers WHERE vacant_slot_id=$1', [slotId]);
    if (n >= 8) { await q(`UPDATE vacant_slots SET status='expired', closed_at=now() WHERE id=$1`, [slotId]); return { offered: false, reason: 'Offered to 8 learners without success' }; }
    const { ranked } = await rankCandidates(slotId, { limit: 3 });
    const top: any = ranked[0];
    if (!top) { await q(`UPDATE vacant_slots SET status='open' WHERE id=$1 AND status='offered'`, [slotId]); return { offered: false, reason: 'No eligible candidates right now' }; }
    const expires = new Date(Math.min(Date.now() + S.offer_expiry_minutes * MIN, top.start.getTime() - 10 * MIN));
    let offer: any;
    try {
      [offer] = await q(`INSERT INTO slot_offers(vacant_slot_id,instructor_id,vehicle_id,start_ts,end_ts,usable_minutes,status,offered_to,enrollment_id,expires_at,rank,sequence,score,reasons)
        VALUES($1,$2,$3,$4,$5,$6,'held',$7,$8,$9,1,$10,$11,$12) RETURNING *`, [slotId, s.instructor_id, s.vehicle_id, top.start, top.end, s.usable_minutes, top.learner_id, top.enrollment_id, expires, n + 1, top.score, JSON.stringify(top.reasons)]);
    } catch (e: any) { if (e.code === '23505') return { offered: false, reason: 'An offer is already out for this slot' }; throw e; }
    await q(`UPDATE vacant_slots SET status='offered' WHERE id=$1`, [slotId]);
    const [ins] = await q('SELECT name FROM instructors WHERE id=$1', [s.instructor_id]); const [le] = await q('SELECT pickup_address FROM learners WHERE id=$1', [top.learner_id]);
    const extra = top.moves_later ? ' Your later lesson will be moved up to this one.' : top.remaining <= 0 ? ` Note: this is an extra lesson, billed at Rs ${top.extra_price}.` : '';
    const sent = await sendMessage({ learnerId: top.learner_id, template: 'slot_offer', offerId: offer.id, vars: { date: fmtDate(top.start), start: fmtTime(top.start), end: fmtTime(top.end), instructor: ins.name, pickup: le?.pickup_address ?? 'your pickup address', extra, deadline: fmtTime(expires) } });
    ping('offer', { id: offer.id, slotId });
    if (sent.skipped || !sent.sent) { await q(`UPDATE slot_offers SET status='expired', responded_at=now(), response_text='(message not delivered)' WHERE id=$1`, [offer.id]); continue; }
    return { offered: true, offer };
  }
  return { offered: false, reason: 'Could not reach any candidate' };
}

// ---------- waitlist ----------
export async function addWaitlist(i: { learnerId: number; wants: 'earlier' | 'additional'; earliestOn?: string | null; latestOn?: string | null; note?: string | null }) {
  await learnerCtx(pool, i.learnerId);
  const [w] = await q(`INSERT INTO waitlist(learner_id,wants,earliest_on,latest_on,note) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT (learner_id,wants) WHERE status='active' DO UPDATE SET earliest_on=EXCLUDED.earliest_on, latest_on=EXCLUDED.latest_on, note=EXCLUDED.note RETURNING *`, [i.learnerId, i.wants, i.earliestOn ?? null, i.latestOn ?? null, i.note ?? null]);
  ping('waitlist', { id: w.id }); return w;
}
export const listWaitlist = () => q(`SELECT w.*, w.earliest_on::text AS earliest_on, w.latest_on::text AS latest_on, le.name AS learner_name, le.phone, le.whatsapp_consent,
  (SELECT count(*) FROM slot_offers o WHERE o.offered_to=w.learner_id AND o.created_at >= w.created_at)::int AS offers_received
  FROM waitlist w JOIN learners le ON le.id=w.learner_id WHERE w.status='active' ORDER BY w.created_at`);

// ---------- background job ----------
let running = false;
export async function runJobs(): Promise<Record<string, number>> {
  const sum = { reminders: 0, requests_expired: 0, offers_expired: 0, slots_detected: 0, offers_sent: 0, slots_closed: 0 };
  if (running) return sum; running = true;
  try {
    // 1. reminders: halfway to the deadline and still unanswered
    const rem = await q(`UPDATE availability_requests SET reminder_sent=true WHERE status='pending' AND NOT reminder_sent AND deadline > now() AND now() >= created_at + (deadline - created_at) / 2 RETURNING *`);
    for (const r of rem) { await sendMessage({ learnerId: r.learner_id, template: 'reminder', requestId: r.id, vars: { date: fmtDate(r.start_ts), start: fmtTime(r.start_ts), end: fmtTime(r.end_ts), deadline: fmtTime(r.deadline) } }); sum.reminders++; }
    // 2. unanswered requests expire, and the slot goes to the next candidate
    const exp = await q(`UPDATE availability_requests SET status='expired' WHERE status IN ('pending','alternative') AND deadline <= now() RETURNING *`);
    for (const r of exp) {
      await sendMessage({ learnerId: r.learner_id, template: 'expired', requestId: r.id, vars: { date: fmtDate(r.start_ts), start: fmtTime(r.start_ts), end: fmtTime(r.end_ts) } });
      if (r.created_by !== 'system') await releaseRequestSlot(r);
      sum.requests_expired++; ping('request', { id: r.id });
    }
    // 3. unanswered offers expire -> next candidate
    const eo = await q(`UPDATE slot_offers SET status='expired', responded_at=now() WHERE status='held' AND (expires_at <= now() OR start_ts <= now()) RETURNING *`);
    for (const o of eo) {
      await sendMessage({ learnerId: o.offered_to, template: 'expired', offerId: o.id, vars: { date: fmtDate(o.start_ts), start: fmtTime(o.start_ts), end: fmtTime(o.end_ts) } });
      sum.offers_expired++; ping('offer', { id: o.id });
      await offerNext(o.vacant_slot_id).then(r => { if (r.offered) sum.offers_sent++; }).catch(() => {});
    }
    // 4. new cancellations -> vacant slots -> first offer; retry slots that had no candidate
    const det = await detectVacantSlots(); sum.slots_detected = det.created.length;
    const open = await q(`SELECT id FROM vacant_slots WHERE status IN ('open','offered') ORDER BY start_ts LIMIT 25`);
    for (const s of open) {
      await syncSlotStatus(s.id);
      const [cur] = await q('SELECT status,start_ts FROM vacant_slots WHERE id=$1', [s.id]);
      if (cur.status === 'closed') { sum.slots_closed++; continue; }
      if (new Date(cur.start_ts).getTime() < Date.now() + 25 * MIN) { await q(`UPDATE vacant_slots SET status='expired', closed_at=now() WHERE id=$1 AND status IN ('open','offered')`, [s.id]); continue; }
      const [h] = await q(`SELECT 1 FROM slot_offers WHERE vacant_slot_id=$1 AND status='held'`, [s.id]);
      if (!h && cur.status === 'open') { const r = await offerNext(s.id).catch(() => ({ offered: false })); if (r.offered) sum.offers_sent++; }
    }
  } finally { running = false; }
  if (Object.values(sum).some(v => v)) ping('jobs', sum);
  return sum;
}

// ---------- read models ----------
export async function inbox(search?: string) {
  const like = search ? `%${search}%` : null;
  return q(`SELECT le.id AS learner_id, le.name, le.phone, le.whatsapp_consent, m.body AS last_body, m.direction AS last_direction, m.status AS last_status, m.created_at AS last_at,
    (SELECT count(*) FROM message_logs x WHERE x.learner_id=le.id AND x.direction='in' AND x.read_at IS NULL)::int AS unread,
    (SELECT count(*) FROM availability_requests r WHERE r.learner_id=le.id AND r.status IN ('pending','alternative'))::int AS pending_requests,
    (SELECT count(*) FROM slot_offers o WHERE o.offered_to=le.id AND o.status='held')::int AS open_offers
    FROM learners le LEFT JOIN LATERAL (SELECT * FROM message_logs WHERE learner_id=le.id ORDER BY id DESC LIMIT 1) m ON true
    WHERE m.id IS NOT NULL ${like ? 'OR le.name ILIKE $1 OR le.phone ILIKE $1' : ''} ORDER BY m.created_at DESC NULLS LAST LIMIT 60`, like ? [like] : []);
}
export async function thread(learnerId: number, as: 'staff' | 'phone') {
  const [le] = await q('SELECT id,name,phone,whatsapp_consent,pickup_address FROM learners WHERE id=$1', [learnerId]); if (!le) throw new HttpError(404, 'Learner not found');
  if (as === 'staff') await q(`UPDATE message_logs SET read_at=now(), status='read' WHERE learner_id=$1 AND direction='in' AND read_at IS NULL`, [learnerId]);
  else await q(`UPDATE message_logs SET status='read', read_at=now() WHERE learner_id=$1 AND direction='out' AND status IN ('sent','delivered')`, [learnerId]);
  const messages = await q('SELECT * FROM message_logs WHERE learner_id=$1 ORDER BY id', [learnerId]);
  const requests = await listRequests({ learnerId });
  const offers = await q(`SELECT o.*, i.name AS instructor_name FROM slot_offers o JOIN instructors i ON i.id=o.instructor_id WHERE o.offered_to=$1 ORDER BY o.id DESC LIMIT 20`, [learnerId]);
  return { learner: le, messages, requests: requests.slice(0, 10), offers };
}

export async function vacantSlots(o: { withCandidates?: boolean } = {}) {
  const slots = await q(`SELECT s.*, i.name AS instructor_name, v.label AS vehicle_label, v.type AS vehicle_type, sl.learner_id AS source_learner_id, sl.status AS source_status, sle.name AS source_learner_name
    FROM vacant_slots s JOIN instructors i ON i.id=s.instructor_id JOIN vehicles v ON v.id=s.vehicle_id LEFT JOIN lessons sl ON sl.id=s.source_lesson_id LEFT JOIN learners sle ON sle.id=sl.learner_id
    WHERE s.status IN ('open','offered') OR s.closed_at > now() - interval '3 days' OR s.detected_at > now() - interval '3 days' ORDER BY (s.status IN ('open','offered')) DESC, s.start_ts LIMIT 30`);
  for (const s of slots as any[]) {
    s.offers = await q(`SELECT o.*, le.name AS learner_name FROM slot_offers o JOIN learners le ON le.id=o.offered_to WHERE o.vacant_slot_id=$1 ORDER BY o.sequence`, [s.id]);
    s.current_offer = s.offers.find((x: any) => x.status === 'held') ?? null;
    if (o.withCandidates !== false && ['open', 'offered'].includes(s.status)) { const r = await rankCandidates(s.id, { limit: 5 }).catch(() => null); s.candidates = r?.ranked ?? []; s.excluded = r?.excluded ?? []; }
  }
  return slots;
}

export async function stats() {
  const S = await getSettings();
  const [o] = await q(`SELECT count(*)::int sent, count(*) FILTER (WHERE status='accepted')::int accepted, count(*) FILTER (WHERE status='declined')::int declined, count(*) FILTER (WHERE status IN ('expired','filled'))::int expired, count(*) FILTER (WHERE status='held')::int pending FROM slot_offers`);
  const [sl] = await q(`SELECT count(*)::int detected, count(*) FILTER (WHERE status='filled')::int recovered, count(*) FILTER (WHERE status IN ('expired','closed'))::int lost, count(*) FILTER (WHERE status IN ('open','offered'))::int active, COALESCE(sum(usable_minutes) FILTER (WHERE status='filled'),0)::int recovered_minutes FROM vacant_slots`);
  const [rq] = await q(`SELECT count(*)::int total, count(*) FILTER (WHERE status='booked')::int booked, count(*) FILTER (WHERE status IN ('pending','alternative'))::int pending, count(*) FILTER (WHERE status='declined')::int declined, count(*) FILTER (WHERE status='expired')::int expired FROM availability_requests`);
  const [rt] = await q(`SELECT COALESCE(avg(response_seconds),0)::float AS avg_s FROM availability_responses WHERE response_seconds IS NOT NULL AND (request_id IS NOT NULL OR offer_id IS NOT NULL)`);
  const [m] = await q(`SELECT count(*) FILTER (WHERE direction='out' AND status<>'skipped')::int sent, count(*) FILTER (WHERE direction='in')::int received, count(*) FILTER (WHERE status='skipped')::int skipped FROM message_logs`);
  const rev = await q(`SELECT v.type, count(*)::int n FROM vacant_slots s JOIN vehicles v ON v.id=s.vehicle_id WHERE s.status='filled' GROUP BY 1`);
  const revenue = rev.reduce((a: number, r: any) => a + r.n * ((S.revenue_per_lesson as any)[r.type] ?? 375), 0);
  const decided = sl.recovered + sl.lost;
  return { offers: o, slots: sl, requests: rq, messages: m, recovery_rate: decided ? +(sl.recovered / decided).toFixed(3) : 0, avg_response_minutes: +(rt.avg_s / 60).toFixed(1), revenue_recovered: revenue, request_conversion: rq.total ? +(rq.booked / rq.total).toFixed(3) : 0, provider: getProvider().name };
}

