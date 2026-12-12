// Vehicle page: the fuel guess, where the vehicle sleeps, and any km driven
// between parking at home and leaving the next morning.
import { Panel } from '@/components/record/Record'
import { FuelEstimateCard } from '@/components/fleet/FuelEstimate'
import { overnightMoves, recentOvernightMoves, type FuelEstimate, type OdometerPoint } from '@/lib/fuelEstimate'
import { Home, Sunrise, Moon, AlertTriangle } from 'lucide-react'

const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function VehicleHomeLog({ points, estimate, isFuel, staffName }: {
  points: OdometerPoint[]
  estimate: FuelEstimate | null
  isFuel: boolean
  staffName: (id: string | null) => string | null
}) {
  const checkIns = points.filter(p => p.source !== 'fill').sort((a, b) => b.at.localeCompare(a.at))
  const moves = overnightMoves(points)
  const moveByLeft = new Map(moves.map(m => [m.leftAt, m]))
  const recentMoves = recentOvernightMoves(points)

  return (
    <Panel title="Fuel & home parking" icon={Home} count={checkIns.length || null}>
      <div className="space-y-4">
        {isFuel && (estimate
          ? <FuelEstimateCard estimate={estimate} />
          : <p className="text-sm text-slate-400">No fuel guess yet: it needs the tank capacity and at least one fill-up.</p>)}

        {recentMoves.length > 0 && (
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/10 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            Driven while parked at home {recentMoves.length} time{recentMoves.length === 1 ? '' : 's'} in the last 30 days,
            {' '}{recentMoves.reduce((t, m) => t + m.km, 0).toLocaleString()} km in all.
          </p>
        )}

        {checkIns.length === 0 ? (
          <p className="text-sm text-slate-400">The driver hasn't logged leaving or parking at home yet. They do it from My Trips.</p>
        ) : (
          <ol className="divide-y text-sm dark:divide-slate-700">
            {checkIns.slice(0, 12).map(c => {
              const move = c.source === 'left_home' ? moveByLeft.get(c.at) : undefined
              return (
                <li key={c.at + c.source} className="flex items-center gap-2.5 py-2">
                  {c.source === 'left_home'
                    ? <Sunrise className="h-4 w-4 shrink-0 text-amber-500" />
                    : <Moon className="h-4 w-4 shrink-0 text-indigo-500" />}
                  <div className="min-w-0 flex-1">
                    <p className="text-slate-700 dark:text-slate-200">
                      {c.source === 'left_home' ? 'Left home' : 'Parked at home'}
                      <span className="text-slate-400"> · {when(c.at)}</span>
                    </p>
                    {(staffName(c.staff_id) || move) && (
                      <p className="text-[11px] text-slate-400">
                        {staffName(c.staff_id)}
                        {move && <span className="font-medium text-amber-600 dark:text-amber-400">{staffName(c.staff_id) ? ' · ' : ''}{move.km.toLocaleString()} km driven overnight</span>}
                      </p>
                    )}
                  </div>
                  <span className="shrink-0 tabular-nums text-xs text-slate-500 dark:text-slate-400">
                    {c.odometer_km != null ? `${Number(c.odometer_km).toLocaleString()} km` : '—'}
                  </span>
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </Panel>
  )
}
