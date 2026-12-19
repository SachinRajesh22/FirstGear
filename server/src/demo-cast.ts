import type pg from 'pg';
/** Gives each demo login a clear story. Runs after the base data is generated, before module seeds. */
export default async function castDemo(pool: pg.Pool, demoDay: string) {
  const q = (t: string, p: any[] = []) => pool.query(t, p).then(r => r.rows);
  // Demo learner: mid-course car learner with a parent, preferably in the Car + Licence course (licence timeline).
  const [L] = await q(`SELECT l.id, l.name, l.parent_user_id, l.user_id,
      (SELECT count(*) FROM lessons x WHERE x.learner_id=l.id AND x.status='completed')::int done
    FROM learners l JOIN enrollments e ON e.learner_id=l.id
    WHERE e.course_code IN ('CLL','CL') AND l.parent_user_id IS NOT NULL
    ORDER BY (e.course_code='CLL') DESC, abs((SELECT count(*) FROM lessons x WHERE x.learner_id=l.id AND x.status='completed') - 12) LIMIT 1`);
  if (!L) return;
  const [oldLearner] = await q(`SELECT id FROM learners WHERE user_id IS NOT NULL AND id <> $1`, [L.id]);
  const [lu] = await q(`SELECT id FROM users WHERE email='learner@firstgear.in'`);
  const [pu] = await q(`SELECT id FROM users WHERE email='parent1@mail.in'`);
  if (oldLearner) await q(`UPDATE learners SET user_id=NULL WHERE id=$1`, [oldLearner.id]);
  // free parent1@ from its old learner, then attach to the demo learner (and release the demo learner's own parent account)
  await q(`UPDATE learners SET parent_user_id=NULL WHERE parent_user_id=$1`, [pu.id]);
  if (L.parent_user_id && L.parent_user_id !== pu.id) await q(`DELETE FROM users WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM learners WHERE parent_user_id=$1)`, [L.parent_user_id]);
  await q(`UPDATE learners SET user_id=$2, parent_user_id=$3, guardian_name='Parent of ' || split_part(name,' ',1) WHERE id=$1`, [L.id, lu.id, pu.id]);
  await q(`UPDATE users SET name=$2 WHERE id=$1`, [lu.id, L.name]);
  await q(`UPDATE users SET name='Parent of ' || $2 WHERE id=$1`, [pu.id, L.name.split(' ')[0]]);
  // make sure the demo learner has a lesson on the demo day (so the booking / reschedule story works)
  const has = await q(`SELECT 1 FROM lessons WHERE learner_id=$1 AND status='scheduled' AND start_ts >= $2::date::timestamptz`, [L.id, demoDay]);
  console.log('demo learner:', L.name, `(${L.done} lessons done)`, has.length ? 'has upcoming lessons' : 'no upcoming lesson');
}
