import { Gauge } from 'lucide-react';
import { cx } from './ui';

export function LogoMark({ size = 32 }: { size?: number }) {
  return <span className="relative inline-grid shrink-0 place-items-center rounded-xl bg-[image:var(--brand-grad)] text-white shadow-[0_4px_14px_-2px_rgba(99,102,241,.6)]" style={{ width: size, height: size }}><Gauge size={size * 0.58} strokeWidth={2.4} /></span>;
}
export function Logo({ className, light, sub }: { className?: string; light?: boolean; sub?: string }) {
  return <span className={cx('inline-flex items-center gap-2.5', className)}><LogoMark /><span className="leading-tight"><span className={cx('block text-[15px] font-extrabold tracking-tight', light ? 'text-white' : 'text-zinc-900')}>FirstGear</span>{sub && <span className={cx('block text-[10px] font-semibold uppercase tracking-[0.12em]', light ? 'text-white/60' : 'text-zinc-500')}>{sub}</span>}</span></span>;
}
export function LiveDot({ on, label = true }: { on: boolean; label?: boolean }) {
  return <span className="inline-flex items-center gap-1.5 text-xs font-semibold" title={on ? 'Live updates connected' : 'Reconnecting...'}>
    <span className={cx('live-dot relative h-2 w-2 rounded-full', on ? 'bg-emerald-500' : 'bg-amber-500')} />{label && <span className={on ? 'text-emerald-600' : 'text-amber-600'}>{on ? 'Live' : 'Offline'}</span>}</span>;
}
