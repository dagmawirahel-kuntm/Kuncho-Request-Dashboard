// The backdrop behind the Glass theme (one account only; see AppShell): a
// deep night gradient, slow colour glows, and thin gold line drawings of the
// workshop's world, a chair, a pendant lamp, a round table, a sofa, a jebena,
// a set square and compass, an Ethiopian cross, drifting gently. Cards, the
// sidebar and the header turn to frosted glass over it (index.css .glass).
// Still for anyone who asked their system for less motion.
import type { CSSProperties, ReactElement } from 'react'

const stroke = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }

function Chair() {
  return <svg viewBox="0 0 100 100" {...stroke}><path d="M32 12c6-3 14-3 18 1v40" /><path d="M32 12v78" /><path d="M32 54h40l-2 6H32" /><path d="M70 60v30M38 60v30" /><path d="M36 24h12M36 34h12M36 44h12" /></svg>
}
function Lamp() {
  return <svg viewBox="0 0 100 100" {...stroke}><path d="M50 0v34" /><path d="M26 58c2-14 12-24 24-24s22 10 24 24z" /><circle cx="50" cy="64" r="5" /><path d="M50 74v4M38 72l-3 3M62 72l3 3" /></svg>
}
function Table() {
  return <svg viewBox="0 0 100 100" {...stroke}><ellipse cx="50" cy="36" rx="38" ry="9" /><path d="M12 36v4c0 5 17 9 38 9s38-4 38-9v-4" /><path d="M50 49v34" /><path d="M32 88c4-4 32-4 36 0" /></svg>
}
function Sofa() {
  return <svg viewBox="0 0 120 80" {...stroke}><path d="M18 30c0-8 6-12 14-12h56c8 0 14 4 14 12v14" /><path d="M8 40c0-5 4-8 9-8s9 3 9 8v18h68V40c0-5 4-8 9-8s9 3 9 8v24H8z" /><path d="M26 50h68" /><path d="M16 64v6M104 64v6" /></svg>
}
function Jebena() {
  return <svg viewBox="0 0 100 100" {...stroke}><circle cx="46" cy="66" r="22" /><path d="M42 44V22c0-4 2-6 4-6s4 2 4 6v22" /><path d="M42 18c0-6 8-6 8 0" /><path d="M66 58c10-4 16-14 20-22" /><path d="M26 56c-8 0-10 12-2 16" /><path d="M30 84c10 6 22 6 32 0" /></svg>
}
function Tools() {
  return <svg viewBox="0 0 100 100" {...stroke}><path d="M10 88h60L10 28z" /><path d="M22 76h24L22 52z" /><circle cx="76" cy="18" r="4" /><path d="M74 22 62 70M78 22l12 48" /><path d="M66 52c6 4 14 4 20 0" /></svg>
}
function Cross() {
  return <svg viewBox="0 0 100 100" {...stroke}><path d="M50 14v72M14 50h72" /><circle cx="50" cy="10" r="5" /><circle cx="50" cy="90" r="5" /><circle cx="10" cy="50" r="5" /><circle cx="90" cy="50" r="5" /><path d="M50 36 64 50 50 64 36 50z" /><path d="M36 22c4 8 24 8 28 0M36 78c4-8 24-8 28 0M22 36c8 4 8 24 0 28M78 36c-8 4-8 24 0 28" /></svg>
}

const PIECES: { C: () => ReactElement; style: CSSProperties; tone: 'gold' | 'teal' }[] = [
  { C: Lamp, tone: 'gold', style: { top: '-2%', left: '58%', width: 120, animationDuration: '19s' } },
  { C: Chair, tone: 'gold', style: { top: '18%', left: '3%', width: 150, animationDuration: '23s', animationDelay: '-4s' } },
  { C: Cross, tone: 'gold', style: { top: '8%', right: '4%', width: 120, animationDuration: '27s', animationDelay: '-9s' } },
  { C: Table, tone: 'teal', style: { bottom: '6%', left: '22%', width: 170, animationDuration: '21s', animationDelay: '-2s' } },
  { C: Sofa, tone: 'gold', style: { bottom: '10%', right: '6%', width: 210, animationDuration: '25s', animationDelay: '-12s' } },
  { C: Jebena, tone: 'teal', style: { top: '46%', right: '24%', width: 110, animationDuration: '18s', animationDelay: '-6s' } },
  { C: Tools, tone: 'gold', style: { top: '58%', left: '6%', width: 120, animationDuration: '24s', animationDelay: '-15s' } },
]

const GRAIN = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.55'/%3E%3C/svg%3E\")"

export function GlassBackdrop() {
  return (
    <div className="glass-bd pointer-events-none fixed inset-0 z-0 overflow-hidden print:hidden" aria-hidden>
      <div className="glass-bd-orb" style={{ width: '46vw', height: '46vw', left: '-10vw', top: '-12vw', background: 'radial-gradient(circle, rgba(212,175,55,.55), transparent 65%)', animationDuration: '38s' }} />
      <div className="glass-bd-orb" style={{ width: '40vw', height: '40vw', right: '-8vw', top: '10vh', background: 'radial-gradient(circle, rgba(20,184,166,.45), transparent 65%)', animationDuration: '46s', animationDelay: '-10s' }} />
      <div className="glass-bd-orb" style={{ width: '50vw', height: '50vw', left: '25vw', bottom: '-25vw', background: 'radial-gradient(circle, rgba(139,92,246,.42), transparent 65%)', animationDuration: '52s', animationDelay: '-20s' }} />
      <div className="glass-bd-orb" style={{ width: '28vw', height: '28vw', right: '20vw', bottom: '8vh', background: 'radial-gradient(circle, rgba(244,63,94,.30), transparent 65%)', animationDuration: '41s', animationDelay: '-5s' }} />
      {PIECES.map(({ C, style, tone }, i) => (
        <div key={i} className={`glass-bd-piece ${tone === 'gold' ? 'text-[#D4AF37]' : 'text-teal-300'}`} style={style}><C /></div>
      ))}
      <div className="absolute inset-0 opacity-[.07] mix-blend-overlay" style={{ backgroundImage: GRAIN }} />
    </div>
  )
}
