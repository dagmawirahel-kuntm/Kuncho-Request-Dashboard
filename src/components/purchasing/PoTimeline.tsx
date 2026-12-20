import type { ReactNode } from 'react'
import { AlertCircle, Check, X } from 'lucide-react'

export type TimelineStep = {
  key: string
  label: string
  /** When it happened, or when it is due. */
  when?: string | null
  state: 'done' | 'current' | 'late' | 'todo' | 'cancelled'
  /** A line under the step. */
  note?: ReactNode
}

const DOT: Record<TimelineStep['state'], string> = {
  done: 'border-emerald-600 bg-emerald-600 text-white',
  current: 'border-brand bg-white text-brand dark:bg-slate-800',
  late: 'border-red-600 bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300',
  todo: 'border-slate-300 bg-white text-slate-400 dark:border-slate-600 dark:bg-slate-800',
  cancelled: 'border-red-600 bg-red-600 text-white',
}
const LINE: Record<TimelineStep['state'], string> = {
  done: 'bg-emerald-200 dark:bg-emerald-800/50', current: 'bg-slate-200 dark:bg-slate-700', late: 'bg-slate-200 dark:bg-slate-700',
  todo: 'bg-slate-200 dark:bg-slate-700', cancelled: 'bg-red-200',
}

/**
 * A purchase order's story, top to bottom: what happened and when, then the
 * step it is at, with that step's buttons and forms under it (children), then
 * what is still to come.
 */
export function PoTimeline({ title = 'What happened, and what’s next', steps, children }: { title?: string; steps: TimelineStep[]; children?: ReactNode }) {
  // The step it is at; once it is over (received or cancelled), the last step reached.
  const live = steps.findIndex(s => s.state === 'current' || s.state === 'late')
  const at = live >= 0 ? live : steps.map(s => s.state !== 'todo').lastIndexOf(true)
  return (
    <section className="rounded-2xl border bg-white p-4 sm:p-5 dark:border-slate-700 dark:bg-slate-800">
      <h2 className="mb-4 text-sm font-bold text-slate-800 dark:text-slate-100">{title}</h2>
      <ol>
        {steps.map((s, i) => {
          const last = i === steps.length - 1
          const here = i === at
          return (
            <li key={s.key} className="flex gap-3">
              <div className="flex flex-col items-center">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 text-xs font-bold ${DOT[s.state]}`} aria-hidden>
                  {s.state === 'done' ? <Check className="h-3.5 w-3.5" /> : s.state === 'late' ? <AlertCircle className="h-3.5 w-3.5" />
                    : s.state === 'cancelled' ? <X className="h-3.5 w-3.5" /> : i + 1}
                </span>
                {!last && <span className={`w-0.5 flex-1 ${LINE[s.state]}`} style={{ minHeight: 18 }} />}
              </div>
              <div className={`min-w-0 flex-1 ${last ? '' : 'pb-5'}`}>
                <p className={`mt-1 text-sm font-semibold ${s.state === 'late' || s.state === 'cancelled' ? 'text-red-700 dark:text-red-300'
                  : s.state === 'todo' ? 'text-slate-400 dark:text-slate-500' : 'text-slate-800 dark:text-slate-100'}`}>
                  {s.label}{s.when && <span className="ml-1.5 font-normal text-slate-500 dark:text-slate-400">· {s.when}</span>}
                </p>
                <span className="sr-only">{s.state === 'done' ? 'Done' : s.state === 'late' ? 'Late' : s.state === 'current' ? 'Now' : s.state === 'cancelled' ? 'Cancelled' : 'To come'}</span>
                {s.note && <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{s.note}</div>}
                {here && children && <div className="mt-3 space-y-3">{children}</div>}
              </div>
            </li>
          )
        })}
      </ol>
    </section>
  )
}
