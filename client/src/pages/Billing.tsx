import { useState } from 'react'; import { Link } from 'react-router-dom'; import { api, dIST, fmtINR } from '../api'; import { useLoad } from '../auth'; import { useToast } from '../toast'; import { fireConfetti } from '../fx'; import { Btn, Card, Badge, Input, Select, Modal, Table, ErrorMsg, Spinner, statusTone, Segmented } from '../ui';
export default function Billing() {
  const toast = useToast(); const [unpaid, setUnpaid] = useState(true); const { data, reload } = useLoad(() => api('/invoices' + (unpaid ? '?unpaid=1' : '')), [unpaid]); const [pay, setPay] = useState<any>(null);
  if (!data) return <Spinner />; const owed = data.reduce((s: number, i: any) => s + (Number(i.grand_total) - i.paid), 0);
  return <div className="space-y-3"><div className="flex items-center gap-2"><h1 className="mr-auto text-xl font-extrabold tracking-tight">Billing</h1><Segmented size="sm" value={unpaid ? 'u' : 'a'} onChange={v => setUnpaid(v === 'u')} options={[['u', 'Unpaid'], ['a', 'All']] as const} /></div>
    {unpaid && <div className="text-sm text-zinc-600">{data.length} open invoices, {fmtINR(owed)} to collect.</div>}
    <Card><Table head={['Invoice', 'Learner', 'Issued', 'Total', 'Paid', 'Balance', 'Status', '']}>{data.map((i: any) => <tr key={i.id}><td><Link className="underline" to={'/app/invoice/' + i.id}>{i.number}</Link></td><td>{i.learner_name}</td><td>{dIST(i.issued_on)}</td><td>{fmtINR(i.grand_total)}</td><td>{fmtINR(i.paid)}</td><td className="font-medium">{fmtINR(Number(i.grand_total) - i.paid)}</td><td><Badge t={statusTone(i.status)}>{i.status.replace('_', ' ')}</Badge></td>
      <td className="text-right">{i.status !== 'paid' && <Btn size="sm" variant="outline" onClick={() => setPay(i)}>Record payment</Btn>}</td></tr>)}</Table></Card>
    {pay && <Pay inv={pay} onClose={() => setPay(null)} onDone={(full: boolean, amt: number) => { toast.success(`Payment of ${fmtINR(amt)} recorded for ${pay.learner_name}`, 'Payment received'); if (full) fireConfetti({ count: 200 }); setPay(null); reload(); }} />}</div>;
}
function Pay({ inv, onClose, onDone }: any) {
  const bal = Number(inv.grand_total) - inv.paid; const [amt, setAmt] = useState(String(bal)); const [mode, setMode] = useState('upi'); const [err, setErr] = useState('');
  return <Modal title={`Payment for ${inv.learner_name}`} onClose={onClose}><div className="space-y-3"><ErrorMsg>{err}</ErrorMsg><div className="text-sm text-zinc-600">Balance {fmtINR(bal)}. Part payments are fine (for example half on joining).</div><Input type="number" label="Amount" value={amt} onChange={e => setAmt(e.target.value)} />
    <Select label="Mode" value={mode} onChange={e => setMode(e.target.value)}><option value="upi">UPI</option><option value="cash">Cash</option><option value="card">Card</option></Select><Btn className="w-full" onClick={async () => { try { await api(`/invoices/${inv.id}/pay`, { method: 'POST', body: { amount: +amt, mode } }); onDone(+amt >= bal, +amt); } catch (e: any) { setErr(e.message); } }}>Record</Btn></div></Modal>;
}


