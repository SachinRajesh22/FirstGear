import { useState } from 'react';
import { UserPlus } from 'lucide-react';
import { api, fmtINR } from '../api';
import { useAuth, useLoad } from '../auth';
import { Badge, Btn, Card, Empty, ErrorMsg, Input, Modal, Select, Spinner, Table } from '../ui';
import { useToast } from '../toast';
import { Avatar } from '../fx';

/** Staff and instructors: the people who can sign in and run the school. */
export default function Team() {
  const { user } = useAuth();
  const toast = useToast();
  const { data, reload } = useLoad(() => api('/team'));
  const [adding, setAdding] = useState<'instructor' | 'staff' | null>(null);

  if (!data) return <Spinner />;

  const toggle = async (i: any) => {
    try {
      await api(`/instructors/${i.id}`, { method: 'PATCH', body: { active: !i.active } });
      toast.success(i.active ? `${i.name} deactivated` : `${i.name} is active again`);
      reload();
    } catch (e: any) {
      toast.error(e.message);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-auto text-xl font-extrabold tracking-tight">Team</h1>
        {user?.role === 'owner' && (
          <Btn size="sm" variant="outline" onClick={() => setAdding('staff')}>
            <UserPlus size={14} />
            Add front-desk staff
          </Btn>
        )}
        <Btn size="sm" onClick={() => setAdding('instructor')}>
          <UserPlus size={14} />
          Add instructor
        </Btn>
      </div>

      <Card title="Instructors">
        {data.instructors.length === 0 ? (
          <Empty>No instructors yet. Add your first instructor to start scheduling lessons.</Empty>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {data.instructors.map((i: any) => (
              <InstructorCard key={i.id} i={i} onToggle={() => toggle(i)} />
            ))}
          </div>
        )}
      </Card>

      <Card title="Owner and front desk">
        <Table head={['Name', 'Email', 'Role']}>
          {data.staff.map((s: any) => (
            <tr key={s.id}>
              <td className="font-medium">{s.name}</td>
              <td className="text-xs">{s.email}</td>
              <td className="capitalize">{s.role === 'staff' ? 'Front desk' : s.role}</td>
            </tr>
          ))}
        </Table>
      </Card>

      {adding && (
        <PersonModal
          kind={adding}
          onClose={() => setAdding(null)}
          onDone={() => {
            setAdding(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function PersonModal({ kind, onClose, onDone }: { kind: 'instructor' | 'staff'; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ name: '', email: '', password: '', phone: '', gender: 'M', shift: 'morning', hourly_rate: '250', car: true, scooter: false });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const isInstructor = kind === 'instructor';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    const qualifications = [f.car && 'car', f.scooter && 'scooter'].filter(Boolean);
    if (isInstructor && !qualifications.length) return setErr('Pick at least one vehicle type');
    setBusy(true);
    try {
      const base = { name: f.name, email: f.email, password: f.password, phone: f.phone || undefined };
      await api(isInstructor ? '/instructors' : '/staff', {
        method: 'POST',
        body: isInstructor ? { ...base, gender: f.gender, shift: f.shift, hourly_rate: +f.hourly_rate || 0, qualifications } : base,
      });
      toast.success(`${f.name} added`, 'They can sign in with this email and password');
      onDone();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={isInstructor ? 'Add instructor' : 'Add front-desk staff'} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <ErrorMsg>{err}</ErrorMsg>
        <Input label="Full name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required minLength={2} autoFocus />
        <Input label="Email (used to sign in)" type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required />
        <Input label="Temporary password (min 8 characters)" type="password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required minLength={8} />
        <Input label="Phone (optional)" inputMode="numeric" value={f.phone} onChange={e => setF({ ...f, phone: e.target.value })} />
        {isInstructor && (
          <>
            <div className="grid grid-cols-2 gap-3">
              <Select label="Gender" value={f.gender} onChange={e => setF({ ...f, gender: e.target.value })}>
                <option value="M">Male</option>
                <option value="F">Female</option>
              </Select>
              <Select label="Shift" value={f.shift} onChange={e => setF({ ...f, shift: e.target.value })}>
                <option value="morning">Morning (6 AM to 1 PM)</option>
                <option value="evening">Evening (1 PM to 8 PM)</option>
              </Select>
            </div>
            <Input label="Pay per hour (rupees)" type="number" min={0} value={f.hourly_rate} onChange={e => setF({ ...f, hourly_rate: e.target.value })} />
            <div className="flex gap-4 text-sm">
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={f.car} onChange={e => setF({ ...f, car: e.target.checked })} />
                Teaches cars
              </label>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={f.scooter} onChange={e => setF({ ...f, scooter: e.target.checked })} />
                Teaches scooters
              </label>
            </div>
          </>
        )}
        <Btn className="w-full" disabled={busy}>
          {busy ? 'Saving...' : 'Create account'}
        </Btn>
      </form>
    </Modal>
  );
}

/** Trading-card style summary of one instructor. */
function InstructorCard({ i, onToggle }: { i: any; onToggle: () => void }) {
  const evening = i.shift === 'evening';
  return (
    <div className={'overflow-hidden rounded-2xl border bg-white shadow-[var(--shadow-sm)] ' + (i.active ? 'border-zinc-200' : 'border-zinc-200 opacity-60')}>
      <div className={'p-4 text-white ' + (evening ? 'bg-gradient-to-br from-amber-500 to-orange-600' : 'bg-gradient-to-br from-sky-500 to-indigo-600')}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-3">
            <Avatar name={i.name} size={48} />
            <div>
              <div className="text-lg font-extrabold leading-tight">{i.name}</div>
              <div className="text-xs text-white/80">{i.gender === 'F' ? 'Woman instructor' : 'Instructor'} · {evening ? 'Evening shift' : 'Morning shift'}</div>
            </div>
          </div>
          {i.on_leave ? <span className="rounded-full bg-white/25 px-2 py-0.5 text-[10px] font-bold">On leave</span> : i.active ? null : <span className="rounded-full bg-white/25 px-2 py-0.5 text-[10px] font-bold">Inactive</span>}
        </div>
      </div>
      <div className="grid grid-cols-3 divide-x divide-zinc-100 border-b border-zinc-100 text-center">
        <Stat label="Lessons" value={i.lessons_done} />
        <Stat label="Learners" value={i.learners} />
        <Stat label="Avg score" value={i.avg_given ?? '-'} />
      </div>
      <div className="space-y-1 p-4 text-sm">
        <div className="flex justify-between"><span className="text-zinc-500">Teaches</span><span className="font-medium capitalize">{(i.qualifications ?? []).join(', ')}</span></div>
        <div className="flex justify-between"><span className="text-zinc-500">Pay per hour</span><span className="font-medium">{fmtINR(i.hourly_rate)}</span></div>
        <div className="truncate text-xs text-zinc-500">{i.email}</div>
        <Btn size="sm" variant="outline" className="mt-2 w-full" onClick={onToggle}>{i.active ? 'Deactivate' : 'Reactivate'}</Btn>
      </div>
    </div>
  );
}
const Stat = ({ label, value }: { label: string; value: any }) => (
  <div className="py-2.5"><div className="text-lg font-extrabold tabular-nums">{value}</div><div className="text-[10px] font-bold uppercase tracking-wide text-zinc-500">{label}</div></div>
);
