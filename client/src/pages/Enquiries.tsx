import { useState } from 'react'; import { api, dIST, fmtINR } from '../api'; import { useLoad } from '../auth'; import { useToast } from '../toast'; import { fireConfetti } from '../fx'; import { Btn, Card, Badge, Input, Select, Modal, Table, ErrorMsg, Spinner, statusTone } from '../ui';
export default function Enquiries() {
  const [status, setStatus] = useState(''); const { data, reload } = useLoad(() => api('/leads' + (status ? '?status=' + status : '')), [status]); const [conv, setConv] = useState<any>(null);
  const toast = useToast(); const setS = async (id: number, s: string) => { try { await api('/leads/' + id, { method: 'PATCH', body: { status: s } }); toast.success(s === 'lost' ? 'Marked as lost' : 'Marked as ' + s.replace('_', ' ')); reload(); } catch (e: any) { toast.error(e.message); } };
  const del = async (l: any) => { if (!window.confirm(`Delete the enquiry from ${l.name}? Their details are removed permanently.`)) return; try { await api('/leads/' + l.id, { method: 'DELETE' }); toast.success('Enquiry deleted'); reload(); } catch (x: any) { toast.error(x.message); } };
  if (!data) return <Spinner />;
  const today = new Date().toISOString().slice(0, 10);
  return <div className="space-y-3"><div className="flex flex-wrap items-center gap-2"><h1 className="mr-auto text-xl font-extrabold tracking-tight">Enquiries</h1>
    <Select value={status} onChange={e => setStatus(e.target.value)}><option value="">All</option>{['new', 'contacted', 'converted'].map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}</Select></div>
    <Card><Table head={['Name', 'Phone', 'Email', 'Wants', 'Source', 'Status', 'Follow up', '']}>{data.map((l: any) => <tr key={l.id}><td className="font-medium">{l.name}</td><td>{l.phone}</td><td>{l.email ?? '-'}</td><td>{l.vehicle_interest}{l.has_learner_licence ? ' · has LL' : ''}</td><td>{l.source}</td><td><Badge t={statusTone(l.status)}>{l.status.replace('_', ' ')}</Badge></td>
      <td className={l.follow_up_on && l.follow_up_on.slice(0, 10) <= today && l.status !== 'converted' ? 'font-medium text-red-700' : ''}>{l.follow_up_on ? dIST(l.follow_up_on) : '-'}</td>
      <td className="whitespace-nowrap text-right">{l.status !== 'converted' && <><Btn size="sm" onClick={() => setConv(l)}>Enrol</Btn> <Btn size="sm" variant="danger" onClick={() => del(l)}>Delete</Btn></>}</td></tr>)}</Table></Card>
    {conv && <Enrol lead={conv} onClose={() => setConv(null)} onDone={() => { setConv(null); reload(); }} />}</div>;
}
function Enrol({ lead, onClose, onDone }: any) {
  const { data: courses } = useLoad(() => api('/courses'));
  const [f, setF] = useState({
    name: lead.name ?? '', phone: lead.phone ?? '', email: lead.email ?? '', dob: '', gender: '', address: '', pickup_address: lead.pickup_address ?? '',
    preferred_instructor_gender: '', guardian_name: '', guardian_phone: '', has_learner_licence: !!lead.has_learner_licence, course_code: '', lessons: '1', signature: '',
  });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [res, setRes] = useState<any>(null);
  const set = (k: keyof typeof f) => (ev: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: ev.target.value });
  const options = (courses ?? []).filter((c: any) => !lead.vehicle_interest || c.vehicle_type === lead.vehicle_interest);
  const course = (courses ?? []).find((c: any) => c.code === f.course_code);
  const go = async (ev: React.FormEvent) => {
    ev.preventDefault(); setErr(''); setBusy(true);
    try {
      const body: any = { ...f, signature: f.signature.trim(), name: f.name.trim(), email: f.email.trim() };
      delete body.lessons; if (course?.per_lesson) body.lessons = Math.max(1, Math.min(20, +f.lessons || 1));
      setRes(await api(`/leads/${lead.id}/enrol`, { method: 'POST', body })); fireConfetti({ count: 180 });
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  if (res) return <Modal title="Enrolment complete" onClose={onDone}>
    <div className="space-y-4 text-sm">
      <div className="border border-emerald-200 bg-emerald-50 p-4 text-emerald-900"><div className="font-semibold">{res.learner.name} is now enrolled.</div><div className="mt-1">Invoice {res.invoice.number}: {fmtINR(res.invoice.grand_total)} (including GST, government fees shown separately).</div></div>
      {res.login ? <div className="space-y-2"><p className="text-zinc-600">Hand these sign-in details to the learner in person. The password is shown only once. The learner is asked to set their own password after the first sign-in.</p><div className="space-y-1 border border-zinc-200 bg-zinc-50 p-3 font-mono text-sm"><div>Email: {res.login.email}</div><div>Password: <span className="font-bold">{res.login.password}</span></div></div><Btn variant="outline" onClick={() => navigator.clipboard?.writeText(`Email: ${res.login.email}\nPassword: ${res.login.password}`)}>Copy details</Btn></div> : <p className="text-zinc-600">This learner already has a login.</p>}
      <Btn onClick={onDone} className="w-full">Done</Btn>
    </div></Modal>;
  return <Modal title={`Enrol ${lead.name}`} onClose={onClose} wide>
    <form className="space-y-5" onSubmit={go}><ErrorMsg>{err}</ErrorMsg>
      <p className="text-sm text-zinc-600">Confirm the details collected during the enquiry and complete any that are missing. Enquiry details are filled in automatically. A sign-in password is generated when you enrol.</p>
      <fieldset className="space-y-3"><legend className="mb-1 text-xs font-bold uppercase tracking-wide text-zinc-500">Learner details</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Input label="Full name" value={f.name} onChange={set('name')} required minLength={2} />
          <Input label="Mobile number (10 digits)" inputMode="numeric" pattern="\d{10}" value={f.phone} onChange={set('phone')} required />
          <Input label="Email address (used for the learner's login)" type="email" value={f.email} onChange={set('email')} required />
          <Input label="Date of birth" type="date" value={f.dob} onChange={set('dob')} />
          <Select label="Gender" value={f.gender} onChange={set('gender')}><option value="">Prefer not to say</option><option value="F">Female</option><option value="M">Male</option><option value="O">Other</option></Select>
          <Select label="Instructor preference" value={f.preferred_instructor_gender} onChange={set('preferred_instructor_gender')}><option value="">No preference</option><option value="F">Woman instructor</option><option value="M">Man instructor</option></Select>
          <Input label="Residential address" value={f.address} onChange={set('address')} />
          <Input label="Pick-up location for lessons" value={f.pickup_address} onChange={set('pickup_address')} />
          <Input label="Guardian name (if under 18)" value={f.guardian_name} onChange={set('guardian_name')} />
          <Input label="Guardian mobile number" value={f.guardian_phone} onChange={set('guardian_phone')} />
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.has_learner_licence} onChange={ev => setF({ ...f, has_learner_licence: ev.target.checked })} />Learner already holds a learner's licence</label>
      </fieldset>
      <fieldset className="space-y-3"><legend className="mb-1 text-xs font-bold uppercase tracking-wide text-zinc-500">Course and consent</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="Course" value={f.course_code} onChange={set('course_code')} required><option value="">Select a course...</option>{options.map((c: any) => <option key={c.code} value={c.code}>{c.name} ({fmtINR(c.price)}{c.per_lesson ? ' / lesson' : ''})</option>)}</Select>
          {course?.per_lesson && <Input label="Number of lessons" type="number" min={1} max={20} value={f.lessons} onChange={set('lessons')} required />}
        </div>
        <Input label="Learner types their full name to sign the enrollment form" value={f.signature} onChange={set('signature')} placeholder={f.name || 'Full name'} required minLength={2} />
      </fieldset>
      <div className="flex gap-2"><Btn type="button" variant="outline" onClick={onClose}>Cancel</Btn><Btn className="ml-auto" disabled={busy || !f.course_code}>{busy ? 'Enrolling...' : 'Sign and enrol learner'}</Btn></div>
    </form></Modal>;
}
