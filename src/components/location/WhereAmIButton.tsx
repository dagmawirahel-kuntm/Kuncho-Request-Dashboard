// The "Where am I" drop (576): floats on the edge of every page so anyone can
// pin the place they're at without leaving what they're doing. Drag it up,
// down or across to the other edge; it remembers where it was left. Idle, it
// tucks half into the edge so it never sits over the page's own buttons.
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { X } from 'lucide-react'

const WhereAmIPage = lazy(() => import('@/pages/locations/WhereAmIPage'))

const SIZE = 56
const MARGIN = 10
const KEY = 'kuncho.whereami.button'
type Spot = { side: 'left' | 'right'; y: number } // y: fraction of the window's height

// The drop's outline and the hole inside it (100 × 100).
const OUTER = 'M50 11 C47 17 38 21 28.2 27.9 A38 38 0 1 0 71.8 27.9 C62 21 53 17 50 11 Z'
const HOLE = 'M50 31 C48 33.5 43.8 35.3 37.75 38.8 A24.5 24.5 0 1 0 62.25 38.8 C56.2 35.3 52 33.5 50 31 Z'
const RING = `${OUTER} ${HOLE}`

function readSpot(): Spot {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? '') as Spot
    if ((s.side === 'left' || s.side === 'right') && s.y >= 0 && s.y <= 1) return s
  } catch { /* first visit, or storage blocked */ }
  return { side: 'right', y: 0.62 }
}
function saveSpot(s: Spot) {
  try { localStorage.setItem(KEY, JSON.stringify(s)) } catch { /* not kept: fine */ }
}
const clampY = (px: number) => Math.min(window.innerHeight - SIZE - 72, Math.max(72, px))

/** The drop: a ring with a point on top, white inside, a "you are here" dot. */
function Drop({ pulse }: { pulse: boolean }) {
  return (
    <svg viewBox="0 0 100 100" width={SIZE} height={SIZE} aria-hidden className="drop-shadow-[0_6px_10px_rgba(15,23,42,0.28)]">
      <path d={HOLE} className="fill-white dark:fill-slate-100" />
      <path
        className="fill-brand"
        fillRule="evenodd"
        d={RING}
      />
      <circle cx="50" cy="60" r="6.5" className="fill-brand">
        {pulse && <animate attributeName="r" values="6.5;9;6.5" dur="1.8s" repeatCount="indefinite" />}
      </circle>
      {pulse && (
        <circle cx="50" cy="60" r="7" className="fill-none stroke-brand" strokeWidth="2.5">
          <animate attributeName="r" values="7;20" dur="1.8s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.6;0" dur="1.8s" repeatCount="indefinite" />
        </circle>
      )}
    </svg>
  )
}

export function WhereAmIButton() {
  const location = useLocation()
  const [spot, setSpot] = useState<Spot>(readSpot)
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const [open, setOpen] = useState(false)
  const [tucked, setTucked] = useState(false)
  const start = useRef<{ x: number; y: number; moved: boolean; id: number } | null>(null)
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const wake = useCallback(() => {
    setTucked(false)
    clearTimeout(idle.current)
    idle.current = setTimeout(() => setTucked(true), 4000)
  }, [])
  useEffect(() => { wake(); return () => clearTimeout(idle.current) }, [wake])

  // A link inside the panel goes to another page: the panel steps aside.
  useEffect(() => { setOpen(false) }, [location.pathname])
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  // Stay on screen when the window changes size.
  const [, rerender] = useState(0)
  useEffect(() => {
    const onResize = () => rerender(n => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  if (location.pathname === '/where-am-i') return null

  const onDown = (e: React.PointerEvent) => {
    start.current = { x: e.clientX, y: e.clientY, moved: false, id: e.pointerId }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    wake()
  }
  const onMove = (e: React.PointerEvent) => {
    const s = start.current
    if (!s || s.id !== e.pointerId) return
    if (!s.moved && Math.hypot(e.clientX - s.x, e.clientY - s.y) < 8) return
    s.moved = true
    setDrag({ x: e.clientX - SIZE / 2, y: clampY(e.clientY - SIZE / 2) })
  }
  const onUp = (e: React.PointerEvent) => {
    const s = start.current
    start.current = null
    if (!s) return
    if (!s.moved) { setOpen(true); return }
    const next: Spot = { side: e.clientX < window.innerWidth / 2 ? 'left' : 'right', y: clampY(e.clientY - SIZE / 2) / window.innerHeight }
    setDrag(null); setSpot(next); saveSpot(next); wake()
  }

  const top = drag ? drag.y : clampY(spot.y * window.innerHeight)
  const tuck = tucked && !drag && !open ? SIZE * 0.45 : 0
  const left = drag ? drag.x : spot.side === 'left' ? MARGIN - tuck : window.innerWidth - SIZE - MARGIN + tuck

  return (
    <>
      <button
        type="button"
        aria-label="Where am I — pin the place you're at"
        title="Where am I"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => { start.current = null; setDrag(null) }}
        onPointerEnter={wake}
        onFocus={wake}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true) } }}
        style={{ left, top, width: SIZE, height: SIZE, touchAction: 'none' }}
        className={`group fixed z-[60] select-none rounded-full outline-none focus-visible:ring-2 focus-visible:ring-brand print:hidden
          ${drag ? 'scale-110 cursor-grabbing' : 'cursor-pointer transition-[left,top,opacity,transform] duration-300 ease-out hover:scale-105 active:scale-95'}
          ${tuck ? 'opacity-60' : 'opacity-100'}`}
      >
        <Drop pulse={!tucked && !drag} />
        <span className={`pointer-events-none absolute top-1/2 hidden -translate-y-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 sm:block
          ${spot.side === 'left' ? 'left-full ml-2' : 'right-full mr-2'}`}>Where am I</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-[65] print:hidden" role="dialog" aria-modal="true" aria-label="Where am I">
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-[1px]" onClick={() => setOpen(false)} />
          <div className={`absolute flex flex-col overflow-hidden bg-slate-50 shadow-2xl dark:bg-slate-900
            inset-x-0 bottom-0 max-h-[90vh] rounded-t-2xl
            sm:inset-y-0 sm:bottom-auto sm:max-h-none sm:w-[30rem] sm:rounded-none ${spot.side === 'left' ? 'sm:left-0 sm:right-auto' : 'sm:right-0 sm:left-auto'}`}>
            <div className="flex items-center justify-between border-b bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-800">
              <div className="flex items-center gap-2">
                <svg viewBox="0 0 100 100" width={22} height={22} aria-hidden><path className="fill-brand" fillRule="evenodd" d={RING} /></svg>
                <h2 className="font-semibold text-slate-800 dark:text-slate-100">Where am I</h2>
              </div>
              <button onClick={() => setOpen(false)} aria-label="Close" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">
              <Suspense fallback={<p className="py-10 text-center text-sm text-slate-400">Loading…</p>}>
                <WhereAmIPage embedded />
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
