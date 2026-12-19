import { useState } from 'react'; import { Link } from 'react-router-dom'; import { api } from '../api'; import { useLoad } from '../auth'; import { Card, Input, Table, Progress, Badge } from '../ui'; import { Avatar } from '../fx';
export default function Learners() {
  const [s, setS] = useState(''); const { data } = useLoad(() => api('/learners?search=' + encodeURIComponent(s)), [s]);
  return <div className="space-y-3"><div className="flex items-center gap-3"><h1 className="mr-auto text-xl font-extrabold tracking-tight">Learners</h1><div className="w-64"><Input placeholder="Search name or phone" value={s} onChange={e => setS(e.target.value)} /></div></div>
    <Card><Table head={['Name', 'Phone', 'Course', 'Lessons used', 'Licence stage']}>{(data ?? []).map((l: any) => <tr key={l.id}><td><Link className="flex items-center gap-2.5 font-semibold hover:text-brand-600" to={'/app/learners/' + l.id}><Avatar name={l.name} size={28} />{l.name}</Link></td><td>{l.phone}</td><td>{l.course_code ?? '-'}</td>
      <td className="w-40">{l.enrollment_id ? <div><div className="text-xs">{l.used}/{l.lessons_total}</div><Progress value={l.used} max={l.lessons_total} /></div> : '-'}</td><td>{l.stage ? <Badge>{l.stage.replace('_', ' ')}</Badge> : '-'}</td></tr>)}</Table></Card></div>;
}

