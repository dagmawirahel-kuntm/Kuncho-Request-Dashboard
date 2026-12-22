import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { clock, dayClock, type Ride } from '@/lib/rides'

export const field = 'w-full rounded-lg border bg-white px-3 py-2.5 text-base outline-none focus:border-brand focus:ring-2 focus:ring-brand/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 sm:text-sm'
export const panel = 'rounded-2xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800'
export const bigButton = 'inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 py-3.5 text-base font-semibold text-white disabled:opacity-40'
export const quiet = 'rounded-lg border px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700'

export function Ask({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{label}</p>
      {hint && <p className="text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
      <div className="mt-1.5">{children}</div>
    </div>
  )
}

/** What has happened to a ride so far, in order. */
export function RideTrail({ ride: r }: { ride: Ride }) {
  const place = (name: string | null, lat: number | null, fallback: string | null) => (lat == null ? 'place not read' : `${name ?? `near ${fallback ?? 'there'}`}, place saved`)
  const steps: { done: boolean; text: string; at: string | null }[] = [
    { done: !!r.asked_at, text: r.unasked ? 'Seen on Ride Plus first, explained here' : 'Asked for here', at: r.asked_at },
    { done: !!r.decided_at, text: r.status === 'refused' ? `Refused by ${r.decided_by_name ?? 'admin'}` : r.decided_at ? `Approved here by ${r.decided_by_name ?? 'admin'}` : 'Approved here', at: r.decided_at },
  ]
  if (r.status !== 'refused' && !r.unasked) {
    steps.push({ done: !!r.requested_there_at || !!r.let_through_at, text: 'Requested in the RIDE app', at: r.requested_there_at })
    steps.push({ done: !!r.let_through_at, text: r.let_through_at ? `Let through on Ride Plus by ${r.let_through_by_name ?? 'the desk'}` : 'Let through on Ride Plus', at: r.let_through_at })
    steps.push({ done: !!r.got_in_at, text: r.got_in_at ? `Got in: ${place(r.in_place, r.in_lat, r.from_name)}` : 'Got in', at: r.got_in_at })
    steps.push({ done: !!r.got_out_at, text: r.got_out_at ? `Got out: ${place(r.out_place, r.out_lat, r.off_m != null && r.off_m <= 1500 ? r.to_name : null)}` : 'Got out', at: r.got_out_at })
  }
  return (
    <ol className="space-y-2.5">
      {steps.map((s, i) => (
        <li key={i} className={`flex items-start gap-2.5 text-sm ${s.done ? 'text-slate-800 dark:text-slate-100' : 'text-slate-400'}`}>
          <span className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${s.done ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 dark:border-slate-600'}`}>{s.done && <Check className="h-3 w-3" />}</span>
          <span className="flex-1">{s.text}</span>
          {s.at && <span className="shrink-0 text-xs tabular-nums text-slate-500" title={dayClock(s.at)}>{clock(s.at)}</span>}
        </li>
      ))}
    </ol>
  )
}
