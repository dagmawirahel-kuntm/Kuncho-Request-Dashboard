import { useState } from 'react'
import { ChevronDown, Info } from 'lucide-react'
import { TRIP_LANGS, tpParts, tripParts, type TripLang, type TripPhrase, type TripWord } from '@/lib/tripWords'

/** A word in the driver's language; with both, the Amharic sits under the English. */
export function TT({ lang, k, subClass = '' }: { lang: TripLang; k: TripWord; subClass?: string }) {
  const { main, sub } = tripParts(lang, k)
  return <>{main}{sub && <span lang="am" className={`block font-ethiopic text-[0.9em] font-normal opacity-85 ${subClass}`}>{sub}</span>}</>
}

/** A phrase with something in it, the same way. */
export function TP({ lang, k, args, subClass = '' }: { lang: TripLang; k: TripPhrase; args: string[]; subClass?: string }) {
  const { main, sub } = tpParts(lang, k, ...args)
  return <>{main}{sub && <span lang="am" className={`block font-ethiopic text-[0.9em] font-normal opacity-85 ${subClass}`}>{sub}</span>}</>
}

/** English, Amharic or both — remembered on this phone. */
export function TripLangToggle({ lang, onChange }: { lang: TripLang; onChange: (l: TripLang) => void }) {
  return (
    <div role="group" aria-label="Language · ቋንቋ" className="inline-flex rounded-lg border bg-white p-0.5 text-xs dark:border-slate-600 dark:bg-slate-800">
      {TRIP_LANGS.map(([l, label]) => (
        <button key={l} type="button" aria-pressed={lang === l} onClick={() => onChange(l)}
          className={`rounded-md px-2.5 py-1 font-medium ${lang === l ? 'bg-brand text-white' : 'text-slate-600 dark:text-slate-300'}`}>{label}</button>
      ))}
    </div>
  )
}

const HOW_KEY = 'trips-how-closed'
const STEPS: TripWord[] = ['how1', 'how2', 'how3', 'how4', 'how5']

/** What starting and ending a trip records, and why it's done on the spot. Open until the driver closes it. */
export function HowTripsWork({ lang }: { lang: TripLang }) {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(HOW_KEY) !== '1' } catch { return true } })
  const toggle = () => {
    const next = !open
    setOpen(next)
    try { localStorage.setItem(HOW_KEY, next ? '0' : '1') } catch { /* not remembered */ }
  }
  return (
    <section className="rounded-2xl border border-sky-200 bg-sky-50 text-sky-950 dark:border-sky-800/50 dark:bg-sky-900/20 dark:text-sky-100">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-start gap-2 px-4 py-3 text-left">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-sky-600 dark:text-sky-300" />
        <span className="flex-1 text-sm font-semibold"><TT lang={lang} k="howTitle" /></span>
        <ChevronDown className={`mt-0.5 h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <ol className="space-y-2 px-4 pb-4 text-sm">
          {STEPS.map((k, i) => (
            <li key={k} className="flex gap-2.5">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-600 text-[11px] font-bold text-white">{i + 1}</span>
              <span className="min-w-0"><TT lang={lang} k={k} subClass="mt-0.5" /></span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}
