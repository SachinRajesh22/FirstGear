import type { CSSProperties } from 'react';

/** Animated hero backdrop: two roads with cars driving along them, trees, clouds. Pure SVG + CSS, no images. */
const vars = (o: Record<string, string>) => o as CSSProperties;

function Car({ body, roof, id }: { body: string; roof: string; id: string }) {
  return <g>
    <ellipse cx="0" cy="28" rx="66" ry="9" fill="rgba(8,28,110,.28)" />
    {/* headlight beam */}
    <path d="M66 -4 L210 -30 L210 22 Z" fill={`url(#beam-${id})`} />
    {/* speed lines */}
    <g className="fg-lines" stroke="#fff" strokeWidth="3" strokeLinecap="round"><line x1="-80" y1="-6" x2="-150" y2="-6" opacity=".7" /><line x1="-76" y1="6" x2="-132" y2="6" opacity=".6" /><line x1="-84" y1="18" x2="-120" y2="18" opacity=".5" /></g>
    <g className="fg-bob">
      <path d="M-64 18 L-64 -2 Q-64 -12 -52 -14 L-32 -17 L-16 -36 Q-12 -40 -4 -40 L30 -40 Q37 -40 41 -34 L52 -17 L62 -13 Q70 -9 70 2 L70 18 Z" fill={body} />
      <path d="M-64 6 L70 6 L70 18 L-64 18 Z" fill="rgba(0,20,90,.18)" />
      <path d="M-12 -17 L-1 -33 Q0 -35 3 -35 L14 -35 L14 -17 Z" fill={roof} opacity=".95" />
      <path d="M19 -35 L30 -35 Q34 -35 36 -31 L45 -17 L19 -17 Z" fill={roof} opacity=".95" />
      <rect x="16" y="-35" width="2.5" height="18" fill={body} />
      <path d="M-4 -33 L10 -33 L10 -29 L-8 -29 Z" fill="#fff" opacity=".35" />
      <rect x="66" y="-2" width="6" height="7" rx="2" fill="#fff" /><circle cx="70" cy="1" r="9" fill="#fff" opacity=".35" />
      <rect x="-66" y="-1" width="4" height="7" rx="1.5" fill="#ff5d73" />
    </g>
    {[[-38, 'a'], [40, 'b']].map(([x, k]: any) => <g key={k} transform={`translate(${x} 19)`}><circle r="13" fill="#0b1535" /><g className="fg-spin"><circle r="7" fill="#dbe6ff" /><line x1="-6" y1="0" x2="6" y2="0" stroke="#7aa2ff" strokeWidth="2" /><line x1="0" y1="-6" x2="0" y2="6" stroke="#7aa2ff" strokeWidth="2" /></g></g>)}
  </g>;
}

/** A car on a lane of a road. dir=1 drives along +x, dir=-1 the other way (mirrored). */
function Lane({ y, dir, dur, delay, body, roof, id }: { y: number; dir: 1 | -1; dur: number; delay: number; body: string; roof: string; id: string }) {
  const from = dir === 1 ? '-900px' : '900px', to = dir === 1 ? '900px' : '-900px';
  return <g className="fg-car" style={vars({ '--from': from, '--to': to, '--dur': `${dur}s`, '--delay': `${delay}s` })}>
    <g transform={`translate(0 ${y}) scale(${dir === -1 ? '-0.72 0.72' : '0.72 0.72'})`}><Car body={body} roof={roof} id={id} /></g>
  </g>;
}

function Road({ x, y, angle, children }: { x: number; y: number; angle: number; children: React.ReactNode }) {
  return <g transform={`translate(${x} ${y}) rotate(${angle})`}>
    <rect x="-1300" y="-38" width="2600" height="100" rx="6" className="fg-road-edge" />
    <rect x="-1300" y="-48" width="2600" height="92" rx="6" className="fg-road" />
    <line x1="-1300" y1="-40" x2="1300" y2="-40" className="fg-road-line" strokeWidth="3" />
    <line x1="-1300" y1="34" x2="1300" y2="34" className="fg-road-line" strokeWidth="3" />
    <line x1="-1300" y1="-3" x2="1300" y2="-3" className="fg-road-dash" strokeWidth="4" strokeDasharray="44 38" />
    {children}
  </g>;
}

function Tree({ x, y, s = 1, delay = 0 }: { x: number; y: number; s?: number; delay?: number }) {
  return <g transform={`translate(${x} ${y}) scale(${s})`}>
    <ellipse cx="0" cy="4" rx="30" ry="8" fill="rgba(10,40,140,.18)" />
    <g className="fg-sway" style={{ animationDelay: `${delay}s` }}>
      <rect x="-4" y="-16" width="8" height="20" rx="3" className="fg-trunk" />
      <path d="M0 -112 C30 -96 36 -50 26 -22 C18 -6 -18 -6 -26 -22 C-36 -50 -30 -96 0 -112 Z" className="fg-tree" />
      <path d="M-4 -104 C-22 -86 -22 -52 -16 -34 C-24 -56 -20 -90 -4 -104 Z" fill="#fff" opacity=".28" />
    </g>
  </g>;
}

function Tile({ x, y, w = 150, children }: { x: number; y: number; w?: number; children?: React.ReactNode }) {
  const h = w * 0.5;
  return <g transform={`translate(${x} ${y})`}>
    <path d={`M${-w} 12 L0 ${-h + 12} L${w} 12 L0 ${h + 12} Z`} className="fg-tile-side" />
    <path d={`M${-w} 0 L0 ${-h} L${w} 0 L0 ${h} Z`} className="fg-tile" />
    <path d={`M${-w * 0.55} 6 L${w * 0.06} ${-h * 0.5} L${w * 0.62} 4 L${w * 0.02} ${h * 0.52} Z`} className="fg-grass" />
    {children}
  </g>;
}

function Cloud({ y, s, dur, delay }: { y: number; s: number; dur: number; delay: number }) {
  return <g className="fg-cloud" style={vars({ '--dur': `${dur}s`, '--delay': `${delay}s` })}><g transform={`translate(0 ${y}) scale(${s})`} className="fg-cloud-fill"><ellipse cx="0" cy="0" rx="60" ry="22" /><ellipse cx="-34" cy="6" rx="38" ry="18" /><ellipse cx="38" cy="6" rx="42" ry="19" /><ellipse cx="6" cy="-14" rx="34" ry="20" /></g></g>;
}

export default function HeroScene() {
  return <div className="fg-scene pointer-events-none absolute inset-0 -z-10 overflow-hidden" aria-hidden="true">
    <svg className="h-full w-full" viewBox="0 0 1440 820" preserveAspectRatio="xMidYMid slice">
      <defs>
        <linearGradient id="fg-sky" x1="0" y1="0" x2="1" y2="1"><stop offset="0" className="fg-sky-a" /><stop offset=".55" className="fg-sky-b" /><stop offset="1" className="fg-sky-c" /></linearGradient>
        {['a', 'b', 'c', 'd', 'e'].map(k => <linearGradient key={k} id={`beam-${k}`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#fff" stopOpacity=".75" /><stop offset="1" stopColor="#fff" stopOpacity="0" /></linearGradient>)}
      </defs>
      <rect width="1440" height="820" fill="url(#fg-sky)" />
      {/* soft rings */}
      <path d="M-30 330 A150 150 0 0 1 120 170" className="fg-ring" strokeWidth="70" fill="none" strokeLinecap="round" />
      <path d="M980 120 C1000 40 1080 -10 1180 -30" className="fg-ring" strokeWidth="60" fill="none" strokeLinecap="round" />
      <path d="M900 880 A250 250 0 0 1 1260 700" className="fg-ring" strokeWidth="80" fill="none" strokeLinecap="round" />
      <path d="M1500 560 A230 230 0 0 0 1270 800" className="fg-ring2" strokeWidth="90" fill="none" strokeLinecap="round" />
      <Cloud y={90} s={1.2} dur={70} delay={-20} /><Cloud y={250} s={0.9} dur={90} delay={-60} /><Cloud y={730} s={1} dur={80} delay={-10} />

      {/* upper road, running down to the right */}
      <Road x={720} y={85} angle={17}>
        <Lane y={19} dir={1} dur={17} delay={-2} body="#35b5ee" roof="#bfe9ff" id="a" />
        <Lane y={-24} dir={-1} dur={23} delay={-12} body="#f4f7ff" roof="#9ec2ff" id="b" />
      </Road>
      {/* lower road, running up to the right */}
      <Road x={720} y={640} angle={-18}>
        <Lane y={19} dir={1} dur={15} delay={-5} body="#1f5fe6" roof="#b4cfff" id="c" />
        <Lane y={-24} dir={-1} dur={26} delay={-3} body="#6aa6ff" roof="#e1ecff" id="d" />
        <Lane y={19} dir={1} dur={21} delay={-16} body="#ffffff" roof="#a9c6ff" id="e" />
      </Road>

      <Tree x={880} y={46} s={0.72} />
      <Tile x={770} y={345} w={170}><Tree x={-34} y={0} s={1.2} /><Tree x={34} y={20} s={0.95} delay={1.2} /></Tile>
      <Tile x={1300} y={215} w={120}><Tree x={-20} y={6} s={1.15} delay={0.6} /><Tree x={36} y={18} s={0.8} delay={1.8} /></Tile>
      <Tile x={1260} y={680} w={110}><Tree x={0} y={8} s={0.95} delay={0.9} /></Tile>
      <Tree x={170} y={780} s={0.8} delay={1.5} />
    </svg>
    <div className="absolute inset-0 bg-gradient-to-r from-white/55 via-white/10 to-transparent dark:from-[#050a22]/60 dark:via-transparent" />
  </div>;
}
