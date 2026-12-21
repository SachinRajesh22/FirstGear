import { useState } from 'react'; import { ChatPanel } from './Messages'; import { AvailabilityCalendar } from './Calendar'; import { CalendarDays, CalendarClock, LogOut, MapPin, Mic, Car, Play, ClipboardCheck, ChevronLeft, AlertTriangle, Phone, Sparkles } from 'lucide-react'; import { api, dIST, tIST, ymd, addDays } from '../api'; import { useAuth, useLoad, useLive } from '../auth'; import { Btn, Badge, Spinner, ErrorMsg, Empty, Skeleton, cx } from '../ui'; import { ProgressView, RatingPill, Stars, tone } from '../components'; import { greeting, firstName, fireConfetti, ThemeToggle, ProgressRing, Avatar } from '../fx'; import { Logo } from '../brand'; import { useToast, useConfirm } from '../toast'; import { LiveDot } from '../brand'; import { useLiveStatus } from '../auth';
const stripe = (s: string) => s === 'completed' ? 'from-emerald-500 to-teal-500' : s === 'in_progress' ? 'from-amber-400 to-orange-500' : s === 'needs_reschedule' ? 'from-red-500 to-rose-500' : 'from-indigo-500 to-violet-500';
export default function InstructorApp() {
  const { user, logout } = useAuth(); const toast = useToast(); const [day, setDay] = useState(ymd()); const { data, reload, err } = useLoad(() => api(`/instructor/today?date=${day}`), [day]);
  const [open, setOpen] = useState<any>(null); const [view, setView] = useState<'lessons' | 'cal'>('lessons'); const live = useLiveStatus(e => { if (['lesson', 'board'].includes(e.type)) reload(); });
  const done = (data ?? []).filter((c: any) => c.status === 'completed').length; const total = data?.length ?? 0;
  const out = () => { logout(); location.href = '/'; };
  if (view === 'cal') return <div className="mx-auto max-w-3xl px-3 pb-28 pt-3 md:pb-10"><div className="mb-4 flex items-center justify-between gap-2"><Btn variant="outline" size="sm" onClick={() => setView('lessons')}><ChevronLeft size={14} />Back to lessons</Btn><ThemeToggle /></div><h1 className="mb-3 text-xl font-extrabold tracking-tight">My free days</h1>{user!.instructorId ? <AvailabilityCalendar kind="instructor" learnerId={user!.instructorId} /> : <ErrorMsg>This login is not linked to an instructor profile.</ErrorMsg>}</div>;
  return <div className="mx-auto max-w-3xl px-3 pb-28 pt-3 md:pb-10">
    <header className="mb-4 flex items-center justify-between gap-2"><Logo sub="Instructor" /><div className="flex items-center gap-2"><span className="rounded-full border border-zinc-200 bg-white px-2.5 py-1.5"><LiveDot on={live} /></span><ThemeToggle /><Btn variant="outline" size="sm" className="hidden md:inline-flex" onClick={out}><LogOut size={13} />Sign out</Btn></div></header>
    <div className="relative mb-4 overflow-hidden rounded-2xl bg-[image:var(--hero-grad)] p-5 text-white shadow-[var(--shadow-lg)]"><div className="pointer-events-none absolute -right-8 -top-10 h-40 w-40 rounded-full bg-white/10" />
      <div className="relative flex items-center gap-4"><div className="mr-auto"><div className="text-sm text-white/70">{new Date(day + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}</div><h1 className="text-2xl font-extrabold tracking-tight">{greeting()}, {firstName(user!.name)}</h1><div className="mt-1 text-sm text-white/80">{data ? (total ? `${total} learners to teach · ${done} done` : 'No lessons today') : 'Loading your day...'}</div></div>
        {total > 0 && <ProgressRing value={done} max={total} size={72} stroke={8} color="#5eead4" color2="#a5aeff" label={`${done} of ${total} lessons done`}><span className="text-base font-extrabold">{done}/{total}</span></ProgressRing>}</div></div>
    <div className="mb-3 hidden items-center gap-1.5 md:flex"><Btn size="sm" variant={day === ymd() ? 'solid' : 'outline'} onClick={() => setDay(ymd())}>Today</Btn><Btn size="sm" variant={day === addDays(ymd(), 1) ? 'solid' : 'outline'} onClick={() => setDay(addDays(ymd(), 1))}>Tomorrow</Btn><Btn size="sm" variant="outline" onClick={() => setView('cal')}><CalendarClock size={13} />My free days</Btn>
      <input type="date" value={day} onChange={e => setDay(e.target.value)} aria-label="Date" className="ml-auto rounded-lg border border-zinc-300 bg-white px-2 py-1.5 text-sm" /></div>
    <ErrorMsg>{err}</ErrorMsg>
    {!data ? <div className="grid gap-3 sm:grid-cols-2"><Skeleton className="h-36" /><Skeleton className="h-36" /></div> : data.length === 0 ? <Empty icon={<CalendarDays size={18} />}>No lessons on this day.</Empty> :
      <ul className="grid gap-3 sm:grid-cols-2">{data.map((c: any, i: number) => <li key={c.id} className="rise" style={{ animationDelay: `${i * 60}ms` }}><button onClick={() => setOpen(c)} className="card-lift relative w-full overflow-hidden rounded-2xl border border-zinc-200 bg-white p-4 pl-5 text-left shadow-[var(--shadow-sm)] active:scale-[0.98]">
        <span className={cx('absolute inset-y-0 left-0 w-1.5 bg-gradient-to-b', stripe(c.status))} />
        <div className="flex items-start justify-between gap-2"><div className="flex items-center gap-3"><Avatar name={c.learner_name} size={42} /><div><div className="text-xl font-extrabold tabular-nums leading-tight">{tIST(c.start_ts)}<span className="text-xs font-medium text-zinc-500"> to {tIST(c.end_ts)}</span></div><div className="font-semibold">{c.learner_name}</div></div></div><RatingPill v={c.overall} /></div>
        <div className="mt-2 flex items-center gap-2 text-xs text-zinc-600"><span className="font-bold tabular-nums">{c.overall === null ? '-' : `${c.overall}/10`}</span><span>{c.overall === null ? 'not rated' : c.overallLabel}</span>{c.trendDelta !== 0 && <span className={c.trendDelta > 0 ? 'font-bold text-emerald-600' : 'font-bold text-red-600'}>{c.trendDelta > 0 ? '▲' : '▼'} {Math.abs(c.trendDelta)}</span>}</div>
        <div className="mt-1.5 text-xs text-zinc-500">Lesson {Math.min(c.completed + (c.status === 'completed' ? 0 : 1), c.total)} of {c.total} · {c.course_name} · {c.vehicle_label}</div>
        {c.focus.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{c.focus.map((f: string) => <Badge key={f} t="amber">{f}</Badge>)}</div>}
        <div className="mt-2 flex items-center justify-between gap-2"><span className="flex min-w-0 items-center gap-1 text-xs text-zinc-500"><MapPin size={12} className="shrink-0" /><span className="truncate">{c.pickup_address ?? 'at school'}</span></span><Badge t={c.status === 'completed' ? 'green' : c.status === 'in_progress' ? 'amber' : c.status === 'needs_reschedule' ? 'red' : 'blue'}>{c.status.replace('_', ' ')}</Badge></div></button></li>)}</ul>}
    {open && <Detail card={open} onClose={() => { setOpen(null); reload(); }} onInfo={m => toast.success(m)} />}
    <nav className="glass fixed inset-x-0 bottom-0 z-30 grid grid-cols-4 border-t border-zinc-200 px-2 pb-[max(env(safe-area-inset-bottom),6px)] pt-1.5 md:hidden" aria-label="Instructor">
      {[[ 'Today', CalendarDays, day === ymd(), () => setDay(ymd())], ['Tomorrow', CalendarClock, day === addDays(ymd(), 1), () => setDay(addDays(ymd(), 1))], ['My free days', CalendarDays, false, () => setView('cal')], ['Sign out', LogOut, false, out]].map(([l, I, on, fn]: any) => <button key={l} onClick={fn} className={cx('flex min-h-[52px] flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-semibold transition active:scale-90', on ? 'text-brand-600' : 'text-zinc-500')}><span className={cx('grid h-7 w-12 place-items-center rounded-full transition-all', on && 'bg-brand-100')}><I size={19} /></span>{l}</button>)}</nav>
  </div>;
}
function Detail({ card, onClose, onInfo }: { card: any; onClose: () => void; onInfo: (s: string) => void }) {
  const toast = useToast(); const ask = useConfirm();
  const { data: pr, reload } = useLoad(() => api(`/learners/${card.learner_id}/progress`), [card.id]); const [form, setForm] = useState(false); const [status, setStatus] = useState(card.status); const [att, setAtt] = useState<string | null>(card.attendance ?? null); const today = dIST(card.start_ts) === dIST(new Date().toISOString());
  const mark = async (a: string) => { try { await api(`/lessons/${card.id}/attendance`, { method: 'POST', body: { attendance: a } }); setAtt(a); setStatus(a === 'absent' ? 'no_show' : status === 'no_show' ? 'scheduled' : status); toast.success(a === 'absent' ? 'Marked absent' : 'Attendance saved'); } catch (e: any) { toast.error(e.message); } };
  const start = async () => { await api(`/lessons/${card.id}/start`, { method: 'POST' }); setStatus('in_progress'); toast.success('Lesson started. Drive safe!'); };
  const brk = async () => { if (!(await ask({ title: `Report ${card.vehicle_label} as broken down?`, message: 'Lessons will be moved to other cars.', confirmText: 'Report', danger: true }))) return; const r = await api(`/vehicles/${card.vehicle_id}/breakdown`, { method: 'POST', body: { description: 'Reported by instructor' } }); onInfo(`${card.vehicle_label} reported. ${r.moved.length} lessons moved, ${r.unresolved.length} need rescheduling. Office alerted.`); onClose(); };
  const open = ['scheduled', 'in_progress'].includes(status); const canMark = today && ['scheduled', 'in_progress', 'no_show'].includes(status);
  return <div className="fixed inset-0 z-40 overflow-auto bg-[var(--bg)]" style={{ animation: 'modal-in .25s both' }}><div className="mx-auto max-w-3xl p-3 pb-28">
    <div className="mb-3 flex items-center justify-between"><Btn variant="outline" size="sm" onClick={onClose}><ChevronLeft size={14} />Back to list</Btn><Badge t={status === 'completed' ? 'green' : status === 'in_progress' ? 'amber' : status === 'no_show' ? 'red' : 'blue'}>{status === 'no_show' ? 'absent' : status.replace('_', ' ')}</Badge></div>
    <div className="mb-4 flex items-center gap-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-[var(--shadow-sm)]"><Avatar name={card.learner_name} size={52} /><div className="min-w-0"><h2 className="text-xl font-extrabold tracking-tight">{card.learner_name}</h2><div className="text-sm text-zinc-600">{tIST(card.start_ts)} to {tIST(card.end_ts)} · <Car size={12} className="inline" /> {card.vehicle_label} · {card.course_name}</div><div className="text-sm text-zinc-600"><MapPin size={12} className="inline" /> {card.pickup_address ?? 'at school'}{card.pref === 'F' && ' · prefers woman instructor'}{card.phone && <> · <a className="font-semibold text-brand-600" href={`tel:${card.phone}`}><Phone size={11} className="inline" /> {card.phone}</a></>}</div></div></div>
    {canMark && <div className="mb-3 border border-zinc-200 bg-white p-3"><div className="mb-2 text-sm font-medium">Attendance</div><div className="grid grid-cols-1 gap-2 sm:grid-cols-3">{([['present_uniform', 'Present in uniform'], ['present_no_uniform', 'Present without uniform'], ['absent', 'Absent']] as const).map(([k, lbl]) => <Btn key={k} variant={att === k ? 'solid' : 'outline'} onClick={() => mark(k)}>{lbl}</Btn>)}</div></div>}
    {!today && open && <div className="mb-3 border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">This lesson is on {dIST(card.start_ts)}. You can mark attendance and evaluate it only on that day.</div>}
    {open && <div className="mb-4 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">{status === 'scheduled' && today && <Btn size="lg" variant="accent" onClick={start}><Play size={16} />Start lesson</Btn>}<Btn size="lg" disabled={!today || att === 'absent'} variant={status === 'in_progress' ? 'solid' : 'outline'} onClick={() => setForm(true)}><ClipboardCheck size={16} />Evaluate lesson</Btn><Btn size="lg" variant="outline" onClick={brk}><AlertTriangle size={16} />Car issue</Btn></div>}
    {!pr ? <Spinner /> : <><ReadyNotice pr={pr} learnerId={card.learner_id} onSent={reload} /><ProgressView pr={pr} /></>}
<div className="mt-3"><ChatPanel learnerId={card.learner_id} title={`Message ${card.name ?? 'learner'}`} height="h-64" /></div>
    {form && pr && <Evaluate lesson={card} pr={pr} onClose={() => setForm(false)} onDone={() => { setForm(false); setStatus('completed'); reload(); }} />}
  </div></div>;
}
/** Evaluation form. Criteria arrive in priority order (weakest first); a 9 or 10 validates a criterion and sends it to the bottom next time. */
function Evaluate({ lesson, pr, onClose, onDone }: any) {
  const toast = useToast();
  const [ans, setAns] = useState<Record<string, number>>({});
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [rec, setRec] = useState(false);
  const [busy, setBusy] = useState(false);
  const qs: any[] = pr.skills;
  const vals = Object.values(ans);
  const live = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;

  const voice = () => {
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    if (!SR) return toast.warn('Voice notes need Chrome');
    const s = new SR();
    s.lang = 'en-IN';
    s.onresult = (e: any) => setNote((n: string) => (n + ' ' + e.results[0][0].transcript).trim());
    s.onend = () => setRec(false);
    setRec(true);
    s.start();
  };
  const submit = async () => {
    if (!vals.length) return setErr('Score at least one criterion');
    setBusy(true);
    setErr('');
    try {
      await api(`/lessons/${lesson.id}/complete`, { method: 'POST', body: { scores: Object.entries(ans).map(([skill, score]) => ({ skill, score })), note: note || undefined } });
      if (live !== null && live >= 8) fireConfetti({ count: 160 });
      toast.success(live !== null ? `Lesson rated ${live}/10. Saved.` : 'Evaluation saved');
      onDone();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };
  const pick = (code: string, n: number) =>
    setAns(a => {
      const c = { ...a };
      if (c[code] === n) delete c[code];
      else c[code] = n;
      return c;
    });

  return (
    <div className="fixed inset-0 z-50 overflow-auto bg-[var(--bg)]" style={{ animation: 'modal-in .25s both' }}>
      <div className="mx-auto max-w-2xl p-3 pb-32">
        <div className="glass sticky top-0 z-10 -mx-3 mb-3 flex items-center justify-between border-b border-zinc-200 px-3 py-2.5">
          <div className="min-w-0">
            <div className="truncate font-bold">Evaluation: {lesson.learner_name}</div>
            <div className="text-xs text-zinc-500">Score each criterion 1 to 10. Skip what was not covered. 9 or 10 validates it.</div>
          </div>
          <div className="flex items-center gap-2">
            <div className="text-right text-xs text-zinc-500">
              This lesson
              <div className="text-lg font-extrabold tabular-nums text-zinc-900">{live ?? '-'}<span className="text-xs font-medium text-zinc-500">/10</span></div>
            </div>
            <Btn variant="ghost" size="sm" onClick={onClose}>Close</Btn>
          </div>
        </div>
        <ErrorMsg>{err}</ErrorMsg>
        <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-zinc-200">
          <div className="h-full rounded-full bg-gradient-to-r from-brand-500 to-teal-400 transition-all duration-500" style={{ width: `${(vals.length / Math.max(1, qs.length)) * 100}%` }} />
        </div>
        <ol className="space-y-3">
          {qs.map((s: any, i: number) => (
            <li key={s.code} className={cx('rounded-2xl border bg-white p-4 shadow-[var(--shadow-sm)] transition-colors', s.validated ? 'border-zinc-200 opacity-80' : 'border-zinc-200', !!ans[s.code] && 'border-emerald-300')}>
              <div className="flex items-start justify-between gap-2">
                <div className="text-sm font-bold"><span className="mr-1.5 text-zinc-400">{i + 1}.</span>{s.name}</div>
                {s.validated ? <Badge t="green">validated</Badge> : s.latest === null ? <Badge t="blue">new</Badge> : s.latest < 7 ? <Badge t="amber">focus</Badge> : null}
              </div>
              <div className="mb-3 mt-0.5 text-xs text-zinc-500">{s.question}{s.latest !== null && <span> · last: {s.latest}/10</span>}</div>
              <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => (
                  <button
                    key={n}
                    aria-pressed={ans[s.code] === n}
                    aria-label={`${n} out of 10`}
                    onClick={() => pick(s.code, n)}
                    className={cx(
                      'min-h-[44px] rounded-xl border text-base font-extrabold transition-all active:scale-90',
                      ans[s.code] === n
                        ? n >= 9 ? 'border-emerald-600 bg-emerald-600 text-white' : n >= 7 ? 'border-lime-600 bg-lime-600 text-white' : n >= 5 ? 'border-amber-500 bg-amber-500 text-white' : 'border-red-600 bg-red-600 text-white'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:border-brand-300',
                    )}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </li>
          ))}
        </ol>
        <div className="mt-3">
          <textarea value={note} onChange={e => setNote(e.target.value)} placeholder="Optional note for the learner (or tap Voice)" className="h-20 w-full rounded-xl border border-zinc-300 bg-white p-3 text-sm" />
        </div>
        <div className="glass fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200 p-3 pb-[max(env(safe-area-inset-bottom),12px)]">
          <div className="mx-auto flex max-w-2xl gap-2">
            <Btn variant="outline" size="lg" onClick={voice}><Mic size={16} className={rec ? 'text-red-500' : ''} />{rec ? 'Listening...' : 'Voice'}</Btn>
            <Btn size="lg" className="flex-1" disabled={busy || !vals.length} onClick={submit}>{busy ? 'Saving...' : `Save evaluation (${vals.length}/${qs.length})`}</Btn>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Total score out of 150 plus the "ready for RTO test" button for Car + Licence learners. */
function ReadyNotice({ pr, learnerId, onSent }: { pr: any; learnerId: number; onSent: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const r = pr.readiness;
  const send = async () => {
    setBusy(true);
    try {
      await api(`/learners/${learnerId}/test-ready`, { method: 'POST' });
      toast.success('Admin has been notified', 'They will book the RTO test date');
      onSent();
    } catch (x: any) {
      toast.error(x.message);
    } finally {
      setBusy(false);
    }
  };
  if (!pr.licenceCourse) return null;
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-zinc-200 bg-white p-4 shadow-[var(--shadow-sm)]">
      <div className="min-w-0 text-sm">
        <div className="font-bold">RTO test</div>
        <div className="text-xs text-zinc-500">Car + Licence learners can be sent for the RTO test at {r.threshold}% ({Math.ceil((r.threshold / 100) * pr.maxPoints)} of {pr.maxPoints} points).</div>
      </div>
      <div className="ml-auto text-right">
        {r.notice?.status === 'pending' ? <Badge t="amber">Admin notified, test date pending</Badge>
          : r.notice?.status === 'booked' ? <Badge t="green">RTO test booked</Badge>
          : <Btn size="sm" disabled={busy || r.pct < r.threshold} onClick={send}>Notify admin: ready for RTO test</Btn>}
      </div>
    </div>
  );
}
