import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BadgeCheck, Clock, Users } from 'lucide-react';
import { api, dIST, fmtINR } from '../api';
import { useLoad } from '../auth';
import { Badge, Progress, Spinner, Table, statusTone, cx } from '../ui';

/** Course catalogue as cards. Click a course to see every learner enrolled in it. */
export default function Courses() {
  const { data } = useLoad(() => api('/courses'));
  const { data: enr } = useLoad(() => api('/courses/learners'));
  const [open, setOpen] = useState<string | null>(null);
  if (!data) return <Spinner />;

  const course = data.find((c: any) => c.code === open);
  const rows = (enr ?? []).filter((r: any) => r.course_code === open);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-extrabold tracking-tight">Courses</h1>
        <p className="mt-1 text-sm text-zinc-500">Click a course to see the learners enrolled in it.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {data.map((c: any) => {
          const n = (enr ?? []).filter((r: any) => r.course_code === c.code).length;
          const on = open === c.code;
          return (
            <button
              key={c.code}
              onClick={() => setOpen(on ? null : c.code)}
              aria-pressed={on}
              className={cx('overflow-hidden rounded-2xl border bg-white text-left shadow-[var(--shadow-sm)] transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-md)]', on ? 'border-brand-600 ring-2 ring-brand-600' : 'border-zinc-200')}
            >
              <div className={'p-4 text-white ' + (c.vehicle_type === 'car' ? 'bg-gradient-to-br from-indigo-600 to-violet-600' : 'bg-gradient-to-br from-teal-600 to-emerald-500')}>
                <div className="text-[11px] font-bold uppercase tracking-wide text-white/75">{c.code} · {c.vehicle_type}</div>
                <div className="text-lg font-extrabold">{c.name}</div>
                <div className="mt-1 text-2xl font-extrabold tabular-nums">{fmtINR(c.price)}{c.per_lesson && <span className="text-sm font-medium"> / lesson</span>}</div>
              </div>
              <div className="space-y-2 p-4 text-sm">
                <div className="flex items-center gap-2 text-zinc-600"><Clock size={14} />{c.per_lesson ? '1 lesson' : `${c.lessons} lessons`} of {c.lesson_minutes} min</div>
                <div className="text-zinc-600">Extra lesson: {fmtINR(c.extra_lesson_price)}</div>
                {c.includes_licence_help && <Badge t="green"><BadgeCheck size={12} />Licence and RTO test help</Badge>}
                <div className="flex items-center gap-2 border-t border-zinc-100 pt-2 font-semibold text-zinc-800"><Users size={14} className="text-zinc-500" />{enr ? n : '...'} enrolled</div>
              </div>
            </button>
          );
        })}
      </div>

      {course && (
        <section className="page-in overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[var(--shadow-sm)]">
          <div className="flex flex-wrap items-center gap-3 border-b border-zinc-100 px-6 py-4">
            <Users size={18} className="text-zinc-500" />
            <h2 className="text-lg font-bold">{course.name}: enrolled learners</h2>
            <Badge t="gray">{enr ? rows.length : '...'}</Badge>
          </div>
          <div className="p-6">
            {!enr ? <div className="text-sm text-zinc-500">Loading...</div> : rows.length === 0 ? (
              <div className="border border-dashed border-zinc-300 bg-zinc-50 px-4 py-8 text-center text-sm text-zinc-500">No learners are enrolled in this course yet.</div>
            ) : (
              <Table head={['Learner', 'Phone', 'Email', 'Pick-up area', 'Instructor', 'Lessons used', 'Payment', 'Status', 'Enrolled on']}>
                {rows.map((r: any) => (
                  <tr key={r.enrollment_id}>
                    <td className="whitespace-nowrap font-medium"><Link to={'/app/learners/' + r.learner_id} className="hover:underline">{r.name}</Link></td>
                    <td className="whitespace-nowrap">{r.phone}</td>
                    <td>{r.email ?? '-'}</td>
                    <td>{r.pickup_address ?? '-'}</td>
                    <td className="whitespace-nowrap">{r.instructor_name ?? '-'}</td>
                    <td className="min-w-[120px]"><div className="text-xs tabular-nums">{r.used} of {r.lessons_total}</div><Progress value={r.used} max={r.lessons_total} /></td>
                    <td className="whitespace-nowrap text-xs tabular-nums">{fmtINR(r.paid)} of {fmtINR(r.billed)}</td>
                    <td><Badge t={statusTone(r.status)}>{String(r.status).replace('_', ' ')}</Badge></td>
                    <td className="whitespace-nowrap">{dIST(r.enrolled_on)}</td>
                  </tr>
                ))}
              </Table>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
