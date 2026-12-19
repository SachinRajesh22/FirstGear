import { useEffect, useRef, useState } from 'react';
import { api, dIST, dtIST, tIST, ymd, addDays } from '../api';
import { useLoad, useLive } from '../auth';
import { Badge, Btn, Card, Empty, ErrorMsg, Input, Select, Spinner, Stat, Table, cx } from '../ui';

/** WhatsApp availability confirmation + automatic vacant-slot recovery + waitlist. WhatsApp is simulated: the right-hand phone is the student. */
type Tab = 'chats' | 'slots' | 'waitlist' | 'stats';
const reqTone: Record<string, any> = { pending: 'amber', alternative: 'blue', booked: 'green', accepted: 'green', declined: 'gray', expired: 'red', failed: 'red', cancelled: 'gray' };
const offerTone: Record<string, any> = { held: 'amber', accepted: 'green', declined: 'gray', expired: 'red', filled: 'red', open: 'blue' };
const slotTone: Record<string, any> = { open: 'blue', offered: 'amber', filled: 'green', expired: 'red', closed: 'gray' };

function Countdown({ to }: { to: string }) {
  const [, force] = useState(0);
  useEffect(() => { const t = setInterval(() => force(n => n + 1), 1000); return () => clearInterval(t); }, []);
  const s = Math.floor((new Date(to).getTime() - Date.now()) / 1000);
  if (s <= 0) return <span className="font-medium text-red-700">expiring...</span>;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return <span className="tabular-nums font-medium text-amber-700">{h ? `${h}h ` : ''}{String(m).padStart(2, '0')}m {String(x).padStart(2, '0')}s left</span>;
}

function Ticks({ m }: { m: any }) {
  if (m.direction === 'in') return null;
  if (m.status === 'skipped') return <span className="text-amber-700" title={m.error}>not sent</span>;
  if (m.status === 'failed') return <span className="text-red-700" title={m.error}>failed</span>;
  if (m.status === 'queued') return <span className="text-zinc-400">...</span>;
  const two = m.status === 'delivered' || m.status === 'read';
  return <span className={m.status === 'read' ? 'text-sky-500' : 'text-zinc-400'} title={m.status}>{two ? '\u2713\u2713' : '\u2713'}</span>;
}

function Bubble({ m, mine }: { m: any; mine: boolean }) {
  const skipped = m.status === 'skipped';
  return <div className={cx('flex', mine ? 'justify-end' : 'justify-start')}>
    <div className={cx('max-w-[82%] whitespace-pre-wrap border px-2.5 py-1.5 text-sm', skipped ? 'border-dashed border-amber-300 bg-amber-50 text-amber-900' : mine ? 'border-emerald-200 bg-emerald-100 text-zinc-900' : 'border-zinc-200 bg-white text-zinc-900')}>
      {m.template && m.direction === 'out' && <div className="mb-0.5 text-[10px] uppercase tracking-wide text-zinc-500">{m.template.replace(/_/g, ' ')}</div>}
      {m.body}
      <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[10px] text-zinc-500">{tIST(m.created_at)} <Ticks m={m} /></div>
    </div></div>;
}

function Thread({ messages, mineDir }: { messages: any[]; mineDir: 'in' | 'out' }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages.length]);
  let day = '';
  return <div className="space-y-1.5">{messages.map(m => {
    const d = dIST(m.created_at), head = d !== day ? (day = d) : null;
    return <div key={m.id}>{head && <div className="my-2 text-center text-[10px] uppercase tracking-wide text-zinc-400">{head}</div>}<Bubble m={m} mine={m.direction === mineDir} /></div>;
  })}<div ref={end} /></div>;
}

export default function Whatsapp() {
  const [tab, setTab] = useState<Tab | null>(null);
  const [tick, setTick] = useState(0);
  const [sel, setSel] = useState<number | null>(null);
  const [search, setSearch] = useState('');
  useLive(e => { if (e.type === 'comms' || e.type === 'lesson' || e.type === 'notification') setTick(t => t + 1); });
  useEffect(() => { const t = setInterval(() => setTick(n => n + 1), 15000); return () => clearInterval(t); }, []);

  const inbox = useLoad<any[]>(() => api('/comms/inbox' + (search ? '?q=' + encodeURIComponent(search) : '')), [tick, search]);
  const sel0 = sel ?? inbox.data?.[0]?.learner_id ?? null;
  const open = (id: number) => { setSel(id); setTab(null); };
  const bump = () => setTick(t => t + 1);

  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-3">
      <h1 className="mr-auto text-lg font-semibold">Messages</h1>
      <span className="text-xs text-zinc-500">Test mode: no WhatsApp provider connected, messages are simulated</span>
      <div className="flex border border-zinc-300">{([['slots', 'Vacant slots'], ['waitlist', 'Waitlist'], ['stats', 'Stats']] as [Tab, string][]).map(([k, l]) =>
        <button key={k} onClick={() => setTab(tab === k ? null : k)} className={cx('px-3 py-1.5 text-sm font-medium', tab === k ? 'bg-zinc-900 text-white' : 'bg-white hover:bg-zinc-100')}>{l}</button>)}</div>
    </div>
    {tab && <div className="border border-zinc-200 bg-white p-3">
      <div className="mb-2 flex items-center"><span className="text-xs text-zinc-500">{tab === 'slots' ? 'Cancelled lessons are offered to waiting learners automatically' : tab === 'waitlist' ? 'Learners who want an earlier slot' : 'Message activity'}</span><button className="ml-auto text-xs text-zinc-500 hover:underline" onClick={() => setTab(null)}>Close</button></div>
      {tab === 'slots' && <Slots tick={tick} bump={bump} open={open} />}
      {tab === 'waitlist' && <Waitlist tick={tick} bump={bump} open={open} />}
      {tab === 'stats' && <Stats tick={tick} />}
    </div>}
    <Chats inbox={inbox} sel={sel0} setSel={setSel} search={search} setSearch={setSearch} tick={tick} bump={bump} />
  </div>;
}

// ---------------------------------------------------------------- conversations
const QUICK = ['Please keep your learner licence handy.', 'Your instructor will arrive 5 minutes early.', 'Please share a landmark near your pickup.', 'Reminder: please reply YES or NO to the lesson request.'];

function Chats({ inbox, sel, setSel, search, setSearch, tick, bump }: any) {
  const th = useLoad<any>(() => (sel ? api('/comms/thread/' + sel) : Promise.resolve(null)), [sel, tick]);
  const [text, setText] = useState(''); const [err, setErr] = useState(''); const [propose, setPropose] = useState(false); const [asStudent, setAsStudent] = useState(false);
  const send = async () => { if (!text.trim() || !sel) return; setErr(''); try { if (asStudent) await api('/comms/simulate-reply', { method: 'POST', body: { learner_id: sel, text } }); else await api('/comms/send', { method: 'POST', body: { learner_id: sel, text } }); setText(''); bump(); th.reload(); } catch (e: any) { setErr(e.message); } };
  const d = th.data;
  return <div className="grid h-[calc(100vh-170px)] min-h-[520px] gap-3 md:grid-cols-[250px_minmax(0,1fr)]">
    <Card className="flex min-h-0 flex-col" title="Conversations">
      <div className="-mx-3 -mt-3 flex min-h-0 flex-1 flex-col">
        <div className="border-b border-zinc-200 p-2"><Input placeholder="Search learner or phone" value={search} onChange={e => setSearch(e.target.value)} /></div>
        <ul className="min-h-0 flex-1 divide-y divide-zinc-100 overflow-auto">
          {!inbox.data && <Spinner />}
          {(inbox.data ?? []).map((c: any) => <li key={c.learner_id}>
            <button onClick={() => setSel(c.learner_id)} className={cx('w-full px-3 py-2 text-left hover:bg-zinc-50', sel === c.learner_id && 'bg-emerald-50')}>
              <div className="flex items-center gap-1.5"><span className="truncate text-sm font-medium">{c.name}</span>
                {!c.whatsapp_consent && <Badge t="amber">no consent</Badge>}<span className="ml-auto shrink-0 text-[10px] text-zinc-500">{c.last_at ? tIST(c.last_at) : ''}</span></div>
              <div className="mt-0.5 flex items-center gap-1.5"><span className="truncate text-xs text-zinc-500">{c.last_direction === 'out' ? 'You: ' : ''}{c.last_body ?? 'No messages yet'}</span>
                <span className="ml-auto flex shrink-0 gap-1">{c.unread > 0 && <span className="bg-emerald-600 px-1.5 text-[10px] font-semibold text-white">{c.unread}</span>}
                  {(c.pending_requests > 0 || c.open_offers > 0) && <Badge t="amber">{c.open_offers > 0 ? 'offer' : 'pending'}</Badge>}</span></div>
            </button></li>)}
          {inbox.data?.length === 0 && <li className="p-3 text-sm text-zinc-500">No conversations.</li>}
        </ul></div>
    </Card>
    <Card className="flex min-h-0 flex-col" title={d ? <span>{d.learner.name} <span className="font-normal normal-case text-zinc-400">{d.learner.phone}</span> {!d.learner.whatsapp_consent && <Badge t="amber">no WhatsApp consent: messages are skipped</Badge>}</span> : 'Thread'}
      action={d && <Btn size="sm" variant={propose ? 'solid' : 'outline'} onClick={() => setPropose(p => !p)}>Propose lesson</Btn>}>
      {!sel ? <Empty>Select a conversation</Empty> : !d ? <Spinner /> : <div className="-m-3 flex min-h-0 flex-1 flex-col">
        {propose && <Propose learner={d.learner} done={() => { setPropose(false); bump(); }} />}
        <div className="min-h-0 flex-1 overflow-auto bg-zinc-50 p-3">{d.messages.length ? <Thread messages={d.messages} mineDir="out" /> : <Empty>No messages yet. Propose a lesson to start.</Empty>}</div>
        {d.requests.some((r: any) => ['pending', 'alternative'].includes(r.status)) && <div className="space-y-1 border-t border-zinc-200 px-3 py-2">
          {d.requests.filter((r: any) => ['pending', 'alternative'].includes(r.status)).map((r: any) => <div key={r.id} className="flex items-center gap-2 text-xs">
            <Badge t={reqTone[r.status]}>{r.status}</Badge><span>{dIST(r.start_ts)} {tIST(r.start_ts)}-{tIST(r.end_ts)} with {r.instructor_name}</span><span className="text-zinc-500">reply by <Countdown to={r.deadline} /></span>
            <button className="ml-auto text-red-700 hover:underline" onClick={async () => { await api(`/comms/requests/${r.id}/cancel`, { method: 'POST' }); bump(); }}>withdraw</button></div>)}</div>}
        <div className="border-t border-zinc-200 p-2">
          <div className="mb-1.5 flex flex-wrap items-center gap-1">
            <div className="mr-1 flex border border-zinc-300 text-[11px]">{[[false, 'Send as school'], [true, 'Reply as learner (test)']].map(([v, l]: any) => <button key={l} onClick={() => setAsStudent(v)} className={cx('px-2 py-0.5', asStudent === v ? 'bg-emerald-700 text-white' : 'bg-white text-zinc-600 hover:bg-zinc-100')}>{l}</button>)}</div>
            {(asStudent ? ['YES', 'no', 'can I come at 5pm?', 'tomorrow'] : QUICK.slice(0, 2)).map(q => <button key={q} onClick={() => asStudent ? setText(q) : setText(q)} className="border border-zinc-200 bg-white px-1.5 py-0.5 text-[11px] text-zinc-600 hover:bg-zinc-100">{q.length > 34 ? q.slice(0, 34) + '...' : q}</button>)}</div>
          <div className="flex gap-2"><input value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()} placeholder={asStudent ? 'Type as the student (e.g. YES)' : 'Type a message'} className="w-full border border-zinc-300 px-2.5 py-1.5 text-sm" /><Btn onClick={send} disabled={!text.trim()}>Send</Btn></div>
          <ErrorMsg>{err}</ErrorMsg></div>
      </div>}
    </Card>
  </div>;
}

function Propose({ learner, done }: { learner: any; done: () => void }) {
  const [date, setDate] = useState(addDays(ymd(), 1)); const [pick, setPick] = useState<any>(null); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const slots = useLoad<any[]>(() => api(`/comms/suggest-slots?learner_id=${learner.id}&date=${date}`), [learner.id, date]);
  const go = async () => {
    setBusy(true); setErr('');
    try { await api('/comms/requests', { method: 'POST', body: { learner_id: learner.id, start: pick.start, instructor_id: pick.instructor.id, vehicle_id: pick.vehicle.id } }); done(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  return <div className="space-y-2 border-b border-zinc-200 bg-white p-3">
    <div className="flex items-end gap-2"><div className="w-44"><Input label="Lesson date" type="date" min={ymd()} value={date} onChange={e => { setDate(e.target.value); setPick(null); }} /></div>
      <div className="pb-1.5 text-xs text-zinc-500">Free instructor + car combinations. Sending asks {learner.name.split(' ')[0]}; nothing is booked until they reply YES and the slot re-validates.</div></div>
    {slots.err ? <ErrorMsg>{slots.err}</ErrorMsg> : !slots.data ? <Spinner /> : !slots.data.length ? <div className="text-sm text-zinc-500">No free slots that day.</div> :
      <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">{slots.data.map(s => <button key={s.start} onClick={() => setPick(s)} className={cx('border px-2 py-1 text-xs', pick?.start === s.start ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-zinc-300 hover:bg-zinc-100')}>{tIST(s.start)} <span className="opacity-70">{s.instructor.name.split(' ')[0]}</span></button>)}</div>}
    <ErrorMsg>{err}</ErrorMsg>
    <div className="flex justify-end gap-2"><Btn variant="outline" size="sm" onClick={done}>Close</Btn><Btn size="sm" disabled={!pick || busy} onClick={go}>Send availability request</Btn></div>
  </div>;
}

// ---------------------------------------------------------------- the student's phone
function Phone({ learnerId, tick, bump }: { learnerId: number | null; tick: number; bump: () => void }) {
  const th = useLoad<any>(() => (learnerId ? api(`/comms/thread/${learnerId}?as=phone`) : Promise.resolve(null)), [learnerId, tick]);
  const [text, setText] = useState(''); const [last, setLast] = useState<any>(null); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const say = async (t: string) => {
    if (!t.trim() || !learnerId) return; setBusy(true); setErr('');
    try { const r = await api('/comms/simulate-reply', { method: 'POST', body: { learner_id: learnerId, text: t } }); setLast(r.parsed); setText(''); th.reload(); bump(); } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const d = th.data;
  return <div className="mx-auto w-full max-w-[320px] self-start border-2 border-zinc-800 bg-white lg:sticky lg:top-3">
    <div className="flex items-center gap-2 bg-emerald-700 px-3 py-2 text-white"><div className="flex h-7 w-7 items-center justify-center bg-emerald-900 text-xs font-semibold">{d ? d.learner.name[0] : '?'}</div>
      <div className="min-w-0"><div className="truncate text-sm font-medium">FirstGear Driving School</div><div className="truncate text-[11px] opacity-80">{d ? `Student phone: ${d.learner.name}` : 'Student phone simulator'}</div></div></div>
    <div className="h-[380px] overflow-auto bg-zinc-100 p-2">
      {!learnerId ? <div className="p-4 text-center text-xs text-zinc-500">Pick a conversation to act as that student.</div> : !d ? <Spinner /> : d.messages.length ? <Thread messages={d.messages} mineDir="in" /> : <div className="p-4 text-center text-xs text-zinc-500">Nothing received yet.</div>}
    </div>
    {last && <div className="border-t border-zinc-200 bg-zinc-50 px-2 py-1 text-[11px] text-zinc-600">Understood as <b>{last.intent}</b>{last.time ? ` at ${last.time}` : ''}{last.date ? ` on ${last.date}` : ''}{last.choice ? ` (option ${last.choice})` : ''}</div>}
    <div className="flex flex-wrap gap-1 border-t border-zinc-200 p-2">{['YES', 'no', 'haan', 'nahi', 'can I come at 5pm?', 'tomorrow', '1'].map(q => <button key={q} disabled={!learnerId || busy} onClick={() => say(q)} className="border border-zinc-300 bg-white px-1.5 py-0.5 text-[11px] hover:bg-emerald-50 disabled:opacity-40">{q}</button>)}</div>
    <div className="flex gap-1 border-t border-zinc-200 p-2"><input disabled={!learnerId} value={text} onChange={e => setText(e.target.value)} onKeyDown={e => e.key === 'Enter' && say(text)} placeholder="Reply as the student" className="w-full border border-zinc-300 px-2 py-1.5 text-sm" />
      <Btn size="sm" disabled={!learnerId || busy || !text.trim()} onClick={() => say(text)} className="!border-emerald-700 !bg-emerald-700 hover:!bg-emerald-600">Send</Btn></div>
    {err && <div className="px-2 pb-2"><ErrorMsg>{err}</ErrorMsg></div>}
  </div>;
}

// ---------------------------------------------------------------- vacant slots
function Slots({ tick, bump, open }: { tick: number; bump: () => void; open: (id: number) => void }) {
  const { data, err, reload } = useLoad<any[]>(() => api('/comms/vacant-slots'), [tick]);
  const [busy, setBusy] = useState(''); const [msg, setMsg] = useState('');
  const act = async (key: string, fn: () => Promise<any>) => { setBusy(key); setMsg(''); try { const r = await fn(); setMsg(r?.offered === false && r.reason ? r.reason : ''); bump(); reload(); } catch (e: any) { setMsg(e.message); } finally { setBusy(''); } };
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!data) return <Spinner />;
  const active = data.filter(s => ['open', 'offered'].includes(s.status)), done = data.filter(s => !['open', 'offered'].includes(s.status));
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2"><div className="mr-auto text-sm text-zinc-600">Cancelled lessons free an instructor and car. Offers go to one learner at a time; on decline or expiry the next best candidate is asked.</div>
      <Btn variant="outline" size="sm" disabled={!!busy} onClick={() => act('jobs', () => api('/comms/jobs/run', { method: 'POST' }))}>Run reminders and expiry now</Btn>
      <Btn size="sm" disabled={!!busy} onClick={() => act('recover', () => api('/comms/recover', { method: 'POST', body: {} }))}>Detect cancellations</Btn></div>
    {msg && <div className="border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{msg}</div>}
    {!active.length && <Empty>No open vacant slots. Cancel a future lesson on the Schedule page, then press Detect cancellations.</Empty>}
    {active.map(s => <SlotCard key={s.id} s={s} busy={busy} act={act} open={open} />)}
    {done.length > 0 && <Card title="Recent outcomes"><Table head={['Slot', 'Instructor / car', 'Status', 'Offers', 'Result']}>{done.map(s => <tr key={s.id}>
      <td>{dIST(s.start_ts)} {tIST(s.start_ts)}</td><td>{s.instructor_name} / {s.vehicle_label}</td><td><Badge t={slotTone[s.status]}>{s.status}</Badge></td><td>{s.offers.length}</td>
      <td className="text-xs text-zinc-600">{s.status === 'filled' ? `Recovered by ${s.offers.find((o: any) => o.status === 'accepted')?.learner_name ?? 'a learner'}` : 'Not recovered'}</td></tr>)}</Table></Card>}
  </div>;
}

function SlotCard({ s, busy, act, open }: any) {
  return <Card title={<span>Slot {dIST(s.start_ts)}, {tIST(s.start_ts)} to {tIST(s.end_ts)}</span>} action={<div className="flex items-center gap-2"><Badge t={slotTone[s.status]}>{s.status}</Badge>
    <Btn size="sm" disabled={!!busy} onClick={() => act('next' + s.id, () => api(`/comms/vacant-slots/${s.id}/offer-next`, { method: 'POST' }))}>{s.current_offer ? 'Skip and offer next' : 'Offer next'}</Btn></div>}>
    <div className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-zinc-600">
      <span>{s.instructor_name}</span><span>{s.vehicle_label}</span><span>Free window {tIST(s.window_start)} to {tIST(s.window_end)}</span><span><b className="text-zinc-900">{s.usable_minutes} min</b> usable (lesson needs {s.lesson_minutes})</span>
      <span>{s.source === 'cancellation' ? `Freed by ${s.source_learner_name ?? 'a learner'} (${s.source_status})` : s.source.replace(/_/g, ' ')}</span></div>
    <ol className="space-y-0">
      {s.offers.map((o: any) => <li key={o.id} className="flex gap-3 border-l-2 border-zinc-200 pb-3 pl-3">
        <div className={cx('-ml-[19px] mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center text-[10px] font-bold text-white', o.status === 'accepted' ? 'bg-emerald-600' : o.status === 'held' ? 'bg-amber-500' : 'bg-zinc-400')}>{o.sequence}</div>
        <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><button className="text-sm font-medium hover:underline" onClick={() => open(o.offered_to)}>{o.learner_name}</button><Badge t={offerTone[o.status]}>{o.status === 'held' ? 'offer out' : o.status}</Badge>
          <span className="text-xs text-zinc-500">offered {tIST(o.sent_at)} for {tIST(o.start_ts)}-{tIST(o.end_ts)}</span>{o.status === 'held' && <Countdown to={o.expires_at} />}
          {o.response_text && <span className="text-xs text-zinc-500">replied "{o.response_text}"</span>}</div>
          <div className="mt-1 flex flex-wrap gap-1">{(o.reasons ?? []).map((r: string) => <span key={r} className="border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] text-zinc-600">{r}</span>)}<span className="px-1 text-[10px] text-zinc-400">score {Number(o.score).toFixed(2)}</span></div></div></li>)}
    </ol>
    {s.candidates?.length > 0 && <div><div className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">Next in line</div>
      <Table head={['#', 'Learner', 'Start', 'Score', 'Why']}>{s.candidates.map((c: any, i: number) => <tr key={c.learner_id}><td>{i + 1}</td>
        <td><button className="font-medium hover:underline" onClick={() => open(c.learner_id)}>{c.name}</button> {c.wants && <Badge t="green">waitlist</Badge>}</td><td className="tabular-nums">{tIST(c.start)}</td><td className="tabular-nums">{c.score.toFixed(2)}</td>
        <td className="text-xs text-zinc-600">{c.reasons.slice(0, 4).join(' \u00b7 ')}</td></tr>)}</Table></div>}
    {s.status !== 'filled' && s.candidates && !s.candidates.length && <div className="text-sm text-zinc-500">No eligible candidates at the moment.</div>}
    {s.excluded?.length > 0 && <details className="mt-2 text-xs text-zinc-500"><summary className="cursor-pointer">Skipped learners ({s.excluded.length})</summary><ul className="mt-1 grid gap-x-4 sm:grid-cols-2">{s.excluded.map((e: any) => <li key={e.learner_id}>{e.name}: {e.reason}</li>)}</ul></details>}
  </Card>;
}

// ---------------------------------------------------------------- waitlist
function Waitlist({ tick, bump, open }: { tick: number; bump: () => void; open: (id: number) => void }) {
  const { data, err } = useLoad<any[]>(() => api('/comms/waitlist'), [tick]);
  const [q, setQ] = useState(''); const learners = useLoad<any[]>(() => (q.length >= 2 ? api('/learners?search=' + encodeURIComponent(q)) : Promise.resolve([])), [q]);
  const [lid, setLid] = useState(''); const [wants, setWants] = useState('additional'); const [from, setFrom] = useState(''); const [to, setTo] = useState(''); const [note, setNote] = useState(''); const [e2, setE2] = useState('');
  const add = async () => { setE2(''); try { await api('/comms/waitlist', { method: 'POST', body: { learner_id: +lid, wants, earliest_on: from || null, latest_on: to || null, note: note || null } }); setLid(''); setQ(''); setNote(''); bump(); } catch (e: any) { setE2(e.message); } };
  return <div className="space-y-3">
    <Card title="Add to waitlist">
      <div className="grid items-end gap-2 md:grid-cols-6">
        <div className="md:col-span-2"><Input label="Find learner" placeholder="Name or phone" value={q} onChange={e => { setQ(e.target.value); setLid(''); }} /></div>
        <Select label="Learner" value={lid} onChange={e => setLid(e.target.value)}><option value="">{(learners.data ?? []).length ? 'Choose...' : 'Type to search'}</option>{(learners.data ?? []).map((l: any) => <option key={l.id} value={l.id}>{l.name}</option>)}</Select>
        <Select label="Wants" value={wants} onChange={e => setWants(e.target.value)}><option value="additional">Additional lesson</option><option value="earlier">Earlier lesson</option></Select>
        <Input label="From" type="date" value={from} onChange={e => setFrom(e.target.value)} /><Input label="Until" type="date" value={to} onChange={e => setTo(e.target.value)} />
        <div className="md:col-span-4"><Input label="Note" value={note} onChange={e => setNote(e.target.value)} /></div><div className="md:col-span-2"><Btn disabled={!lid} onClick={add}>Add to waitlist</Btn></div>
      </div><ErrorMsg>{e2}</ErrorMsg></Card>
    <Card title="Waitlisted learners (ranked higher when a slot opens)">
      {err ? <ErrorMsg>{err}</ErrorMsg> : !data ? <Spinner /> : !data.length ? <Empty>Nobody on the waitlist.</Empty> :
        <Table head={['Learner', 'Wants', 'Window', 'Waiting since', 'Offers', 'Note', '']}>{data.map(w => <tr key={w.id}>
          <td><button className="font-medium hover:underline" onClick={() => open(w.learner_id)}>{w.learner_name}</button> {!w.whatsapp_consent && <Badge t="amber">no consent</Badge>}</td>
          <td><Badge t={w.wants === 'earlier' ? 'blue' : 'green'}>{w.wants}</Badge></td><td className="text-xs">{w.earliest_on || w.latest_on ? `${w.earliest_on ?? 'any'} to ${w.latest_on ?? 'any'}` : 'Any date'}</td>
          <td className="text-xs">{dtIST(w.created_at)}</td><td>{w.offers_received}</td><td className="text-xs text-zinc-600">{w.note}</td>
          <td><button className="text-xs text-red-700 hover:underline" onClick={async () => { await api('/comms/waitlist/' + w.id, { method: 'DELETE' }); bump(); }}>remove</button></td></tr>)}</Table>}
    </Card></div>;
}

// ---------------------------------------------------------------- stats
function Stats({ tick }: { tick: number }) {
  const { data: s, err } = useLoad<any>(() => api('/comms/stats'), [tick]);
  const reqs = useLoad<any[]>(() => api('/comms/requests'), [tick]);
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!s) return <Spinner />;
  return <div className="space-y-3">
    <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
      <Stat label="Offers sent" value={s.offers.sent} sub={`${s.offers.accepted} accepted, ${s.offers.declined} declined, ${s.offers.expired} expired`} />
      <Stat label="Recovery rate" value={`${Math.round(s.recovery_rate * 100)}%`} sub={`${s.slots.recovered} of ${s.slots.recovered + s.slots.lost} closed slots refilled`} />
      <Stat label="Avg response" value={`${s.avg_response_minutes} min`} sub="time to reply to a request or offer" />
      <Stat label="Revenue recovered" value={'\u20B9' + Math.round(s.revenue_recovered).toLocaleString('en-IN')} sub={`${s.slots.recovered_minutes} usable minutes saved`} />
      <Stat label="Slots detected" value={s.slots.detected} sub={`${s.slots.active} open now`} />
      <Stat label="Requests" value={s.requests.total} sub={`${s.requests.booked} booked, ${s.requests.pending} pending, ${s.requests.declined} declined`} />
      <Stat label="Request to booking" value={`${Math.round(s.request_conversion * 100)}%`} sub="YES that passed validation" />
      <Stat label="Messages" value={s.messages.sent + s.messages.received} sub={`${s.messages.sent} out, ${s.messages.received} in, ${s.messages.skipped} skipped (no consent)`} />
    </div>
    <Card title="Availability requests">
      {!reqs.data ? <Spinner /> : !reqs.data.length ? <Empty>No requests yet.</Empty> : <Table head={['Learner', 'Proposed lesson', 'Instructor / car', 'Status', 'Last reply', 'Deadline']}>{reqs.data.slice(0, 25).map(r => <tr key={r.id}>
        <td className="font-medium">{r.learner_name}</td><td>{dIST(r.start_ts)} {tIST(r.start_ts)}-{tIST(r.end_ts)}</td><td>{r.instructor_name} / {r.vehicle_label}</td>
        <td><Badge t={reqTone[r.status]}>{r.status}</Badge>{r.note && <div className="text-[10px] text-zinc-500">{r.note}</div>}</td><td className="text-xs">{r.last_intent ?? '-'}</td>
        <td className="text-xs">{r.status === 'pending' || r.status === 'alternative' ? <Countdown to={r.deadline} /> : dtIST(r.deadline)}</td></tr>)}</Table>}
    </Card>
    <div className="text-xs text-zinc-500">Provider: {s.provider}. Reminders, expiry and slot recovery run automatically every minute.</div>
  </div>;
}
