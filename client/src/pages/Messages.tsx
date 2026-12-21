import { useEffect, useRef, useState } from 'react';
import { api, tIST, dIST } from '../api';
import { useAuth, useLive, useLoad } from '../auth';
import { Btn, Card, Empty, Spinner, cx } from '../ui';

/** One conversation between a learner and the school. Used by staff, the learner's instructor and the learner. */
export function ChatPanel({ learnerId, title, height = 'h-[60vh]' }: { learnerId: number; title?: string; height?: string }) {
  const { user } = useAuth();
  const [data, setData] = useState<any>(null); const [text, setText] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const load = () => api(`/chat/${learnerId}`).then(setData).catch((e: any) => setErr(e.message));
  useEffect(() => { setData(null); load(); }, [learnerId]);
  useLive(e => { if (e.type === 'chat' && e.data?.learnerId === learnerId) load(); });
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [data?.messages?.length]);
  const learnerSide = user?.role === 'learner' || user?.role === 'parent';
  const send = async () => {
    const body = text.trim(); if (!body || busy) return;
    setBusy(true); setErr('');
    try { await api(`/chat/${learnerId}`, { method: 'POST', body: { body } }); setText(''); await load(); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!data) return <Card title={title ?? 'Messages'}>{err ? <div className="text-sm text-red-600">{err}</div> : <Spinner />}</Card>;
  let lastDay = '';
  return <Card title={title ?? data.learner.name} className="flex min-h-0 flex-col">
    <div className={cx('overflow-y-auto border border-zinc-200 bg-zinc-50 p-3', height)}>
      {data.messages.length === 0 && <div className="py-10 text-center text-sm text-zinc-500">No messages yet. Say hello.</div>}
      <div className="space-y-2">{data.messages.map((m: any) => {
        const mine = learnerSide ? m.from_learner : !m.from_learner; const day = dIST(m.created_at); const head = day !== lastDay; lastDay = day;
        return <div key={m.id}>
          {head && <div className="my-2 text-center text-[10px] uppercase tracking-wide text-zinc-400">{day}</div>}
          <div className={cx('flex', mine ? 'justify-end' : 'justify-start')}>
            <div className={cx('max-w-[82%] whitespace-pre-wrap break-words border px-2.5 py-1.5 text-sm', mine ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-900')}>
              {!mine && <div className="mb-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-500">{m.sender_name}{m.sender_role !== 'learner' && m.sender_role !== 'parent' ? ` (${m.sender_role})` : ''}</div>}
              {m.body}
              <div className={cx('mt-0.5 text-right text-[10px]', mine ? 'text-white/60' : 'text-zinc-400')}>{tIST(m.created_at)}{mine && m.read_at ? ' · seen' : ''}</div>
            </div>
          </div>
        </div>;
      })}</div>
      <div ref={end} />
    </div>
    {err && <div className="mt-2 text-sm text-red-600">{err}</div>}
    <div className="mt-2 flex gap-2">
      <textarea value={text} onChange={e => setText(e.target.value)} rows={2} maxLength={2000} placeholder="Type a message" aria-label="Message"
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
        className="min-h-[44px] flex-1 resize-none border border-zinc-300 px-2 py-1.5 text-sm outline-none focus:border-zinc-900" />
      <Btn onClick={send} disabled={busy || !text.trim()}>Send</Btn>
    </div>
  </Card>;
}

/** Staff inbox: every learner on the left, the open conversation on the right. */
export default function Messages() {
  const [q, setQ] = useState(''); const [sel, setSel] = useState<number | null>(null);
  const { data, reload } = useLoad(() => api(`/chat/threads?q=${encodeURIComponent(q)}`), [q]);
  useLive(e => { if (e.type === 'chat') reload(); });
  useEffect(() => { if (sel != null) reload(); }, [sel]);
  return <div className="space-y-3">
    <div><h1 className="text-lg font-semibold">Messages</h1><p className="text-xs text-zinc-500">In-app conversations with learners. Learners see replies in their portal, instructors see messages from their own learners.</p></div>
    <div className="grid gap-3 md:grid-cols-[300px_1fr]">
      <Card title="Learners">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search name or phone" aria-label="Search learners" className="mb-2 h-9 w-full border border-zinc-300 px-2 text-sm outline-none focus:border-zinc-900" />
        {!data ? <Spinner /> : data.length === 0 ? <div className="text-sm text-zinc-500">No learners yet.</div> :
          <div className="max-h-[60vh] divide-y divide-zinc-100 overflow-y-auto">{data.map((t: any) =>
            <button key={t.learner_id} onClick={() => setSel(t.learner_id)} className={cx('block w-full px-2 py-2 text-left hover:bg-zinc-50', sel === t.learner_id && 'bg-zinc-100')}>
              <div className="flex items-center gap-2"><span className="truncate text-sm font-medium">{t.name}</span>{t.unread > 0 && <span className="ml-auto bg-zinc-900 px-1.5 text-[10px] text-white">{t.unread}</span>}</div>
              <div className="truncate text-xs text-zinc-500">{t.last_body ?? 'No messages yet'}</div>
            </button>)}</div>}
      </Card>
      {sel == null ? <Card><Empty>Pick a learner to open the conversation.</Empty></Card> : <ChatPanel key={sel} learnerId={sel} />}
    </div>
  </div>;
}
