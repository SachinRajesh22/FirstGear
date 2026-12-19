import type pg from 'pg';
import { q } from '../../db.js';
import { freeSlots } from '../../scheduler.js';
import { addDays, ymdIST } from '../../rules.js';
import * as E from './engine.js';

const HOUR = 3600e3;
/** Demo data: message threads, 2 pending requests, 1 open vacant slot with an offer out, waitlist, and one finished recovery. Runs once per schema reset. */
export default async function seed(_pool: pg.Pool) {
  const [{ n }] = await q('SELECT count(*)::int n FROM message_logs'); if (n) return;
  try { await run(); } catch (e: any) { console.error('[comms seed] skipped part of the demo data:', e.message); }
}

async function run() {
  const people = await q(`SELECT le.id, le.name, le.phone, le.pickup_address, e.id AS enrollment_id,
      (e.lessons_total - (SELECT count(*) FROM lessons l WHERE l.enrollment_id=e.id AND NOT l.is_extra AND NOT l.is_trial AND l.status IN ('scheduled','in_progress','completed','late_cancelled','no_show')))::int AS remaining,
      (SELECT id FROM lessons l WHERE l.learner_id=le.id AND l.status='scheduled' AND l.start_ts > now() + interval '30 hours' ORDER BY start_ts LIMIT 1) AS later_lesson
    FROM learners le JOIN enrollments e ON e.learner_id=le.id AND e.status='active' JOIN courses c ON c.code=e.course_code AND c.vehicle_type='car'
    WHERE le.whatsapp_consent AND le.id > 40 AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=le.user_id) ORDER BY le.id`);
  const withLater = people.filter((p: any) => p.later_lesson && p.remaining > 0), rest = people.filter((p: any) => p.remaining > 0);
  const [a, b, c] = withLater.slice(0, 3); const noConsent = rest[rest.length - 1];
  const ago = (h: number) => new Date(Date.now() - h * HOUR);
  const msg = (l: any, dir: 'in' | 'out', body: string, status: string, h: number, tpl: string | null, reqId: number | null = null) =>
    q(`INSERT INTO message_logs(direction,learner_id,phone,body,template,status,request_id,created_at,read_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)`, [dir, l.id, l.phone, body, tpl, status, reqId, ago(h)]);

  // 1) finished threads: accepted + booked, declined, and a staff chat
  if (a) {
    const [ls] = await q('SELECT * FROM lessons WHERE id=$1', [a.later_lesson]);
    const [r] = await q(`INSERT INTO availability_requests(learner_id,enrollment_id,instructor_id,vehicle_id,start_ts,end_ts,pickup,status,deadline,lesson_id,created_by,created_at,responded_at,reminder_sent)
      VALUES($1,$2,$3,$4,$5,$6,$7,'booked',$8,$9,'Owner',$10,$11,true) RETURNING id`, [a.id, a.enrollment_id, ls.instructor_id, ls.vehicle_id, ls.start_ts, ls.end_ts, a.pickup_address, ago(20), ls.id, ago(26), ago(25.5)]);
    await msg(a, 'out', `Hi ${a.name.split(' ')[0]}, are you available for your Car driving lesson on ${E.fmtDate(ls.start_ts)} from ${E.fmtTime(ls.start_ts)} to ${E.fmtTime(ls.end_ts)}? Reply YES to confirm, NO to decline.`, 'read', 26, 'lesson_availability_request', r.id);
    await msg(a, 'in', 'haan ok', 'read', 25.5, null, r.id);
    await msg(a, 'out', `Confirmed! Your lesson is booked: ${E.fmtDate(ls.start_ts)}, ${E.fmtTime(ls.start_ts)}-${E.fmtTime(ls.end_ts)}. See you there!`, 'read', 25.4, 'lesson_booked', r.id);
    await q(`INSERT INTO availability_responses(request_id,learner_id,raw_text,intent,response_seconds,created_at) VALUES($1,$2,'haan ok','YES',1800,$3)`, [r.id, a.id, ago(25.5)]);
  }
  if (b) {
    const [ls] = await q('SELECT * FROM lessons WHERE id=$1', [b.later_lesson]);
    const [r] = await q(`INSERT INTO availability_requests(learner_id,enrollment_id,instructor_id,vehicle_id,start_ts,end_ts,pickup,status,deadline,created_by,created_at,responded_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'declined',$8,'Owner',$9,$10) RETURNING id`, [b.id, b.enrollment_id, ls.instructor_id, ls.vehicle_id, ls.start_ts, ls.end_ts, b.pickup_address, ago(8), ago(30), ago(29.2)]);
    await msg(b, 'out', `Hi ${b.name.split(' ')[0]}, are you available for your Car driving lesson on ${E.fmtDate(ls.start_ts)}? Reply YES or NO.`, 'read', 30, 'lesson_availability_request', r.id);
    await msg(b, 'in', 'nahi, exam hai that day', 'read', 29.2, null, r.id);
    await msg(b, 'out', 'No problem, we have released that slot. Message us whenever you want to book another lesson.', 'read', 29.1, 'lesson_declined_ack', r.id);
    await q(`INSERT INTO availability_responses(request_id,learner_id,raw_text,intent,response_seconds,created_at) VALUES($1,$2,'nahi, exam hai that day','NO',2900,$3)`, [r.id, b.id, ago(29.2)]);
  }
  if (c) {
    await msg(c, 'out', 'Hi! Your instructor will reach your pickup 5 minutes early tomorrow. Please keep your learner licence handy.', 'read', 5, 'free_text');
    await msg(c, 'in', 'ok thanks, will do', 'read', 4.8, null);
  }

  // 2) waitlist (before the recovery demo so the ranking shows the boost)
  const used = [a, b, c, noConsent];
  const wl = rest.filter((p: any) => !used.includes(p));
  if (wl[0]) await E.addWaitlist({ learnerId: wl[0].id, wants: 'additional', note: 'Wants extra practice before the test' });
  if (wl[1]) await E.addWaitlist({ learnerId: wl[1].id, wants: 'additional', earliestOn: ymdIST(new Date()), latestOn: addDays(ymdIST(new Date()), 7), note: 'Only mornings' });

  // 3) a finished recovery (backdated 2h) and 4) one open vacant slot with an offer out right now
  const lessons = await q(`SELECT l.id FROM lessons l JOIN vehicles v ON v.id=l.vehicle_id WHERE l.status='scheduled' AND v.type='car' AND l.start_ts > now() + interval '10 hours' AND l.start_ts < now() + interval '4 days'
    AND EXTRACT(hour FROM l.start_ts AT TIME ZONE 'Asia/Kolkata') BETWEEN 7 AND 17 ORDER BY l.start_ts, l.id LIMIT 40`);
  const restore = (id: number) => q(`UPDATE lessons SET status='scheduled', cancelled_at=NULL WHERE id=$1`, [id]);
  let recovered = false, open = false;
  for (const l of lessons) {
    if (recovered && open) break;
    await q(`UPDATE lessons SET status='cancelled', cancelled_at=now() WHERE id=$1`, [l.id]);
    const slot = (await E.detectVacantSlots({ lessonId: l.id })).created[0];
    if (!slot) { await restore(l.id); continue; }
    if (!recovered) {
      const [{ mx }] = await q('SELECT COALESCE(max(id),0)::int mx FROM message_logs');
      const r1 = await E.offerNext(slot.id);
      if (r1.offered) {
        await E.handleInbound(r1.offer.offered_to, 'nahi, busy today');
        const [o2] = await q(`SELECT * FROM slot_offers WHERE vacant_slot_id=$1 AND status='held'`, [slot.id]);
        if (o2) await E.handleInbound(o2.offered_to, 'haan ok');
      }
      const [{ st }] = await q('SELECT status st FROM vacant_slots WHERE id=$1', [slot.id]);
      if (st === 'filled') {
        recovered = true;
        await q(`UPDATE message_logs SET created_at=created_at - interval '2 hours', read_at=read_at - interval '2 hours' WHERE id > $1`, [mx]);
        await q(`UPDATE slot_offers SET sent_at=sent_at - interval '2 hours', created_at=created_at - interval '2 hours', expires_at=expires_at - interval '2 hours', responded_at=responded_at - interval '2 hours' WHERE vacant_slot_id=$1`, [slot.id]);
        await q(`UPDATE vacant_slots SET detected_at=detected_at - interval '2 hours', closed_at=now() - interval '1 hour 50 minutes' WHERE id=$1`, [slot.id]);
        await q(`UPDATE availability_responses SET created_at=created_at - interval '2 hours', response_seconds=120 + (id % 4) * 150 WHERE offer_id IN (SELECT id FROM slot_offers WHERE vacant_slot_id=$1)`, [slot.id]);
      } else { await q('DELETE FROM vacant_slots WHERE id=$1', [slot.id]); await restore(l.id); }
      continue;
    }
    open = (await E.offerNext(slot.id)).offered;
    // keep the demo offer alive for hours so the countdown is visible
    if (open) await q(`UPDATE slot_offers SET expires_at=LEAST(start_ts - interval '10 minutes', now() + interval '6 hours') WHERE vacant_slot_id=$1 AND status='held'`, [slot.id]);
    if (!open) { await q('DELETE FROM vacant_slots WHERE id=$1', [slot.id]); await restore(l.id); }
  }

  // 5) two pending requests (+ one learner without consent: nothing is sent, request is marked failed)
  const tomorrow = addDays(ymdIST(new Date()), 1), dayAfter = addDays(ymdIST(new Date()), 2);
  const slots = [...(await freeSlots({ date: tomorrow, vehicle: 'car', minutes: 45 })), ...(await freeSlots({ date: dayAfter, vehicle: 'car', minutes: 45 }))].filter((s: any) => /^(07|08|16|17):[0-9]0$/.test(s.label));
  const pool2 = people.filter((p: any) => !used.includes(p) && !wl.slice(0, 2).includes(p));
  let made = 0, si = 1;
  for (const p of pool2) {
    if (made >= 2) break;
    for (; si < slots.length; si += 4) {
      try { await E.createRequest({ learnerId: p.id, start: new Date(slots[si].start), createdBy: 'Owner' }); made++; si += 4; break; } catch { /* try next slot */ }
    }
  }
  if (noConsent) {
    await q('UPDATE learners SET whatsapp_consent=false WHERE id=$1', [noConsent.id]);
    for (const s of slots.slice(2)) { try { await E.createRequest({ learnerId: noConsent.id, start: new Date(s.start), createdBy: 'Owner' }); break; } catch { /* next */ } }
  }
  const spare = rest.filter((p: any) => !used.includes(p) && !wl.slice(0, 2).includes(p) && p.later_lesson);
  if (spare[0]) await E.addWaitlist({ learnerId: spare[0].id, wants: 'earlier', note: 'Test in 2 weeks, wants to move lessons up' });
}
