import { useEffect, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { addDays } from '@/lib/labour'
import { thisMonday, weekLabel } from '@/lib/labourDesk'
import { paneCls } from './styles'

// Layout pieces for the labour pay desk. From a tablet up (md) the desk is a
// fixed screen: each pane scrolls on its own, headings stay put, and a detail
// panel opens beside the list instead of below it. On a phone it is an
// ordinary page and the detail opens as a sheet over it.


/** A titled box. From md up it fills its slot and only its body scrolls. */
export function Pane({ title, sub, right, footer, children, className = '', bodyClass = '' }: {
  title?: ReactNode; sub?: ReactNode; right?: ReactNode; footer?: ReactNode; children: ReactNode; className?: string; bodyClass?: string
}) {
  return (
    <section className={`${paneCls} flex min-w-0 flex-col md:min-h-0 md:flex-1 ${className}`}>
      {(title || right) && (
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 dark:border-slate-700">
          <div className="min-w-0">
            {title && <h2 className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</h2>}
            {sub && <p className="truncate text-xs text-slate-500 dark:text-slate-400">{sub}</p>}
          </div>
          {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
        </header>
      )}
      <div className={`min-h-0 flex-1 md:overflow-auto ${bodyClass}`}>{children}</div>
      {footer && <footer className="shrink-0 border-t px-4 py-2 dark:border-slate-700">{footer}</footer>}
    </section>
  )
}

/**
 * A list with a detail panel. md+: side by side, each scrolling on its own
 * (the panel is wider on big screens). Phone: the panel is a full sheet.
 */
export function Split({ list, detail, onClose, wide = false }: { list: ReactNode; detail: ReactNode | null; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    if (!detail) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [detail, onClose])
  return (
    <div className={`flex flex-col gap-3 md:grid md:min-h-0 md:flex-1 ${detail
      ? wide ? 'md:grid-cols-[minmax(0,1fr)_minmax(340px,44%)] xl:grid-cols-[minmax(0,1fr)_560px]'
        : 'md:grid-cols-[minmax(0,1fr)_minmax(320px,40%)] xl:grid-cols-[minmax(0,1fr)_440px]'
      : 'md:grid-cols-1'}`}>
      <div className="flex min-w-0 flex-col md:min-h-0">{list}</div>
      {detail && (
        <>
          <div className="fixed inset-0 z-40 bg-slate-900/40 md:hidden" onClick={onClose} />
          <aside className="fixed inset-x-0 bottom-0 top-12 z-50 flex flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl dark:bg-slate-800
            md:static md:z-auto md:min-h-0 md:rounded-2xl md:border md:shadow-sm md:dark:border-slate-700">
            {detail}
          </aside>
        </>
      )}
    </div>
  )
}

/** The detail panel's own header and scrolling body. */
export function Detail({ title, sub, onClose, actions, children }: {
  title: ReactNode; sub?: ReactNode; onClose: () => void; actions?: ReactNode; children: ReactNode
}) {
  return (
    <>
      <header className="flex shrink-0 items-start gap-3 border-b px-4 py-3 dark:border-slate-700">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-slate-800 dark:text-slate-100">{title}</h3>
          {sub && <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{sub}</div>}
        </div>
        <button onClick={onClose} title="Close (Esc)" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700">
          <X className="h-4 w-4" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
      {actions && <footer className="flex shrink-0 flex-wrap gap-2 border-t px-4 py-3 dark:border-slate-700">{actions}</footer>}
    </>
  )
}

/** Monday-to-Sunday stepper. */
export function WeekNav({ week, onChange }: { week: string; onChange: (w: string) => void }) {
  const now = thisMonday()
  return (
    <div className="inline-flex items-center rounded-xl border bg-white text-sm shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <button onClick={() => onChange(addDays(week, -7))} className="rounded-l-xl px-2 py-1.5 text-slate-500 hover:bg-slate-50 dark:hover:bg-slate-700" title="Previous week">
        <ChevronLeft className="h-4 w-4" />
      </button>
      <span className="min-w-[8.5rem] px-1 text-center font-medium tabular-nums text-slate-700 dark:text-slate-200">{weekLabel(week)}</span>
      <button onClick={() => onChange(addDays(week, 7))} disabled={week >= now}
        className="px-2 py-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-30 dark:hover:bg-slate-700" title="Next week">
        <ChevronRight className="h-4 w-4" />
      </button>
      {week !== now && (
        <button onClick={() => onChange(now)} className="rounded-r-xl border-l px-2.5 py-1.5 text-xs font-medium text-brand hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-700">
          This week
        </button>
      )}
    </div>
  )
}

/** Small figure tile for the strip at the top of a tab. */
export function Stat({ label, value, sub, tone = 'slate', onClick, active }: {
  label: string; value: ReactNode; sub?: ReactNode; tone?: 'slate' | 'red' | 'amber' | 'green' | 'blue'; onClick?: () => void; active?: boolean
}) {
  const ring = { slate: '', red: 'text-red-600 dark:text-red-400', amber: 'text-amber-600 dark:text-amber-400', green: 'text-emerald-600 dark:text-emerald-400', blue: 'text-sky-600 dark:text-sky-400' }[tone]
  const Tag = onClick ? 'button' : 'div'
  return (
    <Tag onClick={onClick}
      className={`${paneCls} min-w-[9rem] flex-1 px-3.5 py-2.5 text-left ${onClick ? 'transition hover:border-brand/50' : ''} ${active ? 'border-brand ring-2 ring-brand/20' : ''}`}>
      <div className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{label}</div>
      <div className={`mt-0.5 text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100 ${ring}`}>{value}</div>
      {sub && <div className="truncate text-xs text-slate-500 dark:text-slate-400">{sub}</div>}
    </Tag>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="px-4 py-10 text-center text-sm text-slate-400">{children}</div>
}

export function Loading() {
  return (
    <div className="space-y-2 p-4">
      {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-8 animate-pulse rounded-lg bg-slate-100 dark:bg-slate-700/50" />)}
    </div>
  )
}

export function Search({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
      className="w-full min-w-0 rounded-lg border bg-white px-3 py-1.5 text-sm outline-none focus:border-brand sm:w-56 dark:border-slate-600 dark:bg-slate-900" />
  )
}

export function Toggle<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-900/50">
      {options.map(o => (
        <button key={o.id} onClick={() => onChange(o.id)}
          className={`rounded-md px-2.5 py-1 font-medium ${value === o.id ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-700 dark:text-slate-100' : 'text-slate-500'}`}>
          {o.label}
        </button>
      ))}
    </div>
  )
}
