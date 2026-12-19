import type { Express } from 'express';
import { z } from 'zod';
import { q } from '../../db.js';
import { auth, STAFF, type Req } from '../../authz.js';
import { HttpError } from '../../scheduler.js';
import { audit, emit } from '../../events.js';
import { MODES, SETTING_SCHEMAS, opsSettings, saveSetting } from './config.js';
import { handleDisruption, listDisruptions, resolveDisruption } from './engine.js';
import { resources, setVehicleStatus, setAvailability, VSTATUS } from './resources.js';
import { kpis } from './kpi.js';
import { conflicts, today } from './feed.js';
import { AREAS } from '../../geo.js';

/** Mount this module's API routes. Use auth() from '../../authz.js'. */
export default function mount(app: Express) {
  const staff = auth(...STAFF);

  // ---- admin configuration ----
  app.get('/api/ops/settings', staff, async (_req, res) => {
    const all: any = await opsSettings(); const settings = Object.fromEntries(Object.keys(SETTING_SCHEMAS).map(k => [k, all[k]]));
    res.json({ settings, keys: Object.keys(SETTING_SCHEMAS), modes: MODES });
  });
  app.put('/api/ops/settings/:key', staff, async (req: Req, res) => {
    const key = String(req.params.key); const value = await saveSetting(key, req.body && 'value' in req.body ? req.body.value : req.body);
    await audit(req.user.name, 'setting', 'settings', null, { key, value }); emit('ops', { action: 'settings', key }); res.json({ key, value });
  });
  app.get('/api/ops/mode', staff, async (_req, res) => { const s = await opsSettings(); res.json({ mode: s.mode, modes: MODES }); });
  app.put('/api/ops/mode', staff, async (req: Req, res) => {
    const { mode } = z.object({ mode: z.enum(['automatic', 'assisted', 'manual']) }).parse(req.body); await saveSetting('mode', mode);
    await audit(req.user.name, 'mode', 'settings', null, { mode }); emit('ops', { action: 'mode', mode }); res.json({ mode, explanation: MODES[mode] });
  });
  app.get('/api/ops/areas', staff, (_req, res) => res.json(Object.keys(AREAS)));

  // ---- resources: total vs currently available ----
  app.get('/api/ops/resources', staff, async (_req, res) => res.json(await resources()));
  app.patch('/api/ops/vehicles/:id/status', staff, async (req: Req, res) => {
    const b = z.object({ status: z.enum(['available', 'maintenance', 'unavailable', 'retired']), reassign: z.boolean().default(false) }).parse(req.body);
    const out = await setVehicleStatus(+req.params.id, b.status, b.reassign, req.user.name); await audit(req.user.name, 'vehicle_status', 'vehicle', +req.params.id, b); res.json({ ...out, allowed: VSTATUS });
  });
  app.post('/api/ops/instructors/:id/availability', staff, async (req: Req, res) => {
    const d = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const b = z.object({ from_date: d, to_date: d, reason: z.string().optional(), available: z.boolean().optional(), reassign: z.boolean().optional() }).refine(x => x.to_date >= x.from_date, 'to_date before from_date').parse(req.body);
    res.json(await setAvailability(+req.params.id, b));
  });

  // ---- disruptions and dynamic rescheduling ----
  app.post('/api/ops/disruptions', staff, async (req: Req, res) => {
    const out = await handleDisruption(req.body, req.user.name);
    if (!out.dryRun) await audit(req.user.name, 'disruption:' + out.kind, 'disruption', out.disruptionId, { moved: out.moved, unresolved: out.unresolved, penalty: out.penalty });
    res.status(out.dryRun ? 200 : 201).json(out);
  });
  app.get('/api/ops/disruptions', staff, async (req, res) => res.json(await listDisruptions(req.query.status ? String(req.query.status) : undefined, Math.min(200, +(req.query.limit ?? 50)))));
  app.post('/api/ops/disruptions/:id/resolve', staff, async (req, res) => res.json(await resolveDisruption(+req.params.id, !!req.body?.restoreVehicle)));
  app.get('/api/ops/changes', staff, async (req, res) => res.json(await q(`SELECT c.*, le.name AS learner FROM change_log c LEFT JOIN lessons l ON l.id=c.lesson_id LEFT JOIN learners le ON le.id=l.learner_id ORDER BY c.created_at DESC LIMIT $1`, [Math.min(300, +(req.query.limit ?? 50))])));

  // ---- KPIs, conflicts, live feed ----
  app.get('/api/ops/kpis', staff, async (req, res) => {
    try { res.json(await kpis(String(req.query.period ?? '7d'))); } catch (e: any) { if (e.status === 400) throw new HttpError(400, e.message); throw e; }
  });
  app.get('/api/ops/conflicts', staff, async (req, res) => { const list = await conflicts(Math.min(30, +(req.query.days ?? 7))); res.json({ count: list.length, errors: list.filter(c => c.severity === 'error').length, conflicts: list }); });
  app.get('/api/ops/today', staff, async (req, res) => res.json(await today(req.query.date ? String(req.query.date) : undefined)));
  app.get('/api/ops/upcoming-lessons', staff, async (req, res) => res.json(await q(`SELECT l.id, l.start_ts, l.end_ts, le.name AS learner, i.name AS instructor, v.label AS vehicle, l.vehicle_id, l.instructor_id
    FROM lessons l JOIN learners le ON le.id=l.learner_id JOIN instructors i ON i.id=l.instructor_id LEFT JOIN vehicles v ON v.id=l.vehicle_id
    WHERE l.status='scheduled' AND l.start_ts > now() ORDER BY l.start_ts LIMIT $1`, [Math.min(100, +(req.query.limit ?? 40))])));
}