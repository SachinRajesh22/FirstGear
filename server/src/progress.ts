import { q } from './db.js';
import { readiness } from './rules.js';

export const scoreLabel = (s: number) => (s >= 4.3 ? 'Strong' : s >= 3.5 ? 'Good' : s >= 2.5 ? 'Developing' : 'Needs work');
const W = [3, 2, 1];   // newest lesson counts most
export const weighted = (scores: number[]) => { const u = scores.slice(0, 3); const w = u.map((_, i) => W[i]); return u.reduce((s, x, i) => s + x * w[i], 0) / w.reduce((a, b) => a + b, 0); };
const r1 = (n: number) => Math.round(n * 10) / 10;

/** Turns all 1-5 answers into: per-skill score, overall 1-5 rating, current stage, and "what to practise next". */
export async function computeProgress(learnerId: number) {
  const [en] = await q(`SELECT e.*, c.vehicle_type, c.name AS course_name FROM enrollments e JOIN courses c ON c.code=e.course_code WHERE learner_id=$1 ORDER BY e.id DESC LIMIT 1`, [learnerId]);
  if (!en) return null;
  const skills = await q(`SELECT * FROM skills WHERE vehicle_type=$1 ORDER BY sort`, [en.vehicle_type]);
  const answers = await q(`SELECT r.skill_code, r.score, l.start_ts FROM lesson_ratings r JOIN lessons l ON l.id=r.lesson_id WHERE r.learner_id=$1 AND r.score IS NOT NULL ORDER BY l.start_ts DESC, r.id DESC`, [learnerId]);
  const by = new Map<string, number[]>(); for (const a of answers) { const l = by.get(a.skill_code) ?? []; l.push(a.score); by.set(a.skill_code, l); }
  const rows = skills.map((s: any) => {
    const h = by.get(s.code) ?? []; const score = h.length ? r1(weighted(h)) : null;
    const status = score === null ? 'untouched' : score >= 4 ? 'mastered' : score >= 3 ? 'improving' : 'needs_work';
    return { code: s.code, name: s.name, stage: s.stage, question: s.question, tip: s.tip, drill: s.drill, score, label: score === null ? 'Not assessed' : scoreLabel(score), status, recent: h.slice(0, 5), attempts: h.length };
  });
  // current stage = first stage whose practised skills are not yet solid, or that still has untouched skills
  const stages = [1, 2, 3, 4]; let stageNow = 4;
  for (const st of stages) { const inSt = rows.filter(r => r.stage === st); if (inSt.some(r => r.score === null || r.score < 3.5)) { stageNow = st; break; } }
  const practised = rows.filter(r => r.score !== null);
  const overall = practised.length ? r1(practised.reduce((s, r) => s + r.score!, 0) / practised.length) : null;
  // overall counts the whole syllabus: unassessed skills are zero, so the rating cannot look great by skipping hard stuff
  const coverage = Math.round((practised.length / rows.length) * 100);
  const syllabusScore = r1(rows.reduce((s, r) => s + (r.score ?? 0), 0) / rows.length);
  const weak = practised.filter(r => r.score! < 3.5).sort((a, b) => a.score! - b.score!);
  const untouched = rows.filter(r => r.score === null && r.stage <= stageNow);
  const suggestions = [
    ...weak.slice(0, 3).map(r => ({ code: r.code, name: r.name, score: r.score, reason: `Scoring ${r.score}/5 (${r.label.toLowerCase()})`, tip: r.tip, drill: r.drill, kind: 'improve' as const })),
    ...untouched.slice(0, Math.max(0, 4 - Math.min(3, weak.length))).map(r => ({ code: r.code, name: r.name, score: null, reason: 'Not assessed yet', tip: r.tip, drill: r.drill, kind: 'introduce' as const })),
  ];
  const suggested = new Set(suggestions.map(s => s.code));
  const skillsOut = rows.map(r => ({ ...r, unlocked: r.stage <= stageNow || r.score !== null, suggested: suggested.has(r.code) }));
  const history = await q(`SELECT id, start_ts, overall_rating::float AS overall, summary FROM lessons WHERE learner_id=$1 AND status='completed' AND overall_rating IS NOT NULL ORDER BY start_ts DESC LIMIT 12`, [learnerId]);
  const [{ n }] = await q(`SELECT count(*)::int n FROM lessons WHERE enrollment_id=$1 AND status='completed'`, [en.id]);
  const [{ avg }] = await q('SELECT COALESCE(avg(score*100.0/total),0)::float avg FROM mock_tests WHERE learner_id=$1', [learnerId]);
  const masteredPct = (rows.filter(r => r.score !== null && r.score >= 4).length * 100) / rows.length;
  const trendDelta = history.length >= 2 ? r1(history[0].overall - history[Math.min(history.length - 1, 3)].overall) : 0;
  return { enrollmentId: en.id, course: en.course_name, vehicle: en.vehicle_type, skills: skillsOut, overall, syllabusScore, overallLabel: overall === null ? 'Not rated yet' : scoreLabel(overall), coverage, stageNow, suggestions, history: history.reverse(), trendDelta,
    completed: n, total: en.lessons_total, masteredPct, mockAvg: avg, readiness: readiness({ completedLessons: n, target: en.lessons_total, masteredPct, mockPassRate: avg }) };
}
