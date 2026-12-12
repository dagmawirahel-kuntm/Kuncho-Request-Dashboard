import { useEffect, useRef, useState, type Ref } from 'react'

// Dimmi, a thoroughly bored orange tabby who lives along the bottom of the
// Glass theme (one account only; see AppShell), and Amed, the grey kitten
// who drops by if you stay long enough.
//
// - Glass on: Dimmi makes an entrance, struts in, pauses for effect, sits.
// - Glass off: she walks out. If you switched away before she'd even settled,
//   she has words about it on the way out, and next time you turn Glass on
//   she takes her sweet time coming back.
// - Glass back on while she's leaving: she stops and turns round.
// - Stay a few minutes and Amed turns up: tag, chasing, paw-batting, a nap
//   together, then he goes home.
// - Poke either of them. Eyes follow the pointer. Reduced motion: no walking,
//   no visits, she simply sits there.

export type CatMood = 'walk' | 'strut' | 'run' | 'idle' | 'sit' | 'loaf' | 'groom' | 'stretch' | 'yawn' | 'poke' | 'play'
type Id = 'dimmi' | 'amed'
type Cat = { shown: boolean; x: number; face: 1 | -1; mood: CatMood; walkMs: number; say: string | null }
type Phase = 'gone' | 'entering' | 'here' | 'leaving'

const SIZE: Record<Id, number> = { dimmi: 96, amed: 72 }
const LOOKS: Record<Id, { fur: string; stripe: string; belly: string; eye: string; bored: boolean }> = {
  dimmi: { fur: '#e8964a', stripe: '#c06a28', belly: '#f6c48f', eye: '#d9e85a', bored: true },
  amed: { fur: '#a9b1c4', stripe: '#67718b', belly: '#eef0f5', eye: '#7ee0c3', bored: false },
}

const POKED = [
  'Mrrp.', '…', 'Rude.', 'ምያው።', 'You click, I ignore.', 'Is this payroll? Wake me when it’s done.', 'I could knock that off the table.',
  'Busy. (Napping.)', 'Five more minutes.', 'Did you just poke me?', 'Feed me, then we’ll talk.', 'Boring.', 'Ugh. Fine. Hi.',
]
const KITTEN_POKED = ['Mew!', 'Hi hi hi!', 'ሚያው!', 'Play with me!', 'Is that a mouse?', 'Again!']
const ARRIVE = ['I have arrived.', 'Hold your applause.', 'You may now begin working.', 'ሰላም። You’re welcome.', 'The star of the show is here.']
const QUICK = ['Wait. I JUST sat down.', 'Wow. Okay. Bye then.', 'Commitment issues, I see.', 'Fine. I didn’t like it here anyway.', 'That’s it? That was the visit?']
const QUICK_BACK = ['Next time I’m taking my time.', 'Don’t call me back in five seconds.', 'I’ll be in my room.', 'Remember this moment.']
const BYE = ['Finally. Some peace.', 'Call me when it’s dark again.', 'ቻው።', 'Off to nap somewhere else.']
const ROUTINE: CatMood[] = ['sit', 'loaf', 'groom', 'loaf', 'stretch', 'yawn', 'idle', 'sit', 'loaf']
const QUICK_MS = 30_000 // switching away sooner than this is "too fast"
const SULK_KEY = 'kuncho.glass.catSulk'

const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)]
const rand = (a: number, b: number) => a + Math.random() * (b - a)
const vw = () => window.innerWidth
const maxX = (id: Id) => Math.max(40, vw() - SIZE[id] - 24)
const clampX = (id: Id, x: number) => Math.min(maxX(id), Math.max(24, x))
const readSulk = () => { try { return localStorage.getItem(SULK_KEY) === '1' } catch { return false } }
const writeSulk = (on: boolean) => { try { if (on) localStorage.setItem(SULK_KEY, '1'); else localStorage.removeItem(SULK_KEY) } catch { /* private mode */ } }

class Cut extends Error {}
const OFF: Cat = { shown: false, x: -200, face: -1, mood: 'sit', walkMs: 0, say: null }

/**
 * `on` is whether Glass is the current theme; keep this mounted for the
 * Glass account either way so she can walk out. `pose` (with `who`) just
 * draws one cat standing still in that pose, for previews.
 */
export function GlassCat({ on = true, pose, who = 'dimmi', visitAfterMs = 150_000 }: { on?: boolean; pose?: CatMood; who?: Id; visitAfterMs?: number }) {
  if (pose) return <CatSprite id={who} cat={{ ...OFF, shown: true, x: 0, mood: pose }} eye={0} onPoke={() => {}} />
  return <Cats on={on} visitAfterMs={visitAfterMs} />
}

function Cats({ on, visitAfterMs }: { on: boolean; visitAfterMs: number }) {
  const [cats, setCats] = useState<Record<Id, Cat>>({ dimmi: OFF, amed: OFF })
  const [pointer, setPointer] = useState(-1)
  const catsRef = useRef(cats)
  catsRef.current = cats
  const els = useRef<Record<Id, HTMLDivElement | null>>({ dimmi: null, amed: null })
  const timers = useRef(new Set<number>())
  const sayTimers = useRef<Record<Id, number | undefined>>({ dimmi: undefined, amed: undefined })
  const gen = useRef(0)
  const kind = useRef('')
  const phase = useRef<Phase>('gone')
  const hereSince = useRef(0)
  const visitAt = useRef(0)
  const still = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

  // ---- small stage tools ----
  const later = (fn: () => void, ms: number) => {
    const t = window.setTimeout(() => { timers.current.delete(t); fn() }, ms)
    timers.current.add(t)
  }
  const set = (id: Id, p: Partial<Cat>) => setCats(c => ({ ...c, [id]: { ...c[id], ...p } }))
  const say = (id: Id, text: string, ms = 2800) => {
    window.clearTimeout(sayTimers.current[id])
    set(id, { say: text })
    sayTimers.current[id] = window.setTimeout(() => set(id, { say: null }), ms)
  }
  const at = (id: Id) => els.current[id]?.getBoundingClientRect().left ?? catsRef.current[id].x
  const halt = (id: Id) => set(id, { x: at(id), walkMs: 0 })
  // A scene is an async script; starting another scene cuts the one running.
  const scene = (name: string, body: (g: number) => Promise<void>) => {
    const g = ++gen.current
    kind.current = name
    body(g).catch(e => { if (!(e instanceof Cut)) console.error(e) })
  }
  const wait = (g: number, ms: number) => new Promise<void>((ok, cut) => later(() => (g === gen.current ? ok() : cut(new Cut())), ms))
  const walk = async (g: number, id: Id, to: number, speed: number, mood: CatMood = 'walk') => {
    const from = at(id)
    const ms = Math.max(1, (Math.abs(to - from) / speed) * 1000)
    set(id, { x: from, walkMs: 0, mood, face: to >= from ? 1 : -1 })
    await wait(g, 30) // let her stand at `from` first so the walk starts from there
    set(id, { x: to, walkMs: ms })
    await wait(g, ms)
  }
  const offEdge = (id: Id, x: number) => (x + SIZE[id] / 2 < vw() / 2 ? -SIZE[id] - 20 : vw() + 20)
  const sendHome = (g: number) => { // Amed leaves on his own, alongside whatever Dimmi is doing
    if (!catsRef.current.amed.shown) return
    halt('amed')
    walk(g, 'amed', offEdge('amed', at('amed')), 150, 'run').then(() => set('amed', { shown: false }), () => {})
  }

  // ---- scenes ----
  function enter() {
    phase.current = 'entering'
    scene('enter', async g => {
      const home = clampX('dimmi', vw() * rand(0.55, 0.72))
      if (still) {
        set('dimmi', { shown: true, x: home, walkMs: 0, mood: 'sit', face: -1 })
        phase.current = 'here'; hereSince.current = Date.now()
        return
      }
      const sulk = readSulk()
      await wait(g, sulk ? rand(6000, 9000) : 700)
      set('dimmi', { shown: true, x: vw() + 20, walkMs: 0, mood: 'walk', face: -1 })
      await wait(g, 40)
      if (sulk) {
        await walk(g, 'dimmi', vw() - 190, 24)
        set('dimmi', { mood: 'sit' }); say('dimmi', 'Oh, NOW you want me?', 3000)
        await wait(g, 3200)
        await walk(g, 'dimmi', home, 22)
        set('dimmi', { mood: 'sit', face: 1 }); say('dimmi', 'I’m taking my time. As promised.', 3400) // back turned
        await wait(g, 4200)
        set('dimmi', { face: -1 }); say('dimmi', '…fine. Hi.')
        writeSulk(false)
      } else {
        await walk(g, 'dimmi', vw() - 170, 75, 'strut')
        set('dimmi', { mood: 'idle' }); say('dimmi', 'Ahem.', 1400)
        await wait(g, 1300)
        await walk(g, 'dimmi', home, 75, 'strut')
        set('dimmi', { mood: 'sit', face: -1 }); say('dimmi', pick(ARRIVE), 3200)
      }
      await wait(g, 2600)
      life()
    })
  }

  function leave() {
    const quick = phase.current === 'entering' || Date.now() - hereSince.current < QUICK_MS
    phase.current = 'leaving'
    scene('leave', async g => {
      if (still) { set('dimmi', { shown: false }); set('amed', { shown: false }); phase.current = 'gone'; return }
      if (catsRef.current.amed.shown) say('amed', 'Bye bye!')
      sendHome(g)
      if (!catsRef.current.dimmi.shown) { phase.current = 'gone'; return } // she hadn't even appeared yet
      halt('dimmi')
      const out = offEdge('dimmi', at('dimmi'))
      if (quick) {
        writeSulk(true)
        set('dimmi', { mood: 'poke' }); say('dimmi', pick(QUICK), 2600)
        await wait(g, 2400)
        const from = at('dimmi')
        await walk(g, 'dimmi', from + (out - from) * 0.4, 70, 'strut')
        // stops, looks back over her shoulder
        set('dimmi', { mood: 'sit', face: out > from ? -1 : 1 }); say('dimmi', pick(QUICK_BACK), 2800)
        await wait(g, 2600)
        await walk(g, 'dimmi', out, 90, 'strut')
      } else {
        set('dimmi', { mood: 'sit' }); say('dimmi', pick(BYE), 2400)
        await wait(g, 1600)
        await walk(g, 'dimmi', out, 50)
      }
      set('dimmi', { shown: false, say: null })
      phase.current = 'gone'
    })
  }

  function comeBack() {
    phase.current = 'entering'
    writeSulk(false)
    scene('back', async g => {
      halt('dimmi')
      sendHome(g)
      const x = at('dimmi')
      set('dimmi', { mood: 'sit', face: x + SIZE.dimmi / 2 > vw() / 2 ? -1 : 1 })
      say('dimmi', pick(['Make up your mind.', 'Oh, so we’re back.', 'I knew you’d miss me.']))
      await wait(g, 2000)
      if (x < 24 || x > maxX('dimmi')) await walk(g, 'dimmi', clampX('dimmi', vw() * 0.62), 60, 'strut')
      set('dimmi', { mood: 'sit' })
      await wait(g, 1500)
      life()
    })
  }

  function life() {
    if (phase.current !== 'here') { phase.current = 'here'; hereSince.current = Date.now(); visitAt.current = Date.now() + visitAfterMs }
    scene('life', async g => {
      if (still) { set('dimmi', { mood: 'sit' }); return }
      for (;;) {
        if (Date.now() >= visitAt.current) { await visit(g); continue }
        if (Math.random() < 0.35) {
          const from = at('dimmi'), max = maxX('dimmi')
          let to = rand(24, max)
          if (Math.abs(to - from) < 140) to = from > max / 2 ? from - 200 : from + 200
          await walk(g, 'dimmi', clampX('dimmi', to), 30)
          set('dimmi', { mood: 'sit' })
          await wait(g, 2500)
        } else {
          const m = pick(ROUTINE)
          set('dimmi', { mood: m })
          if (m === 'yawn' && Math.random() < 0.6) say('dimmi', pick(['*yawn*', 'Ugh. Mondays.', 'So… tired… of resting.']))
          else if (m === 'loaf' && Math.random() < 0.3) say('dimmi', pick(['zzz', 'Do not disturb.', 'Out of office.']))
          else if (m === 'sit' && Math.random() < 0.25) say('dimmi', pick(['…', 'Nothing ever happens here.', 'Is it lunch yet?']))
          else if (m === 'groom' && Math.random() < 0.25) say('dimmi', 'Busy.')
          await wait(g, m === 'loaf' ? 14000 : m === 'sit' ? 8000 : m === 'groom' ? 6000 : 4200)
        }
      }
    })
  }

  // Amed drops by: tag, a chase or three, paw-batting, a nap together, home.
  async function visit(g: number) {
    kind.current = 'visit'
    const mid = vw() / 2
    let d = at('dimmi')
    if (d < 40 || d > maxX('dimmi') - 40) { await walk(g, 'dimmi', clampX('dimmi', vw() * 0.6), 30); d = at('dimmi') }
    set('dimmi', { mood: 'sit' })
    const fromLeft = d + SIZE.dimmi / 2 > mid
    set('amed', { shown: true, x: fromLeft ? -SIZE.amed - 20 : vw() + 20, walkMs: 0, mood: 'run', face: fromLeft ? 1 : -1, say: null })
    await wait(g, 60)
    await walk(g, 'amed', fromLeft ? 60 : vw() - SIZE.amed - 60, 220, 'run') // zoomies onto the screen
    say('amed', pick(['Mew!', 'Dimmi! Dimmi! Dimmi!', 'ሚያው! Play?']))
    set('dimmi', { face: fromLeft ? -1 : 1 })
    await walk(g, 'amed', fromLeft ? d - SIZE.amed + 14 : d + SIZE.dimmi - 14, 220, 'run')
    set('amed', { mood: 'sit' })
    say('dimmi', pick(['Oh no. Not him.', 'Ugh. The kitten.', 'I was told there would be no kittens.']))
    await wait(g, 2800)
    set('amed', { mood: 'poke' }); say('amed', 'Tag! You’re it!', 1800)
    await wait(g, 700)
    for (let round = 0; round < 3; round++) {
      const a = at('amed')
      const to = clampX('amed', a + SIZE.amed / 2 < mid ? rand(mid + 100, vw() - 80) : rand(40, mid - 160))
      const dir: 1 | -1 = to > a ? 1 : -1
      if (round === 0) say('dimmi', '…fine.', 1600)
      await Promise.all([
        walk(g, 'amed', to, 190, 'run'),
        (async () => { await wait(g, 450); await walk(g, 'dimmi', clampX('dimmi', to - dir * (SIZE.dimmi - 18)), 170, 'run') })(),
      ])
      set('amed', { mood: 'play', face: dir === 1 ? -1 : 1 })
      set('dimmi', { mood: 'play', face: dir })
      if (round === 1) say('dimmi', 'I am NOT having fun.', 2200)
      if (round === 2) say('amed', 'Again! Again!', 1800)
      await wait(g, 2400)
    }
    set('dimmi', { mood: 'poke' }) // the pounce
    await wait(g, 700)
    set('dimmi', { mood: 'loaf' }); set('amed', { mood: 'loaf' })
    say('dimmi', 'That was… acceptable.', 3000)
    await wait(g, 10000)
    set('amed', { mood: 'stretch' }); set('dimmi', { mood: 'sit' })
    await wait(g, 1500)
    say('amed', 'Bye bye, Dimmi!', 2000)
    await walk(g, 'amed', offEdge('amed', at('amed')), 120, 'run')
    set('amed', { shown: false, say: null })
    say('dimmi', 'Don’t come back. (Come back.)', 3400)
    await wait(g, 3200)
    visitAt.current = Date.now() + rand(300_000, 420_000)
    kind.current = 'life'
  }

  function poke(id: Id) {
    if (id === 'amed') { say('amed', pick(KITTEN_POKED), 1800); return }
    if (kind.current !== 'life' && kind.current !== 'poke') { say('dimmi', pick(POKED)); return }
    scene('poke', async g => {
      halt('dimmi')
      set('dimmi', { mood: 'poke' }); say('dimmi', pick(POKED))
      await wait(g, 900)
      set('dimmi', { mood: 'sit' })
      await wait(g, 2600)
      life()
    })
  }

  // ---- wiring ----
  useEffect(() => {
    if (on) {
      if (phase.current === 'gone') enter()
      else if (phase.current === 'leaving') comeBack()
    } else if (phase.current === 'entering' || phase.current === 'here') leave()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on])

  useEffect(() => {
    const t = timers.current, s = sayTimers.current
    const onMove = (e: PointerEvent) => setPointer(e.clientX)
    const onResize = () => {
      if (phase.current !== 'here' || kind.current !== 'life') return
      ;(['dimmi', 'amed'] as Id[]).forEach(id => { if (catsRef.current[id].x > maxX(id)) set(id, { x: maxX(id), walkMs: 0 }) })
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('resize', onResize)
      t.forEach(id => window.clearTimeout(id)); t.clear()
      window.clearTimeout(s.dimmi); window.clearTimeout(s.amed)
      gen.current++; phase.current = 'gone' // a remount starts over cleanly
    }
  }, [])

  return (
    <>
      {(['amed', 'dimmi'] as Id[]).map(id => {
        const c = cats[id]
        if (!c.shown) return null
        // Walking or running, she looks ahead; otherwise, lazily, at the pointer.
        const moving = c.mood === 'walk' || c.mood === 'strut' || c.mood === 'run'
        const eye = moving || pointer < 0 ? 0.6 : Math.max(-1, Math.min(1, (pointer - (c.x + SIZE[id] / 2)) / 320)) * c.face
        return <CatSprite key={id} id={id} cat={c} eye={eye} onPoke={() => poke(id)} boxRef={el => { els.current[id] = el }} />
      })}
    </>
  )
}

function CatSprite({ id, cat, eye, onPoke, boxRef }: { id: Id; cat: Cat; eye: number; onPoke: () => void; boxRef?: Ref<HTMLDivElement> }) {
  const { fur, stripe, belly, eye: iris, bored } = LOOKS[id]
  const w = SIZE[id]
  const { mood, face } = cat
  const asleep = mood === 'loaf' || mood === 'yawn'
  // Keep the speech bubble on screen when she's near an edge.
  const mid = cat.x + w / 2
  const sayAt = mid < 130 ? 'left-0' : mid > window.innerWidth - 130 ? 'right-0' : 'left-1/2 -translate-x-1/2'
  return (
    <div ref={boxRef} className={`glass-cat ${id === 'amed' ? 'kitten' : ''} pointer-events-none fixed bottom-1 z-30 print:hidden`} aria-hidden
      style={{ left: cat.x, width: w, transition: cat.walkMs ? `left ${cat.walkMs}ms linear` : 'none' }}>
      {cat.say && (
        <div className={`glass-cat-say absolute w-max max-w-[230px] rounded-2xl ${sayAt} border border-white/15 bg-slate-900/85 px-3 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur`}
          style={{ bottom: Math.round(w * 0.77), ['--tail' as string]: mid < 130 ? `${w / 2}px` : mid > window.innerWidth - 130 ? `calc(100% - ${w / 2}px)` : '50%' }}>
          {cat.say}
        </div>
      )}
      {mood === 'loaf' && <span className={`cat-z absolute top-0 text-sm font-bold text-white/75 ${face === 1 ? 'right-0' : 'left-0'}`}>z<span className="ml-0.5 text-[10px]">z</span></span>}
      <button type="button" tabIndex={-1} onClick={onPoke} title={id === 'amed' ? 'Amed' : 'Dimmi'} className={`pointer-events-auto block w-full cursor-pointer cat-${mood}`}>
        <svg viewBox="0 0 100 70" style={{ transform: `scaleX(${face})`, overflow: 'visible' }}>
          <ellipse cx="50" cy="67" rx="31" ry="3" fill="rgba(0,0,0,.35)" />
          <g className="cat-all">
            <path className="cat-tail" d="M27 44C12 42 6 26 13 14" stroke={fur} strokeWidth="5.5" strokeLinecap="round" fill="none" />
            <path className="cat-tail-tip" d="M14.5 17.5 13 14" stroke={stripe} strokeWidth="5.5" strokeLinecap="round" />
            <rect className="cat-leg cat-leg-b2" x="33" y="47" width="5" height="17" rx="2.5" fill={stripe} />
            <rect className="cat-leg cat-leg-f2" x="66" y="47" width="5" height="17" rx="2.5" fill={stripe} />
            <g className="cat-body">
              <ellipse cx="49" cy="43" rx="25" ry="12.5" fill={fur} />
              <ellipse cx="52" cy="49" rx="16" ry="5.5" fill={belly} />
              <path d="M38 31.5q2 5 0 9M46 30.6q2 5.5 0 10M54 30.8q2 5 0 9" stroke={stripe} strokeWidth="2.2" strokeLinecap="round" fill="none" />
            </g>
            <rect className="cat-leg cat-leg-b1" x="27" y="47" width="5.5" height="17" rx="2.7" fill={fur} />
            <rect className="cat-leg cat-leg-f1" x="60" y="47" width="5.5" height="17" rx="2.7" fill={fur} />
            <g className="cat-head">
              <polygon className="cat-ear cat-ear-b" points="64,23 66,9 74,19" fill={stripe} />
              <polygon className="cat-ear cat-ear-f" points="77,18 85,7 87,23" fill={fur} />
              <polygon points="79.5,18 84.6,11 85.6,21" fill="#f9a8b4" />
              <circle cx="75" cy="30" r="12.5" fill={fur} />
              <path d="M70 19.5q2 3 1 6M75 18.5v6M80 19.5q-2 3-1 6" stroke={stripe} strokeWidth="1.6" strokeLinecap="round" fill="none" />
              <ellipse cx="78" cy="36" rx="6.5" ry="4.2" fill={belly} />
              {asleep ? (
                <g stroke="#3b1f0b" strokeWidth="1.3" strokeLinecap="round" fill="none"><path d="M68.5 29.5q2.3 1.6 4.6 0" /><path d="M77.5 29.5q2.3 1.6 4.6 0" /></g>
              ) : bored ? (
                <g>
                  <ellipse cx="70.8" cy="29.5" rx="2.9" ry="2.6" fill={iris} /><ellipse cx="79.8" cy="29.5" rx="2.9" ry="2.6" fill={iris} />
                  <ellipse cx={70.8 + eye} cy="29.9" rx=".85" ry="2" fill="#111" /><ellipse cx={79.8 + eye} cy="29.9" rx=".85" ry="2" fill="#111" />
                  {/* heavy, bored lids */}
                  <path d={mood === 'poke' ? 'M67.6 27.4h6.4' : 'M67.4 29.4q3.4-4.4 6.8 0z'} fill={fur} stroke="#3b1f0b" strokeWidth=".9" />
                  <path d={mood === 'poke' ? 'M76.6 27.4h6.4' : 'M76.4 29.4q3.4-4.4 6.8 0z'} fill={fur} stroke="#3b1f0b" strokeWidth=".9" />
                </g>
              ) : (
                <g>{/* a kitten: big round eyes, wide open */}
                  <circle cx="70.6" cy="29.2" r="3.4" fill={iris} /><circle cx="79.8" cy="29.2" r="3.4" fill={iris} />
                  <circle cx={70.6 + eye} cy="29.4" r="2" fill="#111" /><circle cx={79.8 + eye} cy="29.4" r="2" fill="#111" />
                  <circle cx={71.4 + eye} cy="28.4" r=".7" fill="#fff" /><circle cx={80.6 + eye} cy="28.4" r=".7" fill="#fff" />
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
