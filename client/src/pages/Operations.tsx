import { useState, useEffect } from 'react';
import { api, fmtINR, tIST, dtIST } from '../api'; import { useLoad, useLive } from '../auth';
import { Btn, Card, Badge, Table, Empty, ErrorMsg, Spinner, Segmented, Select, Input, PageHeader, Progress, cx } from '../ui'; import { useToast } from '../toast';

type Tone = 'green' | 'red' | 'amber' | 'blue' | 'gray' | 'dark';
const VTONE: Record<string, Tone> = { available: 'green', assigned: 'blue', in_use: 'amber', maintenance: 'amber', unavailable: 'red', reserved: 'gray' };
const KIND_LABEL: Record<string, string> = { traffic: 'Heavy traffic', road_closure: 'Road closure', breakdown: 'Vehicle breakdown', instructor_absence: 'Instructor absent', student_cancellation: 'Student cancels', delay: 'Lesson delayed' };
const SIM_KINDS = [['traffic', 'Heavy traffic'], ['breakdown', 'Breakdown'], ['instructor_absence', 'Instructor absent'], ['student_cancellation', 'Student cancels'], ['delay', 'Lesson delayed']] as const;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function Operations() {
  const [tab, setTab] = useState<'control' | 'settings'>('control'); const [tick, setTick] = useState(0); const bump = () => setTick(t => t + 1);
  useLive(e => { if (['ops', 'lesson', 'notification', 'breakdown'].includes(e.type)) bump(); });
  return <div className="space-y-4">
    <PageHeader title="Operations and control" sub="Mode, resources, disruptions, conflicts and KPIs in one place. Rescheduling is partial: only affected lessons change.">
      <Segmented value={tab} onChange={setTab} options={[['control', 'Control room'], ['settings', 'Settings']] as const} /></PageHeader>
    {tab === 'control' ? <Control tick={tick} bump={bump} /> : <SettingsTab />}
  </div>;
}

function Control({ tick, bump }: { tick: number; bump: () => void }) {
  return <div className="space-y-4">
    <ModeCards tick={tick} />
    <Resources tick={tick} bump={bump} />
    <div className="grid gap-4 lg:grid-cols-2"><Simulator tick={tick} bump={bump} /><Conflicts tick={tick} /></div>
    <KpiGrid tick={tick} />
    <div className="grid gap-4 lg:grid-cols-2"><Today tick={tick} /><History tick={tick} bump={bump} /></div>
  </div>;
}

// ---------- mode ----------
function ModeCards({ tick }: { tick: number }) {
  const toast = useToast(); const { data, reload } = useLoad(() => api('/ops/mode'), [tick]);
  if (!data) return <Spinner />;
  const set = async (mode: string) => { try { await api('/ops/mode', { method: 'PUT', body: { mode } }); toast.success(`Mode set to ${data.modes[mode].label}`); reload(); } catch (e: any) { toast.error(e.message); } };
  return <div className="grid gap-3 md:grid-cols-3">{Object.entries<any>(data.modes).map(([k, m]) => {
    const on = data.mode === k;
    return <button key={k} onClick={() => set(k)} aria-pressed={on} className={cx('border p-4 text-left transition', on ? 'border-emerald-600 bg-emerald-50 ring-1 ring-emerald-600' : 'border-zinc-200 bg-white hover:border-zinc-400')}>
      <div className="flex items-center justify-between"><span className="text-base font-semibold">{m.label}</span>{on ? <Badge t="green">Active</Badge> : k === 'assisted' ? <Badge t="blue">Recommended</Badge> : null}</div>
      <p className="mt-2 text-xs leading-relaxed text-zinc-600">{m.text}</p></button>;
  })}</div>;
}

// ---------- resources ----------
function Resources({ tick, bump }: { tick: number; bump: () => void }) {
  const toast = useToast(); const { data: r, err, reload } = useLoad(() => api('/ops/resources'), [tick]); const [open, setOpen] = useState(false);
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!r) return <Spinner />;
  const v = r.vehicles, i = r.instructors;
  const setStatus = async (id: number, status: string) => { try { const o = await api(`/ops/vehicles/${id}/status`, { method: 'PATCH', body: { status, reassign: status !== 'available' } }); toast.success(status === 'available' ? 'Vehicle back in service' : `Vehicle ${status}; ${o.reassigned?.moved?.length ?? 0} lesson(s) moved, ${o.reassigned?.unresolved?.length ?? 0} need a new slot`); reload(); bump(); } catch (e: any) { toast.error(e.message); } };
  const leave = async (id: number, name: string) => { const d = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); try { await api(`/ops/instructors/${id}/availability`, { method: 'POST', body: { from_date: d, to_date: d, reason: 'Marked unavailable today', reassign: true } }); toast.success(`${name} marked absent today`); reload(); bump(); } catch (e: any) { toast.error(e.message); } };
  return <Card title="Resources: total vs currently available" action={<Btn size="sm" variant="outline" onClick={() => setOpen(o => !o)}>{open ? 'Hide' : 'Manage'}</Btn>}>
    <div className="grid gap-3 md:grid-cols-2">
      <div className="border border-zinc-200 p-3"><div className="text-xs uppercase tracking-wide text-zinc-500">Vehicles</div>
        <div className="mt-1 flex items-baseline gap-2"><span className="text-3xl font-semibold tabular-nums">{v.schedulable}</span><span className="text-sm text-zinc-500">schedulable of {v.total} owned</span></div>
        <div className="mt-2"><Progress value={v.schedulable} max={v.total} tone="bg-emerald-600" /></div>
        <div className="mt-2 flex flex-wrap gap-1.5">{Object.entries<number>(v.byStatus).filter(([, n]) => n > 0).map(([s, n]) => <Badge key={s} t={VTONE[s]}>{n} {s.replace('_', ' ')}</Badge>)}</div>
        <div className="mt-2 text-xs text-zinc-500">Cars {v.byType.car.schedulable}/{v.byType.car.total} · Scooters {v.byType.scooter.schedulable}/{v.byType.scooter.total}</div></div>
      <div className="border border-zinc-200 p-3"><div className="text-xs uppercase tracking-wide text-zinc-500">Instructors</div>
        <div className="mt-1 flex items-baseline gap-2"><span className="text-3xl font-semibold tabular-nums">{i.schedulable}</span><span className="text-sm text-zinc-500">working today of {i.total} active</span></div>
        <div className="mt-2"><Progress value={i.schedulable} max={i.total} tone="bg-emerald-600" /></div>
        <div className="mt-2 flex flex-wrap gap-1.5"><Badge t="green">{i.onShiftNow} on shift now</Badge><Badge t={i.onLeave ? 'red' : 'gray'}>{i.onLeave} on leave</Badge></div>
        <div className="mt-2 text-xs text-zinc-500">{r.summary}</div></div>
    </div>
    {open && <div className="mt-3 grid gap-3 lg:grid-cols-2">
      <Table head={['Vehicle', 'Status', 'Today', '']}>{v.list.filter((x: any) => x.dbStatus !== 'retired').map((x: any) => <tr key={x.id}><td>{x.label} <span className="text-xs text-zinc-400">{x.transmission}</span></td><td><Badge t={VTONE[x.status]}>{x.status.replace('_', ' ')}</Badge></td><td className="tabular-nums">{x.lessonsToday}</td>
        <td><Select aria-label={'Status of ' + x.label} value={x.schedulable ? 'available' : x.dbStatus === 'in_service' ? 'maintenance' : 'unavailable'} onChange={e => setStatus(x.id, e.target.value)}><option value="available">Available</option><option value="maintenance">Maintenance</option><option value="unavailable">Unavailable</option></Select></td></tr>)}</Table>
      <Table head={['Instructor', 'State', 'Workload', '']}>{i.list.filter((x: any) => x.active).map((x: any) => <tr key={x.id}><td>{x.name} <span className="text-xs text-zinc-400">{x.shift}</span></td><td><Badge t={x.state === 'on_shift' ? 'green' : x.state === 'on_leave' ? 'red' : 'gray'}>{x.state.replace('_', ' ')}</Badge></td>
        <td className="w-32"><Progress value={x.workloadPct} max={100} /><span className="text-xs text-zinc-500">{x.lessonsToday} lessons</span></td><td><Btn size="sm" variant="outline" disabled={x.state === 'on_leave'} onClick={() => leave(x.id, x.name)}>Absent today</Btn></td></tr>)}</Table>
    </div>}
  </Card>;
}

// ---------- simulator ----------
function Simulator({ tick, bump }: { tick: number; bump: () => void }) {
  const toast = useToast(); const { data: res } = useLoad(() => api('/ops/resources'), [tick]); const { data: areas } = useLoad(() => api<string[]>('/ops/areas')); const { data: lessons } = useLoad(() => api<any[]>('/ops/upcoming-lessons?limit=60'), [tick]);
  const [kind, setKind] = useState<string>('traffic'); const [vehicle, setVehicle] = useState(''); const [area, setArea] = useState(''); const [instructor, setInstructor] = useState(''); const [lesson, setLesson] = useState('');
  const [delay, setDelay] = useState(20); const [tf, setTf] = useState(2); const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [sim, setSim] = useState<any>(null); const [done, setDone] = useState<any>(null);
  useEffect(() => { setSim(null); setDone(null); setErr(''); }, [kind, vehicle, area, instructor, lesson, delay, tf]);
  const body = () => ({ kind, ...(['traffic', 'breakdown'].includes(kind) && vehicle ? { vehicle_id: +vehicle } : {}), ...(kind === 'traffic' && area ? { area } : {}), ...(kind === 'instructor_absence' ? { instructor_id: +instructor } : {}), ...(['student_cancellation', 'delay'].includes(kind) ? { lesson_id: +lesson } : {}), ...(['traffic', 'delay'].includes(kind) ? { delay_minutes: delay } : {}), ...(kind === 'traffic' ? { traffic_factor: tf } : {}), horizon_hours: 10 });
  const ready = kind === 'traffic' ? !!(vehicle || area) : kind === 'breakdown' ? !!vehicle : kind === 'instructor_absence' ? !!instructor : !!lesson;
  const run = async (dryRun: boolean) => { setBusy(true); setErr(''); try { const o = await api('/ops/disruptions', { method: 'POST', body: { ...body(), dryRun } }); if (dryRun) setSim(o); else { setDone(o); setSim(null); toast.success(`Applied: ${o.moved} moved, ${o.notified} notified`); bump(); } } catch (e: any) { setErr(e.message); } finally { setBusy(false); } };
  const out = done ?? sim;
  return <Card title="Disruption simulator" action={<Badge t="blue">partial rescheduling</Badge>}>
    <Segmented value={kind} onChange={setKind} size="sm" options={SIM_KINDS as any} />
    <div className="mt-3 grid grid-cols-2 gap-2">
      {['traffic', 'breakdown'].includes(kind) && <Select label="Vehicle" value={vehicle} onChange={e => setVehicle(e.target.value)}><option value="">{kind === 'traffic' ? 'Any (use area)' : 'Choose'}</option>{res?.vehicles.list.filter((x: any) => x.dbStatus !== 'retired').map((x: any) => <option key={x.id} value={x.id}>{x.label}</option>)}</Select>}
      {kind === 'traffic' && <Select label="Area" value={area} onChange={e => setArea(e.target.value)}><option value="">None</option>{areas?.map(a => <option key={a}>{a}</option>)}</Select>}
      {kind === 'instructor_absence' && <Select label="Instructor" value={instructor} onChange={e => setInstructor(e.target.value)}><option value="">Choose</option>{res?.instructors.list.filter((x: any) => x.active).map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}
      {['student_cancellation', 'delay'].includes(kind) && <div className="col-span-2"><Select label="Lesson" value={lesson} onChange={e => setLesson(e.target.value)}><option value="">Choose upcoming lesson</option>{lessons?.map(l => <option key={l.id} value={l.id}>{dtIST(l.start_ts)} · {l.learner} · {l.vehicle ?? '-'}</option>)}</Select></div>}
      {['traffic', 'delay'].includes(kind) && <Input label={kind === 'delay' ? 'Minutes over' : 'Vehicle stuck (min)'} type="number" min={0} value={delay} onChange={e => setDelay(+e.target.value)} />}
      {kind === 'traffic' && <Input label={`Travel slowdown x${tf}`} type="range" min={1} max={4} step={0.1} value={tf} onChange={e => setTf(+e.target.value)} />}
    </div>
    <div className="mt-3 flex gap-2"><Btn variant="outline" disabled={!ready || busy} onClick={() => run(true)}>Simulate</Btn><Btn disabled={!ready || busy || !sim} onClick={() => run(false)}>Apply to schedule</Btn></div>
    <div className="mt-2"><ErrorMsg>{err}</ErrorMsg></div>
    {out && <div className="mt-3 space-y-3">
      <div className="flex items-center gap-2"><Badge t={done ? 'green' : 'amber'}>{done ? 'Applied' : 'Simulation: nothing changed yet'}</Badge><span className="text-xs text-zinc-500">{KIND_LABEL[out.kind]}</span></div>
      <div className="grid grid-cols-3 gap-2 text-center sm:grid-cols-6">{[['Affected', out.affected, 'text-amber-700'], ['Preserved', out.preserved, 'text-emerald-700'], ['Moved', out.moved, ''], ['Unresolved', out.unresolved, out.unresolved ? 'text-red-700' : ''], ['Notified', out.notified, ''], ['Penalty', out.penalty, '']].map(([l, n, c]) => <div key={l as string} className="border border-zinc-200 p-2"><div className={cx('text-xl font-semibold tabular-nums', c as string)}>{n}</div><div className="text-[10px] uppercase tracking-wide text-zinc-500">{l}</div></div>)}</div>
      <p className="text-xs text-zinc-600">{out.explanation}</p>
      {out.recovery?.freed && <div className="border border-sky-200 bg-sky-50 p-2 text-xs text-sky-800">Slot {tIST(out.recovery.window.start)}-{tIST(out.recovery.window.end)} ({out.recovery.window.minutes} min) is free and has been announced for refill.</div>}
      {out.plan.length > 0 && <Table head={['Learner', 'Before', 'After', 'Change']}>{out.plan.map((p: any) => <tr key={p.lessonId}><td>{p.learner}</td>
        <td className="text-xs">{tIST(p.from.start)} · {p.from.vehicle ?? '-'} · {p.from.instructor}</td><td className="text-xs">{p.to.status ? <Badge t="red">needs new slot</Badge> : `${tIST(p.to.start)} · ${p.to.vehicle ?? '-'} · ${p.to.instructor}`}</td>
        <td><Badge t={p.action === 'unresolved' ? 'red' : p.action === 'absorbed' ? 'gray' : p.action === 'cancelled' ? 'blue' : 'amber'}>{p.action.replace('_', ' ')}</Badge>{p.penalty > 0 && <span className="ml-1 text-xs text-zinc-500">+{p.penalty.toFixed(1)}</span>}</td></tr>)}</Table>}
      {out.notices.length > 0 && <div className="text-xs"><div className="mb-1 font-medium text-zinc-600">Who gets notified</div><div className="flex flex-wrap gap-1">{[...new Set<string>(out.notices.map((n: any) => n.who))].map(w => <Badge key={w}>{w}</Badge>)}</div></div>}
    </div>}
  </Card>;
}

// ---------- conflicts ----------
function Conflicts({ tick }: { tick: number }) {
  const { data, err } = useLoad(() => api('/ops/conflicts?days=7'), [tick]); const [all, setAll] = useState(false);
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!data) return <Spinner />;
  const list: any[] = all ? data.conflicts : data.conflicts.slice(0, 8);
  return <Card title={`Live conflicts and warnings (${data.count})`} action={<Badge t={data.errors ? 'red' : 'green'}>{data.errors} errors</Badge>}>
    {!list.length ? <Empty>No conflicts in the next 7 days.</Empty> : <ul className="space-y-1.5">{list.map((c, i) => <li key={i} className="flex items-start gap-2 text-sm"><Badge t={c.severity === 'error' ? 'red' : c.severity === 'warning' ? 'amber' : 'blue'}>{c.type.replace(/_/g, ' ')}</Badge><span className="text-zinc-700">{c.message}</span></li>)}</ul>}
    {data.count > 8 && <Btn className="mt-2" size="sm" variant="ghost" onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${data.count}`}</Btn>}
  </Card>;
}

// ---------- KPIs ----------
const fmtKpi = (v: number | null, unit: string) => v == null ? '-' : unit === '%' ? `${Math.round(v * 100)}%` : unit === '₹' ? (v < 0 ? '-' : '') + fmtINR(Math.abs(v)) : unit === 'km' ? `${v.toFixed(1)} km` : `${v.toFixed(1)} d`;
function Spark({ values, tone }: { values: number[]; tone: string }) {
  if (values.length < 2) return <div className="h-6 w-24 text-[10px] text-zinc-400">no history</div>;
  const w = 96, h = 24, min = Math.min(...values), max = Math.max(...values), rng = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * w, h - 3 - ((v - min) / rng) * (h - 6)]);
  return <svg viewBox={`0 0 ${w} ${h}`} className={cx('h-6 w-24', tone)} role="img" aria-label="trend"><polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={pts.map(p => p.join(',')).join(' ')} /><circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="2" fill="currentColor" /></svg>;
}
function KpiGrid({ tick }: { tick: number }) {
  const [period, setPeriod] = useState('7d'); const { data, err } = useLoad(() => api('/ops/kpis?period=' + period), [period, tick]);
  return <Card title="Key performance indicators" action={<Segmented size="sm" value={period} onChange={setPeriod} options={[['today', 'Today'], ['7d', '7 days'], ['30d', '30 days']] as const} />}>
    {err ? <ErrorMsg>{err}</ErrorMsg> : !data ? <Spinner /> : <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{data.kpis.map((k: any) => {
      const tone = k.good == null ? 'text-zinc-400' : k.good ? 'text-emerald-600' : 'text-red-600';
      const hist = [...k.history.map((h: any) => h.value), ...(k.value != null ? [k.value] : [])] as number[];
      return <div key={k.key} className="border border-zinc-200 p-3"><div className="flex items-start justify-between gap-2"><div className="text-xs font-medium text-zinc-500">{k.label}</div>{k.good != null && <Badge t={k.good ? 'green' : 'red'}>{k.good ? 'on target' : 'off target'}</Badge>}</div>
        <div className="mt-1 flex items-end justify-between"><div><span className="text-2xl font-semibold tabular-nums">{fmtKpi(k.value, k.unit)}</span>
          <span className={cx('ml-2 text-sm font-semibold', k.trend === 'flat' || k.trendGood == null ? 'text-zinc-400' : k.trendGood ? 'text-emerald-600' : 'text-red-600')} title="vs previous period">{k.trend === 'up' ? '▲' : k.trend === 'down' ? '▼' : '▬'}</span></div>
          <Spark values={hist} tone={tone} /></div>
        <div className="mt-0.5 text-[11px] text-zinc-500">Target {k.higherIsBetter ? '≥' : '≤'} {fmtKpi(k.target, k.unit)}{k.previous != null && ` · prev ${fmtKpi(k.previous, k.unit)}`}</div>
        <p className="mt-1.5 text-xs leading-snug text-zinc-600">{k.interpretation}</p></div>;
    })}</div>}
  </Card>;
}

// ---------- today + history ----------
function Today({ tick }: { tick: number }) {
  const { data, err } = useLoad(() => api('/ops/today'), [tick]);
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!data) return <Spinner />;
  const tone = (s: string): Tone => ({ completed: 'green', in_progress: 'amber', should_be_running: 'amber', running_late: 'red', overdue: 'red', needs_reschedule: 'red', cancelled: 'gray', late_cancelled: 'gray', starting_soon: 'blue' } as any)[s] ?? 'blue';
  const c = data.counts;
  return <Card title="Today's schedule (live)" action={<div className="flex gap-1"><Badge t="green">{c.completed} done</Badge><Badge t="amber">{c.in_progress} running</Badge><Badge t={c.late ? 'red' : 'gray'}>{c.late} late</Badge></div>}>
    {!data.lessons.length ? <Empty>No lessons today.</Empty> : <div className="max-h-80 overflow-auto"><Table head={['Time', 'Learner', 'Instructor / car', 'Status']}>{data.lessons.map((l: any) => <tr key={l.id}><td className="tabular-nums">{tIST(l.start_ts)}</td><td>{l.learner}</td><td className="text-xs text-zinc-600">{l.instructor} · {l.vehicle ?? '-'}</td>
      <td><Badge t={tone(l.live)}>{l.live.replace(/_/g, ' ')}</Badge>{l.delay > 0 && <span className="ml-1 text-xs text-red-700">+{l.delay} min</span>}</td></tr>)}</Table></div>}
  </Card>;
}
function History({ tick, bump }: { tick: number; bump: () => void }) {
  const toast = useToast(); const { data, err, reload } = useLoad(() => api<any[]>('/ops/disruptions?limit=15'), [tick]);
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!data) return <Spinner />;
  const resolve = async (d: any) => { try { await api(`/ops/disruptions/${d.id}/resolve`, { method: 'POST', body: { restoreVehicle: d.kind === 'breakdown' } }); toast.success('Marked resolved'); reload(); bump(); } catch (e: any) { toast.error(e.message); } };
  return <Card title="Disruption history">
    {!data.length ? <Empty>No disruptions recorded.</Empty> : <ol className="relative max-h-80 space-y-3 overflow-auto border-l border-zinc-200 pl-4">{data.map(d => <li key={d.id} className="relative">
      <span className={cx('absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full', d.status === 'resolved' ? 'bg-emerald-500' : d.status === 'active' ? 'bg-red-500' : 'bg-amber-500')} />
      <div className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">{KIND_LABEL[d.kind] ?? d.kind}</span>{d.vehicle_label && <span className="text-zinc-500">{d.vehicle_label}</span>}{d.instructor_name && <span className="text-zinc-500">{d.instructor_name}</span>}{d.area && <span className="text-zinc-500">{d.area}</span>}
        <Badge t={d.status === 'resolved' ? 'green' : d.status === 'active' ? 'red' : 'amber'}>{d.status}</Badge>{d.status !== 'resolved' && <Btn size="sm" variant="outline" onClick={() => resolve(d)}>Resolve</Btn>}</div>
      <div className="text-xs text-zinc-500">{dtIST(d.started_at)} · {d.impact?.moved ?? 0} moved · {d.impact?.preserved ?? 0} preserved · penalty {d.impact?.penalty ?? 0}</div>
      {d.impact?.explanation && <div className="text-xs text-zinc-600">{d.impact.explanation}</div>}</li>)}</ol>}
  </Card>;
}

// ---------- settings ----------
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + Number(b), 0);
function SettingsTab() {
  const toast = useToast(); const { data, err, reload } = useLoad(() => api('/ops/settings'), []); const [d, setD] = useState<any>(null);
  useEffect(() => { if (data) setD(structuredClone(data.settings)); }, [data]);
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!d) return <Spinner />;
  const save = async (keys: string[]) => { try { for (const k of keys) await api('/ops/settings/' + k, { method: 'PUT', body: { value: d[k] } }); toast.success('Settings saved'); reload(); } catch (e: any) { toast.error(e.message); } };
  const set = (k: string, v: any) => setD((s: any) => ({ ...s, [k]: v })); const nest = (k: string, f: string, v: any) => setD((s: any) => ({ ...s, [k]: { ...s[k], [f]: v } }));
  const pw = d.priority_weights, psum = sum(pw), pOk = Math.abs(psum - 1) <= 0.02;
  const normalise = () => set('priority_weights', Object.fromEntries(Object.entries<number>(pw).map(([k, v]) => [k, +(v / (psum || 1)).toFixed(3)])));
  const PL: Record<string, string> = { T: 'Test urgency', L: 'Licence expiry', W: 'Waiting time', G: 'Gap since last lesson', C: 'Course completion', R: 'School-caused reschedules' };
  return <div className="grid gap-4 lg:grid-cols-2">
    <Card title="Operating days, hours and shifts" action={<Btn size="sm" onClick={() => save(['operating_days', 'day_start', 'day_end', 'shifts'])}>Save</Btn>}>
      <div className="flex flex-wrap gap-1.5">{DAYS.map((n, i) => { const on = d.operating_days.includes(i); return <button key={n} aria-pressed={on} onClick={() => set('operating_days', on ? d.operating_days.filter((x: number) => x !== i) : [...d.operating_days, i].sort())} className={cx('border px-2.5 py-1 text-xs font-medium', on ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white text-zinc-600')}>{n}</button>; })}</div>
      <div className="mt-3 grid grid-cols-2 gap-2"><Input label="Day starts" type="time" value={d.day_start} onChange={e => set('day_start', e.target.value)} /><Input label="Day ends" type="time" value={d.day_end} onChange={e => set('day_end', e.target.value)} />
        {(['morning', 'evening'] as const).map(s => [<Input key={s + 0} label={`${s} shift from`} type="time" value={d.shifts[s][0]} onChange={e => nest('shifts', s, [e.target.value, d.shifts[s][1]])} />, <Input key={s + 1} label={`${s} shift to`} type="time" value={d.shifts[s][1]} onChange={e => nest('shifts', s, [d.shifts[s][0], e.target.value])} />])}</div>
    </Card>
    <Card title="Buffers and deadlines" action={<Btn size="sm" onClick={() => save(['break_minutes', 'pickup_buffer_minutes', 'confirm_deadline_hours', 'offer_expiry_minutes', 'reminder_hours_before', 'disruption_policy'])}>Save</Btn>}>
      <div className="grid grid-cols-2 gap-2">{([['break_minutes', 'Break between lessons (min)'], ['pickup_buffer_minutes', 'Pickup buffer (min)'], ['confirm_deadline_hours', 'Confirmation deadline (h)'], ['offer_expiry_minutes', 'Slot offer expiry (min)'], ['reminder_hours_before', 'Reminder before lesson (h)']] as const).map(([k, l]) => <Input key={k} label={l} type="number" min={0} value={d[k]} onChange={e => set(k, +e.target.value)} />)}
        {([['tolerance_minutes', 'Lateness tolerated (min)'], ['max_delay_minutes', 'Max delay before moving (min)'], ['traffic_factor', 'Default traffic factor']] as const).map(([k, l]) => <Input key={k} label={l} type="number" step={k === 'traffic_factor' ? 0.1 : 1} min={0} value={d.disruption_policy[k]} onChange={e => nest('disruption_policy', k, +e.target.value)} />)}</div>
    </Card>
    <Card title="Student priority weights" action={<div className="flex gap-1"><Btn size="sm" variant="outline" onClick={normalise}>Normalise</Btn><Btn size="sm" disabled={!pOk} onClick={() => save(['priority_weights'])}>Save</Btn></div>}>
      <div className="space-y-2">{Object.keys(PL).map(k => <label key={k} className="grid grid-cols-[150px_1fr_40px] items-center gap-2 text-xs text-zinc-600"><span>{PL[k]}</span><input type="range" min={0} max={1} step={0.01} value={pw[k]} onChange={e => nest('priority_weights', k, +e.target.value)} className="w-full accent-emerald-600" /><span className="tabular-nums">{Number(pw[k]).toFixed(2)}</span></label>)}</div>
      <div className={cx('mt-2 text-xs font-medium', pOk ? 'text-emerald-700' : 'text-red-700')}>Sum {psum.toFixed(2)} {pOk ? '(valid)' : '(must be 1.00 ± 0.02, press Normalise)'}</div>
    </Card>
    <Card title="Optimiser objective weights" action={<Btn size="sm" onClick={() => save(['objective_weights'])}>Save</Btn>}>
      <div className="space-y-2">{Object.entries<number>(d.objective_weights).map(([k, v]) => <label key={k} className="grid grid-cols-[110px_1fr_40px] items-center gap-2 text-xs capitalize text-zinc-600"><span>{k}</span><input type="range" min={0} max={3} step={0.1} value={v} onChange={e => nest('objective_weights', k, +e.target.value)} className="w-full accent-emerald-600" /><span className="tabular-nums">{Number(v).toFixed(1)}</span></label>)}</div>
      <div className="mt-2 text-xs text-zinc-500">Higher stability weight makes rescheduling penalise changes to published bookings more.</div>
    </Card>
    <Card title="Revenue and cost assumptions" action={<Btn size="sm" onClick={() => save(['revenue_per_lesson', 'variable_cost_per_lesson', 'fixed_costs_monthly'])}>Save</Btn>}>
      <div className="grid grid-cols-2 gap-2">{(['revenue_per_lesson', 'variable_cost_per_lesson', 'fixed_costs_monthly'] as const).flatMap(g => Object.entries<number>(d[g]).map(([k, v]) => <Input key={g + k} label={`${g === 'revenue_per_lesson' ? 'Revenue' : g === 'variable_cost_per_lesson' ? 'Variable' : 'Fixed/month'}: ${k.replace(/_/g, ' ')}`} type="number" min={0} value={v} onChange={e => nest(g, k, +e.target.value)} />))}</div>
    </Card>
    <Card title="School location" action={<Btn size="sm" onClick={() => save(['school'])}>Save</Btn>}>
      <div className="grid grid-cols-2 gap-2"><Input label="Name" value={d.school.name} onChange={e => nest('school', 'name', e.target.value)} /><Input label="City" value={d.school.city} onChange={e => nest('school', 'city', e.target.value)} /><Input label="Latitude" type="number" step="0.0001" value={d.school.lat} onChange={e => nest('school', 'lat', +e.target.value)} /><Input label="Longitude" type="number" step="0.0001" value={d.school.lng} onChange={e => nest('school', 'lng', +e.target.value)} /></div>
    </Card>
  </div>;
}
