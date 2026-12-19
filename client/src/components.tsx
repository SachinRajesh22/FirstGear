import { Target, TrendingDown, TrendingUp, Minus, CheckCircle2 } from 'lucide-react';
import { cx, Badge } from './ui';
import { dIST } from './api';

/** Colour for a 1 to 10 score. */
export const tone = (s: number | null) =>
  s === null ? 'bg-zinc-200 text-zinc-500' : s >= 9 ? 'bg-emerald-600 text-white' : s >= 7 ? 'bg-lime-600 text-white' : s >= 5 ? 'bg-amber-500 text-white' : 'bg-red-600 text-white';
const barColour = (s: number | null) =>
  s === null ? 'bg-zinc-200' : s >= 9 ? 'bg-gradient-to-r from-emerald-500 to-teal-400' : s >= 7 ? 'bg-gradient-to-r from-lime-500 to-green-400' : s >= 5 ? 'bg-gradient-to-r from-amber-500 to-orange-400' : 'bg-gradient-to-r from-red-500 to-rose-400';

export const RatingPill = ({ v, big }: { v: number | null; big?: boolean }) => (
  <span className={cx('inline-flex items-baseline gap-0.5 rounded-full px-2.5 font-bold tabular-nums shadow-sm', big ? 'py-1 text-3xl' : 'py-0.5 text-sm', tone(v))}>
    {v === null ? '-' : v}
    <span className="text-[0.6em] font-medium opacity-80">/10</span>
  </span>
);
export const Stars = ({ v }: { v: number | null }) => <RatingPill v={v} />;

/** Progress of one learner: score out of 150, what to improve, every criterion in priority order. */
export function ProgressView({ pr, compact }: { pr: any; compact?: boolean }) {
  if (!pr || !pr.skills?.length)
    return <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/60 p-5 text-center text-sm text-zinc-500">No progress recorded yet. The first evaluation will start the score.</div>;
  const up = pr.trendDelta > 0, down = pr.trendDelta < 0;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-5 rounded-xl border border-zinc-200 bg-gradient-to-br from-white to-brand-50/60 p-4 shadow-[var(--shadow-sm)]">
        <div>
          <div className="text-[11px] font-bold uppercase tracking-[0.08em] text-zinc-500">Evaluation score</div>
          <div className="text-3xl font-extrabold tabular-nums">{pr.points}<span className="text-base font-medium text-zinc-500"> / {pr.maxPoints}</span></div>
          <div className="text-sm text-zinc-600">{pr.pct}% · {pr.overallLabel}</div>
        </div>
        <div className="min-w-[140px] flex-1">
          <div className="h-2.5 overflow-hidden rounded-full bg-zinc-200"><div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-teal-400" style={{ width: `${Math.min(100, pr.pct)}%` }} /></div>
          <div className="mt-1 text-xs text-zinc-500">{pr.validatedCount} of {pr.skills.length} criteria validated (9 or 10)</div>
        </div>
        <div className="text-sm text-zinc-600">
          <div><b className="text-zinc-900">{pr.completed}</b> of {pr.total} lessons done</div>
          {pr.history.length > 1 && (
            <div className={cx('mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold', up ? 'bg-emerald-50 text-emerald-700' : down ? 'bg-red-50 text-red-700' : 'bg-zinc-100 text-zinc-600')}>
              {up ? <TrendingUp size={12} /> : down ? <TrendingDown size={12} /> : <Minus size={12} />}
              {up ? 'Improving' : down ? 'Slipping' : 'Steady'}
            </div>
          )}
        </div>
      </div>

      {pr.suggestions.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-brand-200 bg-white shadow-[var(--shadow-sm)]">
          <div className="flex items-center gap-2 bg-[image:var(--brand-grad)] px-4 py-2 text-xs font-bold uppercase tracking-wide text-white"><Target size={14} />Areas to improve</div>
          <ul className="divide-y divide-zinc-100">
            {pr.suggestions.map((s: any) => (
              <li key={s.code} className="p-4 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold">{s.name}</span>
                  {s.score !== null ? <RatingPill v={s.score} /> : <Badge t="blue">new</Badge>}
                </div>
                <div className="mt-0.5 text-xs text-zinc-500">{s.reason}</div>
                <div className="mt-1.5">{s.tip}</div>
                <div className="mt-1 text-zinc-600"><b>Drill:</b> {s.drill}</div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!compact && (
        <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-[var(--shadow-sm)]">
          <div className="border-b border-zinc-100 bg-zinc-50 px-4 py-2 text-[11px] font-bold uppercase tracking-[0.08em] text-zinc-500">All criteria, highest priority first</div>
          <ol className="divide-y divide-zinc-100">
            {pr.skills.map((k: any) => (
              <li key={k.code} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="w-5 shrink-0 text-xs text-zinc-400">{k.priority}</span>
                <span className="w-40 shrink-0 sm:w-52">{k.name}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-zinc-200"><div className={cx('h-full rounded-full transition-all', barColour(k.latest))} style={{ width: `${((k.latest ?? 0) / 10) * 100}%` }} /></div>
                <span className="w-24 shrink-0 text-right text-xs text-zinc-600">
                  {k.latest === null ? 'not assessed' : <><b>{k.latest}/10</b></>}
                  {k.validated && <CheckCircle2 size={13} className="ml-1 inline text-emerald-600" />}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {pr.history.length > 0 && !compact && (
        <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-[var(--shadow-sm)]">
          <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.08em] text-zinc-500">Recent lessons</div>
          <ul className="space-y-1 text-sm">
            {pr.history.slice(0, 6).map((h: any) => (
              <li key={h.id} className="flex items-center gap-2"><span className="w-24 text-zinc-500">{dIST(h.start_ts)}</span><RatingPill v={h.overall} /><span className="truncate text-xs text-zinc-500">{h.summary}</span></li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
