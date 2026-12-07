import { useState } from 'react'
import { ChevronDown, MapPinned } from 'lucide-react'
import { useStandCoverage, birr } from '@/lib/hiredDispatch'

/**
 * Where hired pickups happen against where our drivers wait (566): pickups in
 * the last 90 days within 3 km of each stand or market, and the drivers whose
 * stand is there. Many pickups and no drivers is where to find more.
 */
export function StandCoverage() {
  const [open, setOpen] = useState(false)
  const { data: rows = [], isLoading, error } = useStandCoverage(90)
  const gaps = rows.filter(r => r.stand_id && r.pickups >= 5 && r.drivers === 0).length
  const based = rows.reduce((t, r) => t + r.drivers, 0)

  return (
    <div className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
      <button onClick={() => setOpen(o => !o)} className="flex w-full items-center gap-2 px-3 py-2.5 text-left">
        <MapPinned className="h-4 w-4 text-brand" />
        <span className="flex-1 text-sm font-semibold text-slate-800 dark:text-slate-100">Where pickups are, and where drivers wait</span>
        {gaps > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">{gaps} busy area{gaps === 1 ? '' : 's'} with no driver</span>}
        <ChevronDown className={`h-4 w-4 text-slate-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="border-t px-3 pb-3 pt-2 dark:border-slate-700">
          {isLoading ? <p className="py-4 text-center text-sm text-slate-400">Loading…</p>
            : error ? <p className="py-4 text-center text-sm text-red-600">Couldn’t load the stands: {(error as Error).message}</p> : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-slate-400">
                  <th className="py-1 font-medium">Stand / market</th>
                  <th className="py-1 pl-3 text-right font-medium">Pickups, 90 days</th>
                  <th className="hidden py-1 pl-3 text-right font-medium sm:table-cell">Avg fare</th>
                  <th className="py-1 pl-3 text-right font-medium">Drivers waiting there</th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-700">
                {rows.map(r => {
                  const gap = !!r.stand_id && r.pickups >= 5 && r.drivers === 0
                  return (
                    <tr key={r.stand_id ?? 'elsewhere'}>
                      <td className="py-1.5">
                        <span className={r.stand_id ? 'font-medium text-slate-700 dark:text-slate-200' : 'italic text-slate-500'}>{r.stand}</span>
                        {r.area && <span className="ml-1.5 text-xs text-slate-400">{r.area}</span>}
                      </td>
                      <td className="py-1.5 pl-3 text-right tabular-nums">{r.pickups}</td>
                      <td className="hidden py-1.5 pl-3 text-right tabular-nums text-slate-500 sm:table-cell">{r.avg_fare != null ? birr(r.avg_fare) : '—'}</td>
                      <td className={`py-1.5 pl-3 text-right tabular-nums ${gap ? 'font-semibold text-amber-700 dark:text-amber-400' : ''}`}>
                        {r.drivers}{r.drivers > 0 && r.drivers_with_phone < r.drivers ? <span className="block text-xs text-slate-400">{r.drivers_with_phone} with phone</span> : ''}{gap ? ' — none yet' : ''}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
          <p className="mt-2 text-[11px] text-slate-400">
            {based === 0 ? 'No driver has a stand yet. ' : ''}A driver’s stand comes from where most of his pickups were, until he answers an offer link or logistics sets it in his details. Pickups count within 3 km of a stand.
          </p>
        </div>
      )}
    </div>
  )
}
