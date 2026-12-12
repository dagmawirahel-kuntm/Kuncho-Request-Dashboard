// The backdrop behind the Glass theme (one account only; see AppShell): a
// deep night gradient, slow colour glows, and translucent geometric shapes
// (hexagons, triangles, rings, diamonds) turning and drifting. Cards, the
// sidebar and the header turn to frosted glass over it (index.css .glass).
// Still for anyone who asked their system for less motion.
import type { CSSProperties, ReactElement } from 'react'

type Tone = 'gold' | 'teal' | 'violet' | 'rose'
const TONE: Record<Tone, [string, string]> = {
  gold: ['rgba(212,175,55,.42)', 'rgba(212,175,55,.04)'],
  teal: ['rgba(45,212,191,.38)', 'rgba(45,212,191,.03)'],
  violet: ['rgba(167,139,250,.40)', 'rgba(167,139,250,.03)'],
  rose: ['rgba(251,113,133,.36)', 'rgba(251,113,133,.03)'],
}

function Shape({ kind, tone }: { kind: string; tone: Tone }) {
  const fill = `url(#gb-${tone})`
  const line = { fill, stroke: 'rgba(255,255,255,.28)', strokeWidth: 1 }
  const shapes: Record<string, ReactElement> = {
    hexagon: <polygon points="50,4 90,27 90,73 50,96 10,73 10,27" {...line} />,
    triangle: <polygon points="50,6 94,88 6,88" {...line} />,
    diamond: <polygon points="50,2 92,50 50,98 8,50" {...line} />,
    square: <rect x="14" y="14" width="72" height="72" rx="8" {...line} />,
    ring: <><circle cx="50" cy="50" r="44" fill="none" stroke={TONE[tone][0]} strokeWidth="7" /><circle cx="50" cy="50" r="44" fill="none" stroke="rgba(255,255,255,.22)" strokeWidth="1" /></>,
    dashed: <circle cx="50" cy="50" r="44" fill="none" stroke={TONE[tone][0]} strokeWidth="2" strokeDasharray="6 9" />,
    dodecagon: <polygon points={Array.from({ length: 12 }, (_, i) => { const a = (Math.PI / 6) * i; return `${50 + 46 * Math.cos(a)},${50 + 46 * Math.sin(a)}` }).join(' ')} {...line} />,
    star: <polygon points={Array.from({ length: 16 }, (_, i) => { const a = (Math.PI / 8) * i - Math.PI / 2; const r = i % 2 ? 22 : 46; return `${50 + r * Math.cos(a)},${50 + r * Math.sin(a)}` }).join(' ')} {...line} />,
  }
  return <svg viewBox="0 0 100 100">{shapes[kind]}</svg>
}

const PIECES: { kind: string; tone: Tone; style: CSSProperties; spin: number }[] = [
  { kind: 'hexagon', tone: 'gold', spin: 90, style: { top: '6%', left: '4%', width: 170 } },
  { kind: 'ring', tone: 'teal', spin: 70, style: { top: '-4%', left: '46%', width: 140 } },
  { kind: 'triangle', tone: 'violet', spin: 110, style: { top: '14%', right: '6%', width: 190 } },
  { kind: 'diamond', tone: 'rose', spin: 80, style: { top: '44%', left: '28%', width: 90 } },
  { kind: 'dodecagon', tone: 'teal', spin: 120, style: { bottom: '8%', left: '6%', width: 220 } },
  { kind: 'dashed', tone: 'gold', spin: 60, style: { top: '38%', right: '18%', width: 160 } },
  { kind: 'square', tone: 'violet', spin: 100, style: { bottom: '14%', right: '4%', width: 150 } },
  { kind: 'star', tone: 'gold', spin: 140, style: { bottom: '2%', left: '44%', width: 120 } },
  { kind: 'hexagon', tone: 'rose', spin: 75, style: { top: '64%', right: '36%', width: 70 } },
  { kind: 'triangle', tone: 'teal', spin: 95, style: { top: '26%', left: '20%', width: 60 } },
]

const GRAIN = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.55'/%3E%3C/svg%3E\")"

export function GlassBackdrop() {
  return (
    <div className="glass-bd pointer-events-none fixed inset-0 z-0 overflow-hidden print:hidden" aria-hidden>
      <svg width="0" height="0" className="absolute">
        <defs>
          {(Object.keys(TONE) as Tone[]).map(t => (
            <linearGradient key={t} id={`gb-${t}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor={TONE[t][0]} /><stop offset="1" stopColor={TONE[t][1]} />
            </linearGradient>
          ))}
        </defs>
      </svg>
      <div className="glass-bd-orb" style={{ width: '46vw', height: '46vw', left: '-10vw', top: '-12vw', background: 'radial-gradient(circle, rgba(212,175,55,.5), transparent 65%)', animationDuration: '38s' }} />
      <div className="glass-bd-orb" style={{ width: '40vw', height: '40vw', right: '-8vw', top: '10vh', background: 'radial-gradient(circle, rgba(20,184,166,.42), transparent 65%)', animationDuration: '46s', animationDelay: '-10s' }} />
      <div className="glass-bd-orb" style={{ width: '50vw', height: '50vw', left: '25vw', bottom: '-25vw', background: 'radial-gradient(circle, rgba(139,92,246,.42), transparent 65%)', animationDuration: '52s', animationDelay: '-20s' }} />
      <div className="glass-bd-orb" style={{ width: '28vw', height: '28vw', right: '20vw', bottom: '8vh', background: 'radial-gradient(circle, rgba(244,63,94,.28), transparent 65%)', animationDuration: '41s', animationDelay: '-5s' }} />
      {PIECES.map((p, i) => (
        <div key={i} className="glass-bd-piece" style={{ ...p.style, animationDuration: `${16 + (i % 5) * 3}s`, animationDelay: `${-i * 2.3}s` }}>
          <div className="glass-bd-spin" style={{ animationDuration: `${p.spin}s`, animationDirection: i % 2 ? 'reverse' : 'normal' }}>
            <Shape kind={p.kind} tone={p.tone} />
          </div>
        </div>
      ))}
      <div className="absolute inset-0 opacity-[.07] mix-blend-overlay" style={{ backgroundImage: GRAIN }} />
    </div>
  )
}
