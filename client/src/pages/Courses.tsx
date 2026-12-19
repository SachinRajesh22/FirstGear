import { useState } from 'react';
import { BadgeCheck, Clock, Plus } from 'lucide-react';
import { api, fmtINR } from '../api';
import { useLoad } from '../auth';
import { Badge, Btn, ErrorMsg, Input, Modal, Select, Spinner } from '../ui';
import { useToast } from '../toast';

/** Course catalogue as cards. Staff can add and edit courses; the landing page and enrolment read from here. */
export default function Courses() {
  const { data, reload } = useLoad(() => api('/courses'));
  const [edit, setEdit] = useState<any>(null);
  if (!data) return <Spinner />;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <h1 className="mr-auto text-xl font-extrabold tracking-tight">Courses</h1>
        <Btn size="sm" onClick={() => setEdit({})}><Plus size={14} />Add course</Btn>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.map((c: any) => (
          <button key={c.code} onClick={() => setEdit(c)} className="overflow-hidden rounded-2xl border border-zinc-200 bg-white text-left shadow-[var(--shadow-sm)] transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-md)]">
            <div className={'p-4 text-white ' + (c.vehicle_type === 'car' ? 'bg-gradient-to-br from-indigo-600 to-violet-600' : 'bg-gradient-to-br from-teal-600 to-emerald-500')}>
              <div className="text-[11px] font-bold uppercase tracking-wide text-white/75">{c.code} · {c.vehicle_type}</div>
              <div className="text-lg font-extrabold">{c.name}</div>
              <div className="mt-1 text-2xl font-extrabold tabular-nums">{fmtINR(c.price)}{c.per_lesson && <span className="text-sm font-medium"> / lesson</span>}</div>
            </div>
            <div className="space-y-1.5 p-4 text-sm">
              <div className="flex items-center gap-2 text-zinc-600"><Clock size={14} />{c.per_lesson ? '1 lesson' : `${c.lessons} lessons`} of {c.lesson_minutes} min</div>
              <div className="text-zinc-600">Extra lesson: {fmtINR(c.extra_lesson_price)}</div>
              {c.includes_licence_help && <Badge t="green"><BadgeCheck size={12} />Licence and RTO test help</Badge>}
            </div>
          </button>
        ))}
      </div>
      {edit && <CourseModal course={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}
    </div>
  );
}

function CourseModal({ course, onClose, onDone }: { course: any; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const isNew = !course.code;
  const [f, setF] = useState({
    code: course.code ?? '', name: course.name ?? '', price: String(course.price ?? ''), lessons: String(course.lessons ?? 20), lesson_minutes: String(course.lesson_minutes ?? 45),
    vehicle_type: course.vehicle_type ?? 'car', includes_licence_help: !!course.includes_licence_help, per_lesson: !!course.per_lesson, extra_lesson_price: String(course.extra_lesson_price ?? 450),
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    const body: any = { name: f.name, price: +f.price, lessons: +f.lessons, lesson_minutes: +f.lesson_minutes, vehicle_type: f.vehicle_type, includes_licence_help: f.includes_licence_help, per_lesson: f.per_lesson, extra_lesson_price: +f.extra_lesson_price };
    try {
      if (isNew) await api('/courses', { method: 'POST', body: { ...body, code: f.code } });
      else await api('/courses/' + course.code, { method: 'PUT', body });
      toast.success(isNew ? 'Course added' : 'Course updated');
      onDone();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={isNew ? 'Add course' : `Edit ${course.name}`} onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <ErrorMsg>{err}</ErrorMsg>
        <div className="grid grid-cols-2 gap-3">
          {isNew && <Input label="Code (2 to 8 letters)" value={f.code} onChange={set('code')} required />}
          <Input label="Course name" value={f.name} onChange={set('name')} required />
          <Input label="Price (rupees)" type="number" min={0} value={f.price} onChange={set('price')} required />
          <Input label="Extra lesson price" type="number" min={0} value={f.extra_lesson_price} onChange={set('extra_lesson_price')} />
          <Input label="Number of lessons" type="number" min={1} value={f.lessons} onChange={set('lessons')} required />
          <Input label="Minutes per lesson" type="number" min={15} value={f.lesson_minutes} onChange={set('lesson_minutes')} required />
          <Select label="Vehicle" value={f.vehicle_type} onChange={set('vehicle_type')}>
            <option value="car">Car</option>
            <option value="scooter">Scooter</option>
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.includes_licence_help} onChange={e => setF({ ...f, includes_licence_help: e.target.checked })} />Includes licence and RTO test help</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.per_lesson} onChange={e => setF({ ...f, per_lesson: e.target.checked })} />Priced per lesson</label>
        <Btn className="w-full" disabled={busy}>{busy ? 'Saving...' : 'Save'}</Btn>
      </form>
    </Modal>
  );
}
