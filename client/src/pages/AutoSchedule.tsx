import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck, CalendarDays, CheckCircle2, ChevronDown, Sparkles, Users, X } from 'lucide-react';
import { api } from '../api';
import { useAuth, useLoad } from '../auth';
import { Btn, Badge, Empty, ErrorMsg, Spinner, cx } from '../ui';
import { MonthPlanner } from './Calendar';

const addDay = (s: string, n: number) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const todayIST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const pretty = (s: string) => new Date(s + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** Turns the engine's technical reasons into short plain-language lines for the admin. */
function plainReasons(l: any): string[] {
  const out: string[] = []; const rs: string[] = l.reasons ?? [];
  const rank = rs.find(r => r.startsWith('Learner:'))?.match(/ranked #(\d+) of (\d+)/);
  out.push(rank ? `${l.learner_name} is ${rank[1] === '1' ? 'first in line' : 'number ' + rank[1] + ' in line'} among ${rank[2]} learner${rank[2] === '1' ? '' : 's'} who need a lesson, so was placed ${rank[1] === '1' ? 'first' : 'early'}.` : `${l.learner_name} needs a lesson on this day.`);
  const consent = rs.find(r => r.startsWith('Consent needed'));
  out.push(`${l.instructor_name} is free at this time and qualified for this course.`);
  out.push(`${l.vehicle_label} is available at this time.`);
  if (rs.some(r => /usual time|inside .* availability/i.test(r))) out.push('The time fits when the learner said they are available.');
  if (consent) out.push(consent.replace(/^Consent needed:\s*/, 'Needs the learner\'s agreement: '));
  return out;
}
/** Plain-language reason a learner is left out of a day's plan. */
function plainSkip(r: string): string {
  if (!r) return 'not due';
  if (/did not pick this day/i.test(r)) return 'did not mark this day on their calendar.';
  if (/not available on this weekday/i.test(r)) return 'is not available on this weekday.';
  if (/already booked this day/i.test(r)) return 'already has a lesson this day.';
  if (/course complete/i.test(r)) return 'has no lessons left in the course.';
  if (/RTO test/i.test(r)) return 'the last 5 lessons are kept for the 14 days before the RTO test.';
  return r + '.';
}
/** Step indicator: Choose day, Review, Booked. */
function Steps({ at }: { at: 1 | 2 | 3 }) {
  const items = ['Choose a day', 'Review the timetable', 'Booked'];
  return (
    <ol className="flex flex-wrap items-center gap-2 text-sm">
      {items.map((t, i) => {
        const n = i + 1; const done = n < at; const on = n === at;
        return (
          <li key={t} className="flex items-center gap-2">
            <span className={cx('grid h-7 w-7 place-items-center rounded-full text-xs font-bold transition', done ? 'bg-emerald-600 text-white' : on ? 'bg-brand-600 text-white' : 'bg-zinc-200 text-zinc-500')}>{done ? <CheckCircle2 size={15} /> : n}</span>
            <span className={cx('font-medium', on ? 'text-zinc-900' : 'text-zinc-500')}>{t}</span>
            {n < 3 && <span className="mx-1 h-px w-6 bg-zinc-300" />}
          </li>
        );
      })}
    </ol>
  );
}

export default function AutoSchedule() {
  const { user } = useAuth();
  const [tab, setTab] = useState<'day' | 'month'>('day');
  const [date, setDate] = useState(() => addDay(todayIST(), 1));
  const [detail, setDetail] = useState<any>(null);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState(''); const [result, setResult] = useState<any>(null);
  const [openWhy, setOpenWhy] = useState<number | null>(null);
  const due = useLoad<any>(() => api('/engine/priorities?due=1&limit=60&date=' + date), [date]);
  const all = useLoad<any>(() => api('/engine/priorities?limit=200&date=' + date), [date]);
  const skipped: any[] = (all.data?.learners ?? []).filter((l: any) => !l.due);
  const versions = useLoad<any[]>(() => api('/engine/versions?date=' + date), [date]);

  const loadVersion = async (id: number) => { try { setDetail(await api('/engine/versions/' + id)); setErr(''); } catch (e: any) { setErr(e.message); } };
  // when the day changes, show the latest draft or published timetable for it if one exists
  useEffect(() => { setDetail(null); setResult(null); setOpenWhy(null); setErr(''); }, [date]);
  useEffect(() => {
    if (detail) return;
    const list = versions.data ?? [];
    const v = list.find(x => x.status === 'draft') ?? list.find(x => x.status === 'published');
    if (v) loadVersion(v.id);
  }, [versions.data]);

  if (user && !['admin', 'staff'].includes(user.role)) return <Empty>The smart planner is for admin and staff only.</Empty>;

  const v = detail?.version; const isDraft = v?.status === 'draft'; const isBooked = v?.status === 'published';
  const lessons: any[] = (detail?.lessons ?? []).filter((l: any) => l.status !== 'rejected');
  const unserved: any[] = detail?.unserved ?? [];
  const step: 1 | 2 | 3 = !detail ? 1 : isBooked ? 3 : 2;
  const byInstructor = (() => { const m = new Map<string, any[]>(); for (const l of lessons) { const a = m.get(l.instructor_name) ?? []; a.push(l); m.set(l.instructor_name, a); } return [...m.entries()]; })();
  const needConsent = lessons.filter(l => l.consent_needed && !l.consent_confirmed && l.status !== 'booked').length;

  const build = async () => {
    setBusy('build'); setErr(''); setResult(null);
    try { const d = await api('/engine/generate', { method: 'POST', body: { date, mode: 'assisted' } }); setDetail(d); versions.reload(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  };
  const approve = async () => {
    if (!detail) return; setBusy('approve'); setErr('');
    try { const r = await api(`/engine/versions/${v.id}/approve`, { method: 'POST', body: {} }); setResult(r); await loadVersion(v.id); versions.reload(); }
    catch (e: any) { setErr(e.message); await loadVersion(v.id); } finally { setBusy(''); }
  };
  const discard = async () => {
    if (!detail || !confirm('Discard this draft? Nothing will be booked.')) return; setBusy('discard'); setErr('');
    try { await api(`/engine/versions/${v.id}/reject`, { method: 'POST', body: {} }); setDetail(null); versions.reload(); } catch (e: any) { setErr(e.message); } finally { setBusy(''); }
  };
  const patchLesson = async (l: any, body: any) => {
    setErr(''); try { await api(`/engine/versions/${v.id}/lessons/${l.id}`, { method: 'PATCH', body }); await loadVersion(v.id); } catch (e: any) { setErr(e.message); }
  };
  const again = () => { setDetail(null); setResult(null); setDate(addDay(date, 1)); };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-4">
        <div className="mr-auto">
          <h1 className="flex items-center gap-2 text-xl font-extrabold tracking-tight"><Sparkles size={20} className="text-brand-600" />Smart planner</h1>
          <p className="mt-1 text-sm text-zinc-500">Builds the lesson timetable for you. Review it, then book it in one click.</p>
        </div>
        <div className="inline-flex rounded-lg border border-zinc-200 bg-white p-1 text-sm font-semibold">
          {([['day', 'Plan a day', CalendarCheck], ['month', 'Plan a month', CalendarDays]] as const).map(([k, l, I]) => (
            <button key={k} onClick={() => setTab(k)} className={cx('flex items-center gap-1.5 rounded-md px-4 py-2 transition', tab === k ? 'bg-brand-600 text-white shadow' : 'text-zinc-600 hover:bg-zinc-100')}><I size={15} />{l}</button>
          ))}
        </div>
      </div>

      {tab === 'month' ? <MonthPlanner /> : (
        <>
          <Steps at={step} />
          <ErrorMsg>{err}</ErrorMsg>

          {/* STEP 1: choose a day */}
          {step === 1 && (
            <section className="page-in rounded-2xl border border-zinc-200 bg-white p-6 shadow-[var(--shadow-sm)]">
              <h2 className="text-lg font-bold">Which day do you want to plan?</h2>
              <div className="mt-4 flex flex-wrap items-end gap-3">
                <label className="text-sm font-medium">Date
                  <input type="date" value={date} min={todayIST()} onChange={e => e.target.value && setDate(e.target.value)} className="mt-1 block h-11 border border-zinc-300 px-3 text-sm" />
                </label>
                <div className="flex gap-2 pb-0.5">
                  <Btn variant="outline" onClick={() => setDate(addDay(todayIST(), 0))}>Today</Btn>
                  <Btn variant="outline" onClick={() => setDate(addDay(todayIST(), 1))}>Tomorrow</Btn>
                </div>
              </div>
              <div className="mt-1 text-sm text-zinc-500">{pretty(date)}</div>

              <div className="mt-6 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
                <div className="flex items-center gap-2 text-sm font-semibold"><Users size={16} className="text-zinc-500" />
                  {due.loading && !due.data ? 'Checking who needs a lesson...' : due.data && !due.data.open ? 'The school is closed on this day.' : `${due.data?.total ?? 0} learner${due.data?.total === 1 ? '' : 's'} need${due.data?.total === 1 ? 's' : ''} a lesson on this day`}</div>
                {(due.data?.learners ?? []).length > 0 && <div className="mt-3 flex flex-wrap gap-2">{due.data.learners.map((l: any) => <span key={l.learner_id} className="rounded-full border border-zinc-200 bg-white px-3 py-1 text-xs font-medium">{l.name} <span className="text-zinc-400">{l.course}</span></span>)}</div>}
                {due.data?.open && skipped.length > 0 && <div className="mt-4 border-t border-zinc-100 pt-3"><div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">Not planned on this day</div><ul className="space-y-1 text-sm text-zinc-600">{skipped.map((l: any) => <li key={l.learner_id}><b className="text-zinc-800">{l.name}</b>: {plainSkip(l.due_reason)}</li>)}</ul></div>}
              </div>

              <div className="mt-6"><Btn size="lg" onClick={build} disabled={busy === 'build' || !due.data?.open}>{busy === 'build' ? 'Building the timetable...' : 'Build timetable'}</Btn></div>
            </section>
          )}

          {/* STEP 2: review the draft */}
          {step === 2 && detail && (
            <section className="page-in space-y-4">
              <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-zinc-200 bg-white p-5 shadow-[var(--shadow-sm)]">
                <div className="mr-auto">
                  <div className="text-lg font-bold">{pretty(v.for_date)}</div>
                  <div className="text-sm text-zinc-500">{lessons.length} lesson{lessons.length === 1 ? '' : 's'} proposed{unserved.length > 0 ? `, ${unserved.length} learner${unserved.length === 1 ? '' : 's'} could not be fitted` : ''}. Nothing is booked until you approve.</div>
                </div>
                <Btn variant="outline" onClick={discard} disabled={!!busy}>Discard</Btn>
                <Btn variant="outline" onClick={build} disabled={!!busy}>{busy === 'build' ? 'Rebuilding...' : 'Rebuild'}</Btn>
                <Btn size="lg" onClick={approve} disabled={!!busy || lessons.length === 0}>{busy === 'approve' ? 'Booking...' : `Approve and book ${lessons.length}`}</Btn>
              </div>
              {needConsent > 0 && <div className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{needConsent} lesson{needConsent === 1 ? '' : 's'} below {needConsent === 1 ? 'is' : 'are'} not with the instructor type the learner prefers. Tick "Learner agreed" once they confirm, or {needConsent === 1 ? 'it' : 'they'} will be left out when you book.</div>}

              {lessons.length === 0 ? <Empty>No lessons could be proposed for this day. See the reasons below.</Empty> : byInstructor.map(([name, rows]) => (
                <div key={name} className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[var(--shadow-sm)]">
                  <div className="border-b border-zinc-100 bg-zinc-50 px-5 py-3 text-sm font-bold">{name} <span className="font-normal text-zinc-500">· {rows.length} lesson{rows.length === 1 ? '' : 's'}</span></div>
                  <ul className="divide-y divide-zinc-100">
                    {rows.map((l: any) => {
                      const askConsent = l.consent_needed && !l.consent_confirmed;
                      return (
                        <li key={l.id} className="px-5 py-3">
                          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                            <div className="w-28 text-sm font-bold tabular-nums">{l.start_hm} to {l.end_hm}</div>
                            <div className="min-w-[8rem] flex-1"><div className="font-semibold">{l.learner_name}</div><div className="text-xs text-zinc-500">{l.vehicle_label}</div></div>
                            {askConsent && <label className="flex items-center gap-2 text-xs font-medium text-amber-800"><input type="checkbox" checked={false} onChange={() => patchLesson(l, { consentConfirmed: true })} />Learner agreed</label>}
                            {l.consent_needed && l.consent_confirmed && <Badge t="green">Learner agreed</Badge>}
                            <button onClick={() => setOpenWhy(openWhy === l.id ? null : l.id)} className="flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline">Why this slot<ChevronDown size={13} className={cx('transition', openWhy === l.id && 'rotate-180')} /></button>
                            <button onClick={() => patchLesson(l, { status: 'rejected' })} aria-label={`Remove ${l.learner_name}'s lesson`} className="grid h-8 w-8 place-items-center rounded-lg text-zinc-400 transition hover:bg-red-50 hover:text-red-600"><X size={16} /></button>
                          </div>
                          {openWhy === l.id && <ul className="page-in mt-3 list-disc space-y-1 pl-6 text-sm text-zinc-600">{plainReasons(l).map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}

              {unserved.length > 0 && (
                <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[var(--shadow-sm)]">
                  <div className="border-b border-zinc-100 bg-zinc-50 px-5 py-3 text-sm font-bold">Could not be scheduled</div>
                  <ul className="divide-y divide-zinc-100">{unserved.map((u: any) => <li key={u.id} className="flex flex-wrap items-center gap-x-4 px-5 py-3 text-sm"><span className="font-semibold">{u.learner_name}</span><span className="text-zinc-600">{u.reason}</span></li>)}</ul>
                </div>
              )}
            </section>
          )}

          {/* STEP 3: booked */}
          {step === 3 && detail && (
            <section className="page-in space-y-4">
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-6">
                <div className="flex items-center gap-2 text-lg font-bold text-emerald-900"><CheckCircle2 size={22} />{pretty(v.for_date)} is booked</div>
                <p className="mt-1 text-sm text-emerald-900">{result ? `${result.booked.length} lesson${result.booked.length === 1 ? '' : 's'} booked and the learners have been notified.` : `${lessons.filter(l => l.status === 'booked').length} lessons are booked for this day.`}</p>
                {result && (result.skipped?.length ?? 0) > 0 && <p className="mt-2 text-sm text-amber-800">Left out because the learner has not agreed: {result.skipped.map((c: any) => c.learner).join(', ')}.</p>}
                {result && (result.conflicts?.length ?? 0) > 0 && <p className="mt-2 text-sm text-red-700">Could not book: {result.conflicts.map((c: any) => `${c.learner ?? 'a lesson'} (${c.reason ?? c.error ?? 'conflict'})`).join('; ')}.</p>}
                <div className="mt-4 flex flex-wrap gap-2"><Btn onClick={again}>Plan the next day</Btn><Link to="/app/schedule"><Btn variant="outline">View schedule</Btn></Link></div>
              </div>
              {byInstructor.map(([name, rows]) => (
                <div key={name} className="overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[var(--shadow-sm)]">
                  <div className="border-b border-zinc-100 bg-zinc-50 px-5 py-3 text-sm font-bold">{name}</div>
                  <ul className="divide-y divide-zinc-100">{rows.map((l: any) => <li key={l.id} className="flex flex-wrap items-center gap-x-5 gap-y-1 px-5 py-3 text-sm"><span className="w-28 font-bold tabular-nums">{l.start_hm} to {l.end_hm}</span><span className="flex-1 font-semibold">{l.learner_name}</span><span className="text-zinc-500">{l.vehicle_label}</span><Badge t={l.status === 'booked' ? 'blue' : 'gray'}>{l.status === 'booked' ? 'booked' : 'not booked'}</Badge></li>)}</ul>
                </div>
              ))}
            </section>
          )}
          {step === 1 && versions.loading && !versions.data && <Spinner />}
        </>
      )}
    </div>
  );
}
