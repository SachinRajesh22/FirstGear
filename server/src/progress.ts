import { q } from './db.js';
import { getSettings } from './settings.js';

/** Instructors score every criterion 1 to 10. A 9 or 10 "validates" the criterion. */
export const MAX_SCORE = 10;
export const VALIDATED_AT = 9;
export const scoreLabel = (s: number) => (s >= 8.6 ? 'Strong' : s >= 7 ? 'Good' : s >= 5 ? 'Developing' : 'Needs work');
const W = [3, 2, 1]; // newest lesson counts most
export const weighted = (scores: number[]) => {
  const u = scores.slice(0, 3);
  const w = u.map((_, i) => W[i]);
  return u.reduce((s, x, i) => s + x * w[i], 0) / w.reduce((a, b) => a + b, 0);
};
const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Everything an instructor, admin or learner needs to see about one learner's progress.
 * - skills are ordered by priority: criteria that still need work first (never-assessed counts as zero),
 *   validated criteria (latest score 9 or 10) last. The evaluation form uses this same order.
 * - total is the sum of the latest score per criterion, out of 10 x number of criteria (150 for 15 criteria).
 * - readiness compares total / max to the school's threshold (setting test_ready_pct, default 90).
 */
export async function computeProgress(learnerId: number) {
  const [en] = await q(
    `SELECT e.*, c.vehicle_type, c.name AS course_name, c.includes_licence_help FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE learner_id=$1 ORDER BY e.id DESC LIMIT 1`,
    [learnerId],
  );
  if (!en) return null;
  const skills = await q(`SELECT * FROM skills WHERE vehicle_type=$1 ORDER BY sort`, [en.vehicle_type]);
  const answers = await q(
    `SELECT r.skill_code, r.score, l.start_ts FROM lesson_ratings r JOIN lessons l ON l.id=r.lesson_id WHERE r.learner_id=$1 AND r.score IS NOT NULL ORDER BY l.start_ts DESC, r.id DESC`,
    [learnerId],
  );
  const by = new Map<string, number[]>();
  for (const a of answers) {
    const l = by.get(a.skill_code) ?? [];
    l.push(a.score);
    by.set(a.skill_code, l);
  }

  const rows = skills.map((s: any) => {
    const h = by.get(s.code) ?? []; // newest first
    const latest: number | null = h.length ? h[0] : null;
    const score = h.length ? r1(weighted(h)) : null;
    const validated = latest !== null && latest >= VALIDATED_AT;
    const status = latest === null ? 'untouched' : validated ? 'validated' : latest >= 7 ? 'improving' : 'needs_work';
    return {
      code: s.code, name: s.name, sort: s.sort, stage: 1, question: s.question, tip: s.tip, drill: s.drill,
      latest, score, validated, status, label: latest === null ? 'Not assessed' : scoreLabel(latest),
      recent: h.slice(0, 5).reverse(), attempts: h.length,
    };
  });

  // Priority order: known weak spots (below 7) first, then criteria not assessed yet, then fair ones (7-8), validated (9-10) last.
  const group = (r: (typeof rows)[number]) => (r.validated ? 3 : r.latest === null ? 1 : r.latest < 7 ? 0 : 2);
  const priority = [...rows].sort((a, b) => group(a) - group(b) || (a.latest ?? 0) - (b.latest ?? 0) || a.sort - b.sort);
  const rank = new Map(priority.map((r, i) => [r.code, i + 1]));
  const ordered = priority.map(r => ({ ...r, priority: rank.get(r.code)! }));

  const assessed = rows.filter(r => r.latest !== null);
  const maxTotal = rows.length * MAX_SCORE;
  const total = rows.reduce((s, r) => s + (r.latest ?? 0), 0);
  const pct = maxTotal ? Math.round((total / maxTotal) * 1000) / 10 : 0;
  const overall = assessed.length ? r1(assessed.reduce((s, r) => s + r.score!, 0) / assessed.length) : null;
  const coverage = rows.length ? Math.round((assessed.length / rows.length) * 100) : 0;
  const validatedCount = rows.filter(r => r.validated).length;

  const weak = ordered.filter(r => r.latest !== null && !r.validated && r.latest < 7).slice(0, 3);
  const untouched = ordered.filter(r => r.latest === null).slice(0, Math.max(0, 4 - weak.length));
  const suggestions = [
    ...weak.map(r => ({ code: r.code, name: r.name, score: r.latest, reason: `Scored ${r.latest}/10 last time`, tip: r.tip, drill: r.drill, kind: 'improve' as const })),
    ...untouched.map(r => ({ code: r.code, name: r.name, score: null, reason: 'Not assessed yet', tip: r.tip, drill: r.drill, kind: 'introduce' as const })),
  ];

  const history = await q(
    `SELECT id, start_ts, overall_rating::float AS overall, summary FROM lessons WHERE learner_id=$1 AND status='completed' AND overall_rating IS NOT NULL ORDER BY start_ts DESC LIMIT 12`,
    [learnerId],
  );
  const [{ n }] = await q(`SELECT count(*)::int n FROM lessons WHERE enrollment_id=$1 AND status='completed'`, [en.id]);
  const trendDelta = history.length >= 2 ? r1(history[0].overall - history[Math.min(history.length - 1, 3)].overall) : 0;

  const threshold = Number((await getSettings()).test_ready_pct ?? 90);
  const licenceCourse = !!en.includes_licence_help;
  const [notice] = await q(`SELECT * FROM test_ready_notices WHERE learner_id=$1 ORDER BY id DESC LIMIT 1`, [learnerId]);
  const reasons: string[] = [];
  if (!licenceCourse) reasons.push('RTO test booking applies to the Car + Licence course only');
  if (pct < threshold) reasons.push(`score ${pct}% is below the ${threshold}% needed`);

  return {
    enrollmentId: en.id, course: en.course_name, vehicle: en.vehicle_type, licenceCourse,
    skills: ordered, overall, overallLabel: overall === null ? 'Not rated yet' : scoreLabel(overall),
    points: total, maxPoints: maxTotal, pct, validatedCount, coverage, suggestions, history, trendDelta,
    completed: n, total: en.lessons_total,
    // fields kept under their old names so existing screens keep working
    syllabusScore: maxTotal ? r1(total / rows.length) : 0, stageNow: 1, masteredPct: rows.length ? (validatedCount * 100) / rows.length : 0,
    readiness: { ready: reasons.length === 0, reasons, pct, total, max: maxTotal, threshold, notice: notice ?? null },
  };
}
