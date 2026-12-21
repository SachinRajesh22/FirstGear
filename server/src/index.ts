import crypto from 'node:crypto';
import express from 'express'; import cors from 'cors'; import jwt from 'jsonwebtoken'; import bcrypt from 'bcryptjs'; import { z, ZodError } from 'zod';
import { q, tx, pool } from './db.js';
import { ensureSchema } from './setup.js'; import { DEFAULTS, getSettings } from './settings.js'; import { AREAS } from './geo.js';
await ensureSchema();
import { bus, emit, notify, audit } from './events.js';
import { auth, STAFF, SECRET, type Req, revokeToken, tokenOf } from './authz.js';
import { modules } from './modules/index.js';
import { restoreFlagged, HttpError, freeSlots, bookLesson, cancelLesson, rescheduleLesson, reassign, lessonBalance } from './scheduler.js';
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
  const { email, password, role } = z.object({ email: z.string().email(), password: z.string().min(1), role: z.enum(['admin', 'staff', 'instructor', 'learner']).optional() }).parse(req.body);
  const [u] = await q('SELECT * FROM users WHERE email=$1', [email.toLowerCase()]);
  if (!u || !bcrypt.compareSync(password, u.password_hash)) throw new HttpError(401, 'Wrong email or password');
  // the role picked on the sign-in page must match the account (a parent login counts as learner)
  const asRole = u.role === 'parent' ? 'learner' : u.role;
  if (role && role !== asRole) throw new HttpError(401, `No such ${role} exists`);   // never reveal which role the account really has
  const [learner] = await q('SELECT id FROM learners WHERE user_id=$1 OR parent_user_id=$1 ORDER BY id LIMIT 1', [u.id]);
  const [instr] = await q('SELECT id FROM instructors WHERE user_id=$1', [u.id]);
  const user = { id: u.id, role: u.role, name: u.name, learnerId: learner?.id ?? null, instructorId: instr?.id ?? null, mustChange: !!u.must_change_password };
  res.json({ token: jwt.sign(user, SECRET, { expiresIn: '12h' }), user });
});
/** The signed-in user changes their own password; they must enter the current (given) one first. */
app.post('/api/auth/change-password', auth(), async (req: Req, res) => {
  const b = z.object({ current: z.string().min(1, 'Enter your current password'), next: z.string().min(8, 'New password must be at least 8 characters') }).parse(req.body);
  const [u] = await q('SELECT * FROM users WHERE id=$1', [req.user.id]); if (!u) throw new HttpError(404, 'Account not found');
  if (!bcrypt.compareSync(b.current, u.password_hash)) throw new HttpError(401, 'Current password is wrong');
  if (b.current === b.next) throw new HttpError(422, 'Choose a new password that is different from the current one');
  await q('UPDATE users SET password_hash=$2, must_change_password=FALSE WHERE id=$1', [u.id, bcrypt.hashSync(b.next, 10)]);
  const user = { ...req.user, mustChange: false }; delete (user as any).iat; delete (user as any).exp;
  res.json({ token: jwt.sign(user, SECRET, { expiresIn: '12h' }), user });
});
app.post('/api/auth/logout', (req, res) => { revokeToken(tokenOf(req)); res.json({ ok: true }); });
app.get('/api/me', auth(), (req: Req, res) => res.json(req.user));
app.get('/api/health', (_r, res) => res.json({ ok: true }));

// ---------- enquiries (public form + staff CRM) ----------
const leadSchema = z.object({ name: z.string().min(2), phone: z.string().regex(/^\d{10}$/, 'Phone must be 10 digits'), email: z.string().email('Enter a valid email').optional(), source: z.enum(['call', 'walk-in', 'whatsapp', 'web']).default('web'),
  vehicle_interest: z.enum(['car', 'scooter']), has_learner_licence: z.boolean().optional(), pickup_address: z.string().optional(), notes: z.string().optional() });
app.post('/api/public/enquiry', async (req, res) => {
  const b = leadSchema.extend({ email: z.string().email('Enter a valid email') }).parse(req.body);
  const [dup] = await q(`SELECT id FROM leads WHERE phone=$1 AND status IN ('new','contacted','trial_booked')`, [b.phone]);
  if (dup) return res.json({ id: dup.id, duplicate: true, message: 'We already have your enquiry. We will call you soon.' });
  const [l] = await q(`INSERT INTO leads(name,phone,email,source,vehicle_interest,has_learner_licence,pickup_address,notes,follow_up_on) VALUES($1,$2,$8,$3,$4,$5,$6,$7,CURRENT_DATE+1) RETURNING *`,
    [b.name, b.phone, b.source, b.vehicle_interest, b.has_learner_licence ?? null, b.pickup_address ?? null, b.notes ?? null, b.email]);
  emit('lead', { id: l.id, name: l.name }); res.status(201).json(l);
});
app.get('/api/courses', async (_q, res) => res.json(await q('SELECT * FROM courses ORDER BY price')));
/** Every enrollment with the learner's details, for the Courses page (grouped by course on the client). */
app.get('/api/courses/learners', auth(...STAFF), async (_req, res) => res.json(await q(`
  SELECT e.id AS enrollment_id, e.course_code, e.status, e.lessons_total, e.created_at AS enrolled_on,
    (SELECT count(*) FROM lessons x WHERE x.enrollment_id=e.id AND NOT x.is_extra AND NOT x.is_trial AND x.status IN ('scheduled','in_progress','completed','late_cancelled','no_show'))::int AS used,
    l.id AS learner_id, l.name, l.phone, l.email, l.pickup_address, i.name AS instructor_name,
    COALESCE((SELECT sum(grand_total) FROM invoices v WHERE v.enrollment_id=e.id),0)::float AS billed,
    COALESCE((SELECT sum(p.amount) FROM payments p JOIN invoices v ON v.id=p.invoice_id WHERE v.enrollment_id=e.id),0)::float AS paid
  FROM enrollments e JOIN learners l ON l.id=e.learner_id LEFT JOIN instructors i ON i.id=e.primary_instructor_id
  ORDER BY e.created_at DESC`)));
const courseBody = z.object({ name: z.string().min(2), price: z.number().min(0), lessons: z.number().int().min(1).max(60), lesson_minutes: z.number().int().min(15).max(120), vehicle_type: z.enum(['car', 'scooter']),
  includes_licence_help: z.boolean().default(false), per_lesson: z.boolean().default(false), extra_lesson_price: z.number().min(0).default(450) });
app.post('/api/courses', auth(...STAFF), async (req, res) => {
  const b = courseBody.extend({ code: z.string().regex(/^[A-Za-z0-9]{2,8}$/, 'Code: 2 to 8 letters or digits') }).parse(req.body); const code = b.code.toUpperCase();
  const [dup] = await q('SELECT 1 FROM courses WHERE code=$1', [code]); if (dup) throw new HttpError(409, 'A course with this code already exists');
  res.status(201).json((await q('INSERT INTO courses(code,name,price,lessons,lesson_minutes,vehicle_type,includes_licence_help,per_lesson,extra_lesson_price) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *', [code, b.name, b.price, b.lessons, b.lesson_minutes, b.vehicle_type, b.includes_licence_help, b.per_lesson, b.extra_lesson_price]))[0]);
});
app.put('/api/courses/:code', auth(...STAFF), async (req, res) => {
  const b = courseBody.parse(req.body);
  const [c] = await q('UPDATE courses SET name=$2,price=$3,lessons=$4,lesson_minutes=$5,vehicle_type=$6,includes_licence_help=$7,per_lesson=$8,extra_lesson_price=$9 WHERE code=$1 RETURNING *', [req.params.code, b.name, b.price, b.lessons, b.lesson_minutes, b.vehicle_type, b.includes_licence_help, b.per_lesson, b.extra_lesson_price]);
  if (!c) throw new HttpError(404, 'Course not found'); res.json(c);
});
/** Admin overview: fleet by state and head counts. */
app.get('/api/admin/overview', auth(...STAFF), async (_r, res) => {
  const veh = await q(`SELECT v.id, v.label, v.type, v.status,
    EXISTS (SELECT 1 FROM lessons l WHERE l.vehicle_id=v.id AND l.status IN ('scheduled','in_progress') AND now() >= l.start_ts AND now() < l.end_ts) AS running FROM vehicles v WHERE v.status <> 'retired' ORDER BY v.type, v.id`);
  const state = (v: any) => (['in_service', 'broken_down'].includes(v.status) ? 'repair' : v.running ? 'running' : 'unused');
  const fleet: any = { car: { total: 0, running: 0, unused: 0, repair: 0 }, scooter: { total: 0, running: 0, unused: 0, repair: 0 } };
  for (const v of veh) { const f = fleet[v.type]; f.total++; f[state(v)]++; }
  const [c] = await q(`SELECT (SELECT count(*) FROM users WHERE role IN ('admin','staff'))::int AS staff, (SELECT count(*) FROM instructors WHERE active)::int AS instructors,
    (SELECT count(*) FROM learners)::int AS students, (SELECT count(*) FROM learners l WHERE EXISTS (SELECT 1 FROM enrollments e WHERE e.learner_id=l.id AND e.status='active'))::int AS active_students`);
  const admins = await q(`SELECT id, name, email, phone, role FROM users WHERE role IN ('admin','staff') ORDER BY role DESC, id`);
  res.json({ fleet, vehicles: veh.map((v: any) => ({ ...v, state: state(v) })), counts: c, admins });
});
app.get('/api/leads', auth(...STAFF), async (req, res) => res.json(await q(`SELECT * FROM leads ${req.query.status ? 'WHERE status=$1' : ''} ORDER BY (status='converted'), follow_up_on NULLS LAST, created_at DESC LIMIT 200`, req.query.status ? [req.query.status] : [])));
/** Permanently removes an enquiry (the person's details) from the database. */
app.delete('/api/leads/:id', auth(...STAFF), async (req, res) => {
  const r = await q('DELETE FROM leads WHERE id=$1 RETURNING id', [+req.params.id]);
  if (!r.length) throw new HttpError(404, 'Enquiry not found');
  res.json({ deleted: r[0].id });
});
/** Enrols an enquiry: creates the learner profile from the details taken on the call (email included) and enrols them. A password is generated and handed to the learner in person; they change it after first sign-in. */
const enrolLeadSchema = z.object({ name: z.string().trim().min(2), phone: z.string().regex(/^\d{10}$/, 'Phone must be 10 digits'), email: z.string().trim().email('Enter a valid email'),
  address: z.string().trim().optional(), pickup_address: z.string().trim().optional(), dob: z.string().optional(), gender: z.enum(['F', 'M', 'O']).or(z.literal('')).optional(),
  preferred_instructor_gender: z.enum(['F', 'M']).or(z.literal('')).optional(), guardian_name: z.string().trim().optional(), guardian_phone: z.string().trim().optional(),
  has_learner_licence: z.boolean().default(false), course_code: z.string().min(1, 'Select a course'), lessons: z.number().int().min(1).max(20).optional(), instructor_id: z.number().int().optional(),
  signature: z.string().trim().min(2, 'The learner must type their full name to sign the enrollment form') });
app.post('/api/leads/:id/enrol', auth(...STAFF), async (req, res) => {
  const b = enrolLeadSchema.parse(req.body); const leadId = +req.params.id;
  const nz = (v: string | undefined) => (v === undefined || v === '' ? null : v);
  const school = (await getSettings()).school; const area = Object.keys(AREAS).find(a => (b.pickup_address ?? '').toLowerCase().includes(a.toLowerCase()));
  const pt = area ? AREAS[area] : { lat: school.lat, lng: school.lng };
  const result = await tx(async c => {
    const { rows: [lead] } = await c.query('SELECT * FROM leads WHERE id=$1 FOR UPDATE', [leadId]); if (!lead) throw new HttpError(404, 'Enquiry not found');
    if (lead.status === 'converted') throw new HttpError(409, 'This enquiry has already been enrolled');
    const email = b.email.toLowerCase();
    const { rows: [byPhone] } = await c.query('SELECT * FROM learners WHERE phone=$1', [b.phone]);
    const { rows: [byEmail] } = await c.query('SELECT id, phone FROM learners WHERE lower(email)=$1', [email]);
    if (byEmail && (!byPhone || byEmail.id !== byPhone.id)) throw new HttpError(409, 'Another learner already uses this email');
    let l: any;
    if (byPhone) {
      const { rows: [u] } = await c.query('UPDATE learners SET name=$2, email=COALESCE(email,$3), address=COALESCE($4,address), pickup_address=COALESCE($5,pickup_address), dob=COALESCE($6,dob), gender=COALESCE($7,gender), preferred_instructor_gender=COALESCE($8,preferred_instructor_gender), guardian_name=COALESCE($9,guardian_name), guardian_phone=COALESCE($10,guardian_phone), has_learner_licence=$11, signed_at=now(), signature=$12 WHERE id=$1 RETURNING *',
        [byPhone.id, b.name, email, nz(b.address), nz(b.pickup_address), nz(b.dob), nz(b.gender), nz(b.preferred_instructor_gender), nz(b.guardian_name), nz(b.guardian_phone), b.has_learner_licence, b.signature]); l = u;
    } else {
      const { rows: [n] } = await c.query('INSERT INTO learners(name,phone,email,address,pickup_address,dob,gender,preferred_instructor_gender,guardian_name,guardian_phone,has_learner_licence,lat,lng,signed_at,signature) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now(),$14) RETURNING *',
        [b.name, b.phone, email, nz(b.address), nz(b.pickup_address), nz(b.dob), nz(b.gender), nz(b.preferred_instructor_gender), nz(b.guardian_name), nz(b.guardian_phone), b.has_learner_licence, pt.lat, pt.lng, b.signature]); l = n;
    }
    let login: { email: string; password: string } | null = null;
    if (!l.user_id) {
      const password = genPassword(); const uid = await newUser(c as any, 'learner', l.name, email, password, l.phone);
      await c.query('UPDATE users SET must_change_password=TRUE WHERE id=$1', [uid]); await c.query('UPDATE learners SET user_id=$2 WHERE id=$1', [l.id, uid]); l.user_id = uid; login = { email, password };
    }
    const enrolled = await enrollTx(c as any, { learner_id: l.id, course_code: b.course_code, lessons: b.lessons, instructor_id: b.instructor_id, lead_id: leadId });
    return { learner: l, login, ...enrolled };
  });
  await notify(result.learner.id, 'Welcome to FirstGear! Your enrollment is confirmed. The school will hand you your sign-in details.', 'enrolment');
  res.status(201).json(result);
});
app.patch('/api/leads/:id', auth(...STAFF), async (req, res) => {
  const b = z.object({ status: z.enum(['new', 'contacted', 'trial_booked', 'converted', 'lost']).optional(), follow_up_on: z.string().optional(), notes: z.string().optional() }).parse(req.body);
  res.json((await q('UPDATE leads SET status=COALESCE($2,status), follow_up_on=COALESCE($3,follow_up_on), notes=COALESCE($4,notes) WHERE id=$1 RETURNING *', [req.params.id, b.status, b.follow_up_on, b.notes]))[0]);
});

// ---------- learners ----------
app.get('/api/learners', auth(...STAFF, 'instructor'), async (req, res) => {
  const s = `%${String(req.query.search ?? '').toLowerCase()}%`;
  res.json(await q(`SELECT l.id,l.name,l.phone,l.pickup_address,l.has_learner_licence, e.course_code, e.id AS enrollment_id, e.lessons_total,
      (SELECT count(*) FROM lessons x WHERE x.enrollment_id=e.id AND NOT x.is_extra AND NOT x.is_trial AND x.status IN ('scheduled','in_progress','completed','late_cancelled','no_show'))::int AS used,
      li.stage, li.test_date, li.ll_expires_on, l.preferred_instructor_gender, co.name AS course_name, co.includes_licence_help, i.name AS instructor_name,
      COALESCE((SELECT sum(z.score) FROM (SELECT DISTINCT ON (r.skill_code) r.score FROM lesson_ratings r JOIN lessons ls ON ls.id=r.lesson_id WHERE r.learner_id=l.id ORDER BY r.skill_code, ls.start_ts DESC, r.id DESC) z), 0)::int AS points,
      (SELECT count(*) * 10 FROM skills sk WHERE sk.vehicle_type = co.vehicle_type)::int AS max_points,
      (SELECT n.status FROM test_ready_notices n WHERE n.learner_id=l.id ORDER BY n.id DESC LIMIT 1) AS ready_status
      FROM learners l LEFT JOIN LATERAL (SELECT * FROM enrollments WHERE learner_id=l.id ORDER BY id DESC LIMIT 1) e ON true LEFT JOIN courses co ON co.code=e.course_code LEFT JOIN instructors i ON i.id=e.primary_instructor_id LEFT JOIN licences li ON li.learner_id=l.id
      WHERE lower(l.name) LIKE $1 OR l.phone LIKE $1 ORDER BY l.name LIMIT 200`, [s]));
});
const learnerSchema = z.object({ name: z.string().min(2), phone: z.string().regex(/^\d{10}$/), email: z.string().email().optional(), address: z.string().optional(), pickup_address: z.string().optional(),
  has_learner_licence: z.boolean().default(false), preferred_instructor_gender: z.enum(['F', 'M']).nullable().optional(), guardian_name: z.string().optional(), guardian_phone: z.string().optional(), dob: z.string().optional() });
app.post('/api/learners', auth(...STAFF), async (req, res) => {
  const b = learnerSchema.parse(req.body);
  const [dup] = await q('SELECT id FROM learners WHERE phone=$1', [b.phone]); if (dup) throw new HttpError(409, `A learner with this phone already exists (#${dup.id})`);
  // pick-up coordinates: a known area named in the address, otherwise the school's own location (planner travel estimates need a point)
  const school = (await getSettings()).school; const area = Object.keys(AREAS).find(a => (b.pickup_address ?? '').toLowerCase().includes(a.toLowerCase()));
  const pt = area ? AREAS[area] : { lat: school.lat, lng: school.lng };
  const [l] = await q(`INSERT INTO learners(name,phone,email,address,pickup_address,has_learner_licence,preferred_instructor_gender,guardian_name,guardian_phone,dob,lat,lng) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [b.name, b.phone, b.email, b.address, b.pickup_address, b.has_learner_licence, b.preferred_instructor_gender ?? null, b.guardian_name, b.guardian_phone, b.dob, pt.lat, pt.lng]);
  res.status(201).json(l);
});
/** A learner walks in: the admin adds them, a random password is generated once and handed over in person. */
const walkInSchema = learnerSchema.extend({ email: z.string().email('Enter the learner\'s email'), course_code: z.string().min(1, 'Select a course'), lessons: z.number().int().min(1).max(20).optional(), signature: z.string().trim().min(2, 'The learner must type their full name to sign the enrollment form') });
app.post('/api/learners/walk-in', auth(...STAFF), async (req, res) => {
  const b = walkInSchema.parse(req.body);
  const [dup] = await q('SELECT id FROM learners WHERE phone=$1', [b.phone]); if (dup) throw new HttpError(409, `A learner with this phone already exists (#${dup.id})`);
  const school = (await getSettings()).school; const area = Object.keys(AREAS).find(a => (b.pickup_address ?? '').toLowerCase().includes(a.toLowerCase()));
  const pt = area ? AREAS[area] : { lat: school.lat, lng: school.lng };
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; const bytes = crypto.randomBytes(10);
  const password = Array.from(bytes, x => alphabet[x % alphabet.length]).join('');
  const result = await tx(async c => {
    const uid = await newUser(c as any, 'learner', b.name, b.email, password, b.phone);
    await c.query('UPDATE users SET must_change_password=TRUE WHERE id=$1', [uid]);
    const { rows: [l] } = await c.query(`INSERT INTO learners(name,phone,email,address,pickup_address,has_learner_licence,preferred_instructor_gender,guardian_name,guardian_phone,dob,lat,lng,user_id,signed_at,signature) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now(),$14) RETURNING *`,
      [b.name, b.phone, b.email, b.address, b.pickup_address, b.has_learner_licence, b.preferred_instructor_gender ?? null, b.guardian_name, b.guardian_phone, b.dob, pt.lat, pt.lng, uid, b.signature]);
    const enrolled = await enrollTx(c as any, { learner_id: l.id, course_code: b.course_code, lessons: b.lessons });
    return { learner: l, ...enrolled };
  });
  const learner = result.learner;
  await notify(learner.id, 'Welcome to FirstGear! Your enrollment is confirmed. Book your first lesson from your dashboard.', 'enrolment');
  res.status(201).json({ learner, enrollment: result.enrollment, invoice: result.invoice, login: { email: b.email.toLowerCase(), password } });
});
/** Admin edits a learner's profile. The sign-in account (name, phone, email) is kept in step. */
const learnerEdit = z.object({ name: z.string().trim().min(2), phone: z.string().regex(/^\d{10}$/, 'Phone must be 10 digits'), email: z.string().trim().email('Enter a valid email').or(z.literal('')).optional(),
  address: z.string().trim().optional(), pickup_address: z.string().trim().optional(), dob: z.string().optional(), gender: z.enum(['F', 'M', 'O']).or(z.literal('')).optional(),
  preferred_instructor_gender: z.enum(['F', 'M']).or(z.literal('')).optional(), guardian_name: z.string().trim().optional(), guardian_phone: z.string().trim().optional() });
app.patch('/api/learners/:id', auth('admin'), async (req, res) => {
  const id = +req.params.id; const b = learnerEdit.parse(req.body);
  const [l] = await q('SELECT * FROM learners WHERE id=$1', [id]); if (!l) throw new HttpError(404, 'Learner not found');
  const [dup] = await q('SELECT id FROM learners WHERE phone=$1 AND id<>$2', [b.phone, id]); if (dup) throw new HttpError(409, `Another learner already has this phone (#${dup.id})`);
  const nz = (v: string | undefined) => (v === undefined || v === '' ? null : v);
  await tx(async c => {
    if (l.user_id) {
      const em = nz(b.email)?.toLowerCase() ?? null;
      if (em) { const { rows: [u2] } = await c.query('SELECT id FROM users WHERE email=$1 AND id<>$2', [em, l.user_id]); if (u2) throw new HttpError(409, 'That email is already used by another account'); }
      await c.query('UPDATE users SET name=$2, phone=$3, email=COALESCE($4, email) WHERE id=$1', [l.user_id, b.name, b.phone, em]);
    }
    await c.query('UPDATE learners SET name=$2, phone=$3, email=$4, address=$5, pickup_address=$6, dob=$7, gender=$8, preferred_instructor_gender=$9, guardian_name=$10, guardian_phone=$11 WHERE id=$1',
      [id, b.name, b.phone, nz(b.email), nz(b.address), nz(b.pickup_address), nz(b.dob), nz(b.gender), nz(b.preferred_instructor_gender), nz(b.guardian_name), nz(b.guardian_phone)]);
  });
  res.json((await q('SELECT * FROM learners WHERE id=$1', [id]))[0]);
});
/** Deletes rows of `table` with the given ids plus everything that depends on them, following the database's foreign keys. */
async function deleteCascade(c: { query: typeof pool.query }, table: string, ids: number[], depth = 0): Promise<void> {
  if (!ids.length || depth > 6) return;
  const { rows: fks } = await c.query(`SELECT conrelid::regclass::text AS child, a.attname AS col, confdeltype AS act,
      (SELECT a2.attname FROM pg_index i JOIN pg_attribute a2 ON a2.attrelid=i.indrelid AND a2.attnum=i.indkey[0] WHERE i.indrelid=conrelid AND i.indisprimary AND i.indnatts=1) AS pk
    FROM pg_constraint k JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=k.conkey[1]
    WHERE k.contype='f' AND k.confrelid=$1::regclass AND array_length(k.conkey,1)=1`, [table]);
  for (const fk of fks) {
    if (fk.child === table) continue;
    if (fk.act === 'n') { await c.query(`UPDATE ${fk.child} SET ${fk.col}=NULL WHERE ${fk.col} = ANY($1)`, [ids]); continue; }
    if (fk.pk) { const { rows } = await c.query(`SELECT ${fk.pk} AS id FROM ${fk.child} WHERE ${fk.col} = ANY($1)`, [ids]); await deleteCascade(c, fk.child, rows.map((r: any) => r.id), depth + 1); }
    else await c.query(`DELETE FROM ${fk.child} WHERE ${fk.col} = ANY($1)`, [ids]);
  }
  const { rows: [{ pk }] } = await c.query(`SELECT a.attname AS pk FROM pg_index i JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=i.indkey[0] WHERE i.indrelid=$1::regclass AND i.indisprimary`, [table]);
  await c.query(`DELETE FROM ${table} WHERE ${pk} = ANY($1)`, [ids]);
}
/** Permanently removes a learner: profile, enrollments, lessons, invoices, messages, calendar and the sign-in account. */
app.delete('/api/learners/:id', auth('admin'), async (req: Req, res) => {
  const id = +req.params.id; const [l] = await q('SELECT * FROM learners WHERE id=$1', [id]); if (!l) throw new HttpError(404, 'Learner not found');
  await tx(async c => {
    await deleteCascade(c as any, 'learners', [id]);
    for (const uid of [l.user_id, l.parent_user_id]) if (uid) {
      const { rows: [still] } = await c.query('SELECT 1 FROM learners WHERE user_id=$1 OR parent_user_id=$1 LIMIT 1', [uid]);
      if (!still) await deleteCascade(c as any, 'users', [uid]);
    }
  });
  audit(req.user?.name ?? 'admin', 'delete_learner', 'learner', id, { name: l.name }).catch(() => {});
  res.json({ deleted: id });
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
/** Enrols a learner in a course: enrollment row, invoice and licence tracker. Runs inside the caller's transaction. */
async function enrollTx(c: { query: typeof pool.query }, b: { learner_id: number; course_code: string; lessons?: number; instructor_id?: number; lead_id?: number }) {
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
}
app.post('/api/enrollments', auth(...STAFF), async (req, res) => {
  const b = z.object({ learner_id: z.number().int(), course_code: z.string(), lessons: z.number().int().min(1).max(20).optional(), instructor_id: z.number().int().optional(), lead_id: z.number().int().optional() }).parse(req.body);
  const out = await tx(c => enrollTx(c as any, b));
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
  let vehicle = qs.vehicle ?? 'car', gender = qs.gender ?? null; let primaryId: number | null = null;
  if (qs.enrollment_id) { const b = await lessonBalance({ query: (t: string, p: any[]) => q(t, p).then(rows => ({ rows })) }, qs.enrollment_id); vehicle = b.vehicle_type; primaryId = b.primary_instructor_id ?? null; if (!gender) { const [l] = await q('SELECT preferred_instructor_gender g FROM learners WHERE id=$1', [b.learner_id]); gender = l?.g ?? null; } }
  res.json(await freeSlots({ date: qs.date, vehicle, minutes: lessonMinutes(vehicle), genderPref: gender as any, instructorId: primaryId }));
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
  const l = await lessonGuard(req, +req.params.id); const byStaff = STAFF.includes(req.user.role); const out = await tx(c => cancelLesson(c, +req.params.id, req.user.name, byStaff));
  await audit(req.user.name, out.status, 'lesson', out.id); await notify(l.learner_id, out.message, 'cancellation');
  if (!byStaff) { const [nm] = await q('SELECT name FROM learners WHERE id=$1', [l.learner_id]); await notify(null, `${nm?.name ?? 'A learner'} cancelled the lesson on ${new Date(out.start_ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })}. The slot is free and the lesson is back in their balance, ready to re-allocate in the Smart planner.`, 'cancellation', 'push', 'staff'); } emit('lesson', { id: out.id, action: 'cancelled' }); res.json(out);
});
app.post('/api/lessons/:id/reschedule', auth(), async (req: Req, res) => {
  const b = z.object({ start: z.string() }).parse(req.body); const l = await lessonGuard(req, +req.params.id);
  const out = await tx(c => rescheduleLesson(c, +req.params.id, new Date(b.start), STAFF.includes(req.user.role)));
  await audit(req.user.name, 'reschedule', 'lesson', out.id, { to: b.start }); await notify(l.learner_id, 'Your lesson has been moved to the new time.', 'reschedule'); emit('lesson', { id: out.id, action: 'moved' }); res.json(out);
});
const onLessonDay = (req: Req, l: any) => { if (ymdIST(new Date(l.start_ts)) !== ymdIST(new Date())) throw new HttpError(409, 'You can only work on a lesson on the day it is scheduled'); };
app.post('/api/lessons/:id/attendance', auth('instructor', ...STAFF), async (req: Req, res) => {
  const b = z.object({ attendance: z.enum(['present_uniform', 'present_no_uniform', 'absent']) }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [l] } = await c.query('SELECT * FROM lessons WHERE id=$1 FOR UPDATE', [req.params.id]); if (!l) throw new HttpError(404, 'Lesson not found');
    if (req.user.role === 'instructor' && l.instructor_id !== req.user.instructorId) throw new HttpError(403, 'This is not your lesson');
    onLessonDay(req, l);
    if (!['scheduled', 'in_progress', 'no_show'].includes(l.status)) throw new HttpError(409, `Lesson is ${l.status}`);
    const status = b.attendance === 'absent' ? 'no_show' : (l.status === 'no_show' ? 'scheduled' : l.status);
    const { rows: [u] } = await c.query('UPDATE lessons SET attendance=$2, status=$3 WHERE id=$1 RETURNING *', [l.id, b.attendance, status]); return u;
  });
  if (b.attendance === 'absent') await notify(out.learner_id, 'You were marked absent for your lesson today. It counts as used.', 'no_show');
  await audit(req.user.name, 'attendance:' + b.attendance, 'lesson', out.id); emit('lesson', { id: out.id, action: 'attendance' }); res.json(out);
});
app.post('/api/lessons/:id/start', auth('instructor', ...STAFF), async (req, res) => {
  const [l] = await q(`UPDATE lessons SET status='in_progress', actual_start=now() WHERE id=$1 AND status='scheduled' RETURNING *`, [req.params.id]); if (!l) throw new HttpError(409, 'Lesson is not in a startable state');
  emit('lesson', { id: l.id, action: 'started' }); res.json(l);
});
app.post('/api/lessons/:id/complete', auth('instructor', ...STAFF), async (req: Req, res) => {
  const b = z.object({ scores: z.array(z.object({ skill: z.string(), score: z.number().int().min(1).max(10) })).min(1, 'Answer at least one question'), distance_km: z.number().min(0).max(200).optional(), smoothness_score: z.number().int().min(0).max(100).optional(), note: z.string().optional() }).parse(req.body);
  const out = await tx(async c => {
    const { rows: [l] } = await c.query('SELECT * FROM lessons WHERE id=$1 FOR UPDATE', [req.params.id]); if (!l) throw new HttpError(404, 'Not found');
    if (!['scheduled', 'in_progress'].includes(l.status)) throw new HttpError(409, `Lesson is ${l.status}`); onLessonDay(req, l);
    const { rows: names } = await c.query('SELECT code,name FROM skills'); const nm = new Map(names.map((s: any) => [s.code, s.name]));
    for (const r of b.scores) { if (!nm.has(r.skill)) throw new HttpError(422, `Unknown question ${r.skill}`);
      await c.query(`INSERT INTO lesson_ratings(lesson_id,learner_id,skill_code,rating,score) VALUES($1,$2,$3,$4,$5) ON CONFLICT (lesson_id,skill_code) DO UPDATE SET score=EXCLUDED.score, rating=EXCLUDED.rating`, [l.id, l.learner_id, r.skill, r.score >= 7 ? 'good' : 'needs_work', r.score]); }
    const overall = Math.round((b.scores.reduce((s, r) => s + r.score, 0) / b.scores.length) * 10) / 10;
    const strong = b.scores.filter(r => r.score >= 9).map(r => nm.get(r.skill)), weak = b.scores.filter(r => r.score <= 5).map(r => nm.get(r.skill));
    const summary = b.note ?? `Lesson rating ${overall}/10.${strong.length ? ` Validated: ${strong.join(', ')}.` : ''}${weak.length ? ` Needs more practice: ${weak.join(', ')}.` : ''}`;
    const { rows: [u] } = await c.query(`UPDATE lessons SET status='completed', actual_start=COALESCE(actual_start,start_ts), actual_end=now(), distance_km=$2, smoothness_score=$3, summary=$4, overall_rating=$5 WHERE id=$1 RETURNING *`, [l.id, b.distance_km ?? null, b.smoothness_score ?? null, summary, overall]);
    if (b.distance_km && l.vehicle_id) await c.query('UPDATE vehicles SET odometer_km = odometer_km + $2 WHERE id=$1', [l.vehicle_id, Math.round(b.distance_km)]);
    return u;
  });
  const p = await computeProgress(out.learner_id);
  await notify(out.learner_id, `Lesson summary: ${out.summary}${p?.overall ? ` Overall progress rating: ${p.overall}/10.` : ''}`, 'summary'); emit('lesson', { id: out.id, action: 'completed' });
  res.json({ ...out, progress: p ? { overall: p.overall, label: p.overallLabel, suggestions: p.suggestions } : null });
});
// Instructor's day: one card per learner with rating, trend and focus areas
app.get('/api/instructor/today', auth('instructor', ...STAFF), async (req: Req, res) => {
  const date = String(req.query.date ?? ymdIST(new Date()));
  const iid = req.user.role === 'instructor' ? req.user.instructorId : req.query.instructor_id ? +req.query.instructor_id : null;
  const rows = await q(`SELECT l.id, l.learner_id, l.start_ts, l.end_ts, l.status, l.attendance, l.is_extra, l.is_trial, l.pickup_address, l.overall_rating::float AS lesson_rating, le.name AS learner_name, le.phone, le.preferred_instructor_gender AS pref, v.label AS vehicle_label, v.id AS vehicle_id, c.name AS course_name, l.enrollment_id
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
  for (const m of out.moved) { const [l] = await q('SELECT learner_id FROM lessons WHERE id=$1', [m.lessonId]); await notify(l.learner_id, 'Your instructor is unavailable. Your lesson stays at the same time.', 'reassign'); }
  for (const u of out.unresolved) { const [l] = await q('SELECT learner_id FROM lessons WHERE id=$1', [u.lessonId]); await notify(l.learner_id, 'Your instructor is unavailable on that day. The school will move your lesson to another day with the same instructor.', 'reschedule_needed'); }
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
  await q(`UPDATE vehicles SET status='available' WHERE id=$1`, [req.params.id]); await q('UPDATE breakdowns SET resolved_at=now(), cost=$2 WHERE vehicle_id=$1 AND resolved_at IS NULL', [req.params.id, b.cost]); const restored = await tx(c => restoreFlagged(c)); emit('board', {}); emit('lesson', { action: 'restored' }); res.json({ ok: true, restored });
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
/** Instructor tells admin a Car + Licence learner has reached the readiness score. Admin can then book the RTO test date. */
app.post('/api/learners/:id/test-ready', auth('instructor', ...STAFF), async (req: Req, res) => {
  const id = +req.params.id; await guard(req, id);
  const p = await computeProgress(id); if (!p) throw new HttpError(404, 'Learner is not enrolled');
  if (!p.licenceCourse) throw new HttpError(422, 'RTO test booking applies to the Car + Licence course only');
  if (p.readiness.pct < p.readiness.threshold) throw new HttpError(422, `Score is ${p.readiness.pct}%. The learner needs at least ${p.readiness.threshold}% before the RTO test can be requested.`);
  const [open] = await q(`SELECT id FROM test_ready_notices WHERE learner_id=$1 AND status='pending'`, [id]); if (open) return res.json({ ...open, duplicate: true });
  const [n] = await q(`INSERT INTO test_ready_notices(learner_id,instructor_id,points,max_points,pct) VALUES($1,$2,$3,$4,$5) RETURNING *`, [id, req.user.instructorId ?? null, p.points, p.maxPoints, p.pct]);
  const [le] = await q('SELECT name FROM learners WHERE id=$1', [id]);
  await notify(null, `${req.user.name} says ${le.name} is ready for the RTO test (${p.points}/${p.maxPoints}, ${p.pct}%). Please book a test date.`, 'test_ready', 'app', 'staff');
  emit('test_ready', { learner: le.name }); res.status(201).json(n);
});
app.get('/api/test-ready', auth(...STAFF), async (_r, res) => res.json(await q(`SELECT n.*, le.name AS learner_name, i.name AS instructor_name, li.test_date FROM test_ready_notices n JOIN learners le ON le.id=n.learner_id LEFT JOIN instructors i ON i.id=n.instructor_id LEFT JOIN licences li ON li.learner_id=n.learner_id ORDER BY (n.status='pending') DESC, n.id DESC`)));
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
      const { rows: [lc] } = await c.query(`SELECT bool_or(co.includes_licence_help) AS lic FROM enrollments e JOIN courses co ON co.code=e.course_code WHERE e.learner_id=$1 AND e.status='active'`, [req.params.learnerId]);
      if (lc?.lic) {
        const { rows: [nt] } = await c.query(`SELECT id FROM test_ready_notices WHERE learner_id=$1 AND status IN ('pending','booked') ORDER BY id DESC LIMIT 1`, [req.params.learnerId]);
        if (!nt) throw new HttpError(422, 'The instructor has not confirmed this learner is ready. The RTO test date can be booked only after the instructor sends the ready notice.');
        await c.query(`UPDATE test_ready_notices SET status='booked' WHERE learner_id=$1 AND status='pending'`, [req.params.learnerId]);
      }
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

// ---------- first-run setup, team and fleet management ----------
const pw = z.string().min(8, 'Password must be at least 8 characters');
const genPassword = () => { const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; return Array.from(crypto.randomBytes(10), x => alphabet[x % alphabet.length]).join(''); };
const newUser = async (c: { query: typeof pool.query }, role: string, name: string, email: string, password: string, phone?: string) => {
  const em = email.toLowerCase();
  const { rows: [dup] } = await c.query('SELECT id FROM users WHERE email=$1', [em]); if (dup) throw new HttpError(409, 'That email is already used by another account');
  const { rows: [u] } = await c.query('INSERT INTO users(role,name,email,phone,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING id', [role, name, em, phone ?? '', bcrypt.hashSync(password, 10)]);
  return u.id as number;
};
const tokenFor = (u: { id: number; role: string; name: string }) => { const user = { id: u.id, role: u.role, name: u.name, learnerId: null, instructorId: null }; return { token: jwt.sign(user, SECRET, { expiresIn: '12h' }), user }; };
app.get('/api/setup/status', async (_r, res) => res.json({ needsSetup: Number((await q('SELECT count(*) n FROM users'))[0].n) === 0 }));
app.post('/api/setup', async (req, res) => {
  const b = z.object({ school_name: z.string().min(2), name: z.string().min(2), email: z.string().email(), password: pw }).parse(req.body);
  const out = await tx(async c => {
    await c.query('LOCK TABLE users IN EXCLUSIVE MODE');
    const { rows: [n] } = await c.query('SELECT count(*)::int n FROM users'); if (n.n > 0) throw new HttpError(409, 'Setup is already done. Please sign in.');
    const id = await newUser(c as any, 'admin', b.name, b.email, b.password);
    await c.query(`INSERT INTO settings(key,value) VALUES('school',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [JSON.stringify({ ...DEFAULTS.school, name: b.school_name })]);
    return { id, role: 'admin', name: b.name };
  });
  res.status(201).json(tokenFor(out));
});
app.get('/api/team', auth(...STAFF), async (_r, res) => res.json({
  staff: await q(`SELECT id, name, email, phone, role FROM users WHERE role IN ('admin','staff') ORDER BY id`),
  instructors: await q(`SELECT i.*, u.email, u.phone,
    (SELECT count(*) FROM lessons l WHERE l.instructor_id=i.id AND l.status='completed')::int AS lessons_done,
    (SELECT count(DISTINCT l.learner_id) FROM lessons l WHERE l.instructor_id=i.id AND l.status IN ('scheduled','in_progress','completed'))::int AS learners,
    (SELECT round(avg(l.overall_rating),1)::float FROM lessons l WHERE l.instructor_id=i.id AND l.overall_rating IS NOT NULL) AS avg_given,
    EXISTS (SELECT 1 FROM leave lv WHERE lv.instructor_id=i.id AND CURRENT_DATE BETWEEN lv.from_date AND lv.to_date) AS on_leave
    FROM instructors i LEFT JOIN users u ON u.id=i.user_id ORDER BY i.active DESC, i.id`),
}));
app.post('/api/staff', auth('admin'), async (req, res) => {
  const b = z.object({ name: z.string().min(2), email: z.string().email(), password: pw, phone: z.string().optional() }).parse(req.body);
  const id = await newUser({ query: pool.query.bind(pool) } as any, 'staff', b.name, b.email, b.password, b.phone);
  res.status(201).json({ id });
});
app.post('/api/instructors', auth(...STAFF), async (req, res) => {
  const b = z.object({ name: z.string().min(2), email: z.string().email(), password: pw, phone: z.string().optional(), gender: z.enum(['F', 'M']), shift: z.enum(['morning', 'evening']),
    hourly_rate: z.number().min(0).max(5000).default(250), qualifications: z.array(z.enum(['car', 'scooter'])).min(1).default(['car', 'scooter']) }).parse(req.body);
  const out = await tx(async c => {
    const uid = await newUser(c as any, 'instructor', b.name, b.email, b.password, b.phone);
    const { rows: [i] } = await c.query('INSERT INTO instructors(user_id,name,gender,shift,hourly_rate,qualifications) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [uid, b.name, b.gender, b.shift, b.hourly_rate, b.qualifications]);
    return i;
  });
  await audit((req as Req).user.name, 'create', 'instructor', out.id); res.status(201).json(out);
});
app.patch('/api/instructors/:id', auth(...STAFF), async (req, res) => {
  const id = +req.params.id; const b = z.object({ hourly_rate: z.number().min(0).max(5000).optional(), shift: z.enum(['morning', 'evening']).optional(), active: z.boolean().optional() }).parse(req.body);
  if (b.active === false) { const [f] = await q(`SELECT count(*)::int n FROM lessons WHERE instructor_id=$1 AND status='scheduled' AND start_ts > now()`, [id]); if (f.n) throw new HttpError(409, `This instructor still has ${f.n} upcoming lessons. Move or cancel them first.`); }
  const [i] = await q('UPDATE instructors SET hourly_rate=COALESCE($2,hourly_rate), shift=COALESCE($3,shift), active=COALESCE($4,active) WHERE id=$1 RETURNING *', [id, b.hourly_rate ?? null, b.shift ?? null, b.active ?? null]);
  if (!i) throw new HttpError(404, 'Instructor not found'); res.json(i);
});
app.post('/api/vehicles', auth(...STAFF), async (req, res) => {
  const b = z.object({ label: z.string().min(1), reg_no: z.string().min(4), type: z.enum(['car', 'scooter']), transmission: z.enum(['manual', 'automatic']).default('manual'),
    insurance_expiry: z.string().optional(), puc_expiry: z.string().optional(), next_service_on: z.string().optional(), odometer_km: z.number().int().min(0).default(0) }).parse(req.body);
  const s = (await getSettings()).school;
  const [dup] = await q('SELECT id FROM vehicles WHERE reg_no=$1', [b.reg_no.toUpperCase()]); if (dup) throw new HttpError(409, 'A vehicle with this registration number already exists');
  const [v] = await q(`INSERT INTO vehicles(label,reg_no,type,transmission,insurance_expiry,puc_expiry,next_service_on,odometer_km,last_service_km,lat,lng) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10) RETURNING *`,
    [b.label, b.reg_no.toUpperCase(), b.type, b.transmission, b.insurance_expiry || null, b.puc_expiry || null, b.next_service_on || null, b.odometer_km, s.lat, s.lng]);
  res.status(201).json(v);
});
app.patch('/api/vehicles/:id', auth(...STAFF), async (req, res) => {
  const id = +req.params.id; const b = z.object({ status: z.enum(['available', 'retired']).optional(), insurance_expiry: z.string().nullable().optional(), puc_expiry: z.string().nullable().optional(), next_service_on: z.string().nullable().optional() }).parse(req.body);
  if (b.status === 'retired') { const [f] = await q(`SELECT count(*)::int n FROM lessons WHERE vehicle_id=$1 AND status='scheduled' AND start_ts > now()`, [id]); if (f.n) throw new HttpError(409, `This vehicle still has ${f.n} upcoming lessons. Move or cancel them first.`); }
  const sets: string[] = [], vals: any[] = [id];
  for (const [k, v] of Object.entries(b)) if (v !== undefined) { vals.push(v); sets.push(`${k}=$${vals.length}`); }
  if (!sets.length) throw new HttpError(400, 'Nothing to update');
  const [v] = await q(`UPDATE vehicles SET ${sets.join(',')} WHERE id=$1 RETURNING *`, vals); if (!v) throw new HttpError(404, 'Vehicle not found'); res.json(v);
});
/** Give a learner (or their parent) a portal login. */
app.post('/api/learners/:id/account', auth(...STAFF), async (req, res) => {
  const id = +req.params.id; const b = z.object({ who: z.enum(['learner', 'parent']).default('learner'), email: z.string().email(), password: pw }).parse(req.body);
  const [l] = await q('SELECT * FROM learners WHERE id=$1', [id]); if (!l) throw new HttpError(404, 'Learner not found');
  if (b.who === 'learner' && l.user_id) throw new HttpError(409, 'This learner already has a login');
  const uid = await tx(async c => {
    const u = await newUser(c as any, b.who, b.who === 'learner' ? l.name : `Parent of ${l.name}`, b.email, b.password, b.who === 'learner' ? l.phone : l.guardian_phone);
    await c.query(b.who === 'learner' ? 'UPDATE learners SET user_id=$2 WHERE id=$1' : 'UPDATE learners SET parent_user_id=$2 WHERE id=$1', [id, u]); return u;
  });
  res.status(201).json({ user_id: uid });
});

import calendarRoutes from './calendar.js';
calendarRoutes(app);
import chatRoutes from './chat.js';
chatRoutes(app);

// feature modules (scheduling engine, comms, finance, operations) mount their own routes
for (const m of modules) { const mod = await import(`./modules/${m}/routes.js`); mod.default(app); }

app.use((err: any, _req: any, res: any, _next: any) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof ZodError) return res.status(400).json({ error: err.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ') });
  if (err.code === 'FG001') return res.status(409).json({ error: 'A learner keeps the same instructor for the whole course.' });
  if (err.code === '23P01') return res.status(409).json({ error: err.constraint === 'no_learner_overlap' ? 'This learner already has a lesson at that time.' : err.constraint === 'no_vehicle_overlap' ? 'That car is already booked at that time.' : 'That instructor is already teaching at that time.' });
  if (err.code === '23514') return res.status(422).json({ error: 'A business rule was violated: ' + (err.constraint ?? '') });
  console.error(err); res.status(500).json({ error: 'Something went wrong' });
});
const PORT = Number(process.env.PORT ?? 4000);
app.listen(PORT, () => console.log(`FirstGear API on http://localhost:${PORT}`));



