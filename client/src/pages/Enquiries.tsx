import { useState } from 'react'; import { api, dIST, fmtINR } from '../api'; import { useLoad } from '../auth'; import { useToast } from '../toast'; import { fireConfetti } from '../fx'; import { Btn, Card, Badge, Input, Select, Modal, Table, ErrorMsg, Spinner, statusTone } from '../ui';
export default function Enquiries() {
  const [status, setStatus] = useState(''); const { data, reload } = useLoad(() => api('/leads' + (status ? '?status=' + status : '')), [status]); const [adding, setAdding] = useState(false); const [conv, setConv] = useState<any>(null);
  const toast = useToast(); const setS = async (id: number, s: string) => { try { await api('/leads/' + id, { method: 'PATCH', body: { status: s } }); toast.success(s === 'lost' ? 'Marked as lost' : 'Marked as ' + s.replace('_', ' ')); reload(); } catch (e: any) { toast.error(e.message); } };
  if (!data) return <Spinner />;
  const today = new Date().toISOString().slice(0, 10);
  return <div className="space-y-3"><div className="flex flex-wrap items-center gap-2"><h1 className="mr-auto text-xl font-extrabold tracking-tight">Enquiries</h1>
    <Select value={status} onChange={e => setStatus(e.target.value)}><option value="">All</option>{['new', 'contacted', 'trial_booked', 'converted', 'lost'].map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Select><Btn size="sm" onClick={() => setAdding(true)}>Log enquiry</Btn></div>
    <Card><Table head={['Name', 'Phone', 'Wants', 'Source', 'Status', 'Follow up', '']}>{data.map((l: any) => <tr key={l.id}><td className="font-medium">{l.name}</td><td>{l.phone}</td><td>{l.vehicle_interest}{l.has_learner_licence ? ' · has LL' : ''}</td><td>{l.source}</td><td><Badge t={statusTone(l.status)}>{l.status.replace('_', ' ')}</Badge></td>
      <td className={l.follow_up_on && l.follow_up_on.slice(0, 10) <= today && l.status !== 'converted' ? 'font-medium text-red-700' : ''}>{l.follow_up_on ? dIST(l.follow_up_on) : '-'}</td>
      <td className="whitespace-nowrap text-right">{l.status !== 'converted' && <><Btn size="sm" variant="outline" onClick={() => setS(l.id, 'contacted')}>Called</Btn> <Btn size="sm" variant="outline" onClick={() => setConv(l)}>Enrol</Btn> <Btn size="sm" variant="ghost" onClick={() => setS(l.id, 'lost')}>Lost</Btn></>}</td></tr>)}</Table></Card>
    {adding && <AddLead onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}{conv && <Enrol lead={conv} onClose={() => setConv(null)} onDone={() => { setConv(null); reload(); }} />}</div>;
}
function AddLead({ onClose, onDone }: any) {
  const [f, setF] = useState({ name: '', phone: '', source: 'call', vehicle_interest: 'car', notes: '' }); const [err, setErr] = useState('');
  return <Modal title="Log enquiry" onClose={onClose}><form className="space-y-3" onSubmit={async e => { e.preventDefault(); try { await api('/leads', { method: 'POST', body: f }); onDone(); } catch (x: any) { setErr(x.message); } }}><ErrorMsg>{err}</ErrorMsg>
    <Input label="Name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /><Input label="Phone" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} required inputMode="numeric" />
    <Select label="Source" value={f.source} onChange={e => setF({ ...f, source: e.target.value })}><option>call</option><option>walk-in</option><option>whatsapp</option></Select>
    <Select label="Wants" value={f.vehicle_interest} onChange={e => setF({ ...f, vehicle_interest: e.target.value })}><option value="car">Car</option><option value="scooter">Scooter</option></Select><Input label="Notes" value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /><Btn className="w-full">Save</Btn></form></Modal>;
}
/** Convert a lead: capture details once, sign on phone, pick course. No re-entry. */
function Enrol({ lead, onClose, onDone }: any) {
  const { data: courses } = useLoad(() => api('/courses')); const [course, setCourse] = useState(''); const [sig, setSig] = useState(''); const [pick, setPick] = useState(lead.pickup_address ?? ''); const [err, setErr] = useState(''); const [res, setRes] = useState<any>(null); const [pref, setPref] = useState('');
  const go = async () => { setErr(''); try {
    const learner = await api('/learners', { method: 'POST', body: { name: lead.name, phone: lead.phone, pickup_address: pick || undefined, has_learner_licence: !!lead.has_learner_licence, preferred_instructor_gender: pref || null } }).catch(async (e: any) => { if (/already exists/.test(e.message)) { const m = await api('/learners?search=' + lead.phone); return m[0]; } throw e; });
    await api(`/learners/${learner.id}/sign`, { method: 'POST', body: { signature: sig } });
    setRes(await api('/enrollments', { method: 'POST', body: { learner_id: learner.id, course_code: course, lead_id: lead.id } })); fireConfetti({ count: 180 }); } catch (e: any) { setErr(e.message); } };
  return <Modal title={`Enrol ${lead.name}`} onClose={res ? onDone : onClose}>{res ? <div className="space-y-3 text-sm"><div className="border border-emerald-200 bg-emerald-50 p-3">Enrolled. Invoice {res.invoice.number}: {fmtINR(res.invoice.grand_total)} (incl. GST, govt fees shown separately).</div><Btn onClick={onDone} className="w-full">Done</Btn></div>
    : <div className="space-y-3"><ErrorMsg>{err}</ErrorMsg><div className="text-sm text-zinc-600">Details from the enquiry are reused: {lead.phone}, wants {lead.vehicle_interest}.</div>
      <Input label="Home pick-up address" value={pick} onChange={e => setPick(e.target.value)} /><Select label="Instructor preference" value={pref} onChange={e => setPref(e.target.value)}><option value="">No preference</option><option value="F">Woman instructor</option></Select>
      <Select label="Course" value={course} onChange={e => setCourse(e.target.value)}><option value="">Select course...</option>{(courses ?? []).filter((c: any) => !lead.vehicle_interest || c.vehicle_type === lead.vehicle_interest).map((c: any) => <option key={c.code} value={c.code}>{c.name} {fmtINR(c.price)}</option>)}</Select>
      <Input label="Type full name to sign the enrollment form" value={sig} onChange={e => setSig(e.target.value)} placeholder={lead.name} /><Btn className="w-full" disabled={!course || sig.length < 2} onClick={go}>Sign and enrol</Btn></div>}</Modal>;
}

