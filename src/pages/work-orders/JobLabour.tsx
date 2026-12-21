// "Labour on this job" (612): each labour request on the work order, what was
// measured or recorded on it, what it cost so far and who did it.
import { Link } from 'react-router-dom'
import { HardHat } from 'lucide-react'
import { formatCurrency } from '@/lib/utils'
import { measuredLabel, useWorkOrderLabour } from '@/lib/labourWork'
import { shortDate } from '@/lib/jobRequests'
import type { WorkOrder } from '@/types/database'

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const BASIS: Record<string, string> = { per_volume: 'per unit', fixed_price: 'fixed price', per_day: 'per day' }

export function JobLabourCard({ wo }: { wo: Pick<WorkOrder, 'id'> }) {
  const { data: rows = [] } = useWorkOrderLabour(wo.id)
  if (!rows.length) return null
  const seeCost = rows.some(r => r.paid != null)
  const total = rows.reduce((s, r) => s + (r.paid ?? 0) + (r.recorded_not_paid ?? 0), 0)

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"><HardHat className="h-4 w-4" /> Labour on this job</h2>
          <p className="text-[11px] text-slate-500">From the labour requests made for it: what was measured, and who did it.</p>
        </div>
        {seeCost && total > 0 && <span className="text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(total)}</span>}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 dark:bg-slate-900/40">
            <tr>
              <th scope="col" className="px-4 py-2 text-left font-semibold">Work</th>
              <th scope="col" className="px-3 py-2 text-left font-semibold">Who</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">So far</th>
              {seeCost && <th scope="col" className="px-3 py-2 text-right font-semibold">Cost</th>}
              {seeCost && <th scope="col" className="px-4 py-2 text-right font-semibold">Per unit</th>}
            </tr>
          </thead>
          <tbody className="divide-y dark:divide-slate-700">
            {rows.map(r => {
              const cost = (r.paid ?? 0) + (r.recorded_not_paid ?? 0)
              return (
                <tr key={r.requisition_id}>
                  <th scope="row" className="px-4 py-2 text-left font-normal">
                    <Link to={`/labour/${r.requisition_id}`} className="font-medium text-slate-800 hover:underline dark:text-slate-100">{r.work_type ?? r.work}</Link>
                    <span className="block text-[11px] text-slate-500">
                      {BASIS[r.basis] ?? r.basis}
                      {r.work_type && r.work_type.toLowerCase() !== r.work.toLowerCase() ? ` · “${r.work}”` : ''}
                      {r.open ? '' : ' · closed'}
                      {r.last_recorded ? ` · last ${shortDate(r.last_recorded)}` : ''}
                    </span>
                  </th>
                  <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{r.who ?? '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{measuredLabel(r)}</td>
                  {seeCost && (
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                      {cost ? formatCurrency(cost) : '—'}
                      {r.recorded_not_paid ? <span className="block text-[11px] text-amber-700 dark:text-amber-300">{formatCurrency(r.recorded_not_paid)} not paid yet</span> : null}
                    </td>
                  )}
                  {seeCost && <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums text-slate-600 dark:text-slate-300">{r.per_unit ? `${formatCurrency(r.per_unit)}/${r.unit ?? 'unit'}` : '—'}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
