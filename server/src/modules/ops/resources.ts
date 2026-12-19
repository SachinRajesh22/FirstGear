import type { PoolClient } from 'pg';
import { pool, q } from '../../db.js';
import { HttpError, reassign } from '../../scheduler.js';
import { emit } from '../../events.js';
import { istDate, ymdIST, hourIST } from '../../rules.js';
import { opsSettings } from './config.js';

export const VSTATUS = ['available', 'assigned', 'in_use', 'maintenance', 'unavailable', 'reserved'] as const;
const DB_STATUS: Record<string, string> = { available: 'available', maintenance: 'in_service', unavailable: 'broken_down', retired: 'retired' };

/** Vehicles by live status. `total` counts everything owned (not retired); `schedulable` is what the scheduler may use. */
export async function resources(now = new Date()) {
  const today = ymdIST(now), dayStart = istDate(today), dayEnd = new Date(dayStart.getTime() + 86400e3);
  const [vehicles, lessons, tests, instructors, leaves] = await Promise.all([
    q(`SELECT * FROM vehicles ORDER BY id`),
    q(`SELECT l.id, l.vehicle_id, l.instructor_id, l.start_ts, l.end_ts, l.status FROM lessons l WHERE l.status IN ('scheduled','in_progress','completed','no_show') AND l.start_ts < $2 AND l.end_ts > $1`, [dayStart, dayEnd]),
    q(`SELECT test_vehicle_id AS id FROM licences WHERE test_vehicle_id IS NOT NULL AND test_date = $1::date AND stage='test_booked'`, [today]),
    q(`SELECT * FROM instructors ORDER BY id`),
    q(`SELECT instructor_id, from_date, to_date, reason FROM leave WHERE $1::date BETWEEN from_date AND to_date`, [today]),
  ]);
  const t = now.getTime(), reserved = new Set(tests.map((x: any) => x.id));
  const vOut = vehicles.map((v: any) => {
    const mine = lessons.filter((l: any) => l.vehicle_id === v.id);
    const live = mine.find((l: any) => (l.status === 'in_progress' || (l.status === 'scheduled' && new Date(l.start_ts).getTime() <= t && new Date(l.end_ts).getTime() > t)));
    const later = mine.filter((l: any) => l.status === 'scheduled' && new Date(l.start_ts).getTime() > t);
    let status: (typeof VSTATUS)[number] = 'available';
    if (v.status === 'in_service') status = 'maintenance'; else if (v.status === 'broken_down' || v.status === 'retired') status = 'unavailable';
    else if (live) status = 'in_use'; else if (reserved.has(v.id)) status = 'reserved'; else if (later.length) status = 'assigned';
    return { id: v.id, label: v.label, reg_no: v.reg_no, type: v.type, transmission: v.transmission, dbStatus: v.status, status, schedulable: v.status === 'available', lessonsToday: mine.length, nextLesson: later[0]?.start_ts ?? null };
  });
  const owned = vOut.filter((v: any) => v.dbStatus !== 'retired');
  const byStatus: Record<string, number> = Object.fromEntries(VSTATUS.map(s => [s, 0])); for (const v of owned) byStatus[v.status]++;
  const sched = (ty?: string) => owned.filter((v: any) => v.schedulable && (!ty || v.type === ty)).length;
  const h = hourIST(now), dow = new Date(today + 'T00:00:00Z').getUTCDay();
  const st = await opsSettings();
  const iOut = instructors.map((i: any) => {
    const leave = leaves.find((l: any) => l.instructor_id === i.id);
    const [s, e] = (st.shifts as any)[i.shift] as [string, string]; const sh = +s.slice(0, 2) + +s.slice(3) / 60, eh = +e.slice(0, 2) + +e.slice(3) / 60;
    const works = (i.weekly_days as number[]).includes(dow) && (st.operating_days as number[]).includes(dow);
    const mine = lessons.filter((l: any) => l.instructor_id === i.id && l.status !== 'cancelled');
    const mins = mine.reduce((a: number, l: any) => a + (new Date(l.end_ts).getTime() - new Date(l.start_ts).getTime()) / 60e3, 0);
    const state = !i.active ? 'inactive' : leave ? 'on_leave' : !works ? 'day_off' : h >= sh && h < eh ? 'on_shift' : 'off_shift';
    return { id: i.id, name: i.name, gender: i.gender, shift: i.shift, shiftHours: [s, e], active: i.active, state, leave: leave ?? null, lessonsToday: mine.length, minutesToday: Math.round(mins), workloadPct: Math.round((mins / ((eh - sh) * 60)) * 100), schedulable: i.active && !leave && works };
  });
  const active = iOut.filter((i: any) => i.active);
  return {
    at: now.toISOString(),
    vehicles: { total: owned.length, schedulable: sched(), unavailable: owned.length - sched(), byStatus, byType: { car: { total: owned.filter((v: any) => v.type === 'car').length, schedulable: sched('car') }, scooter: { total: owned.filter((v: any) => v.type === 'scooter').length, schedulable: sched('scooter') } }, list: vOut },
    instructors: { total: active.length, schedulable: active.filter((i: any) => i.schedulable).length, onShiftNow: active.filter((i: any) => i.state === 'on_shift').length, onLeave: active.filter((i: any) => i.state === 'on_leave').length, list: iOut },
    summary: `${owned.length} vehicles owned, ${sched()} schedulable (${owned.length - sched()} in maintenance or unavailable); ${active.length} instructors, ${active.filter((i: any) => i.schedulable).length} working today.`,
  };
}

export async function setVehicleStatus(id: number, status: string, reassignLessons: boolean, actor: string) {
  const db = DB_STATUS[status]; if (!db) throw new HttpError(400, `status must be one of ${Object.keys(DB_STATUS).join(', ')}`);
  const c: PoolClient = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows: [v] } = await c.query('UPDATE vehicles SET status=$2 WHERE id=$1 RETURNING *', [id, db]); if (!v) throw new HttpError(404, 'Vehicle not found');
    let moved: any = null;
    if (db !== 'available' && reassignLessons) moved = await reassign(c, { vehicleId: id });
    if (db === 'broken_down') await c.query(`INSERT INTO breakdowns(vehicle_id,description) SELECT $1,$2 WHERE NOT EXISTS (SELECT 1 FROM breakdowns WHERE vehicle_id=$1 AND resolved_at IS NULL)`, [id, `Marked unavailable by ${actor}`]);
    if (db === 'available') await c.query('UPDATE breakdowns SET resolved_at=now() WHERE vehicle_id=$1 AND resolved_at IS NULL', [id]);
    await c.query('COMMIT'); emit('ops', { action: 'vehicle_status', id, status });
    return { vehicle: v, status, reassigned: moved };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}

export async function setAvailability(id: number, b: { from_date: string; to_date: string; reason?: string; available?: boolean; reassign?: boolean }) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows: [i] } = await c.query('SELECT * FROM instructors WHERE id=$1', [id]); if (!i) throw new HttpError(404, 'Instructor not found');
    let moved: any = null, removed = 0;
    if (b.available) { removed = (await c.query('DELETE FROM leave WHERE instructor_id=$1 AND from_date <= $3::date AND to_date >= $2::date', [id, b.from_date, b.to_date])).rowCount ?? 0; }
    else {
      await c.query('INSERT INTO leave(instructor_id,from_date,to_date,reason) VALUES($1,$2,$3,$4)', [id, b.from_date, b.to_date, b.reason ?? 'Marked unavailable']);
      if (b.reassign) moved = await reassign(c, { instructorId: id, fromDate: b.from_date, toDate: b.to_date });
    }
    await c.query('COMMIT'); emit('ops', { action: 'instructor_availability', id });
    return { instructorId: id, available: !!b.available, removedLeave: removed, reassigned: moved };
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
