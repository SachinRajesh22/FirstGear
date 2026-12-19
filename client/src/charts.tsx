import { useId, useRef, useState } from 'react';

type Pt = { label: string; value: number };
/** Hand-rolled responsive SVG area chart with animated draw-in, grid and hover tooltip. */
export function AreaChart({ data, format = (n: number) => String(Math.round(n)), height = 190, color = '#6366f1' }: { data: Pt[]; format?: (n: number) => string; height?: number; color?: string }) {
  const id = useId().replace(/:/g, ''); const ref = useRef<SVGSVGElement>(null); const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = height, P = { l: 8, r: 8, t: 14, b: 8 };
  const max = Math.max(1, ...data.map(d => d.value)) * 1.12; const n = Math.max(1, data.length - 1);
  const x = (i: number) => P.l + (i / n) * (W - P.l - P.r), y = (v: number) => P.t + (1 - v / max) * (H - P.t - P.b);
  const pts = data.map((d, i) => [x(i), y(d.value)] as const);
  // smooth path
  let line = ''; pts.forEach((p, i) => { if (!i) { line = `M${p[0]},${p[1]}`; return; } const q = pts[i - 1], cx = (p[0] + q[0]) / 2; line += ` C${cx},${q[1]} ${cx},${p[1]} ${p[0]},${p[1]}`; });
  const area = pts.length ? `${line} L${pts.at(-1)![0]},${H - P.b} L${pts[0][0]},${H - P.b} Z` : '';
  const move = (e: React.PointerEvent) => { const r = ref.current!.getBoundingClientRect(); const px = ((e.clientX - r.left) / r.width) * W; setHover(Math.max(0, Math.min(data.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * n)))); };
  const h = hover != null ? data[hover] : null; const hp = hover != null ? pts[hover] : null;
  return <div className="relative select-none">
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="w-full touch-pan-y overflow-visible" style={{ height }} preserveAspectRatio="none" onPointerMove={move} onPointerLeave={() => setHover(null)} role="img" aria-label="Trend chart">
      <defs><linearGradient id={id + 'a'} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity=".38" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient>
        <linearGradient id={id + 'l'} x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stopColor={color} /><stop offset="100%" stopColor="#a855f7" /></linearGradient></defs>
      {[0, .25, .5, .75, 1].map(f => <line key={f} x1={P.l} x2={W - P.r} y1={P.t + f * (H - P.t - P.b)} y2={P.t + f * (H - P.t - P.b)} stroke="currentColor" className="text-zinc-200" strokeDasharray="3 5" vectorEffect="non-scaling-stroke" />)}
      {area && <path d={area} fill={`url(#${id}a)`} style={{ animation: 'fade 1.2s .3s both' }} />}
      {line && <path d={line} fill="none" stroke={`url(#${id}l)`} strokeWidth="2.5" strokeLinecap="round" pathLength={1} vectorEffect="non-scaling-stroke" className="draw" style={{ ['--len' as any]: 1 }} />}
      {hp && <><line x1={hp[0]} x2={hp[0]} y1={P.t} y2={H - P.b} stroke={color} strokeOpacity=".4" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" /></>}
    </svg>
    {hp && h && <><span className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-brand-600 shadow" style={{ left: `${(hp[0] / W) * 100}%`, top: `${(hp[1] / H) * 100}%` }} />
      <div className="pointer-events-none absolute z-10 -translate-x-1/2 rounded-lg bg-zinc-950 px-2.5 py-1.5 text-xs text-white shadow-lg" style={{ left: `${Math.min(88, Math.max(12, (hp[0] / W) * 100))}%`, top: Math.max(0, (hp[1] / H) * height - 52) }}><div className="text-[10px] text-white/60">{h.label}</div><div className="font-bold tabular-nums">{format(h.value)}</div></div></>}
  </div>;
}

/** Vertical bar chart with staggered grow-in and hover tooltips. */
export function BarChart({ data, format = (n: number) => String(Math.round(n)), height = 160 }: { data: Pt[]; format?: (n: number) => string; height?: number }) {
  const max = Math.max(1, ...data.map(d => d.value)); const [h, setH] = useState<number | null>(null);
  return <div className="relative flex items-end gap-1" style={{ height }} onPointerLeave={() => setH(null)}>
    {data.map((d, i) => <div key={i} className="relative flex h-full flex-1 items-end" onPointerEnter={() => setH(i)}>
      <div className="grow-y w-full rounded-t-md bg-gradient-to-t from-brand-600 to-violet-400 transition-all hover:brightness-110" style={{ height: `${Math.max(3, (d.value / max) * 100)}%`, animationDelay: `${i * 25}ms`, opacity: h == null || h === i ? 1 : 0.5 }} />
      {h === i && <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-lg bg-zinc-950 px-2 py-1 text-xs text-white shadow-lg"><span className="text-white/60">{d.label} </span><b className="tabular-nums">{format(d.value)}</b></div>}</div>)}</div>;
}
