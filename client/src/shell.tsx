import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Bell, BadgeCheck, CalendarDays, Car, CornerDownLeft, IndianRupee, BookOpen, LayoutDashboard, LogOut, Mail, Menu, MessageCircle, Moon, Receipt, Search, Sparkles, Sun, UserCog, UserPlus, Users, Wrench, X } from 'lucide-react';
import { api, dtIST } from './api'; import { useAuth, useLiveStatus } from './auth'; import { cx, Kbd, Skeleton } from './ui'; import { Logo, LiveDot } from './brand'; import { Avatar, ThemeToggle, useTheme } from './fx'; import { useToast } from './toast';

export const staffNav: [string, string, any, string?][] = [['/app', 'Dashboard', LayoutDashboard], ['/app/schedule', 'Schedule', CalendarDays], ['/app/planner', 'Smart planner', Sparkles], ['/app/messages', 'Messages', MessageCircle], ['/app/finance', 'Finance', IndianRupee], ['/app/operations', 'Operations', Wrench],
  ['/app/enquiries', 'Enquiries', UserPlus], ['/app/learners', 'Learners', Users], ['/app/courses', 'Courses', BookOpen], ['/app/licences', 'Licences', BadgeCheck], ['/app/fleet', 'Fleet', Car], ['/app/team', 'Team', UserCog], ['/app/billing', 'Billing', Receipt]];

export function StaffShell() {
  const { user, logout } = useAuth(); const nav = useNavigate(); const loc = useLocation(); const toast = useToast();
  const [drawer, setDrawer] = useState(false); const [pal, setPal] = useState(false);
  const [bellTick, setBellTick] = useState(0);
  const live = useLiveStatus(e => { if (e.type === 'notification') setBellTick(t => t + 1); });
  useEffect(() => { setDrawer(false); }, [loc.pathname]);
  useEffect(() => { const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPal(p => !p); } }; addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, []);
  const title = staffNav.find(n => n[0] === loc.pathname)?.[1];
  const side = <>
    <div className="px-4 pb-3 pt-5"><Logo light sub="Driving school" /></div>
    <nav className="flex-1 space-y-0.5 overflow-y-auto px-3 pb-3" aria-label="Main">
      {staffNav.map(([to, l, Icon]) => <NavLink key={to} to={to} end={to === '/app'} className={({ isActive }) => cx('group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-all duration-200', isActive ? 'bg-white/14 text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,.08)]' : 'text-indigo-100/70 hover:translate-x-0.5 hover:bg-white/8 hover:text-white')}>
        {({ isActive }) => <><span className={cx('absolute inset-y-1.5 left-0 w-1 rounded-r-full bg-gradient-to-b from-teal-300 to-brand-300 transition-all duration-300', isActive ? 'opacity-100' : 'scale-y-0 opacity-0')} /><Icon size={17} className={cx('shrink-0 transition-transform duration-200 group-hover:scale-110', isActive && 'text-teal-300')} />{l}</>}</NavLink>)}
    </nav>
    <div className="m-3 rounded-xl bg-white/8 p-3"><div className="flex items-center gap-2.5"><Avatar name={user?.name ?? '?'} size={34} /><div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold text-white">{user?.name}</div><div className="text-[11px] capitalize text-indigo-200/70">{user?.role}</div></div>
      <button onClick={() => { logout(); nav('/'); }} aria-label="Sign out" title="Sign out" className="grid h-8 w-8 place-items-center rounded-lg text-indigo-100/70 transition hover:bg-white/10 hover:text-white active:scale-90"><LogOut size={16} /></button></div></div></>;
  return <div className="flex min-h-screen">
    <aside className="no-print sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-gradient-to-b from-[#1b1760] via-[#17134f] to-[#0d0a33] md:flex">{side}</aside>
    {drawer && <div className="no-print fixed inset-0 z-50 md:hidden" onClick={() => setDrawer(false)}><div className="absolute inset-0 bg-zinc-950/60 backdrop-blur-sm" style={{ animation: 'fade .2s both' }} /><aside className="relative flex h-full w-64 flex-col bg-gradient-to-b from-[#1b1760] to-[#0d0a33]" style={{ animation: 'drawer .28s cubic-bezier(.2,.8,.2,1) both' }} onClick={e => e.stopPropagation()}>{side}</aside></div>}
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="no-print glass sticky top-0 z-30 flex items-center gap-2 border-b border-zinc-200/70 px-3 py-2.5 md:px-6">
        <button onClick={() => setDrawer(true)} aria-label="Open menu" className="grid h-9 w-9 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-700 active:scale-90 md:hidden"><Menu size={18} /></button>
        <div className="mr-auto min-w-0 truncate text-sm font-bold md:hidden">{title ?? 'FirstGear'}</div>
        <button onClick={() => setPal(true)} className="group mr-auto hidden w-full max-w-md items-center gap-3 rounded-lg border border-zinc-200 bg-white px-4 py-3 text-left text-sm text-zinc-400 shadow-[var(--shadow-sm)] transition hover:border-brand-300 hover:shadow-[var(--shadow-md)] md:flex"><Search size={15} /><span className="flex-1">Search learners or jump to a page...</span><span className="flex items-center gap-1.5"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span></button>
        <button onClick={() => setPal(true)} aria-label="Search" className="grid h-9 w-9 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-600 active:scale-90 md:hidden"><Search size={17} /></button>
        <span className="hidden rounded-full border border-zinc-200 bg-white px-2.5 py-1.5 sm:block"><LiveDot on={live} /></span>
        <Bell2 tick={bellTick} toast={toast} /><ThemeToggle />
      </header>
      <main className="min-w-0 flex-1 p-3 md:p-6"><div key={loc.pathname} className="page-in"><Outlet /></div></main>
    </div>
    {pal && <Palette onClose={() => setPal(false)} />}
  </div>;
}

function Bell2({ tick, toast }: { tick: number; toast: ReturnType<typeof useToast> }) {
  const [list, setList] = useState<any[] | null>(null); const [open, setOpen] = useState(false); const [seen, setSeen] = useState(() => +(localStorage.getItem('fg_seen_notif') ?? 0)); const [wig, setWig] = useState(false);
  const ref = useRef<HTMLDivElement>(null); const nav = useNavigate(); const first = useRef(true); const prevMax = useRef(0);
  useEffect(() => { api('/notifications').then(d => { setList(d); const mx = Math.max(0, ...d.map((n: any) => n.id)); if (!first.current && mx > prevMax.current) { setWig(true); setTimeout(() => setWig(false), 900); const n = d[0]; if (n) toast.info(n.message?.slice(0, 120), 'New notification'); } first.current = false; prevMax.current = mx; }).catch(() => setList([])); }, [tick]);
  useEffect(() => { const f = (e: MouseEvent) => { if (open && !ref.current?.contains(e.target as Node)) setOpen(false); }; addEventListener('mousedown', f); return () => removeEventListener('mousedown', f); }, [open]);
  const unread = (list ?? []).filter(n => n.id > seen).length;
  const toggle = () => { setOpen(o => !o); if (!open && list?.length) { const mx = Math.max(...list.map(n => n.id)); setTimeout(() => { setSeen(mx); localStorage.setItem('fg_seen_notif', String(mx)); }, 1500); } };
  return <div ref={ref} className="no-print relative">
    <button onClick={toggle} aria-label={`Notifications, ${unread} unread`} aria-expanded={open} className="relative grid h-9 w-9 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-600 transition hover:border-brand-300 hover:text-brand-600 active:scale-90"><Bell size={17} style={wig ? { animation: 'wiggle .7s' } : undefined} />
      {unread > 0 && <span className="absolute -right-1.5 -top-1.5 grid min-w-[18px] place-items-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-[18px] text-white" style={{ animation: 'pulse-ring 1.6s infinite' }}>{unread > 9 ? '9+' : unread}</span>}</button>
    {open && <div className="absolute right-0 top-11 z-50 w-[min(92vw,380px)] overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-[var(--shadow-lg)]" style={{ animation: 'modal-in .2s both' }}>
      <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2.5"><b className="text-sm">Notifications</b><span className="text-xs text-zinc-500">{unread} new</span></div>
      <ul className="max-h-96 divide-y divide-zinc-100 overflow-auto">{list === null ? <li className="space-y-2 p-4"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></li> : list.length === 0 ? <li className="p-6 text-center text-sm text-zinc-500">Nothing yet</li> : list.slice(0, 8).map(n => <li key={n.id} className="flex gap-3 px-4 py-2.5 text-sm transition hover:bg-zinc-50"><span className={cx('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.id > seen ? 'bg-brand-500' : 'bg-zinc-300')} /><div className="min-w-0"><div className="line-clamp-2 text-zinc-800">{n.message}</div><div className="mt-0.5 text-[11px] text-zinc-500">{n.learner_name ?? n.to_role ?? n.kind} · {dtIST(n.created_at)}</div></div></li>)}</ul>
      <button onClick={() => { setOpen(false); nav('/app/outbox'); }} className="w-full border-t border-zinc-100 px-4 py-2.5 text-center text-sm font-semibold text-brand-600 transition hover:bg-brand-50">View all messages</button></div>}</div>;
}

function Palette({ onClose }: { onClose: () => void }) {
  const nav = useNavigate(); const { logout } = useAuth(); const { dark, toggle } = useTheme(); const [q, setQ] = useState(''); const [learners, setLearners] = useState<any[]>([]); const [i, setI] = useState(0); const inp = useRef<HTMLInputElement>(null);
  useEffect(() => { inp.current?.focus(); const p = document.body.style.overflow; document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = p; }; }, []);
  useEffect(() => { if (q.trim().length < 2) { setLearners([]); return; } let dead = false; const h = setTimeout(() => api('/learners?search=' + encodeURIComponent(q.trim())).then(d => !dead && setLearners(d.slice(0, 6))).catch(() => {}), 180); return () => { dead = true; clearTimeout(h); }; }, [q]);
  const items = useMemo(() => {
    const s = q.trim().toLowerCase();
    const pages = staffNav.filter(n => !s || n[1].toLowerCase().includes(s)).map(([to, l, Icon]) => ({ key: to, label: l, hint: 'Page', Icon, run: () => nav(to) }));
    const acts = [{ key: 'theme', label: dark ? 'Switch to light mode' : 'Switch to dark mode', hint: 'Action', Icon: dark ? Sun : Moon, run: toggle }, { key: 'out', label: 'Sign out', hint: 'Action', Icon: LogOut, run: () => { logout(); nav('/'); } }].filter(a => !s || a.label.toLowerCase().includes(s));
    const ls = learners.map(l => ({ key: 'l' + l.id, label: l.name, hint: `${l.phone ?? ''}${l.course_code ? ' · ' + l.course_code : ''}`, Icon: Users, run: () => nav('/app/learners/' + l.id) }));
    return [...ls, ...pages, ...acts];
  }, [q, learners, dark]);
  useEffect(() => setI(0), [q, learners.length]);
  const go = (k: number) => { const it = items[k]; if (it) { onClose(); it.run(); } };
  const key = (e: React.KeyboardEvent) => { if (e.key === 'Escape') onClose(); else if (e.key === 'ArrowDown') { e.preventDefault(); setI(x => (x + 1) % Math.max(1, items.length)); } else if (e.key === 'ArrowUp') { e.preventDefault(); setI(x => (x - 1 + items.length) % Math.max(1, items.length)); } else if (e.key === 'Enter') go(i); };
  useEffect(() => { document.getElementById('pal-' + i)?.scrollIntoView({ block: 'nearest' }); }, [i]);
  return <div className="no-print fixed inset-0 z-[120] flex items-start justify-center bg-zinc-950/55 p-3 pt-[12vh] backdrop-blur-sm" style={{ animation: 'fade .15s both' }} onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div role="dialog" aria-modal="true" aria-label="Command palette" className="w-full max-w-xl overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-[var(--shadow-lg)]" style={{ animation: 'modal-in .22s cubic-bezier(.2,.9,.3,1.1) both' }} onKeyDown={key}>
      <div className="flex items-center gap-4 border-b border-zinc-100 px-6 py-3"><Search size={18} className="shrink-0 text-brand-500" /><input ref={inp} value={q} onChange={e => setQ(e.target.value)} placeholder="Type a page, or a learner's name or phone..." aria-label="Search" className="!border-0 !bg-transparent !px-2 !py-3 text-sm !shadow-none !outline-none !ring-0 focus:!border-0 focus:!shadow-none focus:!outline-none focus:!ring-0" style={{ flex: 1 }} /><button onClick={onClose} aria-label="Close" className="shrink-0 pl-2"><Kbd>Esc</Kbd></button></div>
      <ul className="max-h-[50vh] space-y-1 overflow-auto p-3" role="listbox">{items.length === 0 && <li className="p-6 text-center text-sm text-zinc-500">No matches</li>}
        {items.map((it, k) => <li key={it.key} id={'pal-' + k} role="option" aria-selected={k === i} onMouseMove={() => setI(k)} onClick={() => go(k)} className={cx('flex cursor-pointer items-center gap-4 rounded-lg px-4 py-3 text-sm transition-colors', k === i ? 'bg-brand-50 text-brand-800' : 'text-zinc-700')}>
          <span className={cx('grid h-7 w-7 place-items-center rounded-md', k === i ? 'bg-brand-600 text-white' : 'bg-zinc-100 text-zinc-500')}><it.Icon size={15} /></span><span className="flex-1 font-medium">{it.label}</span><span className="pl-4 pr-2 text-xs text-zinc-400">{it.hint}</span><span className="grid w-5 shrink-0 place-items-center">{k === i && <CornerDownLeft size={14} className="text-brand-500" />}</span></li>)}</ul>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-zinc-100 bg-zinc-50 px-6 py-3.5 text-xs text-zinc-500"><span className="flex items-center gap-2"><span className="flex gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd></span>navigate</span><span className="flex items-center gap-2"><Kbd>Enter</Kbd>open</span><span className="ml-auto flex items-center gap-2"><span className="flex gap-1.5"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span>toggle</span></div></div></div>;
}


