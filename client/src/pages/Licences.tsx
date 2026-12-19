import { useState } from 'react'; import { api, dIST, fmtINR } from '../api'; import { useLoad } from '../auth'; import { useToast } from '../toast'; import { fireConfetti } from '../fx'; import { Btn, Card, Badge, Input, Modal, Table, ErrorMsg, Spinner } from '../ui';
const label: any = { expired: ['red', 'LL expired'], expiring: ['amber', 'Expiring soon'], ready_to_book: ['green', 'Can book test'], waiting: ['gray', 'In 30-day wait'] };
export default function Licences() {
  const { data, reload } = useLoad(() => api('/licences')); const [edit, setEdit] = useState<any>(null); const [filter, setFilter] = useState('');
  if (!data) return <Spinner />; const rows = data.filter((r: any) => !filter || r.alert === filter || r.stage === filter);
  const counts = (k: string) => data.filter((r: any) => r.alert === k).length;
  return <div className="space-y-3"><h1 className="text-xl font-extrabold tracking-tight">Licences and RTO dates</h1>
    <div className="flex flex-wrap gap-2">{[['', 'All'], ['expired', 'Expired'], ['expiring', 'Expiring'], ['ready_to_book', 'Can book test'], ['waiting', 'Waiting 30 days'], ['test_booked', 'Test booked']].map(([k, l]) => <Btn key={k} size="sm" variant={filter === k ? 'solid' : 'outline'} onClick={() => setFilter(k)}>{l}{k && k !== 'test_booked' ? ` (${counts(k)})` : ''}</Btn>)}</div>
    <Card><Table head={['Learner', 'Stage', 'LL issued', 'Test allowed from', 'LL expires', 'Test', 'Alert', '']}>{rows.map((r: any) => <tr key={r.id}><td className="font-medium">{r.name}</td><td>{r.stage.replace('_', ' ')}</td><td>{r.ll_issued_on ? dIST(r.ll_issued_on) : '-'}</td><td>{r.earliest_test_on ? dIST(r.earliest_test_on) : '-'}</td><td>{r.ll_expires_on ? dIST(r.ll_expires_on) : '-'}{r.days_to_expiry != null && r.alert && <span className="text-xs text-zinc-500"> ({r.days_to_expiry}d)</span>}</td><td>{r.test_date ? dIST(r.test_date) : '-'}{r.test_attempts > 0 && <span className="text-xs text-zinc-500"> try {r.test_attempts}</span>}</td>
      <td>{r.alert && <Badge t={label[r.alert][0]}>{label[r.alert][1]}</Badge>}</td><td><Btn size="sm" variant="outline" onClick={() => setEdit(r)}>Update</Btn></td></tr>)}</Table></Card>
    {edit && <Edit r={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />}</div>;
}
function Edit({ r, onClose, onDone }: any) {
  const [issued, setIssued] = useState(r.ll_issued_on?.slice(0, 10) ?? ''); const [num, setNum] = useState(r.ll_number ?? ''); const [test, setTest] = useState(r.test_date?.slice(0, 10) ?? ''); const [err, setErr] = useState('');
  const toast = useToast(); const save = async (body: any) => { setErr(''); try { await api('/licences/' + r.learner_id, { method: 'PATCH', body }); if (body.stage === 'passed') { fireConfetti({ count: 260 }); toast.success(`${r.name} passed the RTO test!`, 'Congratulations'); } else toast.success('Saved'); onDone(); } catch (e: any) { setErr(e.message); } };
  return <Modal title={r.name} onClose={onClose}><div className="space-y-3 text-sm"><ErrorMsg>{err}</ErrorMsg><div className="text-zinc-600">Balance due on course: {fmtINR(r.balance_due)}. The test cannot be booked until it is cleared.</div>
    <Input label="Learner's licence number" value={num} onChange={e => setNum(e.target.value)} /><Input type="date" label="LL issue date" value={issued} onChange={e => setIssued(e.target.value)} />
    <Btn variant="outline" size="sm" disabled={!issued} onClick={() => save({ ll_issued_on: issued, ll_number: num || undefined, stage: 'll_issued' })}>Save LL details</Btn>
    <div className="border-t pt-3"><Input type="date" label="RTO test date (30 days to 6 months after LL)" value={test} onChange={e => setTest(e.target.value)} /><Btn size="sm" className="mt-2" disabled={!test} onClick={() => save({ test_date: test, stage: 'test_booked' })}>Book test</Btn></div>
    {r.stage === 'test_booked' && <div className="flex gap-2 border-t pt-3"><Btn size="sm" onClick={() => save({ stage: 'passed' })}>Mark passed</Btn><Btn size="sm" variant="danger" onClick={() => save({ stage: 'failed' })}>Mark failed</Btn></div>}</div></Modal>;
}


