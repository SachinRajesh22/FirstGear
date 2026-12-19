import { useState } from 'react'; import { api, dIST, fmtINR, dtIST } from '../api'; import { useLoad, useLive } from '../auth'; import { Btn, Card, Badge, Input, Select, Empty, Modal, Table, ErrorMsg, Spinner, statusTone, PageHeader } from '../ui'; import { useToast, useConfirm } from '../toast'; import { Car, Wrench, CheckCircle2, FileWarning } from 'lucide-react';
export default function Fleet() {
  const { data, reload } = useLoad(() => api('/vehicles')); const [adding, setAdding] = useState(false); const toast = useToast(); const ask = useConfirm(); const [fixing, setFixing] = useState<any>(null); const [cost, setCost] = useState('0');
  useLive(e => e.type === 'breakdown' && reload());
  if (!data) return <Spinner />; const soon = (d: string) => d && new Date(d).getTime() - Date.now() < 14 * 864e5;
  const brk = async (v: any) => { if (!(await ask({ title: `Report ${v.label} as broken down?`, message: 'Its upcoming lessons will move to other cars.', confirmText: 'Report breakdown', danger: true }))) return; const r = await api(`/vehicles/${v.id}/breakdown`, { method: 'POST', body: { description: 'Reported from fleet page' } }); toast.warn(`${v.label}: ${r.moved.length} lessons moved to other cars, ${r.unresolved.length} need rescheduling. Learners notified.`, 'Breakdown reported'); reload(); };
  const fix = async () => { try { await api(`/vehicles/${fixing.id}/resolve`, { method: 'POST', body: { cost: +cost || 0 } }); toast.success(`${fixing.label} is back in service`); setFixing(null); reload(); } catch (e: any) { toast.error(e.message); } };
  return <div className="space-y-4"><div className="flex items-center"><h1 className="mr-auto text-xl font-extrabold tracking-tight">Fleet</h1><Btn size="sm" className="ml-2" onClick={() => setAdding(true)}>Add vehicle</Btn></div>
    
    {!data.length && <Empty>No vehicles yet. Add your first car or scooter so lessons can be scheduled.</Empty>}
    <Card><Table head={['Vehicle', 'Reg', 'Status', 'Insurance', 'Service due', 'Breakdowns', 'Running cost', '']}>{data.map((v: any) => <tr key={v.id}><td className="font-medium">{v.label}</td><td className="text-xs">{v.reg_no}</td><td><Badge t={statusTone(v.status)}>{v.status.replace('_', ' ')}</Badge></td>
      <td className={soon(v.insurance_expiry) ? 'font-medium text-red-700' : ''}>{dIST(v.insurance_expiry)}</td><td className={soon(v.next_service_on) ? 'font-medium text-amber-700' : ''}>{dIST(v.next_service_on)}</td><td>{v.breakdown_count >= 3 ? <Badge t="red">{v.breakdown_count} repeat</Badge> : v.breakdown_count}</td><td>{fmtINR(v.total_cost)}</td>
      <td className="text-right">{v.status === 'available' ? <Btn size="sm" variant="outline" onClick={() => brk(v)}>Report breakdown</Btn> : <Btn size="sm" variant="outline" onClick={() => { setCost('0'); setFixing(v); }}>Back in service</Btn>}</td></tr>)}</Table></Card>
    
    {fixing && <Modal title={`Back in service: ${fixing.label}`} onClose={() => setFixing(null)}><div className="space-y-3"><Input type="number" min={0} label="Repair cost in rupees" value={cost} onChange={e => setCost(e.target.value)} autoFocus /><Btn className="w-full" onClick={fix}>Mark available</Btn></div></Modal>}{adding && <VehicleModal onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); }} />}</div>;
}
function VehicleModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ label: '', reg_no: '', type: 'car', transmission: 'manual', insurance_expiry: '', puc_expiry: '', next_service_on: '', odometer_km: '0' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api('/vehicles', { method: 'POST', body: { ...f, odometer_km: +f.odometer_km || 0 } });
      toast.success(`${f.label} added`);
      onDone();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Add vehicle" onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <ErrorMsg>{err}</ErrorMsg>
        <div className="grid grid-cols-2 gap-3">
          <Input label="Name shown in the app" placeholder="Car 1" value={f.label} onChange={set('label')} required autoFocus />
          <Input label="Registration number" value={f.reg_no} onChange={set('reg_no')} required minLength={4} />
          <Select label="Type" value={f.type} onChange={set('type')}>
            <option value="car">Car</option>
            <option value="scooter">Scooter</option>
          </Select>
          <Select label="Transmission" value={f.transmission} onChange={set('transmission')}>
            <option value="manual">Manual</option>
            <option value="automatic">Automatic</option>
          </Select>
          <Input label="Insurance expiry" type="date" value={f.insurance_expiry} onChange={set('insurance_expiry')} />
          <Input label="PUC expiry" type="date" value={f.puc_expiry} onChange={set('puc_expiry')} />
          <Input label="Next service on" type="date" value={f.next_service_on} onChange={set('next_service_on')} />
          <Input label="Odometer (km)" type="number" min={0} value={f.odometer_km} onChange={set('odometer_km')} />
        </div>
        <Btn className="w-full" disabled={busy}>
          {busy ? 'Saving...' : 'Add vehicle'}
        </Btn>
      </form>
    </Modal>
  );
}
