import type pg from 'pg';
/** Demo data: a fortnight of past disruptions with their change-log rows, plus daily KPI snapshots for the sparklines. Idempotent (schema.sql recreates the tables first). */
export default async function seed(pool: pg.Pool) {
  await pool.query('TRUNCATE change_log, vehicle_eta, disruptions, kpi_snapshots RESTART IDENTITY CASCADE');
  const { rows: lessons } = await pool.query(`SELECT id, instructor_id, vehicle_id, start_ts, end_ts FROM lessons WHERE status='completed' AND start_ts > now() - interval '14 days' ORDER BY start_ts DESC LIMIT 60`);
  const { rows: v } = await pool.query(`SELECT id FROM vehicles ORDER BY id LIMIT 6`);
  const { rows: ins } = await pool.query(`SELECT id FROM instructors ORDER BY id LIMIT 4`);
  const hist = [
    { kind: 'traffic', area: 'Hadapsar', delay: 25, sev: 'medium', ago: 12, n: 2, action: 'delay', pen: 3.5, why: 'heavy traffic' },
    { kind: 'breakdown', area: null, delay: 0, sev: 'high', ago: 9, n: 3, action: 'vehicle_swap', pen: 2, why: 'vehicle breakdown' },
    { kind: 'instructor_absence', area: null, delay: 0, sev: 'high', ago: 6, n: 3, action: 'instructor_swap', pen: 3, why: 'instructor absence' },
    { kind: 'student_cancellation', area: null, delay: 0, sev: 'low', ago: 4, n: 1, action: 'student_cancel', pen: 0, why: 'student cancelled' },
    { kind: 'delay', area: null, delay: 15, sev: 'low', ago: 3, n: 2, action: 'delay', pen: 3.5, why: 'lesson ran over' },
    { kind: 'road_closure', area: 'Shivajinagar', delay: 20, sev: 'medium', ago: 1, n: 1, action: 'vehicle_swap', pen: 2, why: 'road closure' },
  ];
  let li = 0;
  for (const [k, h] of hist.entries()) {
    const at = new Date(Date.now() - h.ago * 86400e3);
    const { rows: [d] } = await pool.query(`INSERT INTO disruptions(kind,vehicle_id,instructor_id,area,delay_minutes,severity,started_at,resolved_at,status,impact,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'resolved',$9,'owner') RETURNING id`,
      [h.kind, ['traffic', 'breakdown', 'road_closure'].includes(h.kind) ? v[k % v.length].id : null, h.kind === 'instructor_absence' ? ins[0].id : null, h.area, h.delay, h.sev, at, new Date(+at + 3 * 3600e3),
       JSON.stringify({ affected: h.n, moved: h.action === 'student_cancel' ? 0 : h.n, preserved: 40 + k * 3, unresolved: 0, notified: h.n * 2, penalty: +(h.n * h.pen).toFixed(1), explanation: `Handled ${h.why}: ${h.n} lesson(s) changed, the rest of the day untouched.` })]);
    for (let j = 0; j < h.n && li < lessons.length; j++, li++) {
      const l = lessons[li];
      await pool.query(`INSERT INTO change_log(disruption_id,lesson_id,action,actor,reason,moved_from,moved_to,penalty,notified,created_at) VALUES($1,$2,$3,'system',$4,$5,$6,$7,true,$8)`,
        [d.id, l.id, h.action, h.why, JSON.stringify({ start: l.start_ts, instructorId: l.instructor_id, vehicleId: l.vehicle_id }), JSON.stringify({ start: h.action === 'delay' ? new Date(+l.start_ts + h.delay * 60e3) : l.start_ts }), h.pen, at]);
    }
  }
  // 14 daily snapshots with a gentle improving trend so sparklines have shape (today's value is overwritten by the live KPI call)
  let s = 7;
  const r = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  for (let d = 14; d >= 1; d--) {
    const t = (14 - d) / 13, j = (a = 0.04) => (r() - 0.5) * a;
    const margin = Math.round(5200 + t * 1800 + j(900) * 1000);
    await pool.query(`INSERT INTO kpi_snapshots(date,data) VALUES(CURRENT_DATE - $1::int,$2)`, [d, JSON.stringify({
      completion: +(0.84 + t * 0.06 + j()).toFixed(3), slot_fill: +(0.58 + t * 0.1 + j()).toFixed(3), waiting_days: +(6.5 - t * 1.5 + j(1)).toFixed(2), instructor_util: +(0.55 + t * 0.08 + j()).toFixed(3),
      vehicle_util: +(0.34 + t * 0.06 + j()).toFixed(3), empty_km: +(4.2 - t * 1 + j(0.6)).toFixed(2), recovery: +(0.4 + t * 0.2 + j(0.08)).toFixed(3), preference: +(0.88 + t * 0.04 + j(0.03)).toFixed(3),
      stability: +(0.93 + t * 0.03 + j(0.02)).toFixed(3), margin, margin_pct: +(0.4 + t * 0.06 + j(0.03)).toFixed(3), net_profit: Math.round(margin - 4300 + j(900) * 1000), test_readiness: +(0.78 + t * 0.1 + j()).toFixed(3) })]);
  }
}
