import { useState } from 'react';
import { api } from '../api';
import { Btn, ErrorMsg, Input, Modal, Select } from '../ui';

/** Admin edits a learner's profile details. */
export function EditLearnerModal({ learner, onClose, onDone }: { learner: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({
    name: learner.name ?? '', phone: learner.phone ?? '', email: learner.email ?? '', address: learner.address ?? '', pickup_address: learner.pickup_address ?? '',
    dob: learner.dob ? String(learner.dob).slice(0, 10) : '', gender: learner.gender ?? '', preferred_instructor_gender: learner.preferred_instructor_gender ?? '',
    guardian_name: learner.guardian_name ?? '', guardian_phone: learner.guardian_phone ?? '',
  });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await api('/learners/' + learner.id, { method: 'PATCH', body: f }); onDone(); } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return <Modal title="Edit learner profile" onClose={onClose} wide>
    <form className="space-y-4" onSubmit={submit}><ErrorMsg>{err}</ErrorMsg>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input label="Full name" value={f.name} onChange={set('name')} required minLength={2} />
        <Input label="Phone number (10 digits)" inputMode="numeric" pattern="\d{10}" value={f.phone} onChange={set('phone')} required />
        <Input label="Email" type="email" value={f.email} onChange={set('email')} />
        <Input label="Date of birth" type="date" value={f.dob} onChange={set('dob')} />
        <Input label="Address" value={f.address} onChange={set('address')} />
        <Input label="Pick-up area" value={f.pickup_address} onChange={set('pickup_address')} />
        <Select label="Gender" value={f.gender} onChange={set('gender')}><option value="">Not stated</option><option value="F">Female</option><option value="M">Male</option><option value="O">Other</option></Select>
        <Select label="Instructor preference" value={f.preferred_instructor_gender} onChange={set('preferred_instructor_gender')}><option value="">No preference</option><option value="F">Woman instructor</option><option value="M">Man instructor</option></Select>
        <Input label="Guardian name" value={f.guardian_name} onChange={set('guardian_name')} />
        <Input label="Guardian phone" value={f.guardian_phone} onChange={set('guardian_phone')} />
      </div>
      <div className="flex gap-2"><Btn variant="outline" type="button" onClick={onClose}>Cancel</Btn><Btn className="ml-auto" disabled={busy}>{busy ? 'Saving...' : 'Save changes'}</Btn></div>
    </form></Modal>;
}
