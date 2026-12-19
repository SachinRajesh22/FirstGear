import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Moon, Sun } from 'lucide-react';

export const prefersReducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Animated number: eases from the previous value to the new one. */
export function CountUp({ value, duration = 900, decimals = 0, format }: { value: number; duration?: number; decimals?: number; format?: (n: number) => string }) {
  const [n, setN] = useState(prefersReducedMotion() ? value : 0); const from = useRef(prefersReducedMotion() ? value : 0);
  useEffect(() => {
    if (prefersReducedMotion()) { setN(value); return; }
    const a = from.current, t0 = performance.now(); let raf = 0;
    const tick = (t: number) => { const p = Math.min(1, (t - t0) / duration); const e = 1 - Math.pow(1 - p, 4); const v = a + (value - a) * e; from.current = v; setN(v); if (p < 1) raf = requestAnimationFrame(tick); };
    raf = requestAnimationFrame(tick); return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  const shown = decimals ? n.toFixed(decimals) : format ? format(Math.round(n)) : Math.round(n).toLocaleString('en-IN');
  return <span className="tabular-nums">{decimals && format ? format(+n.toFixed(decimals)) : shown}</span>;
}

/** Animates numbers inside strings such as "₹12,400", "63%" or "17.5". Anything else renders untouched. */
export function AnimatedValue({ value }: { value: ReactNode }) {
  if (typeof value === 'number') return <CountUp value={value} decimals={Number.isInteger(value) ? 0 : 1} />;
  if (typeof value === 'string') {
    const m = value.match(/^(\D*?)(-?[\d,]+(?:\.\d+)?)(\D*)$/);
    if (m) { const num = parseFloat(m[2].replace(/,/g, '')); const dec = (m[2].split('.')[1] ?? '').length; if (!isNaN(num)) return <>{m[1]}<CountUp value={num} decimals={dec} format={m[2].includes(',') || num >= 1000 ? n => n.toLocaleString('en-IN') : undefined} />{m[3]}</>; }
  }
  return <>{value}</>;
}

/** Circular progress ring with centred content. */
export function ProgressRing({ value, max = 100, size = 88, stroke = 9, color = '#6366f1', color2 = '#a855f7', children, label }: { value: number; max?: number; size?: number; stroke?: number; color?: string; color2?: string; children?: ReactNode; label?: string }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r; const pct = Math.max(0, Math.min(1, value / Math.max(1e-9, max)));
  const [p, setP] = useState(0); useEffect(() => { const id = requestAnimationFrame(() => setP(pct)); return () => cancelAnimationFrame(id); }, [pct]);
  const gid = useRef('g' + Math.random().toString(36).slice(2, 8)).current;
  return <div className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }} role="img" aria-label={label ?? `${Math.round(pct * 100)}%`}>
    <svg width={size} height={size} className="-rotate-90"><defs><linearGradient id={gid} x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor={color} /><stop offset="100%" stopColor={color2} /></linearGradient></defs>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="currentColor" strokeWidth={stroke} className="text-zinc-200" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={`url(#${gid})`} strokeWidth={stroke} strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - p)} style={{ transition: 'stroke-dashoffset 1.1s cubic-bezier(.2,.8,.2,1)' }} /></svg>
    <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">{children}</div></div>;
}

/* ---------- confetti ---------- */
const COLORS = ['#6366f1', '#a855f7', '#14b8a6', '#f59e0b', '#ef4444', '#22c55e', '#38bdf8', '#f472b6'];
export function fireConfetti(o: { x?: number; y?: number; count?: number } = {}) {
  if (prefersReducedMotion() || typeof document === 'undefined') return;
  const cv = document.createElement('canvas'); const dpr = window.devicePixelRatio || 1; const W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr; cv.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:9999';
  document.body.appendChild(cv); const g = cv.getContext('2d')!; g.scale(dpr, dpr);
  const ox = o.x ?? W / 2, oy = o.y ?? H * 0.35, n = o.count ?? 140;
  const ps = Array.from({ length: n }, () => { const a = Math.random() * Math.PI * 2, s = 5 + Math.random() * 11; return { x: ox, y: oy, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 6, w: 5 + Math.random() * 7, h: 3 + Math.random() * 5, r: Math.random() * 6, vr: (Math.random() - .5) * .4, c: COLORS[Math.floor(Math.random() * COLORS.length)], round: Math.random() < .25 }; });
  const t0 = performance.now();
  const tick = (t: number) => { const el = t - t0; g.clearRect(0, 0, W, H); let alive = false;
    for (const p of ps) { p.vy += .32; p.vx *= .992; p.x += p.vx; p.y += p.vy; p.r += p.vr; if (p.y < H + 20) alive = true; g.save(); g.globalAlpha = Math.max(0, 1 - el / 3200); g.translate(p.x, p.y); g.rotate(p.r); g.fillStyle = p.c; if (p.round) { g.beginPath(); g.arc(0, 0, p.h, 0, 7); g.fill(); } else g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); g.restore(); }
    if (alive && el < 3200) requestAnimationFrame(tick); else cv.remove(); };
  requestAnimationFrame(tick);
}

/* ---------- theme ---------- */
export function applyTheme(dark: boolean) { document.documentElement.classList.toggle('dark', dark); document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0a0c1e' : '#4f46e5'); }
export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => { const d = !dark; setDark(d); applyTheme(d); localStorage.setItem('fg_theme', d ? 'dark' : 'light'); };
  useEffect(() => { const mq = matchMedia('(prefers-color-scheme: dark)'); const f = (e: MediaQueryListEvent) => { if (!localStorage.getItem('fg_theme')) { setDark(e.matches); applyTheme(e.matches); } }; mq.addEventListener('change', f); return () => mq.removeEventListener('change', f); }, []);
  return { dark, toggle };
}
export function ThemeToggle({ className = '' }: { className?: string }) {
  const { dark, toggle } = useTheme();
  return <button onClick={toggle} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} title={dark ? 'Light mode' : 'Dark mode'} className={'no-print relative grid h-9 w-9 place-items-center rounded-lg border border-zinc-200 bg-white text-zinc-600 transition hover:border-brand-300 hover:text-brand-600 active:scale-90 ' + className}>
    <Sun size={17} className={'absolute transition-all duration-300 ' + (dark ? 'rotate-0 scale-100 opacity-100' : 'rotate-90 scale-0 opacity-0')} /><Moon size={17} className={'absolute transition-all duration-300 ' + (dark ? '-rotate-90 scale-0 opacity-0' : 'rotate-0 scale-100 opacity-100')} /></button>;
}
/** Print always in light colours. */
export function usePrintLight() {
  useEffect(() => { let was = false; const b = () => { was = document.documentElement.classList.contains('dark'); document.documentElement.classList.remove('dark'); }; const a = () => { if (was) document.documentElement.classList.add('dark'); };
    addEventListener('beforeprint', b); addEventListener('afterprint', a); return () => { removeEventListener('beforeprint', b); removeEventListener('afterprint', a); }; }, []);
}

/* ---------- small helpers ---------- */
export const greeting = (d = new Date()) => { const h = new Date(d.getTime() + 5.5 * 3600e3).getUTCHours(); return h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
export const firstName = (n?: string) => (n ?? '').replace(/^(mr|ms|mrs|dr)\.?\s+/i, '').split(' ')[0];
const AV = ['from-indigo-500 to-violet-500', 'from-teal-500 to-emerald-500', 'from-amber-500 to-orange-500', 'from-rose-500 to-pink-500', 'from-sky-500 to-indigo-500', 'from-fuchsia-500 to-purple-500'];
export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  const i = [...name].reduce((s, c) => s + c.charCodeAt(0), 0) % AV.length; const ini = name.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
  return <span className={'inline-grid shrink-0 place-items-center rounded-full bg-gradient-to-br font-semibold text-white shadow-sm ' + AV[i]} style={{ width: size, height: size, fontSize: size * 0.38 }} aria-hidden>{ini}</span>;
}
/** Re-renders every `ms` (default 30s) so now-lines and clocks stay fresh. */
export function useNow(ms = 30000) { const [n, setN] = useState(() => new Date()); useEffect(() => { const t = setInterval(() => setN(new Date()), ms); return () => clearInterval(t); }, [ms]); return n; }

