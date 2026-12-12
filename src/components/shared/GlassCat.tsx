import { useCallback, useEffect, useRef, useState } from 'react'

// Dimmi, a thoroughly bored orange tabby who lives along the bottom of the
// Glass theme (one account only; see AppShell). She saunters, sits, loafs and
// dozes off, grooms a paw, stretches, yawns, flicks her tail and twitches an
// ear; her eyes (when she can be bothered to open them) follow the pointer.
// Poke her and she is, briefly, unimpressed out loud. Stands still for anyone
// who asked their system for less motion.

type Mood = 'walk' | 'idle' | 'sit' | 'loaf' | 'groom' | 'stretch' | 'yawn' | 'poke'

const POKED = [
  'Mrrp.', '…', 'Rude.', 'ምያው።', 'You click, I ignore.', 'Is this payroll? Wake me when it’s done.', 'I could knock that off the table.',
  'Busy. (Napping.)', 'Five more minutes.', 'Did you just poke me?', 'Feed me, then we’ll talk.', 'Boring.', 'Ugh. Fine. Hi.',
]
const ROUTINE: Mood[] = ['sit', 'loaf', 'groom', 'loaf', 'stretch', 'yawn', 'idle', 'sit', 'loaf']
const W = 96
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]
const FUR = '#e8964a', STRIPE = '#c06a28', BELLY = '#f6c48f'

/** `pose` holds her still in one pose (for previews). */
export type CatMood = Mood
export function GlassCat({ pose }: { pose?: Mood } = {}) {
  const [x, setX] = useState(() => Math.max(24, window.innerWidth * 0.66))
  const [face, setFace] = useState<1 | -1>(-1)
  const [mood, setMood] = useState<Mood>(pose ?? 'loaf')
  const [walkMs, setWalkMs] = useState(0)
  const [say, setSay] = useState<string | null>(null)
  const [look, setLook] = useState(0)
  const timer = useRef<number | undefined>(undefined)
  const sayTimer = useRef<number | undefined>(undefined)
  const box = useRef<HTMLDivElement>(null)
  const xRef = useRef(x)
  xRef.current = x
  const still = !!pose || (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)

  const speak = useCallback((text: string, ms = 2600) => {
    window.clearTimeout(sayTimer.current)
    setSay(text)
    sayTimer.current = window.setTimeout(() => setSay(null), ms)
  }, [])

  // Her day: mostly lying about, now and then wandering somewhere else to lie about.
  const next = useCallback(() => {
    window.clearTimeout(timer.current)
    if (still) return
    const max = Math.max(40, window.innerWidth - W - 24)
    if (Math.random() < 0.35) {
      const from = xRef.current
      let to = 24 + Math.random() * (max - 24)
      if (Math.abs(to - from) < 140) to = from > max / 2 ? from - 200 : from + 200
      to = Math.min(max, Math.max(24, to))
      const ms = Math.abs(to - from) / 0.03 // a bored 30 px a second
      setFace(to > from ? 1 : -1)
      setWalkMs(ms)
      setMood('walk')
      setX(to)
      timer.current = window.setTimeout(() => { setMood('sit'); timer.current = window.setTimeout(next, 2500) }, ms)
    } else {
      const m = pick(ROUTINE)
      setMood(m)
      if (m === 'yawn' && Math.random() < 0.6) speak(pick(['*yawn*', 'Ugh. Mondays.', 'So… tired… of resting.']))
      else if (m === 'loaf' && Math.random() < 0.3) speak(pick(['zzz', 'Do not disturb.', 'Out of office.']))
      else if (m === 'sit' && Math.random() < 0.25) speak(pick(['…', 'Nothing ever happens here.', 'Is it lunch yet?']))
      else if (m === 'groom' && Math.random() < 0.25) speak('Busy.')
      timer.current = window.setTimeout(next, m === 'loaf' ? 14000 : m === 'sit' ? 8000 : m === 'groom' ? 6000 : 4200)
    }
  }, [speak, still])

  useEffect(() => {
    if (!pose) timer.current = window.setTimeout(() => { speak('…oh. It’s you. ምያው።', 3200); setMood('yawn'); timer.current = window.setTimeout(next, 3000) }, 1400)
    const onResize = () => setX(v => Math.min(v, Math.max(24, window.innerWidth - W - 24)))
    const onMove = (e: PointerEvent) => setLook(Math.max(-1, Math.min(1, (e.clientX - (xRef.current + W / 2)) / 320)))
    window.addEventListener('resize', onResize)
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.clearTimeout(timer.current); window.clearTimeout(sayTimer.current)
      window.removeEventListener('resize', onResize); window.removeEventListener('pointermove', onMove)
    }
  }, [next, speak, pose])

  function poke() {
    window.clearTimeout(timer.current)
    const at = box.current?.getBoundingClientRect().left
    if (at != null) setX(at)
    setWalkMs(0)
    setMood('poke')
    speak(pick(POKED))
    timer.current = window.setTimeout(() => { setMood('sit'); timer.current = window.setTimeout(next, 2600) }, 900)
  }

  const asleep = mood === 'loaf' || mood === 'yawn'
  // When walking she looks ahead (face is the svg's own flip); otherwise, lazily, at the pointer.
  const eye = mood === 'walk' ? 0.6 : look * face
  return (
    <div ref={box} className="glass-cat pointer-events-none fixed bottom-1 z-30 print:hidden" aria-hidden
      style={{ left: x, width: W, transition: mood === 'walk' ? `left ${walkMs}ms linear` : 'none' }}>
      {say && (
        <div className="glass-cat-say absolute bottom-[74px] left-1/2 w-max max-w-[230px] -translate-x-1/2 rounded-2xl border border-white/15 bg-slate-900/85 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur">
          {say}
        </div>
      )}
      {mood === 'loaf' && <span className={`cat-z absolute top-0 text-sm font-bold text-white/75 ${face === 1 ? 'right-0' : 'left-0'}`}>z<span className="cat-z2 ml-0.5 text-[10px]">z</span></span>}
      <button type="button" tabIndex={-1} onClick={poke} title="Dimmi" className={`pointer-events-auto block w-full cursor-pointer cat-${mood}`}>
        <svg viewBox="0 0 100 70" style={{ transform: `scaleX(${face})`, overflow: 'visible' }}>
          <ellipse cx="50" cy="67" rx="31" ry="3" fill="rgba(0,0,0,.35)" />
          <g className="cat-all">
            {/* tail */}
            <path className="cat-tail" d="M27 44C12 42 6 26 13 14" stroke={FUR} strokeWidth="5.5" strokeLinecap="round" fill="none" />
            <path className="cat-tail-tip" d="M14.5 17.5 13 14" stroke={STRIPE} strokeWidth="5.5" strokeLinecap="round" />
            {/* far legs */}
            <rect className="cat-leg cat-leg-b2" x="33" y="47" width="5" height="17" rx="2.5" fill={STRIPE} />
            <rect className="cat-leg cat-leg-f2" x="66" y="47" width="5" height="17" rx="2.5" fill={STRIPE} />
            {/* body */}
            <g className="cat-body">
              <ellipse cx="49" cy="43" rx="25" ry="12.5" fill={FUR} />
              <ellipse cx="52" cy="49" rx="16" ry="5.5" fill={BELLY} />
              <path d="M38 31.5q2 5 0 9M46 30.6q2 5.5 0 10M54 30.8q2 5 0 9" stroke={STRIPE} strokeWidth="2.2" strokeLinecap="round" fill="none" />
            </g>
            {/* near legs */}
            <rect className="cat-leg cat-leg-b1" x="27" y="47" width="5.5" height="17" rx="2.7" fill={FUR} />
            <rect className="cat-leg cat-leg-f1" x="60" y="47" width="5.5" height="17" rx="2.7" fill={FUR} />
            {/* head */}
            <g className="cat-head">
              <polygon className="cat-ear cat-ear-b" points="64,23 66,9 74,19" fill={STRIPE} />
              <polygon className="cat-ear cat-ear-f" points="77,18 85,7 87,23" fill={FUR} />
              <polygon points="79.5,18 84.6,11 85.6,21" fill="#f9a8b4" />
              <circle cx="75" cy="30" r="12.5" fill={FUR} />
              <path d="M70 19.5q2 3 1 6M75 18.5v6M80 19.5q-2 3-1 6" stroke={STRIPE} strokeWidth="1.6" strokeLinecap="round" fill="none" />
              <ellipse cx="78" cy="36" rx="6.5" ry="4.2" fill={BELLY} />
              {asleep ? (
                <g stroke="#3b1f0b" strokeWidth="1.3" strokeLinecap="round" fill="none"><path d="M68.5 29.5q2.3 1.6 4.6 0" /><path d="M77.5 29.5q2.3 1.6 4.6 0" /></g>
              ) : (
                <g>
                  <ellipse cx="70.8" cy="29.5" rx="2.9" ry="2.6" fill="#d9e85a" /><ellipse cx="79.8" cy="29.5" rx="2.9" ry="2.6" fill="#d9e85a" />
                  <ellipse cx={70.8 + eye} cy="29.9" rx=".85" ry="2" fill="#111" /><ellipse cx={79.8 + eye} cy="29.9" rx=".85" ry="2" fill="#111" />
                  {/* heavy, bored lids */}
                  <path d={mood === 'poke' ? 'M67.6 27.4h6.4' : 'M67.4 29.4q3.4-4.4 6.8 0z'} fill={FUR} stroke="#3b1f0b" strokeWidth=".9" />
                  <path d={mood === 'poke' ? 'M76.6 27.4h6.4' : 'M76.4 29.4q3.4-4.4 6.8 0z'} fill={FUR} stroke="#3b1f0b" strokeWidth=".9" />
                </g>
              )}
              <path d="M81.6 33.2h2.6l-1.3 1.6z" fill="#f472b6" />
              {mood === 'yawn' ? <ellipse cx="82.4" cy="37.6" rx="2" ry="2.8" fill="#7f1d1d" />
                : <path d="M80.6 35.6q1.2 1.3 2.4 0q1.2 1.3 2.4 0" stroke="#3b1f0b" strokeWidth=".8" fill="none" strokeLinecap="round" />}
              {mood === 'groom' && <ellipse cx="85.6" cy="37.4" rx="1.3" ry="1.8" fill="#f472b6" />}
              <path d="M86 34.4l9-2M86 35.6l9 .5M86 36.8l8 2.6" stroke="rgba(255,255,255,.7)" strokeWidth=".5" strokeLinecap="round" />
            </g>
          </g>
        </svg>
      </button>
    </div>
  )
}
