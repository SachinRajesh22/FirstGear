import { Fragment, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { MonthPlanner } from './Calendar';
import { useAuth, useLoad } from '../auth';
import { Card, Btn, Badge, Stat, Table, Modal, Input, Select, Progress, Empty, ErrorMsg, Spinner } from '../ui';

const DAY0 = 6 * 60, DAY1 = 20 * 60;
const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
const toMin = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + (m || 0); };
const addDay = (s: string, n: number) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const FACTORS: { k: string; label: string; tone: string }[] = [
  { k: 'T', label: 'Test', tone: 'bg-red-600' }, { k: 'L', label: 'Licence', tone: 'bg-amber-500' }, { k: 'W', label: 'Waiting', tone: 'bg-sky-600' },
  { k: 'G', label: 'Gap', tone: 'bg-sky-400' }, { k: 'C', label: 'Course', tone: 'bg-emerald-600' }, { k: 'R', label: 'Resched.', tone: 'bg-zinc-700' },
];
const modeTone: Record<string, 'green' | 'amber' | 'gray'> = { automatic: 'green', assisted: 'amber', manual: 'gray' };
const modeHelp: Record<string, string> = { automatic: 'Generated plans are published immediately', assisted: 'Plans wait for admin approval', manual: 'Plans are suggestions only' };

export default function AutoSchedule() {
  const { user } = useAuth();
  const [date, setDate] = useState(() => addDay(todayIST(), 1));
  const [versionId, setVersionId] = useState<number | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [note, setNote] = useState<any>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [prioOpen, setPrioOpen] = useState<string | null>(null);
  const cfg = useLoad<any>(() => api('/engine/config'), []);
  const versions = useLoad<any[]>(() => api('/engine/versions?date=' + date), [date]);
  const prios = useLoad<any>(() => api('/engine/priorities?due=1&limit=40&date=' + date), [date]);

  const loadVersion = async (id: number) => { try { setDetail(await api('/engine/versions/' + id)); setVersionId(id); setErr(''); } catch (e: any) { setErr(e.message); } };
  useEffect(() => {
    setDetail(null); setVersionId(null); setNote(null); setSelected(null);
  }, [date]);
  useEffect(() => {
    const v = (versions.data ?? []).find(x => x.status === 'draft') ?? (versions.data ?? []).find(x => x.status === 'published');
    if (v && versionId == null) loadVersion(v.id);
  }, [versions.data]);

  if (user && !['owner', 'staff'].includes(user.role)) return <Empty>The smart planner is for staff only.</Empty>;

  const generate = async () => {
    setBusy('generate'); setErr(''); setNote(null);
    try { const d = await api('/engine/generate', { method: 'POST', body: { date } }); setDetail(d); setVersionId(d.version.id); if (d.published) setNote({ kind: 'published', ...d.published }); versions.reload(); prios.reload(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  };
  const approve = async () => {
    if (!detail) return; setBusy('approve'); setErr('');
    try { const r = await api(`/engine/versions/${detail.version.id}/approve`, { method: 'POST', body: {} }); setNote({ kind: 'published', ...r }); await loadVersion(detail.version.id); versions.reload(); }
    catch (e: any) { setErr(e.message); await loadVersion(detail.version.id); } finally { setBusy(''); }
  };
  const reject = async () => {
    if (!detail || !confirm('Reject this draft? Nothing will be booked.')) return; setBusy('reject'); setErr('');
    try { await api(`/engine/versions/${detail.version.id}/reject`, { method: 'POST', body: {} }); await loadVersion(detail.version.id); versions.reload(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  };

  const v = detail?.version, stats = v?.stats ?? {};
  const isDraft = v?.status === 'draft';
  const lessons: any[] = (detail?.lessons ?? []).filter((l: any) => l.status !== 'rejected');
  const sel = lessons.find(l => l.id === selected) ?? null;
  const mode = cfg.data?.mode;

  return <div className="space-y-4">
    <MonthPlanner />
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-lg font-semibold">Smart planner</h1>
        <p className="text-xs text-zinc-500">Builds a conflict-free draft timetable: hard constraints first, then priority-weighted lessons served, then travel, idle time, continuity and margin.</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {mode && <div className="flex items-center gap-2 border border-zinc-200 bg-white px-2 py-1.5 text-xs" title={modeHelp[mode]}><span className="text-zinc-500">Mode</span><Badge t={modeTone[mode]}>{mode}</Badge></div>}
        <div className="w-40"><Input label="Date" type="date" value={date} min={todayIST()} onChange={e => e.target.value && setDate(e.target.value)} /></div>
        <Btn onClick={generate} disabled={!!busy}>{busy === 'generate' ? 'Generating...' : v ? 'Regenerate' : 'Generate schedule'}</Btn>
      </div>
    </div>
    <ErrorMsg>{err}</ErrorMsg>
    {note?.kind === 'published' && <PublishResult r={note} />}
    {cfg.data && mode === 'manual' && <div className="border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs text-zinc-600">Manual mode: plans are suggestions only. Approving is blocked until the school switches mode.</div>}

    {(versions.data?.length ?? 0) > 1 && <div className="flex flex-wrap items-center gap-1.5 text-xs"><span className="text-zinc-500">Versions for {date}:</span>
      {versions.data!.map(x => <button key={x.id} onClick={() => { setNote(null); loadVersion(x.id); }} className={'border px-2 py-0.5 ' + (x.id === versionId ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white hover:bg-zinc-100')}>#{x.id} {x.status} ({x.lessons})</button>)}</div>}

    {!detail && !busy && <Empty>No plan for {date} yet. Press Generate to build a draft schedule.</Empty>}
    {busy === 'generate' && <Spinner />}

    {detail && <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Stat label="Lessons proposed" value={stats.lessons_proposed ?? 0} sub={`${stats.existing_lessons_that_day ?? 0} already booked`} />
        <Stat label="Unserved" value={stats.learners_unserved ?? 0} sub={`${stats.learners_due ?? 0} due, ${stats.learners_deferred ?? 0} deferred`} />
        <Stat label="Travel" value={`${stats.travel_minutes ?? 0} min`} sub={`${stats.instructors_used ?? 0} instructors, ${stats.vehicles_used ?? 0} vehicles`} />
        <Stat label="Idle time" value={`${stats.idle_minutes ?? 0} min`} sub="between lessons" />
        <Stat label="Continuity" value={`${stats.continuity_pct ?? 0}%`} sub={stats.consent_needed ? `${stats.consent_needed} need consent` : 'same-instructor lessons'} />
        <Stat label="Est. margin" value={inr(stats.margin_estimate ?? 0)} sub={`of ${inr(stats.revenue_estimate ?? 0)} revenue`} />
      </div>

      <Card title={<span>Timeline, {v.for_date} <Badge t={isDraft ? 'amber' : v.status === 'published' ? 'green' : 'gray'}>{v.status}</Badge></span>}
        action={isDraft ? <div className="flex gap-2"><Btn size="sm" variant="outline" onClick={reject} disabled={!!busy}>Reject</Btn><Btn size="sm" onClick={approve} disabled={!!busy || !lessons.length}>{busy === 'approve' ? 'Booking...' : 'Approve & publish'}</Btn></div> : undefined}>
        <Timeline cfg={cfg.data} lessons={lessons} existing={detail.existing ?? []} selected={selected} onSelect={setSelected} />
        <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-zinc-500">
          <Legend c="bg-emerald-100 border-emerald-400" t="proposed" /><Legend c="bg-amber-100 border-amber-400" t="needs learner consent" /><Legend c="bg-sky-100 border-sky-400" t="booked" /><Legend c="bg-zinc-200 border-zinc-400" t="already in the diary" />
          <span>Click a lesson for the "Why?" explanation and overrides.</span>
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={`Priority ranking (${prios.data?.total ?? '...'} learners due)`} action={<span className="text-[11px] text-zinc-500">P = {Object.entries(cfg.data?.priority_weights ?? {}).map(([k, w]) => `${w}${k}`).join(' + ')}</span>}>
          {prios.loading && !prios.data ? <Spinner /> : <PriorityList rows={prios.data?.learners ?? []} served={new Set(lessons.map(l => l.learner_id))} open={prioOpen} setOpen={setPrioOpen} />}
        </Card>
        <Card title={`Not scheduled (${detail.unserved.length})`}>
          {detail.unserved.length === 0 ? <Empty>Everyone due was scheduled.</Empty> :
            <div className="max-h-[420px] overflow-auto"><Table head={['Learner', 'P', 'Why not']}>{detail.unserved.map((u: any) => <tr key={u.id}><td className="whitespace-nowrap font-medium">{u.learner_name}</td><td className="tabular-nums">{Number(u.priority?.score ?? 0).toFixed(2)}</td><td className="text-xs text-zinc-600">{u.reason}</td></tr>)}</Table></div>}
        </Card>
      </div>

      <Card title={`Proposed lessons (${lessons.length})`}>
        <div className="max-h-[420px] overflow-auto"><Table head={['Time', 'Learner', 'Instructor', 'Vehicle', 'Travel', 'Status', '']}>
          {lessons.map(l => <tr key={l.id} className="hover:bg-zinc-50">
            <td className="whitespace-nowrap tabular-nums">{l.start_hm}-{l.end_hm}</td><td className="font-medium">{l.learner_name}</td><td>{l.instructor_name}</td><td>{l.vehicle_label}</td>
            <td className="tabular-nums">{l.travel_minutes} min</td>
            <td><Badge t={l.status === 'booked' ? 'blue' : l.consent_needed && !l.consent_confirmed ? 'amber' : 'green'}>{l.status === 'booked' ? 'booked' : l.consent_needed && !l.consent_confirmed ? 'consent needed' : 'proposed'}</Badge>{l.locked && <span className="ml-1"><Badge>pinned</Badge></span>}</td>
            <td><Btn size="sm" variant="ghost" onClick={() => setSelected(l.id)}>Why?</Btn></td></tr>)}
        </Table></div>
      </Card>
    </>}

    {sel && detail && <WhyDrawer key={[sel.id, sel.instructor_id, sel.vehicle_id, sel.start_hm, sel.locked, sel.consent_confirmed].join('-')} lesson={sel} version={v} cfg={cfg.data} date={v.for_date} onClose={() => setSelected(null)} onChanged={async () => { await loadVersion(v.id); }} />}
  </div>;
}

const Legend = ({ c, t }: { c: string; t: string }) => <span className="inline-flex items-center gap-1"><span className={'inline-block h-2.5 w-4 border ' + c} />{t}</span>;

function PublishResult({ r }: { r: any }) {
  return <div className="space-y-1 border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
    <div className="font-medium">{r.booked?.length ?? 0} lesson{r.booked?.length === 1 ? '' : 's'} booked{r.status === 'published' ? ' and published' : ''}.</div>
    {(r.conflicts?.length ?? 0) > 0 && <div className="text-red-800">Conflicts, not booked: {r.conflicts.map((c: any) => `${c.learner} (${c.reason})`).join('; ')}</div>}
    {(r.skipped?.length ?? 0) > 0 && <div className="text-amber-800">Waiting for consent: {r.skipped.map((c: any) => c.learner).join(', ')}</div>}
  </div>;
}

function Timeline({ cfg, lessons, existing, selected, onSelect }: { cfg: any; lessons: any[]; existing: any[]; selected: number | null; onSelect: (id: number) => void }) {
  const span = DAY1 - DAY0, pct = (m: number) => ((m - DAY0) / span) * 100;
  const instructors: any[] = cfg?.instructors ?? [];
  const rows = instructors.length ? instructors : [...new Map(lessons.map(l => [l.instructor_id, { id: l.instructor_id, name: l.instructor_name }])).values()];
  const hours = Array.from({ length: (DAY1 - DAY0) / 60 + 1 }, (_, i) => DAY0 + i * 60);
  const minsOf = (hmStr: string) => toMin(hmStr);
  return <div className="overflow-x-auto"><div className="min-w-[860px]">
    <div className="flex"><div className="w-32 shrink-0" /><div className="relative h-5 flex-1 text-[10px] text-zinc-500">{hours.filter((_, i) => i % 1 === 0).map(h => <span key={h} className="absolute -translate-x-1/2" style={{ left: pct(h) + '%' }}>{h / 60}</span>)}</div></div>
    {rows.map((r: any) => {
      const mine = lessons.filter(l => l.instructor_id === r.id), ex = existing.filter(l => l.instructor_id === r.id);
      return <div key={r.id} className="flex items-stretch border-t border-zinc-100">
        <div className="flex w-32 shrink-0 flex-col justify-center pr-2 text-xs"><span className="truncate font-medium">{r.name}</span><span className="text-[10px] text-zinc-500">{r.shift ?? ''} {r.gender === 'F' ? '(W)' : ''}</span></div>
        <div className="relative h-10 flex-1 bg-zinc-50/50">
          {hours.map(h => <div key={h} className="absolute top-0 h-full border-l border-zinc-100" style={{ left: pct(h) + '%' }} />)}
          {ex.map(l => { const s = minsOf(l.start_hm), e = minsOf(l.end_hm); return <div key={'e' + l.id} title={`${l.learner_name} ${l.start_hm}-${l.end_hm} (already booked)`} className="absolute top-1 h-8 overflow-hidden border border-zinc-400 bg-zinc-200 px-1 text-[10px] leading-8 text-zinc-600" style={{ left: pct(s) + '%', width: ((e - s) / span) * 100 + '%' }}>{l.learner_name}</div>; })}
          {mine.map(l => { const s = minsOf(l.start_hm), e = minsOf(l.end_hm); const tone = l.status === 'booked' ? 'border-sky-400 bg-sky-100' : l.consent_needed && !l.consent_confirmed ? 'border-amber-400 bg-amber-100' : 'border-emerald-400 bg-emerald-100';
            return <button key={l.id} onClick={() => onSelect(l.id)} title={`${l.learner_name} ${l.start_hm}-${l.end_hm}, ${l.vehicle_label}`} className={`absolute top-1 h-8 overflow-hidden border px-1 text-left text-[10px] leading-4 hover:brightness-95 ${tone} ${selected === l.id ? 'ring-2 ring-zinc-900' : ''}`} style={{ left: pct(s) + '%', width: ((e - s) / span) * 100 + '%' }}><div className="truncate font-medium">{l.learner_name}</div><div className="truncate text-zinc-500">{l.vehicle_label}</div></button>; })}
        </div></div>;
    })}
  </div></div>;
}

function PriorityList({ rows, served, open, setOpen }: { rows: any[]; served: Set<number>; open: string | null; setOpen: (k: string | null) => void }) {
  if (!rows.length) return <Empty>No learners are due on this day.</Empty>;
  return <div className="max-h-[420px] overflow-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-zinc-200 text-xs uppercase tracking-wide text-zinc-500"><th className="px-2 py-1.5 font-medium">#</th><th className="px-2 py-1.5 font-medium">Learner</th><th className="px-2 py-1.5 font-medium">P</th><th className="px-2 py-1.5 font-medium">Factors</th><th /></tr></thead>
    <tbody>{rows.map(r => <Fragment key={r.learner_id}>
      <tr className="cursor-pointer border-b border-zinc-100 hover:bg-zinc-50" onClick={() => setOpen(open === String(r.learner_id) ? null : String(r.learner_id))}>
        <td className="px-2 py-1.5 tabular-nums text-zinc-500">{r.rank}</td>
        <td className="px-2 py-1.5"><div className="font-medium">{r.name}</div><div className="text-[11px] text-zinc-500">{r.course}, {r.remaining} left</div></td>
        <td className="px-2 py-1.5 tabular-nums">{r.score.toFixed(2)}</td>
        <td className="min-w-[200px] px-2 py-1.5"><div className="grid grid-cols-3 gap-x-2 gap-y-1">{FACTORS.map(f => <div key={f.k} title={`${f.label}: ${r.factors[f.k].toFixed(2)}`}><div className="flex justify-between text-[9px] text-zinc-500"><span>{f.k}</span><span>{r.factors[f.k].toFixed(1)}</span></div><Progress value={r.factors[f.k]} max={1} tone={f.tone} /></div>)}</div></td>
        <td className="px-2 py-1.5">{served.has(r.learner_id) ? <Badge t="green">planned</Badge> : <Badge t="gray">open</Badge>}</td></tr>
      {open === String(r.learner_id) && <tr key={'x' + r.learner_id} className="border-b border-zinc-100 bg-zinc-50"><td /><td colSpan={4} className="px-2 py-2 text-xs text-zinc-600">{r.explanation}<div className="mt-1 text-zinc-500">{r.due_reason}. Window {r.availability}.</div></td></tr>}
    </Fragment>)}</tbody></table></div>;
}

function WhyDrawer({ lesson, version, cfg, date, onClose, onChanged }: { lesson: any; version: any; cfg: any; date: string; onClose: () => void; onChanged: () => Promise<void> }) {
  const editable = version.status === 'draft' && lesson.status !== 'booked';
  const [instr, setInstr] = useState(String(lesson.instructor_id)); const [veh, setVeh] = useState(String(lesson.vehicle_id)); const [time, setTime] = useState(lesson.start_hm);
  const [val, setVal] = useState<any>(null); const [vErr, setVErr] = useState(''); const [saving, setSaving] = useState(false);
  const changed = instr !== String(lesson.instructor_id) || veh !== String(lesson.vehicle_id) || time !== lesson.start_hm;
  const startIso = useMemo(() => `${date}T${time}:00+05:30`, [date, time]);
  useEffect(() => {
    if (!editable || !changed) { setVal(null); setVErr(''); return; }
    const t = setTimeout(() => {
      api('/engine/validate', { method: 'POST', body: { learnerId: lesson.learner_id, instructorId: +instr, vehicleId: +veh, start: startIso, versionId: version.id, proposedLessonId: lesson.id } })
        .then(r => { setVal(r); setVErr(''); }).catch(e => { setVal(null); setVErr(e.message); });
    }, 300);
    return () => clearTimeout(t);
  }, [instr, veh, time]);
  const patch = async (body: any) => { setSaving(true); setVErr(''); try { await api(`/engine/versions/${version.id}/lessons/${lesson.id}`, { method: 'PATCH', body }); await onChanged(); } catch (e: any) { setVErr(e.message); } finally { setSaving(false); } };
  const sc = lesson.score ?? {}, pr = lesson.priority ?? {};
  const parts: [string, string][] = [['margin', 'Margin'], ['continuity', 'Continuity'], ['vehicle_fit', 'Vehicle fit'], ['preference', 'Preference'], ['stability', 'Usual time'], ['travel', 'Travel'], ['idle', 'Idle'], ['balance', 'Workload'], ['operating', 'Operating']];
  return <Modal wide title={`Why ${lesson.learner_name} at ${lesson.start_hm} with ${lesson.instructor_name}?`} onClose={onClose}>
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs"><Badge t={lesson.consent_needed && !lesson.consent_confirmed ? 'amber' : 'green'}>{lesson.status}</Badge><span>{lesson.start_hm}-{lesson.end_hm}</span><span>{lesson.vehicle_label} ({lesson.transmission})</span>
        {lesson.consent_needed && <Badge t={lesson.consent_confirmed ? 'green' : 'amber'}>{lesson.consent_confirmed ? 'consent confirmed' : 'needs consent'}</Badge>}{lesson.locked && <Badge>pinned</Badge>}</div>
      <ul className="list-disc space-y-1 pl-5">{(lesson.reasons ?? []).map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
      <div><div className="mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">Score breakdown <span className="normal-case text-zinc-400">(weighted, total {sc.total})</span></div>
        <div className="grid grid-cols-3 gap-x-4 gap-y-1 text-xs">{parts.map(([k, label]) => <div key={k} className="flex justify-between border-b border-zinc-100 py-0.5"><span className="text-zinc-600">{label}</span><span className={'tabular-nums ' + (sc[k] < 0 ? 'text-red-700' : 'text-zinc-900')}>{sc[k] != null ? Number(sc[k]).toFixed(2) : '-'}</span></div>)}</div>
        <div className="mt-1 text-[11px] text-zinc-500">Priority {Number(pr.score ?? 0).toFixed(2)}, served weight {sc.served_weight}</div></div>
      <div><div className="mb-1 text-xs font-medium uppercase tracking-wide text-zinc-500">Alternatives that lost</div>
        {(lesson.rejected_alternatives ?? []).length === 0 ? <div className="text-xs text-zinc-500">No feasible alternatives.</div> :
          <Table head={['Option', 'Score', 'Lost because']}>{lesson.rejected_alternatives.map((a: any, i: number) => <tr key={i}><td className="whitespace-nowrap text-xs">{a.instructor}, {a.vehicle}, {a.time}</td><td className="tabular-nums text-xs">{a.delta}</td><td className="text-xs text-zinc-600">{a.lost_because}</td></tr>)}</Table>}</div>
      {editable && <div className="space-y-2 border-t border-zinc-200 pt-3">
        <div className="text-xs font-medium uppercase tracking-wide text-zinc-500">Override</div>
        <div className="grid grid-cols-3 gap-2">
          <Select label="Instructor" value={instr} onChange={e => setInstr(e.target.value)}>{(cfg?.instructors ?? []).map((i: any) => <option key={i.id} value={i.id}>{i.name} ({i.shift}{i.gender === 'F' ? ', W' : ''})</option>)}</Select>
          <Select label="Vehicle" value={veh} onChange={e => setVeh(e.target.value)}>{(cfg?.vehicles ?? []).filter((x: any) => x.status === 'available' || String(x.id) === veh).map((x: any) => <option key={x.id} value={x.id}>{x.label} ({x.transmission})</option>)}</Select>
          <Input label="Start" type="time" step={900} value={time} onChange={e => e.target.value && setTime(e.target.value)} />
        </div>
        <ErrorMsg>{vErr}</ErrorMsg>
        {val && <div className="space-y-1 text-xs">
          {val.violations.map((x: any, i: number) => <div key={i} className="border border-red-200 bg-red-50 px-2 py-1 text-red-800">{x.message}</div>)}
          {val.warnings.map((x: any, i: number) => <div key={i} className="border border-amber-200 bg-amber-50 px-2 py-1 text-amber-800">{x.message}</div>)}
          {val.consequences.map((x: string, i: number) => <div key={i} className="border border-zinc-200 bg-zinc-50 px-2 py-1 text-zinc-700">{x}</div>)}
          {val.ok && !val.warnings.length && <div className="border border-emerald-200 bg-emerald-50 px-2 py-1 text-emerald-800">All hard constraints pass.</div>}
        </div>}
        <div className="flex flex-wrap gap-2">
          <Btn size="sm" disabled={!changed || !val?.ok || saving} onClick={() => patch({ instructorId: +instr, vehicleId: +veh, start: startIso })}>Apply override</Btn>
          <Btn size="sm" variant="outline" disabled={saving} onClick={() => patch({ locked: !lesson.locked })}>{lesson.locked ? 'Unpin' : 'Pin in place'}</Btn>
          {lesson.consent_needed && !lesson.consent_confirmed && <Btn size="sm" variant="outline" disabled={saving} onClick={() => patch({ consentConfirmed: true })}>Learner consented</Btn>}
          <Btn size="sm" variant="danger" disabled={saving} onClick={async () => { await patch({ status: 'rejected' }); onClose(); }}>Remove from plan</Btn>
        </div>
      </div>}
    </div>
  </Modal>;
}
