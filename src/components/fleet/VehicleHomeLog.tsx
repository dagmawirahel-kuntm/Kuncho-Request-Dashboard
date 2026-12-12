// Vehicle page, for whoever runs the fleet: the fuel guess in detail, where
// the vehicle sleeps, and km between parking at home and leaving the next
// morning. Vehicles are kept at the drivers' homes because the yard has no
// room, and a night run can be work, so this informs rather than accuses:
// a run the driver marked as work shows as such, with their note.
import { Panel } from '@/components/record/Record'
import { FuelEstimateCard } from '@/components/fleet/FuelEstimate'
import { isCheckIn, overnightMoves, recentOvernightMoves, roughLevel, type FuelEstimate, type OdometerPoint } from '@/lib/fuelEstimate'
import { Home, Sunrise, Moon, Info, Gauge } from 'lucide-react'

const when = (iso: string) => new Date(iso).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export function VehicleHomeLog({ points, estimate, isFuel, staffName, tankLiters }: {
  points: OdometerPoint[]
  estimate: FuelEstimate | null
  isFuel: boolean
  staffName: (id: string | null) => string | null
  tankLiters: number | null
}) {
  // Check-ins and the drivers' gauge checks, newest first
  const checkIns = points.filter(p => isCheckIn(p) || p.source === 'gauge').sort((a, b) => b.at.localeCompare(a.at))
  const moves = overnightMoves(points)
  const moveByLeft = new Map(moves.map(m => [m.leftAt, m]))
  const unexplained = recentOvernightMoves(points).filter(m => !m.work)

  return (
    <Panel title="Fuel & home parking" icon={Home} count={checkIns.length || null}>
      <div className="space-y-4">
        {isFuel && (estimate
          ? <FuelEstimateCard estimate={estimate} />
          : <p className="text-sm text-slate-400">No fuel guess yet: it needs the tank capacity and at least one fill-up.</p>)}

        {unexplained.length > 0 && (
          <p className="flex items-start gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
            {unexplained.length} night{unexplained.length === 1 ? '' : 's'} in the last 30 days with km between parking and leaving and no work note
            ({unexplained.reduce((t, m) => t + m.km, 0).toLocaleString()} km). Worth a word if it isn't expected.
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
                  {c.source === 'left_home' ? <Sunrise className="h-4 w-4 shrink-0 text-amber-500" />
                    : c.source === 'gauge' ? <Gauge className="h-4 w-4 shrink-0 text-emerald-500" />
                    : <Moon className="h-4 w-4 shrink-0 text-indigo-500" />}
                  <div className="min-w-0 flex-1">
                    <p className="text-slate-700 dark:text-slate-200">
                      {c.source === 'left_home' ? 'Left home' : c.source === 'gauge'
                        ? `Gauge: ${tankLiters ? roughLevel((Number(c.fuel_liters) / tankLiters) * 100).label.toLowerCase() : `${c.fuel_liters} L`}`
                        : 'Parked at home'}
                      <span className="text-slate-400"> · {when(c.at)}</span>
                    </p>
                    {(staffName(c.staff_id) || move) && (
                      <p className="text-[11px] text-slate-400">
                        {staffName(c.staff_id)}
                        {move && (
                          <span className={move.work ? 'text-slate-500 dark:text-slate-400' : 'text-amber-600 dark:text-amber-400'}>
                            {staffName(c.staff_id) ? ' · ' : ''}{move.km.toLocaleString()} km since parking
                            {move.work ? ` · work run${move.note ? `: ${move.note}` : ''}` : ''}
                          </span>
                        )}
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
