import { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, Lock, Mail, CheckCircle2, User, School } from 'lucide-react';
import { api } from '../api';
import { useAuth } from '../auth';
import { Btn, Input, ErrorMsg } from '../ui';
import { home } from '../App';
import { Logo } from '../brand';
import { ThemeToggle } from '../fx';

const FEATURES = [
  'Live schedule that re-plans around sick days and breakdowns',
  'A 1 to 10 evaluation after every lesson, visible to the learner',
  'Instant payments, GST invoices and RTO tracking',
];

export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [f, setF] = useState({ school_name: '', name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // A brand-new system has no users: the first visitor creates the owner account.
  useEffect(() => {
    api('/setup/status')
      .then(r => setNeedsSetup(r.needsSetup))
      .catch(() => setNeedsSetup(false));
  }, []);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = needsSetup
        ? await api('/setup', { method: 'POST', body: f })
        : await api('/auth/login', { method: 'POST', body: { email: f.email, password: f.password } });
      login(r.token, r.user);
      nav(home(r.user.role));
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid min-h-screen md:grid-cols-[1.05fr_1fr]">
      {/* Left: brand panel (hidden on phones) */}
      <div className="relative hidden overflow-hidden bg-[image:var(--hero-grad)] p-10 text-white md:flex md:flex-col">
        <div
          className="pointer-events-none absolute -left-16 bottom-10 h-72 w-72 rounded-full bg-teal-400/25 blur-3xl"
          style={{ animation: 'float 9s ease-in-out infinite' }}
        />
        <div
          className="pointer-events-none absolute -right-16 top-10 h-72 w-72 rounded-full bg-fuchsia-400/25 blur-3xl"
          style={{ animation: 'float 12s ease-in-out infinite' }}
        />
        <Logo light sub="Driving school" />
        <div className="relative my-auto max-w-md">
          <h1 className="text-4xl font-extrabold leading-tight tracking-tight">
            Every lesson, <span className="grad-text">one smooth drive.</span>
          </h1>
          <p className="mt-3 text-white/75">
            Schedules, learners, licences, billing and live progress for the whole school, in one place.
          </p>
          <ul className="mt-6 space-y-2.5 text-sm">
            {FEATURES.map((t, i) => (
              <li key={t} className="rise flex items-center gap-2.5" style={{ animationDelay: `${300 + i * 120}ms` }}>
                <CheckCircle2 size={17} className="shrink-0 text-teal-300" />
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative text-xs text-white/50">© FirstGear Driving School</div>
      </div>

      {/* Right: sign-in or first-run setup */}
      <div className="relative flex items-center justify-center p-5">
        <div className="absolute right-4 top-4 flex items-center gap-2">
          <ThemeToggle />
        </div>
        <Link
          to="/"
          className="absolute left-4 top-4 inline-flex items-center gap-1 text-sm font-semibold text-zinc-500 transition hover:text-brand-600"
        >
          <ArrowLeft size={14} />
          Home
        </Link>

        <div className="page-in w-full max-w-sm space-y-5">
          <div className="md:hidden">
            <Logo sub="Driving school" />
          </div>
          <div>
            <h2 className="text-2xl font-extrabold tracking-tight">{needsSetup ? 'Set up your school' : 'Welcome back'}</h2>
            <div className="text-sm text-zinc-500">
              {needsSetup ? 'Create the owner account. You can add staff and instructors afterwards.' : 'Sign in to continue'}
            </div>
          </div>

          <ErrorMsg>{err}</ErrorMsg>

          {needsSetup !== null && (
            <form className="space-y-3" onSubmit={submit}>
              {needsSetup && (
                <>
                  <FieldIcon icon={<School size={15} />}>
                    <Input label="School name" className="!pl-9" value={f.school_name} onChange={set('school_name')} required minLength={2} />
                  </FieldIcon>
                  <FieldIcon icon={<User size={15} />}>
                    <Input label="Your name" className="!pl-9" value={f.name} onChange={set('name')} required minLength={2} />
                  </FieldIcon>
                </>
              )}
              <FieldIcon icon={<Mail size={15} />}>
                <Input label="Email" type="email" className="!pl-9" value={f.email} onChange={set('email')} required />
              </FieldIcon>
              <FieldIcon icon={<Lock size={15} />}>
                <Input
                  label={needsSetup ? 'Password (at least 8 characters)' : 'Password'}
                  type="password"
                  className="!pl-9"
                  value={f.password}
                  onChange={set('password')}
                  required
                  minLength={needsSetup ? 8 : 1}
                />
              </FieldIcon>
              <Btn size="lg" className="w-full" disabled={busy}>
                {busy ? 'Please wait...' : needsSetup ? 'Create owner account' : 'Sign in'}
              </Btn>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

/** Input with a leading icon. */
function FieldIcon({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute bottom-[11px] left-3 text-zinc-400">{icon}</span>
      {children}
    </div>
  );
}
