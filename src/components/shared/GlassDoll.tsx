import { useCallback, useEffect, useRef, useState } from 'react'

// Tiji, the workshop apprentice who lives along the bottom of the Glass theme
// (one account only; see AppShell). She strolls back and forth, stops to wave,
// sit, hammer a little plank or yawn, blinks, watches the pointer, and jumps
// and says something when clicked. Stands still for anyone who asked their
// system for less motion.

type Mood = 'walk' | 'idle' | 'wave' | 'sit' | 'work' | 'yawn' | 'jump'

const LINES = [
  'ሰላም! 👋', 'Measure twice, cut once.', 'ቡና ሰዓት? ☕', 'ጎበዝ!', 'Who left the MDF here?', 'Nice work today ✨',
  'That overtime sheet won’t approve itself 😄', 'Glue dries faster if you watch it. (It doesn’t.)', 'እሺ, እሺ… I’m going!',
  'Sawdust is my perfume.', 'Did someone say injera?', 'Hold my pencil ✏️', 'Tick tock… is the job card signed?',
]
const IDLE: Mood[] = ['wave', 'sit', 'work', 'yawn', 'idle', 'work', 'wave', 'idle']
const W = 64
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]

export function GlassDoll() {
  const [x, setX] = useState(() => Math.max(24, window.innerWidth * 0.62))
  const [face, setFace] = useState<1 | -1>(-1)
  const [mood, setMood] = useState<Mood>('idle')
  const [walkMs, setWalkMs] = useState(0)
  const [say, setSay] = useState<string | null>(null)
  const [look, setLook] = useState(0)
  const timer = useRef<number | undefined>(undefined)
  const sayTimer = useRef<number | undefined>(undefined)
  const box = useRef<HTMLDivElement>(null)
  const xRef = useRef(x)
  xRef.current = x
  const still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  const speak = useCallback((text: string, ms = 2600) => {
    window.clearTimeout(sayTimer.current)
    setSay(text)
    sayTimer.current = window.setTimeout(() => setSay(null), ms)
  }, [])

  // The day's routine: walk somewhere, do something there, walk on.
  const next = useCallback(() => {
    window.clearTimeout(timer.current)
    if (still) return
    const max = Math.max(40, window.innerWidth - W - 24)
    if (Math.random() < 0.55) {
      const from = xRef.current
      let to = 24 + Math.random() * (max - 24)
      if (Math.abs(to - from) < 120) to = from > max / 2 ? from - 180 : from + 180
      to = Math.min(max, Math.max(24, to))
      const ms = Math.abs(to - from) / 0.045 // about 45 px a second
      setFace(to > from ? 1 : -1)
      setWalkMs(ms)
      setMood('walk')
      setX(to)
      timer.current = window.setTimeout(() => { setMood('idle'); timer.current = window.setTimeout(next, 900) }, ms)
    } else {
      const m = pick(IDLE)
      setMood(m)
      if (m === 'wave' && Math.random() < 0.6) speak(pick(['ሰላም! 👋', 'Hi Dagi!', 'Selam! 👋']))
      else if (m === 'work' && Math.random() < 0.35) speak(pick(['Measure twice, cut once.', 'Sawdust is my perfume.', 'Almost square…']))
      else if (m === 'yawn' && Math.random() < 0.5) speak('Is it 5:30 yet? 🥱')
      else if (m === 'sit' && Math.random() < 0.4) speak(pick(['ቡና ሰዓት? ☕', 'Just resting my eyes.', 'Five minutes…']))
      timer.current = window.setTimeout(next, m === 'sit' ? 7000 : m === 'work' ? 5200 : 3200)
    }
  }, [speak, still])

  useEffect(() => {
    timer.current = window.setTimeout(() => { speak('ሰላም! I’m Tiji 👋', 3200); next() }, 1600)
    const onResize = () => setX(v => Math.min(v, Math.max(24, window.innerWidth - W - 24)))
    // Her eyes follow the pointer.
    const onMove = (e: PointerEvent) => {
      const dx = e.clientX - (xRef.current + W / 2)
      setLook(Math.max(-1, Math.min(1, dx / 300)))
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.clearTimeout(timer.current); window.clearTimeout(sayTimer.current)
      window.removeEventListener('resize', onResize); window.removeEventListener('pointermove', onMove)
    }
  }, [next, speak])

  function poke() {
    window.clearTimeout(timer.current)
    // Stop where she is (mid-walk too).
    const at = box.current?.getBoundingClientRect().left
    if (at != null) setX(at)
    setWalkMs(0)
    setMood('jump')
    speak(pick(LINES))
    timer.current = window.setTimeout(() => { setMood('idle'); timer.current = window.setTimeout(next, 1400) }, 900)
  }

  // While walking she looks where she's going; otherwise at the pointer.
  const eye = mood === 'walk' ? face * 0.8 : look
  const sleepy = mood === 'yawn' || mood === 'sit'
  return (
    <div ref={box} className="glass-doll pointer-events-none fixed bottom-1 z-30 print:hidden" aria-hidden
      style={{ left: x, width: W, transition: mood === 'walk' ? `left ${walkMs}ms linear` : 'none' }}>
      {say && (
        <div className="glass-doll-say absolute bottom-[92px] left-1/2 w-max max-w-[220px] -translate-x-1/2 rounded-2xl border border-white/15 bg-slate-900/85 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur">
          {say}
        </div>
      )}
      <button type="button" tabIndex={-1} onClick={poke} title="Tiji" className={`pointer-events-auto block w-full cursor-pointer doll-${mood}`}>
        <svg viewBox="0 0 64 96" style={{ transform: `scaleX(${face})`, overflow: 'visible' }}>
          <ellipse cx="32" cy="93" rx="16" ry="2.6" fill="rgba(0,0,0,.35)" className="doll-shadow" />
          <g className="doll-body">
            {/* legs and shoes */}
            <g className="doll-leg doll-leg-b"><rect x="25" y="64" width="5" height="22" rx="2.5" fill="#7a4a24" /><ellipse cx="29" cy="87" rx="5" ry="2.6" fill="#1f2937" /></g>
            <g className="doll-leg doll-leg-f"><rect x="34" y="64" width="5" height="22" rx="2.5" fill="#8d5524" /><ellipse cx="38" cy="87" rx="5" ry="2.6" fill="#111827" /></g>
            {/* back arm */}
            <g className="doll-arm doll-arm-b"><rect x="17" y="38" width="5" height="20" rx="2.5" fill="#7a4a24" /></g>
            {/* habesha kemis with a tilet border */}
            <path d="M22 36c3-3 17-3 20 0l7 32H15z" fill="#f8f4ea" />
            <path d="M15.6 64h32.8l.9 4H14.7z" fill="#0f766e" /><path d="M15.2 66h33.6" stroke="#eab308" strokeWidth="1" /><path d="M15 67.2h34" stroke="#dc2626" strokeWidth=".8" />
            <path d="M31 37h2v27h-2z" fill="#0f766e" /><path d="M31.6 37v27" stroke="#eab308" strokeWidth=".6" />
            {/* front arm, with a hammer when she works */}
            <g className="doll-arm doll-arm-f">
              <rect x="42" y="38" width="5" height="20" rx="2.5" fill="#8d5524" />
              {mood === 'work' && <g><rect x="43" y="56" width="2.4" height="12" rx="1" fill="#a16207" /><rect x="39.5" y="66" width="9.5" height="4" rx="1" fill="#9ca3af" /></g>}
            </g>
            {mood === 'work' && <g className="doll-plank"><rect x="44" y="82" width="22" height="4" rx="1" fill="#c08a4f" /><path d="M48 82v4M54 82v4M60 82v4" stroke="#8a5a2b" strokeWidth=".6" /></g>}
            {/* head: afro puff, face, pencil behind the ear */}
            <g className="doll-head">
              <circle cx="32" cy="9" r="8.5" fill="#1c1917" /><circle cx="25" cy="13" r="6" fill="#1c1917" /><circle cx="39" cy="13" r="6" fill="#1c1917" />
              <circle cx="32" cy="22" r="12" fill="#8d5524" />
              <path d="M21 18c3-7 19-8 22 0" fill="#1c1917" />
              <rect x="40" y="13" width="2.6" height="12" rx="1" transform="rotate(25 41 19)" fill="#facc15" /><path d="M43.4 23.6l1 2.3-2.2-1z" fill="#f5d0a9" />
              <g className="doll-eyes">
                <ellipse cx="27.5" cy="22" rx="2.6" ry={sleepy ? 0.6 : 3} fill="#fff" />
                <ellipse cx="36.5" cy="22" rx="2.6" ry={sleepy ? 0.6 : 3} fill="#fff" />
                {!sleepy && <><circle cx={27.5 + eye * 1.1} cy="22.4" r="1.5" fill="#1c1917" /><circle cx={36.5 + eye * 1.1} cy="22.4" r="1.5" fill="#1c1917" /></>}
              </g>
              <circle cx="24.5" cy="26.5" r="2" fill="#f87171" opacity=".45" /><circle cx="39.5" cy="26.5" r="2" fill="#f87171" opacity=".45" />
              {mood === 'yawn' ? <ellipse cx="32" cy="28.6" rx="2.4" ry="3" fill="#3f1d10" />
                : mood === 'jump' ? <path d="M28 27.5q4 4.5 8 0z" fill="#3f1d10" />
                : <path d="M28.5 27.5q3.5 2.6 7 0" stroke="#3f1d10" strokeWidth="1.3" fill="none" strokeLinecap="round" />}
            </g>
          </g>
        </svg>
      </button>
    </div>
  )
}
