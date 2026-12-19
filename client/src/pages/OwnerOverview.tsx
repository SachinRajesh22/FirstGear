import { Bike, Car, Mail, Users, UserCog, GraduationCap } from 'lucide-react';
import { api } from '../api';
import { useLoad, useLive } from '../auth';
import { Badge, Card } from '../ui';

/** Owner view: fleet by state (running now, unused, under repair), head counts and admin staff. */
export default function OwnerOverview() {
  const { data, reload } = useLoad(() => api('/owner/overview'));
  useLive(e => ['lesson', 'board', 'breakdown'].includes(e.type) && reload());
  if (!data) return null;
  const { fleet, counts, admins, vehicles } = data;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Count icon={<UserCog size={16} />} label="Staff" value={counts.staff} />
        <Count icon={<Users size={16} />} label="Instructors" value={counts.instructors} />
        <Count icon={<GraduationCap size={16} />} label="Students" value={counts.students} sub={`${counts.active_students} active`} />
        <Count icon={<Car size={16} />} label="Vehicles" value={fleet.car.total + fleet.scooter.total} sub={`${fleet.car.total} cars, ${fleet.scooter.total} scooters`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Fleet right now" className="lg:col-span-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <FleetBlock icon={<Car size={16} />} title="Cars" f={fleet.car} />
            <FleetBlock icon={<Bike size={16} />} title="Scooters" f={fleet.scooter} />
          </div>
          {vehicles.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {vehicles.map((v: any) => (
                <span key={v.id} className={'rounded-md border px-2 py-1 text-xs font-medium ' + (v.state === 'running' ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : v.state === 'repair' ? 'border-red-300 bg-red-50 text-red-800' : 'border-zinc-200 bg-zinc-50 text-zinc-600')}>
                  {v.label}
                </span>
              ))}
            </div>
          )}
          <div className="mt-3 flex gap-3 text-[11px] text-zinc-500">
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-500" />Running a lesson</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-zinc-400" />Unused</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-red-500" />Under repair</span>
          </div>
        </Card>

        <Card title="Admin staff">
          <ul className="divide-y divide-zinc-100 text-sm">
            {admins.map((a: any) => (
              <li key={a.id} className="py-2">
                <div className="flex items-center gap-2"><span className="font-semibold">{a.name}</span><Badge t={a.role === 'owner' ? 'violet' : 'gray'}>{a.role === 'owner' ? 'Owner' : 'Front desk'}</Badge></div>
                <div className="mt-0.5 flex items-center gap-1 text-xs text-zinc-500"><Mail size={12} />{a.email}{a.phone ? ` · ${a.phone}` : ''}</div>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

const Count = ({ icon, label, value, sub }: { icon: React.ReactNode; label: string; value: number; sub?: string }) => (
  <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-[var(--shadow-sm)]">
    <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.08em] text-zinc-500">{icon}{label}</div>
    <div className="mt-1 text-3xl font-extrabold tabular-nums">{value}</div>
    {sub && <div className="text-xs text-zinc-500">{sub}</div>}
  </div>
);

function FleetBlock({ icon, title, f }: { icon: React.ReactNode; title: string; f: { total: number; running: number; unused: number; repair: number } }) {
  return (
    <div>
      <div className="mb-2 flex items-center gap-2 text-sm font-bold">{icon}{title}<span className="ml-auto text-zinc-500">{f.total}</span></div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-zinc-200">
        {f.total > 0 && <><div className="bg-emerald-500" style={{ width: `${(f.running / f.total) * 100}%` }} /><div className="bg-zinc-400" style={{ width: `${(f.unused / f.total) * 100}%` }} /><div className="bg-red-500" style={{ width: `${(f.repair / f.total) * 100}%` }} /></>}
      </div>
      <div className="mt-2 grid grid-cols-3 text-center text-xs">
        <div><div className="text-lg font-extrabold tabular-nums text-emerald-600">{f.running}</div>Running</div>
        <div><div className="text-lg font-extrabold tabular-nums text-zinc-600">{f.unused}</div>Unused</div>
        <div><div className="text-lg font-extrabold tabular-nums text-red-600">{f.repair}</div>Repair</div>
      </div>
    </div>
  );
}
