import { Fragment, useState } from 'react';
import { api, fmtINR, dIST } from '../api';
import { useLoad } from '../auth';
import { Btn, Card, Badge, Stat, Table, Spinner, ErrorMsg, Empty, Progress, cx } from '../ui';

const LEVEL_TONE: Record<string, 'green' | 'blue' | 'amber' | 'red'> = { High: 'green', Medium: 'blue', Low: 'amber', 'Very low': 'red' };
const pct = (x: number) => Math.round((x ?? 0) * 100) + '%';
const sgn = (n: number) => (n < 0 ? '-' : '') + fmtINR(Math.abs(n));
const day = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: 'short' });

/** hand-rolled SVG bar chart: expected (with low-high whisker) vs booked */
function ForecastChart({ days }: { days: any[] }) {
  const W = 560, H = 190, pad = 28, top = Math.max(10, ...days.map(d => d.high ?? d.expected)) * 1.1, bw = (W - pad * 2) / days.length;
  const y = (v: number) => H - pad - (v / top) * (H - pad * 2);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="7-day demand forecast">
      {[0, 0.5, 1].map(f => <g key={f}><line x1={pad} x2={W - pad} y1={y(top * f)} y2={y(top * f)} className="stroke-zinc-200" /><text x={4} y={y(top * f) + 3} className="fill-zinc-400 text-[9px]">{Math.round(top * f)}</text></g>)}
      {days.map((d, i) => { const x = pad + i * bw; return (
        <g key={d.date}>
          <rect x={x + bw * 0.12} y={y(d.expected)} width={bw * 0.36} height={Math.max(0, H - pad - y(d.expected))} className="fill-zinc-300" />
          <rect x={x + bw * 0.52} y={y(d.booked)} width={bw * 0.36} height={Math.max(0, H - pad - y(d.booked))} className="fill-emerald-600" />
          <line x1={x + bw * 0.3} x2={x + bw * 0.3} y1={y(d.low ?? d.expected)} y2={y(d.high ?? d.expected)} className="stroke-zinc-600" />
          <text x={x + bw * 0.3} y={y(d.high ?? d.expected) - 4} textAnchor="middle" className="fill-zinc-700 text-[10px]">{Math.round(d.expected)}</text>
          <text x={x + bw / 2} y={H - 12} textAnchor="middle" className="fill-zinc-500 text-[10px]">{d.weekday}</text>
          <text x={x + bw / 2} y={H - 2} textAnchor="middle" className="fill-zinc-400 text-[9px]">{pct(d.confidence)}</text>
        </g>); })}
    </svg>
  );
}

function Gauge({ be, cap, booked }: { be: number | null; cap: number; booked: number }) {
  const pos = be == null ? 100 : Math.min(100, (be / cap) * 100);
  return (
    <div className="relative h-3 w-full bg-zinc-200" title={`break-even ${be ?? 'n/a'} of ${cap} lessons`}>
      <div className={cx('h-3', be != null && be <= cap ? 'bg-emerald-600' : 'bg-red-600')} style={{ width: `${Math.min(100, (booked / cap) * 100)}%`, opacity: 0.55 }} />
      <div className="absolute top-[-3px] h-[18px] w-0.5 bg-zinc-900" style={{ left: `${pos}%` }} />
    </div>
  );
}

function Row({ l, v, b, tone }: { l: string; v: string; b?: boolean; tone?: boolean }) {
  return <div className={cx('flex justify-between', b && 'font-semibold', tone && 'text-red-700')}><span className="text-zinc-600">{l}</span><span className="tabular-nums">{v}</span></div>;
}

export default function Finance() {
  const [period, setPeriod] = useState<'today' | 'week' | 'month'>('week');
  const ov = useLoad(() => api('/finance/overview?period=' + period), [period]);
  const plan = useLoad(() => api('/finance/fleet-plan'));
  const be = useLoad(() => api('/finance/breakeven'));
  const [open, setOpen] = useState<string | null>(null);
  const [whatif, setWhatif] = useState<number | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState('');
  const [showAll, setShowAll] = useState(false);

  const run = async (key: string, fn: () => Promise<any>, ok: string) => { setBusy(key); setErr(''); try { await fn(); setMsg(ok); plan.reload(); ov.reload(); } catch (e: any) { setErr(e.message); } setBusy(''); };
  const apply = () => run('apply', () => api('/finance/fleet-plan/apply', { method: 'POST', body: {} }), 'Plan stored for the next 7 days. No lessons were cancelled or moved.');
  const schedule = (d: any, t: any) => run(d.date + t.title, () => api('/finance/productive-tasks', { method: 'POST', body: { date: d.date, kind: t.kind, vehicle_id: t.vehicle_id, instructor_id: t.instructor_id, reason: t.reason, est_cost: t.est_cost } }), `Scheduled: ${t.title} on ${dIST(d.date)}`);

  if (!ov.data || !plan.data) return <div className="space-y-2"><ErrorMsg>{ov.err || plan.err}</ErrorMsg><Spinner /></div>;
  const o = ov.data, p = plan.data, k = o.kpi, fc = o.forecast;
  const cb = o.cost_breakdown, cbTotal = Math.max(1, cb.fixed + cb.variable + cb.mixed);
  const lowDays = p.days.filter((d: any) => d.productive.length);
  const rpl = k.revenue_per_lesson, vpl = k.variable_cost_per_lesson, dailyCost = o.break_even.daily_cost;
  const combos: any[] = be.data?.combos ?? []; const shown = showAll ? combos.slice(0, 60) : [...combos.slice(0, 6), ...combos.slice(-3)];
  const avgPair = combos.length ? combos.reduce((a, c) => a + c.operating_cost, 0) / combos.length : 1400;
  const w = whatif ?? Math.round(p.days[0]?.expected_lessons ?? 30); const pairs = Math.ceil(w / 6);
  const wContribution = w * (rpl - vpl), wOperating = pairs * avgPair, wNetFull = wContribution - dailyCost, wIncr = wContribution - wOperating;
  const grouped: Record<string, number> = {}; cb.items.forEach((i: any) => { grouped[i.name] = (grouped[i.name] ?? 0) + i.amount_in_window; });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-lg font-semibold">Finance cockpit</h1>
        {(['today', 'week', 'month'] as const).map(x => <Btn key={x} size="sm" variant={period === x ? 'solid' : 'outline'} onClick={() => setPeriod(x)}>{x === 'today' ? 'Today' : x === 'week' ? '7 days' : '30 days'}</Btn>)}
        <Btn size="sm" disabled={busy === 'apply'} onClick={apply}>Apply 7-day plan</Btn>
      </div>
      <ErrorMsg>{err}</ErrorMsg>
      {msg && <div className="border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{msg}</div>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Revenue" value={fmtINR(k.revenue)} sub={`${k.lessons} lessons, ${fmtINR(rpl)}/lesson ex-GST`} />
        <Stat label="Contribution" value={fmtINR(k.contribution_margin)} sub={`${fmtINR(k.contribution_per_lesson)} per lesson after fuel/wear`} />
        <Stat label="Net profit" value={<span className={k.net_profit < 0 ? 'text-red-700' : 'text-emerald-700'}>{sgn(k.net_profit)}</span>} sub={`all costs ${fmtINR(k.operating_costs)}`} />
        <Stat label="Cost / lesson" value={k.cost_per_lesson != null ? fmtINR(k.cost_per_lesson) : '-'} sub={`price ${fmtINR(rpl)}`} />
        <Stat label="Vehicle use" value={pct(k.vehicle_utilisation)} sub="of 14 h/day per vehicle" />
        <Stat label="Instructor use" value={pct(k.instructor_utilisation)} sub="of 7 h shift" />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="7-day demand forecast" className="lg:col-span-2" action={<span className="flex items-center gap-2 text-[11px] text-zinc-500"><i className="inline-block h-2 w-2 bg-zinc-300" />expected<i className="inline-block h-2 w-2 bg-emerald-600" />booked</span>}>
          <ForecastChart days={fc.days} />
          <div className="mt-1 text-xs text-zinc-500">Expected = booked lessons topped up with same-weekday history and the enquiry pipeline. Whisker = likely range; % under the day = confidence. Horizon net estimate: <b className={fc.profitability.forecast_net_profit < 0 ? 'text-red-700' : 'text-emerald-700'}>{sgn(fc.profitability.forecast_net_profit)}</b>, incremental contribution <b>{sgn(fc.profitability.incremental_contribution)}</b>.</div>
        </Card>
        <Card title="What-if: lessons per day">
          <input type="range" min={0} max={72} value={w} onChange={e => setWhatif(+e.target.value)} className="w-full accent-zinc-900" />
          <div className="mb-2 flex justify-between text-xs text-zinc-500"><span>{w} lessons/day</span><button className="underline" onClick={() => setWhatif(null)}>reset to forecast</button></div>
          <div className="space-y-1 text-sm">
            <Row l="Revenue" v={fmtINR(w * rpl)} /><Row l="Variable cost" v={fmtINR(w * vpl)} /><Row l="Contribution margin" v={fmtINR(wContribution)} b />
            <Row l={`Operating cost (${pairs} pairs)`} v={fmtINR(wOperating)} /><Row l="Incremental contribution" v={sgn(wIncr)} b tone={wIncr < 0} />
            <Row l="Net after all daily costs" v={sgn(wNetFull)} b tone={wNetFull < 0} />
          </div>
          <div className="mt-2 text-xs text-zinc-500">Whole-school break-even: {o.break_even.lessons_per_day ?? 'n/a'} lessons/day. This scenario is {w >= (o.break_even.lessons_per_day ?? 1e9) ? 'above' : 'below'} it.</div>
          <div className="mt-1"><Progress value={w} max={Math.max(w, o.break_even.lessons_per_day ?? 1, 1) * 1.2} tone={wNetFull < 0 ? 'bg-amber-500' : 'bg-emerald-600'} /></div>
        </Card>
      </div>

      <Card title="Fleet plan (rolling 7 days)" action={<span className="hidden text-[11px] text-zinc-500 md:inline">No lessons are cancelled; moves need learner consent</span>}>
        <Table head={['Day', 'Demand', 'Lessons exp / booked', 'Fleet', 'Incr. margin', 'Why', '']}>
          {p.days.map((d: any) => <Fragment key={d.date}>
            <tr className="align-top">
              <td className="whitespace-nowrap font-medium">{day(d.date)}</td>
              <td><Badge t={LEVEL_TONE[d.level]}>{d.level}</Badge></td>
              <td className="tabular-nums">{d.expected_lessons} / {d.booked_lessons}</td>
              <td className="whitespace-nowrap tabular-nums">{d.instructors_active} instr, {d.vehicles_active} veh</td>
              <td className={cx('tabular-nums', d.expected_margin < 0 && 'text-red-700')}>{sgn(d.expected_margin)}</td>
              <td className="max-w-md text-xs text-zinc-600">{d.reason}</td>
              <td className="text-right">{d.consent_candidates.length > 0 && <Btn size="sm" variant="ghost" onClick={() => setOpen(open === d.date ? null : d.date)}>{open === d.date ? 'Hide' : `${d.consent_candidates.length} moves`}</Btn>}</td>
            </tr>
            {open === d.date && <tr><td colSpan={7} className="bg-zinc-50">
              <div className="mb-1 text-xs font-medium text-zinc-600">Flexible lessons that could move (only with the learner's consent; nothing moves automatically)</div>
              <ul className="grid gap-1 text-xs md:grid-cols-2">{d.consent_candidates.slice(0, 12).map((c: any) => <li key={c.lesson_id} className="border border-zinc-200 bg-white px-2 py-1">{c.learner}: {c.to_instructor ? `to ${c.to_instructor} / ${c.to_vehicle}` : 'no free slot'} <Badge t="amber">{c.consent}</Badge></li>)}</ul>
            </td></tr>}
          </Fragment>)}
        </Table>
        <div className="mt-2 text-xs text-zinc-500">Horizon: revenue {fmtINR(p.horizon.revenue)}, variable {fmtINR(p.horizon.variable_cost)}, operating {fmtINR(p.horizon.operating_cost)}, incremental contribution <b>{sgn(p.horizon.incremental_contribution)}</b>. {p.horizon.note}</div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Break-even per instructor + vehicle (today)" action={<Btn size="sm" variant="ghost" onClick={() => setShowAll(!showAll)}>{showAll ? 'Best / worst only' : 'Show more'}</Btn>}>
          {!be.data ? <Spinner /> : <>
            <div className="mb-2 text-xs text-zinc-500">Bar = booked lessons out of {combos[0]?.capacity ?? 6}; black tick = break-even lessons. Formula: {be.data.formula}.</div>
            <div className="space-y-1.5">{shown.map((c, i) => <div key={i} className="grid grid-cols-[9rem_1fr_6rem] items-center gap-2 text-xs"><span className="truncate">{c.instructor} + {c.vehicle}</span><Gauge be={c.break_even_lessons} cap={c.capacity} booked={c.booked_lessons} /><span className={cx('text-right tabular-nums', !c.achievable && 'text-red-700')}>{c.break_even_lessons ?? 'n/a'} ({fmtINR(c.operating_cost)})</span></div>)}</div>
            <div className="mt-3 border-t border-zinc-200 pt-2 text-xs text-zinc-600">
              <div><b>Operating</b> (one pair, one day): avg {be.data.operating_vs_full.operating.avg_lessons_per_pair} lessons. <b>Full business</b>: {be.data.operating_vs_full.full_business.break_even_lessons_per_day} lessons/day ({be.data.operating_vs_full.full_business.break_even_lessons_per_month}/month).</div>
              <div className="mt-1 text-zinc-500">{be.data.operating_vs_full.explanation}</div>
            </div></>}
        </Card>

        <div className="space-y-4">
          <Card title="Cost breakdown (fixed / variable / mixed)">
            <div className="flex h-5 w-full overflow-hidden border border-zinc-200">
              <div className="bg-zinc-900" style={{ width: `${cb.fixed / cbTotal * 100}%` }} title="fixed" />
              <div className="bg-sky-500" style={{ width: `${cb.variable / cbTotal * 100}%` }} title="variable" />
              <div className="bg-amber-500" style={{ width: `${cb.mixed / cbTotal * 100}%` }} title="mixed" />
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-xs"><span><i className="mr-1 inline-block h-2 w-2 bg-zinc-900" />Fixed {fmtINR(cb.fixed)}</span><span><i className="mr-1 inline-block h-2 w-2 bg-sky-500" />Variable {fmtINR(cb.variable)}</span><span><i className="mr-1 inline-block h-2 w-2 bg-amber-500" />Mixed {fmtINR(cb.mixed)}</span></div>
            <div className="mt-2 grid grid-cols-2 gap-x-4 text-xs text-zinc-600">{Object.entries(grouped).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, a]) => <div key={n} className="flex justify-between border-b border-zinc-100 py-0.5"><span>{n.replace(/_/g, ' ')}</span><span className="tabular-nums">{fmtINR(a)}</span></div>)}</div>
          </Card>
          <Card title="Revenue lost to cancellations">
            <div className="text-2xl font-semibold tabular-nums text-red-700">{fmtINR(o.lost_revenue.total)}</div>
            <div className="text-xs text-zinc-500">{o.lost_revenue.lessons} lessons in this period</div>
            <div className="mt-1 space-y-0.5 text-xs">{o.lost_revenue.by_status.map((l: any) => <div key={l.status} className="flex justify-between"><span>{l.status.replace('_', ' ')} ({l.lessons})</span><span className="tabular-nums">{fmtINR(l.revenue)}</span></div>)}</div>
            <div className="mt-1 text-[11px] text-zinc-400">{o.lost_revenue.note}</div>
          </Card>
        </div>
      </div>

      <Card title="Low-demand days: productive work">
        {lowDays.length === 0 ? <Empty>No low-demand days in the next 7 days, so no downtime is needed.</Empty> :
          <div className="space-y-3">{lowDays.map((d: any) => <div key={d.date}>
            <div className="mb-1 flex items-center gap-2 text-sm font-medium">{day(d.date)} <Badge t={LEVEL_TONE[d.level]}>{d.level}</Badge></div>
            <div className="divide-y divide-zinc-100 border border-zinc-200">{d.productive.map((t: any, i: number) => <div key={i} className="flex items-center gap-3 px-2 py-1.5 text-sm">
              <Badge t={t.kind === 'service' ? 'amber' : t.kind === 'inspection' ? 'blue' : 'gray'}>{t.kind}</Badge>
              <div className="min-w-0 flex-1"><div className="truncate">{t.title}{t.est_cost ? <span className="text-zinc-500"> ({fmtINR(t.est_cost)})</span> : null}</div><div className="truncate text-xs text-zinc-500">{t.reason}</div></div>
              <Btn size="sm" variant="outline" disabled={busy === d.date + t.title} onClick={() => schedule(d, t)}>Schedule it</Btn></div>)}</div>
          </div>)}</div>}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Cost per vehicle"><Table head={['Vehicle', 'Lessons', 'Revenue', 'Cost', 'Cost/lesson', 'Use']}>
          {[...o.vehicles].sort((a: any, b: any) => b.cost - a.cost).slice(0, 8).map((v: any) => <tr key={v.id}><td>{v.label}</td><td>{v.lessons}</td><td>{fmtINR(v.revenue)}</td><td>{fmtINR(v.cost)}</td><td>{v.cost_per_lesson != null ? fmtINR(v.cost_per_lesson) : '-'}</td><td className="w-24"><Progress value={v.utilisation} max={1} tone="bg-sky-500" /></td></tr>)}</Table></Card>
        <Card title="By route area (contribution)"><Table head={['Area', 'Lessons', 'Revenue', 'Var. cost', 'Contribution']}>
          {o.areas.slice(0, 8).map((a: any) => <tr key={a.area}><td>{a.area}</td><td>{a.lessons}</td><td>{fmtINR(a.revenue)}</td><td>{fmtINR(a.variable)}</td><td>{fmtINR(a.contribution)}</td></tr>)}</Table></Card>
      </div>
    </div>
  );
}
