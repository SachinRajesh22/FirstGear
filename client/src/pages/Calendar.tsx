import { useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import { Card, Btn, Badge, Table } from '../ui';

const pad = (n: number) => String(n).padStart(2, '0');
const key = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Learner calendar: pick up to 20 days in the next 12 months, then the time slots for each day. */
export function AvailabilityCalendar({ learnerId, kind = 'learner' }: { learnerId: number; kind?: 'learner' | 'instructor' }) {
  const isIns = kind === 'instructor'; const base = isIns ? `/instructors/${learnerId}/availability` : `/learners/${learnerId}/availability`;
  const [outside, setOutside] = useState<any[]>([]);
  const [info, setInfo] = useState<any>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [active, setActive] = useState<string | null>(null);
  const [cur, setCur] = useState<{ y: number; m: number } | null>(null);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [bulk, setBulk] = useState(false); const [bFrom, setBFrom] = useState(''); const [bTo, setBTo] = useState(''); const [bDow, setBDow] = useState<number[]>([]); const [bSlots, setBSlots] = useState<string[]>([]);

  useEffect(() => {
    api(base).then((r: any) => {
      setInfo(r); const p: Record<string, string[]> = {}; for (const d of r.days) p[d.day] = d.slots; setPicked(p);
      const t = new Date(r.today + 'T00:00:00'); setCur({ y: t.getFullYear(), m: t.getMonth() });
    }).catch((e: any) => setErr(e.message));
  }, [learnerId]);

  if (!info || !cur) return <Card title="My availability">{err ? <div className="text-sm text-red-600">{err}</div> : <div className="text-sm text-zinc-500">Loading</div>}</Card>;

  const count = Object.keys(picked).length;
  const first = new Date(cur.y, cur.m, 1); const lead = (first.getDay() + 6) % 7; const dim = new Date(cur.y, cur.m + 1, 0).getDate();
  const inRange = (k: string) => k >= info.today && k < info.to;
  const inShift = (s: string) => !info.shiftHours || (+s.slice(0, 2) >= info.shiftHours[0] && +s.slice(0, 2) < info.shiftHours[1]);
  const toggleDay = (k: string) => {
    setMsg(''); setErr('');
    setPicked(p => {
      const n = { ...p };
      if (n[k]) { delete n[k]; if (active === k) setActive(null); return n; }
      if (Object.keys(n).length >= info.max) { setErr(`You can pick at most ${info.max} days`); return p; }
      n[k] = info.grid.filter((s: string) => inShift(s)); setActive(k); return n;
    });
  };
  const applyAll = () => {
    setErr(''); setMsg('');
    if (!bFrom || !bTo || bTo < bFrom) { setErr('Choose a valid From and To date'); return; }
    if (!bSlots.length) { setErr('Choose at least one time'); return; }
    const n = { ...picked }; let added = 0; let skipped = 0;
    for (let d = new Date(bFrom + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= bTo; d.setUTCDate(d.getUTCDate() + 1)) {
      const k = d.toISOString().slice(0, 10); if (!inRange(k)) { skipped++; continue; }
      if (bDow.length && !bDow.includes((d.getUTCDay() + 6) % 7)) continue;
      if (!n[k] && Object.keys(n).length >= info.max) { skipped++; continue; }
      if (!n[k]) added++; n[k] = [...bSlots].sort();
    }
    setPicked(n); setMsg(`Applied to ${added} new day${added === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped: outside the allowed dates or over the ${info.max}-day limit)` : ''}. Press Save availability to keep it.`);
  };
  const toggleSlot = (k: string, s: string) => setPicked(p => {
    const cu = p[k] ?? []; const nx = cu.includes(s) ? cu.filter(x => x !== s) : [...cu, s].sort();
    return { ...p, [k]: nx };
  });
  const save = async () => {
    setBusy(true); setErr(''); setMsg('');
    try {
      const days = Object.entries(picked).sort().map(([day, slots]) => ({ day, slots }));
      if (days.some(d => !d.slots.length)) throw new Error('Pick at least one time slot for every selected day, or unselect the day');
      const r: any = await api(base, { method: 'PUT', body: { days } }); setOutside(r?.outside ?? []);
      setMsg(`Saved ${days.length} day${days.length === 1 ? '' : 's'}. ${isIns ? 'The Smart planner will give you lessons only on these days and hours.' : 'The school will plan your lessons only on these days and times.'} Saving does not change lessons that are already scheduled.`);
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const monthMin = cur.y * 12 + cur.m; const t0 = new Date(info.today + 'T00:00:00'); const lo = t0.getFullYear() * 12 + t0.getMonth();

  return <Card title="My availability">
    <p className="mb-3 text-xs text-zinc-500">{isIns ? 'Mark the days you are free to teach, then choose the hours for each day. The Smart planner only gives you lessons inside these hours, and only with learners who are also free then. Days you do not mark count as days off. Only hours inside your shift can be chosen. Saving does not move lessons that are already booked.' : <>Pick up to {info.max} days in the next 12 months when you can take lessons, then choose the times for each day. Each lesson is {info.slotMinutes} minutes. The school builds your lessons from your days and your instructor's free days together. You keep the same instructor for the whole course. Keep some days free in the 14 days before your RTO test, because five lessons are reserved there.</>}</p>
    <div className="mb-2 flex items-center justify-between">
      <Btn variant="outline" disabled={monthMin <= lo} onClick={() => setCur(c => c!.m === 0 ? { y: c!.y - 1, m: 11 } : { y: c!.y, m: c!.m - 1 })}>Prev</Btn>
      <div className="text-sm font-semibold">{MONTHS[cur.m]} {cur.y}</div>
      <Btn variant="outline" disabled={monthMin >= lo + 11} onClick={() => setCur(c => c!.m === 11 ? { y: c!.y + 1, m: 0 } : { y: c!.y, m: c!.m + 1 })}>Next</Btn>
    </div>
    <div className="grid grid-cols-7 gap-1 text-center text-[11px] text-zinc-500">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d}>{d}</div>)}</div>
    <div className="mt-1 grid grid-cols-7 gap-1">
      {Array.from({ length: lead }).map((_, i) => <div key={'b' + i} />)}
      {Array.from({ length: dim }).map((_, i) => {
        const k = key(cur.y, cur.m, i + 1); const on = !!picked[k]; const ok = inRange(k);
        return <button key={k} disabled={!ok} onClick={() => on && active !== k ? setActive(k) : toggleDay(k)} onDoubleClick={() => on && toggleDay(k)}
          className={`h-10 border text-sm ${!ok ? 'cursor-not-allowed border-zinc-100 text-zinc-300' : on ? (active === k ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-900 bg-zinc-200 text-zinc-900') : 'border-zinc-200 hover:bg-zinc-50'}`}>{i + 1}</button>;
      })}
    </div>
    <div className="mt-1 text-[11px] text-zinc-500">Tap a day to select it. Tap a selected day to edit its times. Double tap to remove it.</div>
    <div className="mt-3"><Btn variant="outline" onClick={() => setBulk(b => !b)}>{bulk ? 'Hide apply to all' : 'Apply to all'}</Btn></div>
    {bulk && <div className="mt-2 space-y-3 border border-zinc-200 p-3">
      <div className="text-xs text-zinc-500">Set the same times for every day in a date range. Existing choices on those days are replaced.</div>
      <div className="flex flex-wrap items-center gap-2 text-sm"><label>From <input type="date" min={info.today} max={info.to} value={bFrom} onChange={e => setBFrom(e.target.value)} className="border border-zinc-300 px-2 py-1" /></label><label>To <input type="date" min={bFrom || info.today} max={info.to} value={bTo} onChange={e => setBTo(e.target.value)} className="border border-zinc-300 px-2 py-1" /></label></div>
      <div><div className="mb-1 text-xs font-medium">Only these weekdays (leave empty for every day)</div><div className="flex flex-wrap gap-1">{['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((w, i) => <button key={w} onClick={() => setBDow(x => x.includes(i) ? x.filter(v => v !== i) : [...x, i])} className={`h-8 w-12 border text-xs ${bDow.includes(i) ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 hover:bg-zinc-50'}`}>{w}</button>)}</div></div>
      <div><div className="mb-1 flex items-center gap-2 text-xs font-medium">Times <button className="font-normal underline" onClick={() => setBSlots(info.grid.filter((s: string) => inShift(s)))}>All</button><button className="font-normal underline" onClick={() => setBSlots([])}>None</button></div><div className="grid grid-cols-3 gap-1 sm:grid-cols-5">{info.grid.map((s: string) => <button key={s} disabled={!inShift(s)} onClick={() => setBSlots(x => x.includes(s) ? x.filter(v => v !== s) : [...x, s])} className={`h-9 border text-xs ${bSlots.includes(s) ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 hover:bg-zinc-50'}`}>{s}</button>)}</div></div>
      <Btn onClick={applyAll}>Apply to selected dates</Btn>
    </div>}
    <div className="mt-3 flex items-center gap-2 text-sm"><Badge t={count >= info.max ? 'amber' : 'zinc'}>{count} of {info.max} days</Badge>{active && picked[active] && <Btn variant="outline" onClick={() => toggleDay(active)}>Remove {active}</Btn>}</div>
    {active && picked[active] && <div className="mt-3 border border-zinc-200 p-3">
      <div className="mb-2 text-sm font-medium">Times on {active}</div>
      <div className="grid grid-cols-3 gap-1 sm:grid-cols-5">{info.grid.map((s: string) => <button key={s} disabled={!inShift(s)} onClick={() => toggleSlot(active, s)} className={`h-9 border text-xs disabled:cursor-not-allowed disabled:opacity-30 ${picked[active].includes(s) ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 hover:bg-zinc-50'}`}>{s}</button>)}</div>
    </div>}
    {outside.length > 0 && <div className="mt-2 border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">{outside.length} lesson{outside.length === 1 ? ' is' : 's are'} already booked outside these hours ({outside.slice(0, 3).map((o: any) => `${o.learner} on ${new Date(o.when).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`).join(', ')}{outside.length > 3 ? '...' : ''}). They stay as they are. Tell the school office if you cannot take them.</div>}{err && <div className="mt-2 text-sm text-red-600">{err}</div>}{msg && <div className="mt-2 text-sm text-emerald-700">{msg}</div>}
    <div className="mt-3"><Btn onClick={save} disabled={busy}>{busy ? 'Saving' : 'Save availability'}</Btn></div>
  </Card>;
}

const addDays = (s: string, n: number) => { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** Staff: plan the next N days in one run and see who teaches how many lessons each day. */
export function MonthPlanner() {
  const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const [from, setFrom] = useState(addDays(today, 1)); const [days, setDays] = useState(30);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(''); const [res, setRes] = useState<any>(null);
  const [month, setMonth] = useState(from.slice(0, 7)); const [ov, setOv] = useState<any>(null);
  const load = (m: string) => api(`/schedule/month?month=${m}`).then(setOv).catch((e: any) => setErr(e.message));
  useEffect(() => { load(month); }, [month]);
  const agreeAndRun = async (ids: number[]) => { try { for (const id of ids) await api(`/learners/${id}/accepts-other-gender`, { method: 'PUT', body: { accepts: true } }); } catch (e: any) { setErr(e.message); return; } run(); };
  const run = async () => {
    setBusy(true); setErr('');
    try { const r = await api('/engine/plan-month', { method: 'POST', body: { from, days } }); setRes(r); await load(month); }
    catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const grid = useMemo(() => {
    if (!ov) return null; const n = new Date(+ov.from.slice(0, 4), +ov.from.slice(5, 7), 0).getDate();
    return Array.from({ length: n }, (_, i) => `${ov.month}-${pad(i + 1)}`);
  }, [ov]);
  const cnt = (day: string, id: number) => ov.lessons.find((l: any) => l.day === day && l.instructor_id === id)?.n ?? 0;
  const onLeave = (day: string, id: number) => ov.leave.some((l: any) => l.instructor_id === id && day >= l.f && day <= l.t);

  return <Card title="Plan a month">
    <p className="mb-3 text-xs text-zinc-500">Choose a start date and how many days to plan. The planner fills each day in turn, using the days learners marked on their calendars, instructor leave and car availability, and gives learners with an RTO test coming up their lessons first. Lessons are booked straight away and learners are notified.</p>
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs">From<input type="date" value={from} min={today} onChange={e => setFrom(e.target.value)} className="mt-1 block h-9 border border-zinc-300 px-2 text-sm" /></label>
      <label className="text-xs">Days<input type="number" min={1} max={31} value={days} onChange={e => setDays(Math.max(1, Math.min(31, +e.target.value || 1)))} className="mt-1 block h-9 w-20 border border-zinc-300 px-2 text-sm" /></label>
      <Btn onClick={() => { if (window.confirm(`Plan and book lessons for ${days} day${days === 1 ? '' : 's'} starting ${from}? Learners will be notified.`)) run(); }} disabled={busy}>{busy ? 'Planning, please wait...' : 'Plan and book'}</Btn>
    </div>
    {err && <div className="mt-2 text-sm text-red-600">{err}</div>}
    {res && <div className="mt-2 text-sm text-emerald-700">Booked {res.booked} lessons over {res.days} days from {res.from}.{res.perDay.some((d: any) => d.note) && ` ${res.perDay.filter((d: any) => d.note).length} day(s) had issues.`}</div>}
      {res?.notBooked?.length > 0 && <div className="mt-2 border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><div className="mb-1 font-medium">{res.notBooked.length} lesson{res.notBooked.length === 1 ? ' was' : 's were'} not booked</div>{(() => { const need = new Map<number, string>(); for (const n of res.notBooked) if (n.consent && n.learnerId) need.set(n.learnerId, n.learner); return need.size > 0 && <div className="mb-2 text-xs">{[...need.entries()].map(([id, name]) => <div key={id} className="mb-1 flex flex-wrap items-center gap-2"><span><b>{name}</b> asked for an instructor of the other gender. Lessons wait for their agreement.</span><Btn size="sm" variant="outline" disabled={busy} onClick={() => { if (window.confirm(`Has ${name} agreed to the instructor assigned to them? Their lessons will be booked.`)) agreeAndRun([id]); }}>{name} has agreed, plan again</Btn></div>)}</div>; })()}
      <ul className="max-h-48 space-y-0.5 overflow-auto text-xs">{res.notBooked.slice(0, 40).map((n: any, i: number) => <li key={i}><b>{n.learner}</b> on {n.date}: {n.reason}</li>)}</ul></div>}
    <div className="mt-4 flex items-center gap-2"><div className="text-sm font-medium">Lessons per instructor</div><input type="month" value={month} onChange={e => e.target.value && setMonth(e.target.value)} className="h-8 border border-zinc-300 px-2 text-sm" /></div>
    {ov && grid && (ov.instructors.length === 0 ? <div className="mt-2 text-sm text-zinc-500">No instructors yet.</div> :
      <div className="mt-2 overflow-x-auto"><table className="min-w-full border-collapse text-xs">
        <thead><tr><th className="sticky left-0 border border-zinc-200 bg-white px-2 py-1 text-left">Instructor</th>{grid.map(d => <th key={d} className="border border-zinc-200 px-1 py-1 font-normal">{+d.slice(8)}</th>)}</tr></thead>
        <tbody>{ov.instructors.map((i: any) => <tr key={i.id}><td className="sticky left-0 whitespace-nowrap border border-zinc-200 bg-white px-2 py-1 font-medium">{i.name}</td>
          {grid.map(d => { const n = cnt(d, i.id); const lv = onLeave(d, i.id); return <td key={d} title={lv ? 'On leave' : `${n} lessons`} className={`border border-zinc-200 px-1 py-1 text-center ${lv ? 'bg-zinc-200 text-zinc-500' : n ? 'bg-zinc-900 text-white' : ''}`}>{lv ? 'L' : n || ''}</td>; })}</tr>)}</tbody>
      </table></div>)}
  </Card>;
}
