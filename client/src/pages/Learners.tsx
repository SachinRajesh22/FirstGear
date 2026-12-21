import { useState } from 'react';
import { AddLearnerModal } from './AccountForms';
import { Btn } from '../ui';
import { Link } from 'react-router-dom';
import { CalendarCheck, Search } from 'lucide-react';
import { api, dIST } from '../api';
import { useLoad } from '../auth';
import { Badge, Empty, Input, Progress, Spinner } from '../ui';
import { Avatar } from '../fx';

/** Learner cards. The RTO test date shows on the card once it is booked. */
export default function Learners() {
  const [s, setS] = useState('');
  const { data, reload } = useLoad(() => api('/learners?search=' + encodeURIComponent(s)), [s]);
  const [adding, setAdding] = useState(false);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-extrabold tracking-tight">Learners</h1>
        <div className="w-64">
          <Input placeholder="Search name or phone" value={s} onChange={e => setS(e.target.value)} />
        </div>
        <Btn size="sm" onClick={() => setAdding(true)}>Add learner</Btn>
        {adding && <AddLearnerModal onClose={() => setAdding(false)} onDone={reload} />}
      </div>

      {!data ? (
        <Spinner />
      ) : data.length === 0 ? (
        <Empty icon={<Search size={18} />}>No learners yet. Enrol someone from the Enquiries page.</Empty>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {data.map((l: any) => (
            <LearnerCard key={l.id} l={l} />
          ))}
        </div>
      )}
    </div>
  );
}

function LearnerCard({ l }: { l: any }) {
  const pct = l.max_points ? Math.round((l.points / l.max_points) * 100) : 0;
  return (
    <Link to={'/app/learners/' + l.id} className="group block overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[var(--shadow-sm)] transition hover:-translate-y-0.5 hover:shadow-[var(--shadow-md)]">
      <div className="flex items-center gap-3 bg-gradient-to-br from-indigo-600 to-violet-600 p-4 text-white">
        <Avatar name={l.name} size={46} />
        <div className="min-w-0">
          <div className="truncate text-base font-extrabold">{l.name}</div>
          <div className="text-xs text-white/75">{l.phone}</div>
        </div>
        {l.preferred_instructor_gender === 'F' && <span className="ml-auto rounded-full bg-white/20 px-2 py-0.5 text-[10px] font-bold">Woman instructor</span>}
      </div>
      <div className="space-y-3 p-4 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold">{l.course_name ?? 'Not enrolled'}</span>
          {l.stage && <Badge>{l.stage.replace('_', ' ')}</Badge>}
        </div>
        {l.enrollment_id && (
          <div>
            <div className="mb-1 flex justify-between text-xs text-zinc-500"><span>Lessons</span><span>{l.used}/{l.lessons_total}</span></div>
            <Progress value={l.used} max={l.lessons_total} />
            <div className="mb-1 mt-2 flex justify-between text-xs text-zinc-500"><span>Evaluation score</span><span>{l.points}/{l.max_points} ({pct}%)</span></div>
            <Progress value={l.points} max={Math.max(1, l.max_points)} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {l.instructor_name && <span className="text-zinc-500">Instructor: {l.instructor_name}</span>}
          {l.test_date ? (
            <span className="ml-auto inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-700"><CalendarCheck size={12} />RTO test {dIST(l.test_date)}</span>
          ) : l.ready_status === 'pending' ? (
            <span className="ml-auto rounded-full bg-amber-50 px-2 py-0.5 font-semibold text-amber-700">Ready for RTO test</span>
          ) : null}
        </div>
      </div>
    </Link>
  );
}
