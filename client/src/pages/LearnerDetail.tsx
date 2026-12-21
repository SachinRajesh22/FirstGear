import { Link, useParams, useNavigate } from 'react-router-dom'; import { ArrowLeft } from 'lucide-react'; import { useState } from 'react'; import { EditLearnerModal } from './LearnerProfile'; import { ProgressView } from '../components'; import { api, dIST, dtIST, fmtINR } from '../api'; import { useLoad, useAuth } from '../auth'; import { Avatar } from '../fx'; import { Card, Badge, Progress, Table, Spinner, ErrorMsg, Btn, statusTone, cx } from '../ui';
export const SkillGrid = ({ skills }: { skills: any[] }) => <div className="grid grid-cols-2 gap-1.5 md:grid-cols-4">{skills.map(s => <div key={s.code} className={cx('border p-2 text-xs', s.status === 'mastered' ? 'border-emerald-300 bg-emerald-50' : s.status === 'needs_work' ? 'border-red-300 bg-red-50' : s.status === 'improving' ? 'border-amber-300 bg-amber-50' : 'border-zinc-200')}>
  <div className="font-medium">{s.name}</div><div className="text-zinc-600">{s.status.replace('_', ' ')}</div><div className="mt-1 flex gap-0.5">{s.recent.map((r: string, i: number) => <i key={i} className={cx('h-1.5 w-4', r === 'good' ? 'bg-emerald-600' : 'bg-red-500')} />)}</div></div>)}</div>;
function InstructorAssign({ en, learner, onDone }: { en: any; learner: any; onDone: () => void }) {
  const { data: list } = useLoad(() => api('/instructors'), []); const [pick, setPick] = useState(''); const [err, setErr] = useState(''); const [msg, setMsg] = useState('');
  const cur = (list ?? []).find((i: any) => i.id === en.primary_instructor_id);
  const mismatch = !!cur && !!learner.preferred_instructor_gender && cur.gender !== learner.preferred_instructor_gender; const [agree, setAgree] = useState<boolean>(!!learner.accepts_other_gender);
  const saveAgree = async (v: boolean) => { setAgree(v); try { await api(`/learners/${learner.id}/accepts-other-gender`, { method: 'PUT', body: { accepts: v } }); onDone(); } catch (e: any) { setAgree(!v); setErr(e.message); } };
  const change = async () => {
    const ins = (list ?? []).find((i: any) => String(i.id) === pick); if (!ins) return;
    if (!window.confirm(`Make ${ins.name} the instructor for the whole course? Upcoming lessons move to ${ins.name} when they are free; the rest are flagged for the Smart planner.`)) return;
    setErr(''); setMsg(''); try { const r: any = await api(`/enrollments/${en.id}/instructor`, { method: 'PUT', body: { instructor_id: ins.id } }); setMsg(`${r.instructor} is now the instructor. ${r.moved} lesson${r.moved === 1 ? '' : 's'} moved, ${r.flagged} flagged to reschedule.`); setPick(''); onDone(); } catch (e: any) { setErr(e.message); }
  };
  return <Card title="Course instructor"><ErrorMsg>{err}</ErrorMsg>{msg && <div className="mb-2 text-sm text-emerald-700">{msg}</div>}
    <div className="text-sm">{cur ? <>Assigned to <b>{cur.name}</b> for the whole course.</> : 'Not assigned yet. The first lesson the Smart planner books fixes the instructor for the whole course.'}</div>
    {mismatch && <label className="mt-2 flex items-start gap-2 border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><input type="checkbox" className="mt-1" checked={agree} onChange={e => saveAgree(e.target.checked)} /><span>{learner.name} asked for a {learner.preferred_instructor_gender === 'F' ? 'woman' : 'man'} instructor but {cur.name} is assigned. Tick this once {learner.name} has agreed, so the planner can book lessons without asking every time. Or change the instructor below.</span></label>}
    <div className="mt-2 flex flex-wrap items-center gap-2"><select value={pick} onChange={e => setPick(e.target.value)} className="border border-zinc-300 bg-white px-2 py-1 text-sm"><option value="">Choose an instructor...</option>{(list ?? []).filter((i: any) => i.id !== en.primary_instructor_id && (i.qualifications ?? []).includes(en.vehicle_type)).map((i: any) => <option key={i.id} value={i.id}>{i.name} ({i.shift})</option>)}</select><Btn size="sm" variant="outline" disabled={!pick} onClick={change}>{cur ? 'Change instructor' : 'Assign instructor'}</Btn></div></Card>;
}
function UpcomingLessons({ lessons, onDone, canCancel }: { lessons: any[]; onDone: () => void; canCancel: boolean }) {
  const [err, setErr] = useState('');
  const up = lessons.filter(l => l.status === 'scheduled' && new Date(l.start_ts) > new Date()).sort((a, b) => +new Date(a.start_ts) - +new Date(b.start_ts));
  if (!up.length) return null;
  const cancel = async (l: any) => { if (!window.confirm(`Cancel the lesson on ${dtIST(l.start_ts)} for this learner? It goes back to their balance and can be re-allocated in the Smart planner.`)) return; setErr(''); try { await api(`/lessons/${l.id}/cancel`, { method: 'POST' }); onDone(); } catch (e: any) { setErr(e.message); } };
  return <Card title="Upcoming lessons"><ErrorMsg>{err}</ErrorMsg><ul className="divide-y text-sm">{up.map(l => <li key={l.id} className="flex items-center justify-between gap-2 py-1.5"><span>{dtIST(l.start_ts)} · {l.instructor_name}{l.vehicle_label ? ' · ' + l.vehicle_label : ''}</span>{canCancel && <Btn size="sm" variant="outline" onClick={() => cancel(l)}>Cancel lesson</Btn>}</li>)}</ul></Card>;
}
export default function LearnerDetail({ id: pid }: { id?: number }) {
  const p = useParams(); const id = pid ?? +p.id!; const { user } = useAuth(); const staff = user?.role === 'admin' || user?.role === 'staff';
  const nav = useNavigate(); const [editing, setEditing] = useState(false);
  const { data: d, err, reload } = useLoad(() => api('/learners/' + id), [id]); const { data: pr } = useLoad(() => api(`/learners/${id}/progress`), [id]);
  if (err) return <ErrorMsg>{err}</ErrorMsg>; if (!d) return <Spinner />;
  const L = d.learner, en = d.enrollments[0]; const removeLearner = async () => { if (!window.confirm(`Delete ${L.name} permanently? Their enrollments, lessons, invoices, messages and login are all removed. This cannot be undone.`)) return; try { await api('/learners/' + id, { method: 'DELETE' }); nav('/app/learners'); } catch (e: any) { alert(e.message); } }; const toggle = async (k: string) => { await api(`/learners/${id}/docs`, { method: 'PATCH', body: { [k]: !L.docs[k] } }); reload(); };
  return <div className="space-y-5">
    {staff && <div><Link to="/app/learners" className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 active:scale-95"><ArrowLeft size={15} />Back to previous menu</Link></div>}
    <Card>
      <div className="flex flex-wrap items-center gap-4"><Avatar name={L.name} size={56} /><h1 className="mr-auto text-2xl font-extrabold tracking-tight">{L.name}</h1>
        {user?.role === 'admin' && <div className="flex gap-2"><Btn variant="outline" onClick={() => setEditing(true)}>Edit profile</Btn><Btn variant="danger" onClick={removeLearner}>Delete learner</Btn></div>}</div>
      <dl className="mt-6 grid gap-x-10 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
        {([['Phone number', L.phone], ['Email', L.email], ['Address', L.address], ['Pick-up area', L.pickup_address], ['Date of birth', L.dob ? dIST(L.dob) : null], ['Gender', ({ F: 'Female', M: 'Male', O: 'Other' } as any)[L.gender] ?? null], ['Instructor preference', L.preferred_instructor_gender === 'F' ? 'Woman instructor' : L.preferred_instructor_gender === 'M' ? 'Man instructor' : 'No preference'], ['Guardian name', L.guardian_name], ['Guardian phone', L.guardian_phone], ['Joined on', dIST(L.created_at)]] as [string, any][]).map(([k, v]) => <div key={k}><dt className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{k}</dt><dd className="mt-1 text-sm font-medium text-zinc-900">{v || '-'}</dd></div>)}
      </dl>
    </Card>
    {editing && <EditLearnerModal learner={L} onClose={() => setEditing(false)} onDone={() => { setEditing(false); reload(); }} />}
    <div className="grid gap-4 lg:grid-cols-3">
      <Card title="Course">{en ? <div className="space-y-2 text-sm"><div className="font-medium">{en.course_name}</div><div>{en.used} of {en.lessons_total} lessons used</div><Progress value={en.used} max={en.lessons_total} /><div className="text-xs text-zinc-500">{Math.max(0, en.lessons_total - en.used)} left. Late cancellations (under 3 hours) still count.</div></div> : 'Not enrolled'}</Card>
      <Card title="Documents (collected once)"><div className="space-y-1 text-sm">{['id', 'address_proof', 'photo'].map(k => <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={!!L.docs[k]} disabled={!staff} onChange={() => toggle(k)} />{k.replace('_', ' ')}</label>)}<div className="pt-1 text-xs text-zinc-500">{L.signed_at ? `Form signed by ${L.signature}, ${dIST(L.signed_at)}` : 'Enrollment form not signed'}</div></div></Card>
      <Card title="Licence">{d.licence ? <div className="space-y-1 text-sm"><Badge t="blue">{d.licence.stage.replace('_', ' ')}</Badge>{d.licence.ll_issued_on && <><div>LL issued {dIST(d.licence.ll_issued_on)}</div><div>Test allowed from {dIST(d.licence.earliest_test_on)}</div><div>LL expires {dIST(d.licence.ll_expires_on)}</div></>}{d.licence.test_date && <div>Test on {dIST(d.licence.test_date)}</div>}</div> : <span className="text-sm text-zinc-500">Not tracked</span>}</Card></div>
    {pr && <ProgressView pr={pr} />}
    <div className="grid gap-4 lg:grid-cols-2">
      {en && (user?.role === 'admin' || user?.role === 'staff') && <InstructorAssign en={en} learner={L} onDone={reload} />}
      <UpcomingLessons lessons={d.lessons} onDone={reload} canCancel={user?.role === 'admin' || user?.role === 'staff'} />
      <Card title="Recent lessons"><Table head={['When', 'Instructor', 'Status', 'Notes']}>{d.lessons.slice(0, 12).map((l: any) => <tr key={l.id}><td className="whitespace-nowrap">{dtIST(l.start_ts)}</td><td>{l.instructor_name}</td><td><Badge t={statusTone(l.status)}>{l.status.replace('_', ' ')}</Badge></td><td className="max-w-[18rem] truncate text-xs text-zinc-600">{l.summary ?? ''}</td></tr>)}</Table></Card>
      <Card title="Invoices"><Table head={['Invoice', 'Total', 'Paid', 'Status']}>{d.invoices.map((i: any) => <tr key={i.id}><td><Link className="underline" to={(staff ? '/app' : '/me') + '/invoice/' + i.id}>{i.number}</Link></td><td>{fmtINR(i.grand_total)}</td><td>{fmtINR(i.paid)}</td><td><Badge t={statusTone(i.status)}>{i.status.replace('_', ' ')}</Badge></td></tr>)}</Table></Card></div></div>;
}


