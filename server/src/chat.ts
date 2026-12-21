import type express from 'express';
import { z } from 'zod';
import { q } from './db.js';
import { auth, STAFF, type Req } from './authz.js';
import { HttpError } from './scheduler.js';
import { emit, notify } from './events.js';

/** In-app messaging: one conversation per learner between the learner and the school (staff and the learner's instructor). */
async function instructorId(userId: number): Promise<number | null> {
  const [r] = await q('SELECT id FROM instructors WHERE user_id=$1', [userId]); return r?.id ?? null;
}

async function mayAccess(req: Req, learnerId: number) {
  const u = req.user;
  if (STAFF.includes(u.role)) return true;
  if (u.role === 'learner' || u.role === 'parent') return (await q('SELECT 1 FROM learners WHERE id=$1 AND (user_id=$2 OR parent_user_id=$2)', [learnerId, u.id])).length > 0;
  if (u.role === 'instructor') {
    const iid = await instructorId(u.id); if (!iid) return false;
    return (await q(`SELECT 1 FROM lessons WHERE learner_id=$1 AND instructor_id=$2 UNION SELECT 1 FROM enrollments WHERE learner_id=$1 AND primary_instructor_id=$2 LIMIT 1`, [learnerId, iid])).length > 0;
  }
  return false;
}

export default function chatRoutes(app: express.Express) {
  /** Conversation list for staff (all learners) and instructors (their own learners); learners get their single thread's summary. */
  app.get('/api/chat/threads', auth(), async (req: Req, res) => {
    const u = req.user; let where = 'TRUE'; const args: any[] = [];
    if (u.role === 'instructor') {
      const iid = await instructorId(u.id); args.push(iid ?? -1);
      where = `(l.id IN (SELECT learner_id FROM lessons WHERE instructor_id=$1) OR l.id IN (SELECT learner_id FROM enrollments WHERE primary_instructor_id=$1))`;
    } else if (!STAFF.includes(u.role)) {
      args.push(u.id); where = `(l.user_id=$1 OR l.parent_user_id=$1)`;
    }
    const q2 = String(req.query.q ?? '').trim();
    if (q2) { args.push(`%${q2}%`); where += ` AND (l.name ILIKE $${args.length} OR l.phone ILIKE $${args.length})`; }
    const learnerSide = !STAFF.includes(u.role) && u.role !== 'instructor';
    const rows = await q(`SELECT l.id AS learner_id, l.name, l.phone,
        (SELECT body FROM chat_messages m WHERE m.learner_id=l.id ORDER BY m.id DESC LIMIT 1) AS last_body,
        (SELECT created_at FROM chat_messages m WHERE m.learner_id=l.id ORDER BY m.id DESC LIMIT 1) AS last_at,
        (SELECT count(*) FROM chat_messages m WHERE m.learner_id=l.id AND m.read_at IS NULL AND m.from_learner = ${learnerSide ? 'FALSE' : 'TRUE'})::int AS unread
      FROM learners l WHERE ${where} ORDER BY last_at DESC NULLS LAST, l.name LIMIT 300`, args);
    res.json(rows);
  });

  app.get('/api/chat/:learnerId', auth(), async (req: Req, res) => {
    const id = +req.params.learnerId;
    if (!(await mayAccess(req, id))) throw new HttpError(403, 'Not allowed');
    const [learner] = await q('SELECT id, name, phone FROM learners WHERE id=$1', [id]);
    if (!learner) throw new HttpError(404, 'Learner not found');
    const messages = await q(`SELECT id, learner_id, sender_name, sender_role, from_learner, body, created_at, read_at FROM chat_messages WHERE learner_id=$1 ORDER BY id`, [id]);
    // opening the thread marks the other side's messages as read
    const learnerSide = !STAFF.includes(req.user.role) && req.user.role !== 'instructor';
    await q(`UPDATE chat_messages SET read_at=now() WHERE learner_id=$1 AND read_at IS NULL AND from_learner = $2`, [id, !learnerSide]);
    res.json({ learner, messages });
  });

  app.post('/api/chat/:learnerId', auth(), async (req: Req, res) => {
    const id = +req.params.learnerId;
    if (!(await mayAccess(req, id))) throw new HttpError(403, 'Not allowed');
    const b = z.object({ body: z.string().trim().min(1, 'Type a message').max(2000, 'Message is too long (2000 characters max)') }).parse(req.body);
    const u = req.user; const fromLearner = u.role === 'learner' || u.role === 'parent';
    const [m] = await q(`INSERT INTO chat_messages(learner_id, sender_user_id, sender_name, sender_role, from_learner, body) VALUES($1,$2,$3,$4,$5,$6) RETURNING id, learner_id, sender_name, sender_role, from_learner, body, created_at, read_at`,
      [id, u.id, u.name, u.role, fromLearner, b.body]);
    emit('chat', { learnerId: id, messageId: m.id, fromLearner });
    if (!fromLearner) await notify(id, `New message from ${u.name}: ${b.body.slice(0, 80)}`, 'chat', 'app').catch(() => {});
    res.status(201).json(m);
  });

  app.get('/api/chat-unread', auth(), async (req: Req, res) => {
    const u = req.user; const learnerSide = !STAFF.includes(u.role) && u.role !== 'instructor';
    if (STAFF.includes(u.role)) return res.json({ unread: (await q(`SELECT count(*)::int AS n FROM chat_messages WHERE read_at IS NULL AND from_learner`))[0].n });
    if (learnerSide) return res.json({ unread: (await q(`SELECT count(*)::int AS n FROM chat_messages m JOIN learners l ON l.id=m.learner_id WHERE m.read_at IS NULL AND NOT m.from_learner AND (l.user_id=$1 OR l.parent_user_id=$1)`, [u.id]))[0].n });
    const iid = await instructorId(u.id);
    res.json({ unread: (await q(`SELECT count(*)::int AS n FROM chat_messages m WHERE m.read_at IS NULL AND m.from_learner AND (m.learner_id IN (SELECT learner_id FROM lessons WHERE instructor_id=$1) OR m.learner_id IN (SELECT learner_id FROM enrollments WHERE primary_instructor_id=$1))`, [iid ?? -1]))[0].n });
  });
}
