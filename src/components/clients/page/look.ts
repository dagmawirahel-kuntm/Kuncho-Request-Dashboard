import { money } from '@/lib/clientTable'
import type { ClientJob } from '@/lib/clientPage'

export const panel = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
export const smallBtn = 'min-h-10 rounded-lg border bg-white px-3.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
export const TONE = { owed: 'text-orange-700 dark:text-orange-400', said: 'text-blue-700 dark:text-blue-300', plain: '' }

/** Where a job's money stands, in words. */
export function jobLine(j: ClientJob): string {
  const bits = [
    j.received > 0 && `received ${money(j.received)}`,
    j.said > 0 && `said paid ${money(j.said)}`,
    j.owed > 0 && `owes ${money(j.owed)}`,
    j.left > 0 && (j.billed > 0 ? `${money(j.left)} not billed yet` : 'nothing billed yet'),
  ].filter(Boolean).join(', ')
  return bits ? bits[0].toUpperCase() + bits.slice(1) : j.stage
}
