import { createPortal } from 'react-dom';
import { useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes, type InputHTMLAttributes } from 'react';
import { AlertTriangle, Inbox, X } from 'lucide-react';
import { AnimatedValue } from './fx';
export const cx = (...a: (string | false | null | undefined)[]) => a.filter(Boolean).join(' ');

export const Card = ({ title, action, children, className, icon, lift }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; icon?: ReactNode; lift?: boolean }) => (
  <section className={cx('rise overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-[var(--shadow-sm)] transition-shadow hover:shadow-[var(--shadow-md)]', lift && 'card-lift', className)}>
    {(title || action) && <header className="flex items-center justify-between gap-2 border-b border-zinc-100 bg-gradient-to-r from-zinc-50 to-white px-4 py-2.5"><h3 className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.08em] text-zinc-500">{icon && <span className="text-brand-500">{icon}</span>}{title}</h3>{action}</header>}
    <div className="p-4">{children}</div>
  </section>
);

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'solid' | 'outline' | 'ghost' | 'danger' | 'soft' | 'accent'; size?: 'sm' | 'md' | 'lg' };
export const Btn = ({ variant = 'solid', size = 'md', className, ...p }: BtnProps) => (
  <button {...p} className={cx('inline-flex select-none items-center justify-center gap-1.5 rounded-lg border font-semibold transition-all duration-150 active:scale-[0.96] active:duration-75 disabled:pointer-events-none disabled:opacity-40 focus-visible:shadow-[var(--ring)]',
    size === 'sm' ? 'px-2.5 py-1 text-xs' : size === 'lg' ? 'px-5 py-3 text-base' : 'px-3.5 py-1.5 text-sm',
    variant === 'solid' && 'border-transparent bg-[image:var(--brand-grad)] text-white shadow-[0_1px_2px_rgba(79,70,229,.4),0_4px_12px_-2px_rgba(99,102,241,.45)] hover:-translate-y-px hover:bg-[image:var(--brand-grad-hover)] hover:shadow-[0_6px_18px_-2px_rgba(99,102,241,.6)]',
    variant === 'accent' && 'border-transparent bg-gradient-to-br from-teal-500 to-emerald-500 text-white shadow-[0_4px_12px_-2px_rgba(20,184,166,.5)] hover:-translate-y-px hover:brightness-110',
    variant === 'outline' && 'border-zinc-300 bg-white text-zinc-800 hover:-translate-y-px hover:border-brand-400 hover:bg-brand-50 hover:text-brand-700 hover:shadow-[var(--shadow-sm)]',
    variant === 'soft' && 'border-transparent bg-brand-50 text-brand-700 hover:bg-brand-100',
    variant === 'ghost' && 'border-transparent text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900',
    variant === 'danger' && 'border-transparent bg-gradient-to-br from-red-500 to-rose-600 text-white shadow-[0_4px_12px_-2px_rgba(239,68,68,.45)] hover:-translate-y-px hover:brightness-110', className)} />
);
const field = 'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm shadow-[var(--shadow-sm)] placeholder:text-zinc-400 hover:border-zinc-400 disabled:opacity-50';
export const Input = ({ label, className, ...p }: InputHTMLAttributes<HTMLInputElement> & { label?: string }) => (
  <label className="block text-xs text-zinc-600">{label && <span className="mb-1 block font-semibold">{label}</span>}
    <input {...p} className={cx(field, className)} /></label>
);
export const Select = ({ label, children, className, ...p }: React.SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) => (
  <label className="block text-xs text-zinc-600">{label && <span className="mb-1 block font-semibold">{label}</span>}
    <select {...p} className={cx(field, 'py-2', className)}>{children}</select></label>
);
const tone: Record<string, string> = { green: 'bg-emerald-50 text-emerald-700 border-emerald-200', red: 'bg-red-50 text-red-700 border-red-200', amber: 'bg-amber-50 text-amber-700 border-amber-200', blue: 'bg-sky-50 text-sky-700 border-sky-200', gray: 'bg-zinc-100 text-zinc-600 border-zinc-200', dark: 'bg-brand-600 text-white border-transparent', violet: 'bg-brand-50 text-brand-700 border-brand-200' };
const dotTone: Record<string, string> = { green: 'bg-emerald-500', red: 'bg-red-500', amber: 'bg-amber-500', blue: 'bg-sky-500', gray: 'bg-zinc-400', dark: 'bg-white', violet: 'bg-brand-500' };
export const Badge = ({ t = 'gray', children }: { t?: keyof typeof tone; children: ReactNode }) => <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-none', tone[t])}><i className={cx('h-1.5 w-1.5 rounded-full', dotTone[t])} />{children}</span>;

const accents: Record<string, string> = { indigo: 'from-indigo-600 via-indigo-600 to-violet-600', teal: 'from-teal-600 to-emerald-500', amber: 'from-amber-500 to-orange-500', rose: 'from-rose-500 to-pink-600', violet: 'from-violet-600 to-fuchsia-500', sky: 'from-sky-500 to-indigo-500', plain: '' };
export const Stat = ({ label, value, sub, icon, accent = 'plain' }: { label: string; value: ReactNode; sub?: ReactNode; icon?: ReactNode; accent?: 'indigo' | 'teal' | 'amber' | 'rose' | 'violet' | 'sky' | 'plain' }) => {
  const g = accent !== 'plain';
  return <div className={cx('rise group relative overflow-hidden rounded-xl border p-4 transition duration-200 hover:-translate-y-0.5', g ? cx('border-transparent bg-gradient-to-br text-white shadow-[var(--shadow-md)] hover:shadow-[var(--shadow-lg)]', accents[accent]) : 'border-zinc-200 bg-white shadow-[var(--shadow-sm)] hover:shadow-[var(--shadow-md)]')}>
    {g && <><div className="pointer-events-none absolute -right-6 -top-8 h-24 w-24 rounded-full bg-white/15 transition-transform duration-500 group-hover:scale-125" /><div className="pointer-events-none absolute -bottom-10 right-6 h-20 w-20 rounded-full bg-white/10" /></>}
    <div className="relative flex items-start justify-between gap-2"><div className={cx('text-[11px] font-bold uppercase tracking-[0.08em]', g ? 'text-white/80' : 'text-zinc-500')}>{label}</div>{icon && <span className={cx('grid h-7 w-7 place-items-center rounded-lg', g ? 'bg-white/20' : 'bg-brand-50 text-brand-600')}>{icon}</span>}</div>
    <div className="relative mt-2 text-2xl font-extrabold tabular-nums tracking-tight"><AnimatedValue value={value} /></div>
    {sub && <div className={cx('relative mt-0.5 text-xs', g ? 'text-white/75' : 'text-zinc-500')}>{sub}</div>}
  </div>;
};
export const Progress = ({ value, max, tone: t }: { value: number; max: number; tone?: string }) => {
  const [on, setOn] = useState(false); useEffect(() => { const id = requestAnimationFrame(() => setOn(true)); return () => cancelAnimationFrame(id); }, []);
  const pct = Math.min(100, (value / Math.max(1, max)) * 100);
  return <div className="h-2 w-full overflow-hidden rounded-full bg-zinc-200" role="progressbar" aria-valuenow={value} aria-valuemax={max}><div className={cx('h-2 rounded-full transition-[width] duration-1000 ease-out', t ?? 'bg-gradient-to-r from-brand-500 to-violet-500')} style={{ width: on ? `${pct}%` : '0%' }} /></div>;
};
export const Empty = ({ children, icon }: { children: ReactNode; icon?: ReactNode }) => <div className="rounded-xl border border-dashed border-zinc-300 bg-zinc-50/60 p-8 text-center text-sm text-zinc-500"><div className="mx-auto mb-2 grid h-10 w-10 place-items-center rounded-full bg-brand-50 text-brand-500">{icon ?? <Inbox size={18} />}</div>{children}</div>;
export const ErrorMsg = ({ children }: { children?: ReactNode }) => children ? <div role="alert" className="pop flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><div>{children}</div></div> : null;
export const Skeleton = ({ className }: { className?: string }) => <div className={cx('skeleton', className ?? 'h-4 w-full')} />;
/** Skeleton shimmer placeholder (replaces the old plain "Loading..." text). */
export const Spinner = () => <div className="space-y-4 p-1" role="status" aria-label="Loading"><div className="skeleton h-7 w-56" /><div className="grid grid-cols-2 gap-3 md:grid-cols-4"><div className="skeleton h-24" /><div className="skeleton h-24" /><div className="skeleton h-24" /><div className="skeleton h-24" /></div><div className="skeleton h-56" /><div className="skeleton h-32" /></div>;

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const f = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', f); const prev = document.body.style.overflow; document.body.style.overflow = 'hidden'; ref.current?.focus(); return () => { removeEventListener('keydown', f); document.body.style.overflow = prev; }; }, []);
  return createPortal(<div className="no-print fixed inset-0 z-50 overflow-y-auto bg-zinc-950/55 backdrop-blur-sm" style={{ animation: 'fade .2s both' }} onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div className="flex min-h-full items-start justify-center p-3 sm:items-center sm:p-4" onMouseDown={e => e.target === e.currentTarget && onClose()}>
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title} className={cx('my-auto w-full rounded-t-2xl border border-zinc-200 bg-white shadow-[var(--shadow-lg)] outline-none sm:rounded-2xl', wide ? 'max-w-3xl' : 'max-w-md')} style={{ animation: 'modal-in .28s cubic-bezier(.2,.8,.2,1) both' }}>
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-zinc-100 bg-white/90 px-5 py-3 backdrop-blur"><h3 className="font-bold tracking-tight">{title}</h3><button onClick={onClose} aria-label="Close" className="grid h-8 w-8 place-items-center rounded-lg text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-900 active:scale-90"><X size={16} /></button></div>
      <div className="p-5">{children}</div></div></div></div>, document.body);
}
export const Table = ({ head, children }: { head: ReactNode[]; children: ReactNode }) => (
  <div className="-mx-1 overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="border-b border-zinc-200 text-[11px] uppercase tracking-[0.07em] text-zinc-500">{head.map((h, i) => <th key={i} className="whitespace-nowrap px-2.5 py-2 font-bold">{h}</th>)}</tr></thead><tbody className="[&>tr]:border-b [&>tr]:border-zinc-100 [&>tr]:transition-colors [&>tr:hover]:bg-brand-50/60 [&>tr:last-child]:border-0 [&_td]:px-2.5 [&_td]:py-2.5">{children}</tbody></table></div>
);
/** Animated segmented control / tabs with a sliding pill. */
export function Segmented<T extends string>({ options, value, onChange, size = 'md', className, onDark }: { options: readonly (readonly [T, ReactNode])[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'md'; className?: string; onDark?: boolean }) {
  const i = Math.max(0, options.findIndex(o => o[0] === value));
  return <div role="tablist" className={cx('no-print relative inline-grid rounded-xl bg-zinc-100 p-1', className)} style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0,1fr))` }}>
    <span aria-hidden className="absolute bottom-1 top-1 rounded-lg bg-white shadow-[var(--shadow-md)] transition-all duration-300 ease-[cubic-bezier(.3,1.3,.5,1)]" style={{ width: `calc((100% - 8px) / ${options.length})`, left: `calc(4px + ${i} * (100% - 8px) / ${options.length})` }} />
    {options.map(([k, l]) => <button key={k} role="tab" aria-selected={k === value} onClick={() => onChange(k)} className={cx('relative z-10 whitespace-nowrap rounded-lg font-semibold transition-colors', size === 'sm' ? 'px-3 py-1 text-xs' : 'px-4 py-1.5 text-sm', k === value ? 'text-brand-700' : onDark ? 'text-white/80 hover:text-white' : 'text-zinc-500 hover:text-zinc-800')}>{l}</button>)}</div>;
}
export const Kbd = ({ children }: { children: ReactNode }) => <kbd className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 font-sans text-[11px] font-semibold text-zinc-500 shadow-[0_1px_0_var(--line)]">{children}</kbd>;
export const PageHeader = ({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) => <div className="flex flex-wrap items-end gap-3"><div className="mr-auto"><h1 className="text-xl font-extrabold tracking-tight">{title}</h1>{sub && <div className="mt-0.5 text-sm text-zinc-500">{sub}</div>}</div>{children}</div>;
export const statusTone = (s: string): keyof typeof tone => ({ completed: 'green', scheduled: 'blue', in_progress: 'amber', cancelled: 'gray', late_cancelled: 'red', no_show: 'red', needs_reschedule: 'red', paid: 'green', part_paid: 'amber', issued: 'red', available: 'green', in_service: 'amber', broken_down: 'red', new: 'blue', contacted: 'amber', converted: 'green', lost: 'gray', trial_booked: 'violet' } as any)[s] ?? 'gray';

