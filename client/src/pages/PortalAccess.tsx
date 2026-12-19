import { useState } from 'react';
import { api } from '../api';
import { Badge, Btn, Card, ErrorMsg, Input, Modal } from '../ui';
import { useToast } from '../toast';

/** Staff create the learner's (or a parent's) portal login from the learner profile. */
export default function PortalAccess({ learner, onChange }: { learner: any; onChange: () => void }) {
  const toast = useToast();
  const [who, setWho] = useState<'learner' | 'parent' | null>(null);
  const [f, setF] = useState({ email: learner.email ?? '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const open = (w: 'learner' | 'parent') => {
    setF({ email: w === 'learner' ? learner.email ?? '' : '', password: '' });
    setErr('');
    setWho(w);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api(`/learners/${learner.id}/account`, { method: 'POST', body: { who, ...f } });
      toast.success('Login created', 'Share the email and password with them');
      setWho(null);
      onChange();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Portal access">
      <div className="space-y-2 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span>Learner login</span>
          {learner.user_id ? (
            <Badge t="green">Created</Badge>
          ) : (
            <Btn size="sm" variant="outline" onClick={() => open('learner')}>
              Create login
            </Btn>
          )}
        </div>
      </div>
      {who && (
        <Modal title={who === 'learner' ? 'Create learner login' : 'Create parent login'} onClose={() => setWho(null)}>
          <form className="space-y-3" onSubmit={save}>
            <ErrorMsg>{err}</ErrorMsg>
            <Input label="Email" type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} required autoFocus />
            <Input label="Password (min 8 characters)" type="password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required minLength={8} />
            <Btn className="w-full" disabled={busy}>
              {busy ? 'Saving...' : 'Create login'}
            </Btn>
          </form>
        </Modal>
      )}
    </Card>
  );
}
