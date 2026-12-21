import { useState } from 'react';
import { useLoad } from '../auth';
import { Copy, KeyRound } from 'lucide-react';
import { api, fmtINR } from '../api';
import { useAuth } from '../auth';
import { useToast } from '../toast';
import { Btn, ErrorMsg, Input, Modal, Select } from '../ui';

/** Admin or staff adds a learner who walked in. A random password is generated once and handed over in person. */
export function AddLearnerModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { data: courses } = useLoad(() => api('/courses'));
  const [f, setF] = useState({ name: '', phone: '', email: '', address: '', pickup_address: '', preferred_instructor_gender: '', course_code: '', lessons: '1', signature: '' });
  const course = (courses ?? []).find((c: any) => c.code === f.course_code);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [res, setRes] = useState<any>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try {
      const body: any = { name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), has_learner_licence: false, course_code: f.course_code, signature: f.signature.trim() };
      if (course?.per_lesson) body.lessons = Math.max(1, Math.min(20, +f.lessons || 1));
      if (f.address.trim()) body.address = f.address.trim();
      if (f.pickup_address.trim()) body.pickup_address = f.pickup_address.trim();
      if (f.preferred_instructor_gender) body.preferred_instructor_gender = f.preferred_instructor_gender;
      setRes(await api('/learners/walk-in', { method: 'POST', body }));
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  if (res) return <Modal title="Learner added and enrolled" onClose={() => { onDone(); onClose(); }}>
    <div className="space-y-3 text-sm">
      <p><span className="font-semibold">{res.learner.name}</span> is enrolled in <span className="font-semibold">{res.enrollment.course_code}</span> (invoice {res.invoice.number}, {fmtINR(res.invoice.grand_total)}) and can now sign in. Give these details to the learner in person. The password is shown only once.</p>
      <div className="space-y-1 border border-zinc-200 bg-zinc-50 p-3 font-mono text-sm"><div>Email: {res.login.email}</div><div>Password: <span className="font-bold">{res.login.password}</span></div></div>
      <p className="text-xs text-zinc-500">The learner will be asked to change this password after signing in.</p>
      <div className="flex gap-2"><Btn variant="outline" onClick={() => { navigator.clipboard?.writeText(`Email: ${res.login.email}\nPassword: ${res.login.password}`); toast.success('Copied'); }}><Copy size={14} />Copy</Btn><Btn className="ml-auto" onClick={() => { onDone(); onClose(); }}>Done</Btn></div>
    </div></Modal>;
  return <Modal title="Add learner" onClose={onClose}>
    <form className="space-y-3" onSubmit={submit}><ErrorMsg>{err}</ErrorMsg>
      <Input label="Full name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required minLength={2} />
      <Input label="Mobile (10 digits)" inputMode="numeric" pattern="\d{10}" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} required />
      <Input label="Email (used to sign in)" type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required />
      <Input label="Address" value={f.address} onChange={e => setF({ ...f, address: e.target.value })} />
      <Input label="Pick-up area" value={f.pickup_address} onChange={e => setF({ ...f, pickup_address: e.target.value })} />
      <Select label="Instructor preference" value={f.preferred_instructor_gender} onChange={e => setF({ ...f, preferred_instructor_gender: e.target.value })}><option value="">No preference</option><option value="F">Woman instructor</option><option value="M">Man instructor</option></Select>
      <Select label="Course" value={f.course_code} onChange={e => setF({ ...f, course_code: e.target.value })} required><option value="">Select a course...</option>{(courses ?? []).map((c: any) => <option key={c.code} value={c.code}>{c.name} ({fmtINR(Number(c.price))}{c.per_lesson ? ' / lesson' : ''})</option>)}</Select>
      {course?.per_lesson && <Input label="Number of lessons" type="number" min={1} max={20} value={f.lessons} onChange={e => setF({ ...f, lessons: e.target.value })} required />}
      <Input label="Learner types full name to sign the enrollment form" value={f.signature} onChange={e => setF({ ...f, signature: e.target.value })} placeholder={f.name || 'Full name'} required minLength={2} />
      <p className="text-xs text-zinc-500">The learner is enrolled in the selected course right away, an invoice is raised and a random password is generated.</p>
      <Btn className="w-full" disabled={busy || !f.course_code}>{busy ? 'Adding...' : 'Add, enrol and generate password'}</Btn>
    </form></Modal>;
}

/** The signed-in user changes their own password after entering the current one. */
export function ChangePasswordModal({ onClose, forced }: { onClose: () => void; forced?: boolean }) {
  const { login } = useAuth(); const toast = useToast();
  const [f, setF] = useState({ current: '', next: '', again: '' }); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr('');
    if (f.next !== f.again) return setErr('The new passwords do not match');
    setBusy(true);
    try { const r = await api('/auth/change-password', { method: 'POST', body: { current: f.current, next: f.next } }); login(r.token, r.user); toast.success('Password changed'); onClose(); }
    catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return <Modal title="Change password" onClose={onClose}>
    <form className="space-y-3" onSubmit={submit}><ErrorMsg>{err}</ErrorMsg>
      {forced && <p className="text-sm text-zinc-600">You are using a password the school gave you. Please choose your own.</p>}
      <Input label="Current password (the one you were given)" type="password" autoComplete="current-password" value={f.current} onChange={e => setF({ ...f, current: e.target.value })} required />
      <Input label="New password (8+ characters)" type="password" autoComplete="new-password" minLength={8} value={f.next} onChange={e => setF({ ...f, next: e.target.value })} required />
      <Input label="New password again" type="password" autoComplete="new-password" minLength={8} value={f.again} onChange={e => setF({ ...f, again: e.target.value })} required />
      <Btn className="w-full" disabled={busy}><KeyRound size={14} />{busy ? 'Saving...' : 'Change password'}</Btn>
    </form></Modal>;
}
