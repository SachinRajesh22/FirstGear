import express from 'express'; import cors from 'cors'; import jwt from 'jsonwebtoken'; import bcrypt from 'bcryptjs'; import { z, ZodError } from 'zod';
import { q, tx } from './db.js';
import { bus, emit, notify, audit } from './events.js';
import { auth, STAFF, SECRET, type Req } from './authz.js';
import { modules } from './modules/index.js';
import { HttpError, freeSlots, bookLesson, cancelLesson, rescheduleLesson, reassign, lessonBalance } from './scheduler.js';
import { computeProgress } from './progress.js';
import { buildInvoiceLines, validateTestDate, ymdIST, istDate, addDays, readiness, lessonMinutes, earliestTestDate, llExpiry } from './rules.js';

const app = express(); app.use(cors()); app.use(express.json({ limit: '2mb' }));
async function canSee(req: Req, learnerId: number) {
  const u = req.user; if (STAFF.includes(u.role)) return true;
  if (u.role === 'instructor') return (await q(`SELECT 1 FROM lessons l JOIN instructors i ON i.id=l.instructor_id WHERE i.user_id=$1 AND l.learner_id=$2 LIMIT 1`, [u.id, learnerId])).length > 0;
  return (await q('SELECT 1 FROM learners WHERE id=$1 AND (user_id=$2 OR parent_user_id=$2)', [learnerId, u.id])).length > 0;
}
const guard = async (req: Req, id: number) => { if (!(await canSee(req, id))) throw new HttpError(403, 'You cannot view this learner'); };

// ---------- auth ----------
app.post('/api/auth/login', async (req, res) => {
  const { email, password } = z.object({ email: z.string().email(), password: z.string().min(1) }).parse(req.body);
  const [u] = await q('SELECT * FROM users WHERE email=$1', [email.toLowerCase()]);
  if (!u || !bcrypt.compareSync(password, u.password_hash)) throw new HttpError(401, 'Wrong email or password');
  const [learner] = await q('SELECT id FROM learners WHERE user_id=$1 OR parent_user_id=$1 ORDER BY id LIMIT 1', [u.id]);
  const [instr] = await q('SELECT id FROM instructors WHERE user_id=$1', [u.id]);
  const user = { id: u.id, role: u.role, name: u.name, learnerId: learner?.id ?? null, instructorId: instr?.id ?? null };
  res.json({ token: jwt.sign(user, SECRET, { expiresIn: '12h' }), user });
});
app.get('/api/me', auth(), (req: Req, res) => res.json(req.user));
app.get('/api/health', (_r, res) => res.json({ ok: true }));

// ---------- enquiries (public form + staff CRM) ----------
const leadSchema = z.object({ name: z.string().min(2), phone: z.string().regex(/^\d{10}$/, 'Phone must be 10 digits'), source: z.enum(['call', 'walk-in', 'whatsapp', 'web']).default('web'),
  vehicle_interest: z.enum(['car', 'scooter']), has_learner_licence: z.boolean().optional(), pickup_address: z.string().optional(), notes: z.string().optional() });
app.post('/api/public/enquiry', async (req, res) => {
  const b = leadSchema.parse(req.body);
  const [dup] = await q(`SELECT id FROM leads WHERE phone=$1 AND status IN ('new','contacted','trial_booked')`, [b.phone]);
  if (dup) return res.json({ id: dup.id, duplicate: true, message: 'We already have your enquiry. We will call you soon.' });
  const [l] = await q(`INSERT INTO leads(name,phone,source,vehicle_interest,has_learner_licence,pickup_address,notes,follow_up_on) VALUES($1,$2,$3,$4,$5,$6,$7,CURRENT_DATE+1) RETURNING *`,
    [b.name, b.phone, b.source, b.vehicle_interest, b.has_learner_licence ?? null, b.pickup_address ?? null, b.notes ?? null]);
  emit('lead', { id: l.id, name: l.name }); res.status(201).json(l);
});
app.get('/api/courses', async (_q, res) => res.json(await q('SELECT * FROM courses ORDER BY price')));
app.get('/api/leads', auth(...STAFF), async (req, res) => res.json(await q(`SELECT * FROM leads ${req.query.status ? 'WHERE status=$1' : ''} ORDER BY (status='converted'), follow_up_on NULLS LAST, created_at DESC LIMIT 200`, req.query.status ? [req.query.status] : [])));
app.post('/api/leads', auth(...STAFF), async (req, res) => res.status(201).json((await q(`INSERT INTO leads(name,phone,source,vehicle_interest,has_learner_licence,pickup_address,notes,follow_up_on) VALUES($1,$2,$3,$4,$5,$6,$7,CURRENT_DATE+1) RETURNING *`,
  (b => [b.name, b.phone, b.source, b.vehicle_interest, b.has_learner_licence ?? null, b.pickup_address ?? null, b.notes ?? null])(leadSchema.parse(req.body))))[0]));
app.patch('/api/leads/:id', auth(...STAFF), async (req, res) => {
  const b = z.object({ status: z.enum(['new', 'contacted', 'trial_booked', 'converted', 'lost']).optional(), follow_up_on: z.string().optional(), notes: z.string().optional() }).parse(req.body);
  res.json((await q('UPDATE leads SET status=COALESCE($2,status), follow_up_on=COALESCE($3,follow_up_on), notes=COALESCE($4,notes) WHERE id=$1 RETURNING *', [req.params.id, b.status, b.follow_up_on, b.notes]))[0]);
});

// ---------- learners ----------
app.get('/api/learners', auth(...STAFF, 'instructor'), async (req, res) => {
  const s = `%${String(req.query.search ?? '').toLowerCase()}%`;
  res.json(await q(`SELECT l.id,l.name,l.phone,l.pickup_address,l.has_learner_licence, e.course_code, e.id AS enrollment_id, e.lessons_total,
      (SELECT count(*) FROM lessons x WHERE x.enrollment_id=e.id AND NOT x.is_extra AND NOT x.is_trial AND x.status IN ('scheduled','in_progress','completed','late_cancelled','no_show'))::int AS used,
      li.stage FROM learners l LEFT JOIN LATERAL (SELECT * FROM enrollments WHERE learner_id=l.id ORDER BY id DESC LIMIT 1) e ON true LEFT JOIN licences li ON li.learner_id=l.id
      WHERE lower(l.name) LIKE $1 OR l.phone LIKE $1 ORDER BY l.name LIMIT 100`, [s]));
});
const learnerSchema = z.object({ name: z.string().min(2), phone: z.string().regex(/^\d{10}$/), email: z.string().email().optional(), address: z.string().optional(), pickup_address: z.string().optional(),
  has_learner_licence: z.boolean().default(false), preferred_instructor_gender: z.enum(['F', 'M']).nullable().optional(), guardian_name: z.string().optional(), guardian_phone: z.string().optional(), dob: z.string().optional() });
app.post('/api/learners', auth(...STAFF), async (req, res) => {
  const b = learnerSchema.parse(req.body);
  const [dup] = await q('SELECT id FROM learners WHERE phone=$1', [b.phone]); if (dup) throw new HttpError(409, `A learner with this phone already exists (#${dup.id})`);
  const [l] = await q(`INSERT INTO learners(name,phone,email,address,pickup_address,has_learner_licence,preferred_instructor_gender,guardian_name,guardian_phone,dob) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [b.name, b.phone, b.email, b.address, b.pickup_address, b.has_learner_licence, b.preferred_instructor_gender ?? null, b.guardian_name, b.guardian_phone, b.dob]);
  res.status(201).json(l);
});
app.get('/api/learners/:id', auth(), async (req: Req, res) => {
  const id = +req.params.id; await guard(req, id);
  const [learner] = await q('SELECT * FROM learners WHERE id=$1', [id]); if (!learner) throw new HttpError(404, 'Learner not found');
  const [enrollments, lessons, licence, invoices, mocks] = await Promise.all([
    q(`SELECT e.*, c.name AS course_name, c.vehicle_type, (SELECT count(*) FROM lessons x WHERE x.enrollment_id=e.id AND NOT x.is_extra AND NOT x.is_trial AND x.status IN ('scheduled','in_progress','completed','late_cancelled','no_show'))::int AS used FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE learner_id=$1 ORDER BY id DESC`, [id]),
    q(`SELECT l.*, i.name AS instructor_name, v.label AS vehicle_label FROM lessons l JOIN instructors i ON i.id=l.instructor_id LEFT JOIN vehicles v ON v.id=l.vehicle_id WHERE l.learner_id=$1 ORDER BY l.start_ts DESC LIMIT 60`, [id]),
    q('SELECT * FROM licences WHERE learner_id=$1', [id]),
    q(`SELECT i.*, COALESCE((SELECT sum(amount) FROM payments p WHERE p.invoice_id=i.id),0) AS paid FROM invoices i WHERE learner_id=$1 ORDER BY id DESC`, [id]),
    q('SELECT * FROM mock_tests WHERE learner_id=$1 ORDER BY taken_at DESC', [id]),
  ]);
  res.json({ learner, enrollments, lessons, licence: licence[0] ?? null, invoices, mocks });
});
app.post('/api/learners/:id/sign', auth(...STAFF, 'learner', 'parent'), async (req: Req, res) => {
  const id = +req.params.id; await guard(req, id); const { signature } = z.object({ signature: z.string().min(2) }).parse(req.body);
  res.json((await q('UPDATE learners SET signed_at=now(), signature=$2 WHERE id=$1 RETURNING id,signed_at,signature', [id, signature]))[0]);
});
app.patch('/api/learners/:id/docs', auth(...STAFF), async (req, res) => {
  const docs = z.object({ id: z.boolean().optional(), address_proof: z.boolean().optional(), photo: z.boolean().optional() }).parse(req.body);
  const [l] = await q(`UPDATE learners SET docs = docs || $2::jsonb WHERE id=$1 RETURNING docs`, [req.params.id, JSON.stringify(docs)]);
  const d = l.docs; if (d.id && d.address_proof && d.photo) await q(`UPDATE licences SET stage='docs_collected' WHERE learner_id=$1 AND stage='docs_pending'`, [req.params.id]);
  res.json(l);
});
app.get('/api/learners/:id/progress', auth(), async (req: Req, res) => {
  const id = +req.params.id; await guard(req, id);
  res.json((await computeProgress(id)) ?? { skills: [], suggestions: [], history: [], overall: null, readiness: { ready: false, reasons: ['not enrolled'] }, completed: 0 });
});
app.post('/api/learners/:id/mock-test', auth(), async (req: Req, res) => {
  const id = +req.params.id; await guard(req, id); const b = z.object({ score: z.number().int().min(0), total: z.number().int().min(1) }).refine(x => x.score <= x.total).parse(req.body);
  res.status(201).json((await q('INSERT INTO mock_tests(learner_id,score,total) VALUES($1,$2,$3) RETURNING *', [id, b.score, b.total]))[0]);
});

// ---------- enrollment + billing ----------
app.post('/api/enrollments', auth(...STAFF), async (req, res) => {
  const b = z.object({ learner_id: z.number().int(), course_code: z.string(), lessons: z.number().int().min(1).max(20).optional(), instructor_id: z.number().int().optional(), lead_id: z.number().int().optional() }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [co] } = await c.query('SELECT * FROM courses WHERE code=$1', [b.course_code]); if (!co) throw new HttpError(404, 'Unknown course');
    const { rows: [le] } = await c.query('SELECT * FROM learners WHERE id=$1', [b.learner_id]); if (!le) throw new HttpError(404, 'Learner not found');
    if (!le.signed_at) throw new HttpError(422, 'Enrollment form must be signed first');
    const n = co.per_lesson ? (b.lessons ?? 1) : co.lessons; const fee = co.per_lesson ? n * Number(co.price) : Number(co.price);
    const { rows: [en] } = await c.query('INSERT INTO enrollments(learner_id,course_code,fee,lessons_total,primary_instructor_id) VALUES($1,$2,$3,$4,$5) RETURNING *', [b.learner_id, co.code, fee, n, b.instructor_id ?? null]);
    const inv = buildInvoiceLines(fee, co.includes_licence_help, co.name);
    const { rows: [iv] } = await c.query(`INSERT INTO invoices(number,learner_id,enrollment_id,lines,school_total,gst_total,govt_total,grand_total,due_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8,CURRENT_DATE+7) RETURNING *`,
      [`INV-${new Date().getFullYear()}${String(en.id).padStart(4, '0')}`, b.learner_id, en.id, JSON.stringify(inv.lines), inv.school_total, inv.gst_total, inv.govt_total, inv.grand_total]);
    if (co.includes_licence_help || co.vehicle_type === 'car') await c.query(`INSERT INTO licences(learner_id,stage) VALUES($1,$2) ON CONFLICT DO NOTHING`, [b.learner_id, le.has_learner_licence ? 'll_applied' : 'docs_pending']);
    if (b.lead_id) await c.query(`UPDATE leads SET status='converted', learner_id=$2 WHERE id=$1`, [b.lead_id, b.learner_id]);
    return { enrollment: en, invoice: iv };
  });
  await notify(b.learner_id, 'Welcome to FirstGear! Your enrollment is confirmed. Book your first lesson from your dashboard.', 'enrolment'); res.status(201).json(out);
});
app.get('/api/invoices', auth(...STAFF), async (req, res) => res.json(await q(`SELECT i.*, l.name AS learner_name, l.phone, COALESCE((SELECT sum(amount) FROM payments p WHERE p.invoice_id=i.id),0)::float AS paid FROM invoices i JOIN learners l ON l.id=i.learner_id
  ${req.query.unpaid ? `WHERE i.status IN ('issued','part_paid')` : ''} ORDER BY i.id DESC LIMIT 300`)));
app.get('/api/invoices/:id', auth(), async (req: Req, res) => {
  const [i] = await q('SELECT i.*, l.name AS learner_name, l.phone, l.address FROM invoices i JOIN learners l ON l.id=i.learner_id WHERE i.id=$1', [req.params.id]); if (!i) throw new HttpError(404, 'Not found');
  await guard(req, i.learner_id); const payments = await q('SELECT * FROM payments WHERE invoice_id=$1 ORDER BY paid_at', [i.id]);
  res.json({ ...i, payments, paid: payments.reduce((s: number, p: any) => s + Number(p.amount), 0) });
});
app.post('/api/invoices/:id/pay', auth(...STAFF), async (req, res) => {
  const b = z.object({ amount: z.number().positive(), mode: z.enum(['cash', 'card', 'upi']) }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [i] } = await c.query('SELECT * FROM invoices WHERE id=$1 FOR UPDATE', [req.params.id]); if (!i) throw new HttpError(404, 'Not found');
    const { rows: [{ paid }] } = await c.query('SELECT COALESCE(sum(amount),0)::float paid FROM payments WHERE invoice_id=$1', [i.id]);
    const balance = Number(i.grand_total) - paid; if (b.amount > balance + 0.001) throw new HttpError(422, `Amount exceeds balance of Rs ${balance.toFixed(2)}`);
    await c.query('INSERT INTO payments(invoice_id,amount,mode) VALUES($1,$2,$3)', [i.id, b.amount, b.mode]);
    const np = paid + b.amount; const st = np >= Number(i.grand_total) - 0.001 ? 'paid' : 'part_paid';
    const { rows: [u] } = await c.query('UPDATE invoices SET status=$2 WHERE id=$1 RETURNING *', [i.id, st]); return { ...u, paid: np, balance: Number(i.grand_total) - np };
  });
  emit('payment', { invoiceId: out.id }); res.json(out);
});

// ---------- scheduling ----------
app.get('/api/slots', auth(), async (req: Req, res) => {
  const qs = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), enrollment_id: z.coerce.number().optional(), vehicle: z.enum(['car', 'scooter']).optional(), gender: z.enum(['F', 'M']).optional() }).parse(req.query);
  let vehicle = qs.vehicle ?? 'car', gender = qs.gender ?? null;
  if (qs.enrollment_id) { const b = await lessonBalance({ query: (t: string, p: any[]) => q(t, p).then(rows => ({ rows })) }, qs.enrollment_id); vehicle = b.vehicle_type; if (!gender) { const [l] = await q('SELECT preferred_instructor_gender g FROM learners WHERE id=$1', [b.learner_id]); gender = l?.g ?? null; } }
  res.json(await freeSlots({ date: qs.date, vehicle, minutes: lessonMinutes(vehicle), genderPref: gender as any }));
});
const bookSchema = z.object({ enrollment_id: z.number().int(), start: z.string(), instructor_id: z.number().int().optional(), vehicle_id: z.number().int().optional(), pickup: z.string().optional(), trial: z.boolean().optional() });
app.post('/api/lessons', auth(), async (req: Req, res) => {
  const b = bookSchema.parse(req.body);
  const [en] = await q('SELECT learner_id FROM enrollments WHERE id=$1', [b.enrollment_id]); if (!en) throw new HttpError(404, 'Enrollment not found'); await guard(req, en.learner_id);
  const out = await tx(c => bookLesson(c, { enrollmentId: b.enrollment_id, start: new Date(b.start), instructorId: b.instructor_id, vehicleId: b.vehicle_id, pickup: b.pickup, trial: b.trial }));
  await notify(en.learner_id, `Lesson booked: ${new Date(out.start_ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} with ${out.instructor_name}, ${out.vehicle_label}.${out.extra_charge ? ` Extra lesson charge Rs ${out.extra_charge}.` : ''}`, 'booking');
  emit('lesson', { id: out.id, action: 'booked' }); res.status(201).json(out);
});
async function lessonGuard(req: Req, lessonId: number) { const [l] = await q('SELECT learner_id FROM lessons WHERE id=$1', [lessonId]); if (!l) throw new HttpError(404, 'Lesson not found'); await guard(req, l.learner_id); return l; }
app.post('/api/lessons/:id/cancel', auth(), async (req: Req, res) => {
  const l = await lessonGuard(req, +req.params.id); const out = await tx(c => cancelLesson(c, +req.params.id, req.user.name));
  await audit(req.user.name, out.status, 'lesson', out.id); await notify(l.learner_id, out.message, 'cancellation'); emit('lesson', { id: out.id, action: 'cancelled' }); res.json(out);
});
app.post('/api/lessons/:id/reschedule', auth(), async (req: Req, res) => {
  const b = z.object({ start: z.string() }).parse(req.body); const l = await lessonGuard(req, +req.params.id);
  const out = await tx(c => rescheduleLesson(c, +req.params.id, new Date(b.start), STAFF.includes(req.user.role)));
  await audit(req.user.name, 'reschedule', 'lesson', out.id, { to: b.start }); await notify(l.learner_id, 'Your lesson has been moved to the new time.', 'reschedule'); emit('lesson', { id: out.id, action: 'moved' }); res.json(out);
});
app.post('/api/lessons/:id/start', auth('instructor', ...STAFF), async (req, res) => {
  const [l] = await q(`UPDATE lessons SET status='in_progress', actual_start=now() WHERE id=$1 AND status='scheduled' RETURNING *`, [req.params.id]); if (!l) throw new HttpError(409, 'Lesson is not in a startable state');
  emit('lesson', { id: l.id, action: 'started' }); res.json(l);
});
app.post('/api/lessons/:id/complete', auth('instructor', ...STAFF), async (req: Req, res) => {
  const b = z.object({ scores: z.array(z.object({ skill: z.string(), score: z.number().int().min(1).max(5) })).min(1, 'Answer at least one question'), distance_km: z.number().min(0).max(200).optional(), smoothness_score: z.number().int().min(0).max(100).optional(), note: z.string().optional() }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [l] } = await c.query('SELECT * FROM lessons WHERE id=$1 FOR UPDATE', [req.params.id]); if (!l) throw new HttpError(404, 'Not found');
    if (!['scheduled', 'in_progress'].includes(l.status)) throw new HttpError(409, `Lesson is ${l.status}`);
    const { rows: names } = await c.query('SELECT code,name FROM skills'); const nm = new Map(names.map((s: any) => [s.code, s.name]));
    for (const r of b.scores) { if (!nm.has(r.skill)) throw new HttpError(422, `Unknown question ${r.skill}`);
      await c.query(`INSERT INTO lesson_ratings(lesson_id,learner_id,skill_code,rating,score) VALUES($1,$2,$3,$4,$5) ON CONFLICT (lesson_id,skill_code) DO UPDATE SET score=EXCLUDED.score, rating=EXCLUDED.rating`, [l.id, l.learner_id, r.skill, r.score >= 4 ? 'good' : 'needs_work', r.score]); }
    const overall = Math.round((b.scores.reduce((s, r) => s + r.score, 0) / b.scores.length) * 10) / 10;
    const strong = b.scores.filter(r => r.score >= 4).map(r => nm.get(r.skill)), weak = b.scores.filter(r => r.score <= 2).map(r => nm.get(r.skill));
    const summary = b.note ?? `Lesson rating ${overall}/5.${strong.length ? ` Strong: ${strong.join(', ')}.` : ''}${weak.length ? ` Needs more practice: ${weak.join(', ')}.` : ''}`;
    const { rows: [u] } = await c.query(`UPDATE lessons SET status='completed', actual_start=COALESCE(actual_start,start_ts), actual_end=now(), distance_km=$2, smoothness_score=$3, summary=$4, overall_rating=$5 WHERE id=$1 RETURNING *`, [l.id, b.distance_km ?? null, b.smoothness_score ?? null, summary, overall]);
    if (b.distance_km && l.vehicle_id) await c.query('UPDATE vehicles SET odometer_km = odometer_km + $2 WHERE id=$1', [l.vehicle_id, Math.round(b.distance_km)]);
    return u;
  });
  const p = await computeProgress(out.learner_id);
  await notify(out.learner_id, `Lesson summary: ${out.summary}${p?.overall ? ` Overall progress rating: ${p.overall}/5.` : ''}`, 'summary'); emit('lesson', { id: out.id, action: 'completed' });
  res.json({ ...out, progress: p ? { overall: p.overall, label: p.overallLabel, suggestions: p.suggestions } : null });
});
// Instructor's day: one card per learner with rating, trend and focus areas
app.get('/api/instructor/today', auth('instructor', ...STAFF), async (req: Req, res) => {
  const date = String(req.query.date ?? ymdIST(new Date()));
  const iid = req.user.role === 'instructor' ? req.user.instructorId : req.query.instructor_id ? +req.query.instructor_id : null;
  const rows = await q(`SELECT l.id, l.learner_id, l.start_ts, l.end_ts, l.status, l.is_extra, l.is_trial, l.pickup_address, l.overall_rating::float AS lesson_rating, le.name AS learner_name, le.phone, le.preferred_instructor_gender AS pref, v.label AS vehicle_label, v.id AS vehicle_id, c.name AS course_name, l.enrollment_id
    FROM lessons l JOIN learners le ON le.id=l.learner_id LEFT JOIN vehicles v ON v.id=l.vehicle_id JOIN enrollments e ON e.id=l.enrollment_id JOIN courses c ON c.code=e.course_code
    WHERE ($1::int IS NULL OR l.instructor_id=$1) AND l.start_ts >= $2 AND l.start_ts < $3 AND l.status NOT IN ('cancelled','late_cancelled') ORDER BY l.start_ts`, [iid, istDate(date), istDate(addDays(date, 1))]);
  const cards = await Promise.all(rows.map(async (r: any) => { const p = await computeProgress(r.learner_id);
    return { ...r, overall: p?.overall ?? null, overallLabel: p?.overallLabel ?? 'Not rated yet', completed: p?.completed ?? 0, total: p?.total ?? 0, trendDelta: p?.trendDelta ?? 0, coverage: p?.coverage ?? 0, focus: (p?.suggestions ?? []).slice(0, 2).map((s: any) => s.name) }; }));
  res.json(cards);
});app.get('/api/lessons', auth(), async (req: Req, res) => {
  const qs = z.object({ date: z.string().optional(), learner_id: z.coerce.number().optional(), instructor_id: z.coerce.number().optional(), status: z.string().optional() }).parse(req.query);
  const cond: string[] = [], p: any[] = []; const add = (c: string, v: any) => { p.push(v); cond.push(c.replace('?', '$' + p.length)); };
  if (qs.date) { add('l.start_ts >= ?', istDate(qs.date)); add('l.start_ts < ?', istDate(addDays(qs.date, 1))); }
  if (qs.learner_id) { await guard(req, qs.learner_id); add('l.learner_id = ?', qs.learner_id); } else if (!STAFF.includes(req.user.role) && req.user.role !== 'instructor') throw new HttpError(403, 'learner_id required');
  if (req.user.role === 'instructor') add('l.instructor_id = ?', req.user.instructorId); else if (qs.instructor_id) add('l.instructor_id = ?', qs.instructor_id);
  if (qs.status) add('l.status = ?', qs.status);
  res.json(await q(`SELECT l.*, le.name AS learner_name, le.phone AS learner_phone, i.name AS instructor_name, v.label AS vehicle_label, c.vehicle_type, c.name AS course_name
    FROM lessons l JOIN learners le ON le.id=l.learner_id JOIN instructors i ON i.id=l.instructor_id LEFT JOIN vehicles v ON v.id=l.vehicle_id JOIN enrollments e ON e.id=l.enrollment_id JOIN courses c ON c.code=e.course_code
    ${cond.length ? 'WHERE ' + cond.join(' AND ') : ''} ORDER BY l.start_ts LIMIT 500`, p));
});
app.get('/api/board', auth(...STAFF), async (req, res) => {
  const date = String(req.query.date ?? ymdIST(new Date()));
  const [instructors, vehicles, lessons, leaves] = await Promise.all([q('SELECT * FROM instructors WHERE active ORDER BY shift DESC, id'), q('SELECT * FROM vehicles ORDER BY type DESC, id'),
    q(`SELECT l.id,l.enrollment_id,l.learner_id,l.instructor_id,l.vehicle_id,l.start_ts,l.end_ts,l.status,l.is_extra,le.name AS learner_name FROM lessons l JOIN learners le ON le.id=l.learner_id WHERE l.start_ts>=$1 AND l.start_ts<$2 AND l.status NOT IN ('cancelled')`, [istDate(date), istDate(addDays(date, 1))]),
    q('SELECT * FROM leave WHERE $1::date BETWEEN from_date AND to_date', [date])]);
  res.json({ date, instructors, vehicles, lessons, leaves });
});
app.get('/api/instructors', auth(), async (_r, res) => res.json(await q('SELECT * FROM instructors WHERE active ORDER BY id')));
app.post('/api/instructors/:id/leave', auth(...STAFF), async (req: Req, res) => {
  const b = z.object({ from_date: z.string(), to_date: z.string().optional(), reason: z.string().default('Sick') }).parse(req.body); const to = b.to_date ?? b.from_date;
  const out = await tx(async c => { await c.query('INSERT INTO leave(instructor_id,from_date,to_date,reason) VALUES($1,$2,$3,$4)', [req.params.id, b.from_date, to, b.reason]);
    return reassign(c, { instructorId: +req.params.id, fromDate: b.from_date, toDate: to }); });
  for (const m of out.moved) { const [l] = await q('SELECT learner_id FROM lessons WHERE id=$1', [m.lessonId]); await notify(l.learner_id, 'Your instructor is unavailable. Your lesson is kept with a new instructor at the same time.', 'reassign'); }
  for (const u of out.unresolved) { const [l] = await q('SELECT learner_id FROM lessons WHERE id=$1', [u.lessonId]); await notify(l.learner_id, 'Your instructor is unavailable and we could not find a replacement at your time. Please choose a new slot.', 'reschedule_needed'); }
  await audit(req.user.name, 'instructor_leave', 'instructor', +req.params.id, out); emit('board', { reason: 'leave' }); res.json(out);
});

// ---------- fleet ----------
app.get('/api/vehicles', auth(...STAFF, 'instructor'), async (_r, res) => res.json(await q(`SELECT v.*,
  (SELECT count(*) FROM breakdowns b WHERE b.vehicle_id=v.id)::int AS breakdown_count,
  COALESCE((SELECT sum(amount) FROM vehicle_costs c WHERE c.vehicle_id=v.id),0)::float + COALESCE((SELECT sum(cost) FROM breakdowns b WHERE b.vehicle_id=v.id),0)::float AS total_cost,
  (SELECT count(*) FROM lessons l WHERE l.vehicle_id=v.id AND l.status='completed')::int AS lessons_done FROM vehicles v ORDER BY type DESC, id`)));
app.post('/api/vehicles/:id/breakdown', auth(...STAFF, 'instructor'), async (req: Req, res) => {
  const b = z.object({ description: z.string().default('Reported breakdown') }).parse(req.body);
  const out = await tx(async c => {
    await c.query(`UPDATE vehicles SET status='broken_down' WHERE id=$1`, [req.params.id]);
    await c.query('INSERT INTO breakdowns(vehicle_id,description) VALUES($1,$2)', [req.params.id, b.description]);
    return reassign(c, { vehicleId: +req.params.id });
  });
  const [v] = await q('SELECT label FROM vehicles WHERE id=$1', [req.params.id]);
  for (const m of out.moved) { const [l] = await q('SELECT learner_id FROM lessons WHERE id=$1', [m.lessonId]); await notify(l.learner_id, `${v.label} is unavailable. Your lesson stays at the same time in another car.`, 'reassign'); }
  for (const u of out.unresolved) { const [l] = await q('SELECT learner_id FROM lessons WHERE id=$1', [u.lessonId]); await notify(l.learner_id, `${v.label} broke down and no other car is free at your time. Please pick a new slot.`, 'reschedule_needed'); }
  await notify(null, `${v.label} broke down: ${b.description}. ${out.moved.length} lessons moved, ${out.unresolved.length} need rescheduling.`, 'breakdown', 'push', 'staff');
  await audit(req.user.name, 'breakdown', 'vehicle', +req.params.id, out); emit('breakdown', { vehicle: v.label, ...out }); res.json(out);
});
app.post('/api/vehicles/:id/resolve', auth(...STAFF), async (req, res) => {
  const b = z.object({ cost: z.number().min(0).default(0) }).parse(req.body);
  await q(`UPDATE vehicles SET status='available' WHERE id=$1`, [req.params.id]); await q('UPDATE breakdowns SET resolved_at=now(), cost=$2 WHERE vehicle_id=$1 AND resolved_at IS NULL', [req.params.id, b.cost]); emit('board', {}); res.json({ ok: true });
});
app.post('/api/vehicles/:id/costs', auth(...STAFF), async (req, res) => {
  const b = z.object({ kind: z.enum(['fuel', 'service', 'repair', 'insurance']), amount: z.number().positive(), note: z.string().optional() }).parse(req.body);
  res.status(201).json((await q('INSERT INTO vehicle_costs(vehicle_id,kind,amount,note) VALUES($1,$2,$3,$4) RETURNING *', [req.params.id, b.kind, b.amount, b.note]))[0]);
});
app.get('/api/fines', auth(...STAFF), async (_r, res) => res.json(await q(`SELECT f.*, v.label AS vehicle_label, i.name AS instructor_name, le.name AS learner_name FROM fines f JOIN vehicles v ON v.id=f.vehicle_id LEFT JOIN instructors i ON i.id=f.instructor_id LEFT JOIN learners le ON le.id=f.learner_id ORDER BY offence_at DESC`)));
app.post('/api/fines', auth(...STAFF), async (req, res) => {
  const b = z.object({ vehicle_id: z.number().int(), offence_at: z.string(), amount: z.number().positive(), description: z.string().default('Traffic violation') }).parse(req.body);
  // trace to whoever had the car at that moment
  const [l] = await q(`SELECT id, instructor_id, learner_id FROM lessons WHERE vehicle_id=$1 AND status IN ('in_progress','completed') AND period @> $2::timestamptz`, [b.vehicle_id, b.offence_at]);
  const [f] = await q('INSERT INTO fines(vehicle_id,offence_at,amount,description,lesson_id,instructor_id,learner_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [b.vehicle_id, b.offence_at, b.amount, b.description, l?.id ?? null, l?.instructor_id ?? null, l?.learner_id ?? null]);
  res.status(201).json({ ...f, traced: !!l });
});

// ---------- licences ----------
app.get('/api/licences', auth(...STAFF), async (_r, res) => {
  const rows = await q(`SELECT li.*, le.name, le.phone, (li.ll_expires_on - CURRENT_DATE) AS days_to_expiry, (li.earliest_test_on - CURRENT_DATE) AS days_to_eligible,
     COALESCE((SELECT sum(i.grand_total)-COALESCE(sum((SELECT sum(amount) FROM payments p WHERE p.invoice_id=i.id)),0) FROM invoices i WHERE i.learner_id=le.id AND i.kind='course'),0)::float AS balance_due
     FROM licences li JOIN learners le ON le.id=li.learner_id ORDER BY li.ll_expires_on NULLS LAST`);
  res.json(rows.map((r: any) => ({ ...r, alert: r.stage === 'passed' || r.stage === 'failed' ? null : r.ll_issued_on && r.days_to_expiry < 0 ? 'expired' : r.ll_issued_on && r.days_to_expiry <= 21 ? 'expiring' : r.stage === 'll_issued' && r.days_to_eligible <= 0 ? 'ready_to_book' : r.stage === 'll_issued' && r.days_to_eligible > 0 ? 'waiting' : null })));
});
app.patch('/api/licences/:learnerId', auth(...STAFF), async (req, res) => {
  const b = z.object({ stage: z.enum(['docs_pending', 'docs_collected', 'll_applied', 'll_issued', 'test_booked', 'passed', 'failed']).optional(), ll_number: z.string().optional(), ll_issued_on: z.string().optional(), test_date: z.string().optional(), test_vehicle_id: z.number().int().optional() }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [li] } = await c.query('SELECT * FROM licences WHERE learner_id=$1 FOR UPDATE', [req.params.learnerId]); if (!li) throw new HttpError(404, 'No licence record');
    const issued = b.ll_issued_on ?? (li.ll_issued_on ? ymdIST(new Date(li.ll_issued_on)) : null);
    if (b.test_date) {
      if (!issued) throw new HttpError(422, "Record the learner's licence issue date first");
      const err = validateTestDate(issued, b.test_date); if (err) throw new HttpError(422, err);
      const { rows: [due] } = await c.query(`SELECT COALESCE(sum(i.grand_total),0) - COALESCE(sum((SELECT sum(amount) FROM payments p WHERE p.invoice_id=i.id)),0) AS bal FROM invoices i WHERE i.learner_id=$1 AND i.kind='course'`, [req.params.learnerId]);
      if (Number(due.bal) > 0.01) throw new HttpError(422, `Clear the balance of Rs ${Number(due.bal).toFixed(0)} before booking the test`);
    }
    const stage = b.stage ?? (b.test_date ? 'test_booked' : b.ll_issued_on ? 'll_issued' : li.stage);
    const attempts = ['passed', 'failed'].includes(stage) && stage !== li.stage ? li.test_attempts + 1 : li.test_attempts;
    const { rows: [u] } = await c.query(`UPDATE licences SET stage=$2, ll_number=COALESCE($3,ll_number), ll_issued_on=COALESCE($4,ll_issued_on), test_date=COALESCE($5,test_date), test_vehicle_id=COALESCE($6,test_vehicle_id), test_attempts=$7 WHERE learner_id=$1 RETURNING *`,
      [req.params.learnerId, stage, b.ll_number, b.ll_issued_on, b.test_date, b.test_vehicle_id, attempts]); return u;
  });
  if (out.stage === 'failed') await notify(+req.params.learnerId, 'Do not worry. We have set aside extra practice lessons. Reply to book a new test date.', 'test_failed');
  if (out.stage === 'passed') await notify(+req.params.learnerId, 'Congratulations on passing! Share a quick review and ask about our Refresher course.', 'test_passed');
  res.json(out);
});

// ---------- dashboard / reports ----------
app.get('/api/dashboard', auth(...STAFF), async (req, res) => {
  const period = String(req.query.period ?? 'month'); const today = ymdIST(new Date());
  const from = period === 'today' ? today : period === 'week' ? addDays(today, -6) : addDays(today, -29); const f = istDate(from), t = istDate(addDays(today, 1));
  const [income, byCourse, bySource, owing, carCost, funnel, pass, instr, util, today_] = await Promise.all([
    q(`SELECT COALESCE(sum(amount),0)::float AS total, count(*)::int n FROM payments WHERE paid_at >= $1 AND paid_at < $2`, [f, t]),
    q(`SELECT c.name, COALESCE(sum(p.amount),0)::float AS income, count(DISTINCT e.id)::int AS enrolments FROM courses c LEFT JOIN enrollments e ON e.course_code=c.code LEFT JOIN invoices i ON i.enrollment_id=e.id LEFT JOIN payments p ON p.invoice_id=i.id AND p.paid_at >= $1 AND p.paid_at < $2 GROUP BY c.name ORDER BY income DESC`, [f, t]),
    q(`SELECT CASE WHEN i.kind='extra_lesson' THEN 'Extra lessons' WHEN c.code='RF' THEN 'Refresher' WHEN c.includes_licence_help THEN 'Licence services' ELSE 'Course fees' END AS source, sum(p.amount)::float AS amount FROM payments p JOIN invoices i ON i.id=p.invoice_id LEFT JOIN enrollments e ON e.id=i.enrollment_id LEFT JOIN courses c ON c.code=e.course_code WHERE p.paid_at >= $1 AND p.paid_at < $2 GROUP BY 1`, [f, t]),
    q(`SELECT COALESCE(sum(i.grand_total - COALESCE((SELECT sum(amount) FROM payments p WHERE p.invoice_id=i.id),0)),0)::float AS owed, count(*)::int n FROM invoices i WHERE i.status IN ('issued','part_paid')`),
    q(`SELECT v.label, v.type, COALESCE((SELECT sum(amount) FROM vehicle_costs c WHERE c.vehicle_id=v.id AND c.on_date >= $1),0)::float + COALESCE((SELECT sum(cost) FROM breakdowns b WHERE b.vehicle_id=v.id AND b.reported_at >= $2),0)::float AS cost,
        (SELECT count(*) FROM lessons l WHERE l.vehicle_id=v.id AND l.status='completed' AND l.start_ts >= $2 AND l.start_ts < $3)::int AS lessons, (SELECT count(*) FROM breakdowns b WHERE b.vehicle_id=v.id)::int AS breakdowns FROM vehicles v ORDER BY cost DESC`, [from, f, t]),
    q(`SELECT (SELECT count(*) FROM leads WHERE created_at >= $1 AND created_at < $2)::int AS enquiries, (SELECT count(*) FROM leads WHERE created_at >= $1 AND created_at < $2 AND status='converted')::int AS converted`, [f, t]),
    q(`SELECT count(*) FILTER (WHERE stage='passed')::int AS passed, count(*) FILTER (WHERE stage='passed' AND test_attempts=1)::int AS first_try, count(*) FILTER (WHERE stage IN ('passed','failed'))::int AS tested FROM licences`),
    q(`SELECT i.name, i.hourly_rate::float, COALESCE(sum(EXTRACT(EPOCH FROM (l.end_ts-l.start_ts))/3600),0)::float AS hours FROM instructors i LEFT JOIN lessons l ON l.instructor_id=i.id AND l.status='completed' AND l.start_ts >= $1 AND l.start_ts < $2 GROUP BY i.id ORDER BY hours DESC`, [f, t]),
    q(`SELECT COALESCE(sum(EXTRACT(EPOCH FROM (end_ts-start_ts))/3600),0)::float AS hours, count(*)::int n FROM lessons WHERE status='completed' AND start_ts >= $1 AND start_ts < $2`, [f, t]),
    q(`SELECT count(*)::int lessons, count(*) FILTER (WHERE status='needs_reschedule')::int needs_reschedule FROM lessons WHERE start_ts >= $1 AND start_ts < $2`, [istDate(today), istDate(addDays(today, 1))]),
  ]);
  const trend = await q(`SELECT to_char(d::date,'DD Mon') AS day, COALESCE((SELECT sum(amount) FROM payments WHERE (paid_at AT TIME ZONE 'Asia/Kolkata')::date = d::date),0)::float AS income FROM generate_series($1::date, $2::date, '1 day') d ORDER BY d`, [from, today]);
  res.json({ period, from, income: income[0], byCourse, bySource, owed: owing[0], cars: carCost, funnel: funnel[0], firstTry: pass[0], payroll: instr.map((i: any) => ({ ...i, pay: +(i.hours * i.hourly_rate).toFixed(0) })), lessons: util[0], today: today_[0], trend });
});
app.get('/api/alerts', auth(...STAFF), async (_r, res) => {
  const [veh, lic, unpaid, leads] = await Promise.all([
    q(`SELECT label, 'Insurance expires ' || insurance_expiry AS msg, 'insurance' AS kind FROM vehicles WHERE insurance_expiry <= CURRENT_DATE + 14 UNION ALL SELECT label, 'Service due ' || next_service_on, 'service' FROM vehicles WHERE next_service_on <= CURRENT_DATE + 7 UNION ALL SELECT label, 'PUC expires ' || puc_expiry, 'puc' FROM vehicles WHERE puc_expiry <= CURRENT_DATE + 14 UNION ALL SELECT label, 'Out of service: ' || status, 'status' FROM vehicles WHERE status <> 'available'`),
    q(`SELECT le.name, li.ll_expires_on, (li.ll_expires_on - CURRENT_DATE) AS days FROM licences li JOIN learners le ON le.id=li.learner_id WHERE li.ll_issued_on IS NOT NULL AND li.stage NOT IN ('passed','failed') AND li.ll_expires_on <= CURRENT_DATE + 21 ORDER BY li.ll_expires_on`),
    q(`SELECT count(*)::int n FROM invoices WHERE status IN ('issued','part_paid') AND due_on < CURRENT_DATE`),
    q(`SELECT count(*)::int n FROM leads WHERE status IN ('new','contacted') AND follow_up_on <= CURRENT_DATE`),
  ]);
  res.json({ vehicles: veh, licences: lic, overdueInvoices: unpaid[0].n, leadsToFollow: leads[0].n });
});
app.get('/api/notifications', auth(), async (req: Req, res) => {
  if (STAFF.includes(req.user.role)) return res.json(await q('SELECT n.*, l.name AS learner_name FROM notifications n LEFT JOIN learners l ON l.id=n.to_learner_id ORDER BY n.id DESC LIMIT 60'));
  res.json(await q('SELECT * FROM notifications WHERE to_learner_id=$1 ORDER BY id DESC LIMIT 40', [req.user.learnerId ?? 0]));
});

// reminders: day-before SMS for lessons starting in the next 24h
export async function runReminders() {
  const rows = await q(`UPDATE lessons SET reminder_sent=true WHERE status='scheduled' AND NOT reminder_sent AND start_ts > now() AND start_ts <= now() + interval '24 hours' RETURNING id, learner_id, start_ts`);
  for (const r of rows) await notify(r.learner_id, `Reminder: your driving lesson is on ${new Date(r.start_ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}.`, 'reminder');
  return rows.length;
}
app.post('/api/jobs/reminders', auth(...STAFF), async (_r, res) => res.json({ sent: await runReminders() }));
setInterval(() => runReminders().catch(() => {}), 10 * 60e3);

// ---------- live events (SSE) ----------
app.get('/api/events', auth(), (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.flushHeaders();
  const on = (e: any) => res.write(`data: ${JSON.stringify(e)}\n\n`); bus.on('evt', on); res.write(': connected\n\n');
  const ping = setInterval(() => res.write(': ping\n\n'), 25000); req.on('close', () => { bus.off('evt', on); clearInterval(ping); });
});

// feature modules (scheduling engine, comms, finance, operations) mount their own routes
for (const m of modules) { const mod = await import(`./modules/${m}/routes.js`); mod.default(app); }

app.use((err: any, _req: any, res: any, _next: any) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (err.code === '23P01') return res.status(409).json({ error: 'That time is already taken (instructor or car busy).' });
  if (err.code === '23514') return res.status(422).json({ error: 'A business rule was violated: ' + (err.constraint ?? '') });
  console.error(err); res.status(500).json({ error: 'Something went wrong' });
});
const PORT = Number(process.env.PORT ?? 4000);
app.listen(PORT, () => console.log(`FirstGear API on http://localhost:${PORT}`));



