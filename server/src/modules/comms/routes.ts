import type { Express } from 'express';
import { z } from 'zod';
import { auth, STAFF, type Req } from '../../authz.js';
import { HttpError, freeSlots } from '../../scheduler.js';
import { q } from '../../db.js';
import { lessonMinutes } from '../../rules.js';
import { TEMPLATES, parseIntent } from './parse.js';
import { getProvider } from './provider.js';
import * as E from './engine.js';

const iso = z.string().refine(s => !isNaN(Date.parse(s)), 'Invalid date/time');
const last10 = (p: string) => String(p ?? '').replace(/\D/g, '').slice(-10);

/** Mount this module's API routes. Everything is under /api/comms. WhatsApp is simulated; see provider.ts to go live. */
export default function mount(app: Express) {
  const S = auth(...STAFF);

  // ---- conversations ----
  app.get('/api/comms/inbox', S, async (req, res) => res.json(await E.inbox(req.query.q ? String(req.query.q) : undefined)));
  app.get('/api/comms/thread/:learnerId', S, async (req, res) => res.json(await E.thread(+req.params.learnerId, req.query.as === 'phone' ? 'phone' : 'staff')));
  app.get('/api/comms/templates', S, (_req, res) => res.json(Object.entries(TEMPLATES).map(([key, t]) => ({ key, name: t.name, body: t.body }))));
  app.post('/api/comms/send', S, async (req, res) => {   // free-text staff message (respects consent)
    const b = z.object({ learner_id: z.number().int(), text: z.string().min(1).max(1000) }).parse(req.body);
    res.status(201).json(await E.sendMessage({ learnerId: b.learner_id, template: 'staff_text', vars: { text: b.text }, rawBody: b.text }));
  });

  // ---- availability requests ----
  app.post('/api/comms/requests', S, async (req: Req, res) => {
    const b = z.object({ learner_id: z.number().int(), start: iso, instructor_id: z.number().int().nullish(), vehicle_id: z.number().int().nullish(), pickup: z.string().nullish(), enrollment_id: z.number().int().nullish(), deadline_hours: z.number().positive().max(72).optional() }).parse(req.body);
    res.status(201).json(await E.createRequest({ learnerId: b.learner_id, start: new Date(b.start), instructorId: b.instructor_id, vehicleId: b.vehicle_id, pickup: b.pickup, enrollmentId: b.enrollment_id, deadlineHours: b.deadline_hours, createdBy: req.user?.name ?? 'staff' }));
  });
  app.get('/api/comms/requests', S, async (req, res) => res.json(await E.listRequests({ status: req.query.status ? String(req.query.status) : undefined })));
  app.post('/api/comms/requests/:id/cancel', S, async (req, res) => {
    const [r] = await q(`UPDATE availability_requests SET status='cancelled', responded_at=now() WHERE id=$1 AND status IN ('pending','alternative') RETURNING *`, [+req.params.id]);
    if (!r) throw new HttpError(409, 'Request is not open'); E.ping('request', { id: r.id }); res.json(r);
  });
  app.get('/api/comms/suggest-slots', S, async (req, res) => {   // composer helper: free instructor+car combos for a learner on a date
    const lid = Number(req.query.learner_id), date = String(req.query.date ?? '');
    if (!lid || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'learner_id and date (YYYY-MM-DD) required');
    const [le] = await q('SELECT preferred_instructor_gender g FROM learners WHERE id=$1', [lid]);
    const [en] = await q(`SELECT c.vehicle_type FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE e.learner_id=$1 AND e.status='active' ORDER BY e.id DESC LIMIT 1`, [lid]);
    if (!en) throw new HttpError(422, 'Learner has no active course');
    const slots = await freeSlots({ date, vehicle: en.vehicle_type, minutes: lessonMinutes(en.vehicle_type), genderPref: le?.g });
    res.json(slots.filter((_s, i) => i % 2 === 0).slice(0, 24).map(s => ({ start: s.start, end: s.end, label: s.label, instructor: s.instructors[0], vehicle: s.vehicles[0] })));
  });

  // ---- the student's phone (simulator) + provider webhook ----
  app.post('/api/comms/simulate-reply', S, async (req, res) => {
    const b = z.object({ learner_id: z.number().int(), text: z.string().min(1).max(500) }).parse(req.body);
    const [{ max }] = await q('SELECT COALESCE(max(id),0)::int AS max FROM message_logs WHERE learner_id=$1', [b.learner_id]);
    const out = await E.handleInbound(b.learner_id, b.text);
    const replies = await q(`SELECT * FROM message_logs WHERE learner_id=$1 AND id > $2 AND direction='out' ORDER BY id`, [b.learner_id, max]);
    res.json({ ...out, replies });
  });
  app.get('/api/comms/parse', S, (req, res) => res.json(parseIntent(String(req.query.text ?? ''))));   // debugging aid for the intent parser
  app.get('/api/comms/webhook', (req, res) => {   // Meta webhook verification handshake
    if (req.query['hub.verify_token'] === (process.env.COMMS_VERIFY_TOKEN ?? 'firstgear') && req.query['hub.challenge']) return res.status(200).send(String(req.query['hub.challenge']));
    res.sendStatus(403);
  });
  // Accepts {from, text} (simulator) or the WhatsApp Business Cloud API envelope. Replies 200 quickly like Meta expects.
  app.post('/api/comms/webhook', async (req, res) => {
    if (process.env.COMMS_WEBHOOK_SECRET && req.headers['x-webhook-secret'] !== process.env.COMMS_WEBHOOK_SECRET) throw new HttpError(401, 'Bad webhook secret');
    const { messages, statuses } = getProvider().parseWebhook(req.body);
    let handled = 0, unknown = 0;
    for (const s of statuses) await q('UPDATE message_logs SET status=$2, read_at=CASE WHEN $2=\'read\' THEN now() ELSE read_at END WHERE provider_msg_id=$1', [s.providerMsgId, s.status]);
    for (const m of messages) {
      const [le] = await q(`SELECT id FROM learners WHERE right(regexp_replace(phone,'\\D','','g'),10)=$1 LIMIT 1`, [last10(m.from)]);
      if (!le) { unknown++; await q(`INSERT INTO message_logs(direction,phone,body,status,provider) VALUES('in',$1,$2,'delivered',$3)`, [m.from, m.text, getProvider().name]); continue; }
      await E.handleInbound(le.id, m.text, m.providerMsgId); handled++;
    }
    res.json({ ok: true, handled, unknown, statuses: statuses.length });
  });

  // ---- jobs + vacant slot recovery ----
  app.post('/api/comms/jobs/run', S, async (_req, res) => res.json(await E.runJobs()));
  app.post('/api/comms/recover', S, async (req, res) => {
    const b = z.object({ lesson_id: z.number().int().optional() }).parse(req.body ?? {});
    const det = await E.detectVacantSlots({ lessonId: b.lesson_id });
    if (b.lesson_id && !det.created.length) {
      const [ex] = await q('SELECT * FROM vacant_slots WHERE source_lesson_id=$1', [b.lesson_id]);
      if (!ex) throw new HttpError(422, 'That lesson has not freed a usable slot (it must be cancelled / needs_reschedule, in the future, with a free instructor and car and a long enough gap).');
      det.created.push(ex);
    }
    const offers = [];
    for (const s of det.created) offers.push({ slot_id: s.id, ...(await E.offerNext(s.id).catch((e: any) => ({ offered: false, reason: e.message }))) });
    res.json({ slots: det.created, skipped: det.skipped, offers });
  });
  app.get('/api/comms/vacant-slots', S, async (_req, res) => res.json(await E.vacantSlots()));
  app.post('/api/comms/vacant-slots/:id/offer-next', S, async (req, res) => res.json(await E.offerNext(+req.params.id, { skipHeld: true })));
  app.get('/api/comms/stats', S, async (_req, res) => res.json(await E.stats()));

  // ---- waitlist ----
  app.get('/api/comms/waitlist', S, async (_req, res) => res.json(await E.listWaitlist()));
  app.post('/api/comms/waitlist', S, async (req, res) => {
    const b = z.object({ learner_id: z.number().int(), wants: z.enum(['earlier', 'additional']).default('additional'), earliest_on: z.string().nullish(), latest_on: z.string().nullish(), note: z.string().nullish() }).parse(req.body);
    res.status(201).json(await E.addWaitlist({ learnerId: b.learner_id, wants: b.wants, earliestOn: b.earliest_on || null, latestOn: b.latest_on || null, note: b.note }));
  });
  app.delete('/api/comms/waitlist/:id', S, async (req, res) => {
    const [w] = await q(`UPDATE waitlist SET status='removed' WHERE id=$1 AND status='active' RETURNING *`, [+req.params.id]);
    if (!w) throw new HttpError(404, 'Waitlist entry not found'); E.ping('waitlist', { id: w.id }); res.json({ ok: true });
  });

  // reminder + deadline + vacant-slot poller (once a minute). Disable with COMMS_JOBS=off.
  if (process.env.COMMS_JOBS !== 'off') setInterval(() => { E.runJobs().catch(e => console.error('[comms] job failed:', e.message)); }, 60e3).unref();
}
