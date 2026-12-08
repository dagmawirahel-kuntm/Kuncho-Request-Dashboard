import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowRight, BatteryCharging, Car, ChevronDown, ChevronRight, Fuel, Gauge, Map as MapIcon, MapPin, Navigation, Route, Table2 } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { addDays, isoDay } from '@/lib/labour'
import { PURPOSE_LABEL, mapLink, useEstimatedBatteryEnds, useLastSeen, useVehicleChecks, useVehicleLog, type LogTrip, type VehicleCheck } from '@/lib/fleetTrips'
import { BaseMap, type MapPin as MapPinT } from '@/components/map/BaseMap'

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
  // 575: a table that stays readable as trips pile up — by day or by
  // vehicle, each group folding away — and a map of where each was last seen.
  const [view, setView] = useState<'table' | 'map'>('table')
  const [by, setBy] = useState<'day' | 'vehicle'>('day')
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const { data: estimated = new Set<string>() } = useEstimatedBatteryEnds(from, to)

  const groups = useMemo(() => {
    const m = new Map<string, { label: string; trips: LogTrip[] }>()
    for (const t of trips.filter(t => !vehicle || t.vehicle_id === vehicle)) {
      const at = t.started_at ?? t.ended_at
      const d = at ? isoDay(new Date(at)) : from
      const key = by === 'day' ? d : t.vehicle_id
      const g = m.get(key)
      if (g) g.trips.push(t); else m.set(key, { label: by === 'day' ? dayHead(d) : t.vehicle, trips: [t] })
    }
    const list = [...m.entries()]
    return by === 'day' ? list.sort((a, b) => b[0].localeCompare(a[0])) : list.sort((a, b) => a[1].label.localeCompare(b[1].label))
  }, [trips, vehicle, from, by])
  const toggle = (k: string) => setFolded(f => { const n = new Set(f); if (n.has(k)) n.delete(k); else n.add(k); return n })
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
          <h2 className="font-semibold text-slate-800 dark:text-slate-100">
            {view === 'map' ? 'Where they were last seen' : `Trips${vehicle ? ` · ${checks.find(c => c.vehicle_id === vehicle)?.vehicle ?? ''}` : ''}`}
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            {vehicle && view === 'table' && <button onClick={() => setVehicle(null)} className="text-sm text-brand hover:underline">All vehicles</button>}
            {view === 'table' && (
              <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-900/50">
                {(['day', 'vehicle'] as const).map(k => (
                  <button key={k} onClick={() => { setBy(k); setFolded(new Set()) }} aria-pressed={by === k}
                    className={`rounded-md px-2.5 py-1 font-medium ${by === k ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-700 dark:text-slate-100' : 'text-slate-500'}`}>By {k}</button>
                ))}
              </div>
            )}
            <div className="inline-flex rounded-lg bg-slate-100 p-0.5 text-xs dark:bg-slate-900/50">
              <button onClick={() => setView('table')} aria-pressed={view === 'table'} className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${view === 'table' ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-700 dark:text-slate-100' : 'text-slate-500'}`}><Table2 className="h-3.5 w-3.5" />Table</button>
              <button onClick={() => setView('map')} aria-pressed={view === 'map'} className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium ${view === 'map' ? 'bg-white text-slate-800 shadow-sm dark:bg-slate-700 dark:text-slate-100' : 'text-slate-500'}`}><MapIcon className="h-3.5 w-3.5" />Map</button>
            </div>
          </div>
        </header>
        {view === 'map' ? <LastSeenMap /> : l2 ? <p className="p-6 text-center text-sm text-slate-400">Loading…</p> : groups.length === 0 ? (
          <p className="p-8 text-center text-sm text-slate-400">No trips recorded {span === 'today' ? 'today' : 'in this period'}. Drivers press <b>Start a trip</b> on My Trips when they set off.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b text-left text-[11px] uppercase tracking-wide text-slate-400 dark:border-slate-700">
                  <th className="px-4 py-2 font-medium">Time</th>
                  <th className="px-2 py-2 font-medium">{by === 'day' ? 'Vehicle' : 'Day'}</th>
                  <th className="px-2 py-2 font-medium">Driver</th>
                  <th className="px-2 py-2 font-medium">From → to</th>
                  <th className="px-2 py-2 font-medium">For</th>
                  <th className="px-2 py-2 text-right font-medium">Km</th>
                  <th className="px-4 py-2 text-right font-medium">Battery / note</th>
                </tr>
              </thead>
              {groups.map(([k, g]) => {
                const shut = folded.has(k)
                const dist = g.trips.reduce((s, t) => s + Number(t.km ?? (t.line_km != null ? t.line_km * 1.3 : 0)), 0)
                return (
                  <tbody key={k} className="border-b last:border-b-0 dark:border-slate-700">
                    <tr className="cursor-pointer bg-slate-50 hover:bg-slate-100 dark:bg-slate-900/40 dark:hover:bg-slate-900/60" onClick={() => toggle(k)}>
                      <td colSpan={7} className="px-4 py-2">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                          {shut ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}{g.label}
                        </span>
                        <span className="ml-2 text-xs text-slate-500">{g.trips.length} trip{g.trips.length === 1 ? '' : 's'} · {km(dist)}</span>
                      </td>
                    </tr>
                    {!shut && g.trips.map(t => <TripTableRow key={t.request_id} t={t} by={by} estimated={estimated.has(t.request_id)} />)}
                  </tbody>
                )
              })}
            </table>
          </div>
        )}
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

function TripTableRow({ t, by, estimated }: { t: LogTrip; by: 'day' | 'vehicle'; estimated: boolean }) {
  const startMap = mapLink(t.start_lat, t.start_lng)
  const endMap = mapLink(t.end_lat, t.end_lng)
  const dist = t.km != null ? km(t.km) : t.line_km != null ? `~${km(Number(t.line_km) * 1.3)}` : '—'
  const at = t.started_at ?? t.ended_at
  return (
    <tr className="border-t align-top hover:bg-slate-50/60 dark:border-slate-700/60 dark:hover:bg-slate-900/20">
      <td className="whitespace-nowrap px-4 py-2 tabular-nums text-slate-600 dark:text-slate-300">{time(t.started_at)}–{t.status === 'in_progress' ? 'now' : time(t.ended_at)}</td>
      <td className="whitespace-nowrap px-2 py-2 text-slate-700 dark:text-slate-200">{by === 'day' ? t.vehicle : at ? new Date(at).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '—'}</td>
      <td className="px-2 py-2 text-slate-600 dark:text-slate-300">{t.driver ?? '—'}</td>
      <td className="px-2 py-2">
        <div className="flex flex-wrap items-center gap-1 text-slate-800 dark:text-slate-100">
          {startMap ? <a href={startMap} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-brand"><MapPin className="h-3.5 w-3.5 text-emerald-600" />{t.start_place ?? 'Unnamed place'}</a> : <span>{t.start_place ?? '?'}</span>}
          <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
          {t.status === 'in_progress' ? <span className="text-violet-600">on the way</span>
            : endMap ? <a href={endMap} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-brand"><MapPin className="h-3.5 w-3.5 text-red-500" />{t.end_place ?? 'Unnamed place'}</a> : <span>{t.end_place ?? '?'}</span>}
        </div>
      </td>
      <td className="px-2 py-2 text-xs text-slate-500">
        {[t.purpose ? PURPOSE_LABEL[t.purpose] : null, t.project_name].filter(Boolean).join(' · ') || '—'}
        <Link to={`/transportation/${t.request_id}/edit`} className="ml-1 text-brand hover:underline">open</Link>
      </td>
      <td className="whitespace-nowrap px-2 py-2 text-right font-semibold tabular-nums">{dist}</td>
      <td className="px-4 py-2 text-right">
        <div className="flex flex-wrap items-center justify-end gap-1">
          {t.energy_type === 'electric' && (t.start_charge != null || t.end_charge != null) && (
            <span className="inline-flex items-center gap-1 text-xs tabular-nums text-sky-700 dark:text-sky-300"
              title={estimated ? 'The end battery wasn\'t given; this is the bike\'s next reading, with no charge in between' : 'Battery at the start and end'}>
              <BatteryCharging className="h-3.5 w-3.5" />{t.start_charge != null ? `${Math.round(Number(t.start_charge))}%` : '?'} → {t.status === 'in_progress' ? '…' : t.end_charge != null ? `${estimated ? '~' : ''}${Math.round(Number(t.end_charge))}%` : '?'}
              {estimated && <span className="text-[10px] text-sky-600/80">next reading</span>}
            </span>
          )}
          {t.via === 'driver' ? <Pill tone="blue">By driver</Pill> : <Pill tone="slate">Requested</Pill>}
          {!t.located && <Pill tone="amber" icon={AlertTriangle}>No location</Pill>}
        </div>
      </td>
    </tr>
  )
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  return m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`
}

// Where each of our vehicles was last seen: its latest trip start or end.
function LastSeenMap() {
  const { data: rows = [], isLoading } = useLastSeen()
  const placed = rows.filter(r => r.lat != null && r.lng != null)
  const pins: MapPinT[] = placed.map(r => ({
    id: r.vehicle_id, name: r.vehicle, lat: Number(r.lat), lng: Number(r.lng), label: true,
    sub: [r.on_trip ? 'on a trip' : null, r.place, r.at ? ago(r.at) : null].filter(Boolean).join(' · '),
    color: r.on_trip ? '#7c3aed' : r.status === 'maintenance' ? '#d97706' : '#059669',
  }))
  if (isLoading) return <div className="h-80 animate-pulse bg-slate-100 dark:bg-slate-900/40" />
  return (
    <div>
      {placed.length > 0 ? <BaseMap pins={pins} height={420} /> : <p className="p-8 text-center text-sm text-slate-400">No vehicle has a trip with a location yet.</p>}
      <ul className="divide-y text-sm dark:divide-slate-700/60">
        {rows.map(r => (
          <li key={r.vehicle_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
            <span className="inline-flex min-w-[9rem] items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: r.on_trip ? '#7c3aed' : r.status === 'maintenance' ? '#d97706' : '#059669' }} />{r.vehicle}
            </span>
            <span className="min-w-0 flex-1 text-slate-600 dark:text-slate-300">
              {r.at ? <>{r.on_trip ? 'On a trip from ' : 'Last seen at '}{r.lat != null ? <a href={mapLink(r.lat, r.lng)!} target="_blank" rel="noreferrer" className="hover:text-brand">{r.place ?? 'an unnamed place'}</a> : r.place ?? 'an unnamed place'}</> : 'Not seen on any trip yet'}
              {r.driver && <span className="text-xs text-slate-400"> · {r.driver}</span>}
            </span>
            {r.at && <span className="text-xs tabular-nums text-slate-500">{new Date(r.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {ago(r.at)}</span>}
          </li>
        ))}
      </ul>
      <p className="px-4 pb-3 text-[11px] text-slate-400">From the drivers' phones when a trip starts or ends — not live tracking. Purple: on a trip · amber: in repair · green: parked.</p>
    </div>
  )
}
