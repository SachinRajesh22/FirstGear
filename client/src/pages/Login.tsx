import { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { ArrowLeft, Lock, Mail, CheckCircle2, User, School, ShieldCheck, Users, Car, GraduationCap, Eye, EyeOff } from 'lucide-react';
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

type RoleKey = 'admin' | 'staff' | 'instructor' | 'learner';
const ROLES: { key: RoleKey; label: string; icon: any; tone: string }[] = [
  { key: 'admin', label: 'Admin', icon: ShieldCheck, tone: 'from-indigo-500 to-violet-500' },
  { key: 'staff', label: 'Staff', icon: Users, tone: 'from-sky-500 to-indigo-500' },
  { key: 'instructor', label: 'Instructor', icon: Car, tone: 'from-teal-500 to-emerald-500' },
  { key: 'learner', label: 'Learner', icon: GraduationCap, tone: 'from-amber-500 to-orange-500' },
];

export default function Login() {
  const { login } = useAuth();
  const nav = useNavigate();
  const [needsSetup, setNeedsSetup] = useState<boolean | null>(null);
  const [f, setF] = useState({ school_name: '', name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState<RoleKey>(() => {
    const r = localStorage.getItem('fg_last_role') as RoleKey | null;
    return r && ROLES.some(x => x.key === r) ? r : 'admin';
  });
  const [show, setShow] = useState(false);
  const cur = ROLES.find(r => r.key === role)!;
  const pick = (k: RoleKey) => { setRole(k); setErr(''); localStorage.setItem('fg_last_role', k); };
  const onKeys = (e: React.KeyboardEvent) => {
    const i = ROLES.findIndex(r => r.key === role);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); pick(ROLES[(i + 1) % ROLES.length].key); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); pick(ROLES[(i + ROLES.length - 1) % ROLES.length].key); }
  };

  // A brand-new system has no users: the first visitor creates the admin account.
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
        : await api('/auth/login', { method: 'POST', body: { email: f.email, password: f.password, role } });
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
              {needsSetup ? 'Create the admin account. You can add staff and instructors afterwards.' : 'Choose how you want to sign in'}
            </div>
          </div>

          {needsSetup === false && (
            <div role="radiogroup" aria-label="Sign in as" onKeyDown={onKeys} className="grid grid-cols-2 gap-2">
              {ROLES.map(r => {
                const on = r.key === role; const Icon = r.icon;
                return (
                  <button
                    key={r.key}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    tabIndex={on ? 0 : -1}
                    onClick={() => pick(r.key)}
                    className={`group relative flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition duration-200 active:scale-95 ${on ? 'border-brand-600 bg-brand-50 shadow-sm ring-1 ring-brand-600' : 'border-zinc-200 bg-white hover:-translate-y-0.5 hover:border-zinc-300 hover:shadow-sm'}`}
                  >
                    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-gradient-to-br text-white shadow transition-transform duration-200 ${r.tone} ${on ? 'scale-110 -rotate-3' : 'opacity-80 group-hover:scale-105'}`}>
                      <Icon size={17} />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-bold leading-tight">{r.label}</span>
                    </span>
                    {on && <CheckCircle2 size={15} className="absolute right-2 top-2 text-brand-600" style={{ animation: 'pop .25s both' }} />}
                  </button>
                );
              })}
            </div>
          )}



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
                  type={show && !needsSetup ? 'text' : 'password'}
                  className="!pl-9 !pr-10"
                  value={f.password}
                  onChange={set('password')}
                  required
                  minLength={needsSetup ? 8 : 1}
                />
                {!needsSetup && (
                  <button type="button" onClick={() => setShow(s => !s)} aria-label={show ? 'Hide password' : 'Show password'} className="absolute bottom-[9px] right-3 text-zinc-400 transition hover:text-zinc-700">
                    {show ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                )}
              </FieldIcon>
              <Btn size="lg" className="w-full" disabled={busy}>
                {busy ? 'Please wait...' : needsSetup ? 'Create admin account' : `Sign in as ${cur.label}`}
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
