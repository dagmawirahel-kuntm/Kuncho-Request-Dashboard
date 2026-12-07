import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowRight, BatteryCharging, Car, Fuel, Gauge, MapPin, Navigation, Route } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { addDays, isoDay } from '@/lib/labour'
import { PURPOSE_LABEL, mapLink, useVehicleChecks, useVehicleLog, type LogTrip, type VehicleCheck } from '@/lib/fleetTrips'

type Span = 'today' | 'week' | 'last' | '30'
const SPANS: { id: Span; label: string }[] = [
  { id: 'today', label: 'Today' }, { id: 'week', label: 'This week' }, { id: 'last', label: 'Last week' }, { id: '30', label: '30 days' },
]
const monday = (iso: string) => { const d = new Date(`${iso}T12:00:00`); return addDays(iso, -((d.getDay() + 6) % 7)) }
function range(span: Span): [string, string] {
  const today = isoDay(new Date())
  if (span === 'today') return [today, today]
  if (span === 'week') return [monday(today), today]
  if (span === 'last') { const m = addDays(monday(today), -7); return [m, addDays(m, 6)] }
  return [addDays(today, -29), today]
}
const km = (n: number | null | undefined) => n == null ? '—' : `${Math.round(Number(n)).toLocaleString('en-US')} km`
const time = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '—'
const dayHead = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })
const card = 'rounded-2xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800'

// What our own vehicles did, and what nobody recorded. Each trip with its
// start and end places and times (from the drivers' phones), and per vehicle
// the kilometres on the odometer against the kilometres on recorded trips,
// with the fuel — so driving that never became a trip shows (563). Electric
// vehicles have no fuel bills; their battery readings play that part (573).
export default function VehicleLogPage() {
  const [span, setSpan] = useState<Span>('week')
  const [from, to] = range(span)
  const { data: checks = [], isLoading: l1 } = useVehicleChecks(from, to)
  const { data: trips = [], isLoading: l2 } = useVehicleLog(from, to)
  const [vehicle, setVehicle] = useState<string | null>(null)

  const days = useMemo(() => {
    const m = new Map<string, LogTrip[]>()
    for (const t of trips.filter(t => !vehicle || t.vehicle_id === vehicle)) {
      const at = t.started_at ?? t.ended_at
      const d = at ? isoDay(new Date(at)) : from
      const l = m.get(d); if (l) l.push(t); else m.set(d, [t])
    }
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]))
  }, [trips, vehicle, from])
  const open = trips.filter(t => t.status === 'in_progress')

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-10">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Route className="h-5 w-5 text-brand" /> Vehicle log</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Every trip our vehicles made, where it started and ended, and the driving nobody recorded.</p>
        </div>
        <div className="inline-flex rounded-xl bg-slate-100 p-1 text-sm dark:bg-slate-900/50">
          {SPANS.map(s => (
            <button key={s.id} onClick={() => setSpan(s.id)} aria-pressed={span === s.id}
              className={`rounded-lg px-3 py-1.5 font-medium ${span === s.id ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-700 dark:text-slate-100' : 'text-slate-500'}`}>{s.label}</button>
          ))}
        </div>
      </header>

      {open.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900 dark:border-violet-800/40 dark:bg-violet-900/10 dark:text-violet-200">
          <Navigation className="mt-0.5 h-4 w-4 shrink-0" />
          <span>On the road now: {open.map(t => `${t.vehicle} (${t.driver ?? 'driver'}, since ${time(t.started_at)} from ${t.start_place ?? 'unknown'})`).join(' · ')}</span>
        </div>
      )}

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {l1 ? Array.from({ length: 4 }).map((_, i) => <div key={i} className={`${card} h-44 animate-pulse`} />)
          : checks.map(c => <VehicleCard key={c.vehicle_id} c={c} active={vehicle === c.vehicle_id} onPick={() => setVehicle(v => v === c.vehicle_id ? null : c.vehicle_id)} />)}
      </section>

      <section className={card}>
        <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
          <h2 className="font-semibold text-slate-800 dark:text-slate-100">Trips{vehicle ? ` · ${checks.find(c => c.vehicle_id === vehicle)?.vehicle ?? ''}` : ''}</h2>
          {vehicle && <button onClick={() => setVehicle(null)} className="text-sm text-brand hover:underline">All vehicles</button>}
        </header>
        {l2 ? <p className="p-6 text-center text-sm text-slate-400">Loading…</p> : days.length === 0 ? (
          <p className="p-8 text-center text-sm text-slate-400">No trips recorded {span === 'today' ? 'today' : 'in this period'}. Drivers press <b>Start a trip</b> on My Trips when they set off.</p>
        ) : days.map(([d, list]) => (
          <div key={d}>
            <h3 className="sticky top-0 z-10 border-b bg-slate-50/95 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 backdrop-blur dark:border-slate-700 dark:bg-slate-800/95">
              {dayHead(d)} · {list.length} trip{list.length === 1 ? '' : 's'} · {km(list.reduce((s, t) => s + Number(t.km ?? (t.line_km != null ? t.line_km * 1.3 : 0)), 0))}
            </h3>
            <ul className="divide-y dark:divide-slate-700/60">{list.map(t => <TripRow key={t.request_id} t={t} />)}</ul>
          </div>
        ))}
      </section>
      <p className="text-xs text-slate-400">
        Kilometres come from the odometer readings drivers type at the start and end, else the straight line between the two places × 1.3.
        Odometer readings on fuel bills count too; readings under 100 km are taken as typing mistakes.
        Electric vehicles: battery used is every drop between one reading and the next (trip starts and ends, and readings logged on the
        vehicle’s page); a charge nobody logged hides some of it, so it is a lower bound. Km per full charge comes from trips with both readings.
      </p>
    </div>
  )
}

function VehicleCard({ c, active, onPick }: { c: VehicleCheck; active: boolean; onPick: () => void }) {
  const unrec = c.unrecorded_km != null ? Number(c.unrecorded_km) : null
  const odo = c.odo_km != null ? Number(c.odo_km) : null
  const share = odo && odo > 0 ? Math.min(1, Number(c.recorded_km) / odo) : null
  const fuelNoTrips = Number(c.fuel_litres ?? 0) > 0 && c.trips === 0
  const electric = c.energy_type === 'electric'
  return (
    <button onClick={onPick} className={`${card} flex flex-col gap-2 p-4 text-left transition hover:border-brand/50 ${active ? 'ring-2 ring-brand' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100"><Car className="h-4 w-4 text-brand" />{c.vehicle}</div>
          <div className="truncate text-xs text-slate-500">{c.driver ?? 'No driver assigned'}</div>
        </div>
        <Pill tone={c.status === 'on_job' ? 'violet' : c.status === 'maintenance' ? 'amber' : 'green'}>{c.status === 'on_job' ? 'On a trip' : c.status === 'maintenance' ? 'In repair' : 'Available'}</Pill>
      </div>
      <div className="grid grid-cols-2 gap-2 text-sm">
        <div><div className="text-[11px] uppercase text-slate-400">Odometer</div><div className="font-semibold tabular-nums">{km(odo)}</div></div>
        <div><div className="text-[11px] uppercase text-slate-400">On trips</div><div className="font-semibold tabular-nums">{km(c.recorded_km)}</div></div>
      </div>
      {share != null && (
        <div>
          <div className="flex h-2 overflow-hidden rounded-full bg-red-100 dark:bg-red-500/20" title="Recorded share of the odometer distance">
            <div className="bg-emerald-500" style={{ width: `${share * 100}%` }} />
          </div>
          {unrec != null && unrec > 0 && <div className="mt-1 text-xs font-semibold text-red-600 dark:text-red-400">{km(unrec)} not on any trip</div>}
        </div>
      )}
      {odo == null && <div className="flex items-center gap-1 text-xs text-slate-500"><Gauge className="h-3.5 w-3.5" />No odometer readings in this period</div>}
      <div className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-500">
        <span>{c.trips} trip{c.trips === 1 ? '' : 's'}{c.trips ? ` · ${c.trips_located} with location` : ''}</span>
        {c.fuel_litres != null && <span className="inline-flex items-center gap-1"><Fuel className="h-3 w-3" />{Math.round(Number(c.fuel_litres))} L · {Math.round(Number(c.fuel_etb ?? 0)).toLocaleString('en-US')} ETB</span>}
      </div>
      {electric && <BatteryPanel c={c} />}
      {fuelNoTrips && <div className="flex items-center gap-1 text-xs font-semibold text-amber-700 dark:text-amber-400"><AlertTriangle className="h-3.5 w-3.5" />Fuelled, but no trip recorded</div>}
      {c.last_seen_at && <div className="text-[11px] text-slate-400">Last seen {c.last_seen_place} · {new Date(c.last_seen_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</div>}
    </button>
  )
}

// The electric version of the fuel line: battery used against battery on
// recorded trips, and how far a full charge goes.
function BatteryPanel({ c }: { c: VehicleCheck }) {
  const used = c.battery_used_pct != null ? Number(c.battery_used_pct) : null
  const onTrips = Number(c.battery_trips_pct ?? 0)
  const off = c.unrecorded_battery_pct != null ? Number(c.unrecorded_battery_pct) : null
  const share = used && used > 0 ? Math.min(1, onTrips / used) : null
  return (
    <div className="rounded-xl bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:bg-sky-900/20 dark:text-sky-200">
      <div className="flex items-center gap-1.5 font-semibold"><BatteryCharging className="h-3.5 w-3.5" /> Battery
        {c.last_charge != null && <span className="ml-auto font-normal text-sky-700 dark:text-sky-300">now {Math.round(Number(c.last_charge))}%</span>}
      </div>
      {used == null ? (
        <div className="mt-0.5 text-sky-700 dark:text-sky-300">{c.charge_readings === 0 ? 'No battery readings in this period. Drivers give it when they start and end a trip.' : 'Needs two readings to measure use.'}</div>
      ) : (
        <>
          <div className="mt-1 grid grid-cols-2 gap-2">
            <div><div className="text-[10px] uppercase text-sky-700/70 dark:text-sky-300/70">Used</div><div className="font-semibold tabular-nums">{Math.round(used)}%</div></div>
            <div><div className="text-[10px] uppercase text-sky-700/70 dark:text-sky-300/70">On trips</div><div className="font-semibold tabular-nums">{Math.round(onTrips)}%</div></div>
          </div>
          {share != null && (
            <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-red-100 dark:bg-red-500/20" title="Share of the battery used on recorded trips">
              <div className="bg-sky-500" style={{ width: `${share * 100}%` }} />
            </div>
          )}
        </>
      )}
      {c.km_per_charge != null && <div className="mt-1">≈ {Math.round(Number(c.km_per_charge))} km per full charge</div>}
      {off != null && off >= 25 && (
        <div className="mt-1 flex items-center gap-1 font-semibold text-amber-700 dark:text-amber-400">
          <AlertTriangle className="h-3.5 w-3.5" />{c.trips === 0 ? 'Battery used, but no trip recorded' : `${Math.round(off)}% of battery used outside recorded trips`}
        </div>
      )}
    </div>
  )
}

function TripRow({ t }: { t: LogTrip }) {
  const startMap = mapLink(t.start_lat, t.start_lng)
  const endMap = mapLink(t.end_lat, t.end_lng)
  const dist = t.km != null ? km(t.km) : t.line_km != null ? `~${km(Number(t.line_km) * 1.3)}` : null
  return (
    <li className="grid gap-x-4 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[6.5rem_minmax(0,1fr)_auto]">
      <div className="tabular-nums text-slate-500">
        {time(t.started_at)}–{t.status === 'in_progress' ? 'now' : time(t.ended_at)}
        <div className="text-xs font-medium text-slate-700 dark:text-slate-300">{t.vehicle}</div>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
          {startMap ? <a href={startMap} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-brand"><MapPin className="h-3.5 w-3.5 text-emerald-600" />{t.start_place ?? 'Unnamed place'}</a> : <span>{t.start_place ?? '?'}</span>}
          <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
          {t.status === 'in_progress' ? <span className="text-violet-600">on the way</span>
            : endMap ? <a href={endMap} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-brand"><MapPin className="h-3.5 w-3.5 text-red-500" />{t.end_place ?? 'Unnamed place'}</a> : <span>{t.end_place ?? '?'}</span>}
        </div>
        <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-slate-500">
          <span>{t.driver ?? 'No driver'}</span>
          {t.purpose && <span>· {PURPOSE_LABEL[t.purpose]}</span>}
          {t.project_name && <span>· {t.project_name}</span>}
          <Link to={`/transportation/${t.request_id}/edit`} className="text-brand hover:underline">· open</Link>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 sm:flex-col sm:items-end">
        {dist && <span className="font-semibold tabular-nums">{dist}</span>}
        {t.energy_type === 'electric' && (t.start_charge != null || t.end_charge != null) && (
          <span className="inline-flex items-center gap-1 text-xs tabular-nums text-sky-700 dark:text-sky-300" title="Battery at the start and end">
            <BatteryCharging className="h-3.5 w-3.5" />{t.start_charge != null ? `${Math.round(Number(t.start_charge))}%` : '?'} → {t.status === 'in_progress' ? '…' : t.end_charge != null ? `${Math.round(Number(t.end_charge))}%` : '?'}
          </span>
        )}
        {t.via === 'driver' ? <Pill tone="blue">Started by driver</Pill> : <Pill tone="slate">Requested</Pill>}
        {!t.located && <Pill tone="amber" icon={AlertTriangle}>No location</Pill>}
      </div>
    </li>
  )
}
