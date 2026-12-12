import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useLocations, useProjects } from '@/hooks/useLookups'
import { LoadingRows } from '@/components/shared/LoadingRows'
import { NEXT_STEP, OPEN_JOB_STATUSES, setJobStatus } from '@/lib/transport'
import { PAPER_LABEL } from '@/lib/fleet'
import type { TransportJobStatus, TransportJobType, Vehicle } from '@/types/database'
import { Car, Play, Check, Fuel, MapPin, ArrowRight, AlertTriangle, Phone, Truck, ShieldCheck, Users, Navigation, Undo2 } from 'lucide-react'
import { buzz, chime, confetti, firstTimeToday } from '@/lib/celebrate'
import { TripCrewPanel } from '@/components/transport/TripCrew'
import { TripSheet } from '@/components/transport/TripSheet'
import { PURPOSE_LABEL, discardTrip, useTripStarts } from '@/lib/fleetTrips'
import { PURPOSE_AM, tp, tw, useTripLang, type TripLang } from '@/lib/tripWords'
import { HowTripsWork, TP, TripLangToggle, TT } from '@/components/transport/TripLang'
import { HomeCheckIn } from '@/components/fleet/HomeCheckIn'
import { DriverFuelCard } from '@/components/fleet/FuelEstimate'
import { useOdometerPoints } from '@/hooks/useOdometerPoints'
import { estimateFuel } from '@/lib/fuelEstimate'

// Trips in a month worth a cheer when the driver reaches them.
const TRIP_LANDMARKS = [10, 25, 50, 100]
// A trip still open after this long was most likely never ended on arrival.
const LONG_OPEN_HOURS = 3

function monthStart() {
  const d = new Date()
  return new Date(d.getFullYear(), d.getMonth(), 1).toISOString()
}

type Job = {
  id: string
  request_name: string | null
  job_status: TransportJobStatus
  job_type: TransportJobType
  pickup_location_text: string | null
  dropoff_location_text: string | null
  completed_at: string | null
  created_at: string
  vehicle_id: string | null
  transport_mode: string | null
  created_via: string | null
  trip_purpose: string | null
  started_at: string | null
  pickup: { location_name: string; contact_phone: string | null } | null
  dropoff: { location_name: string; contact_phone: string | null; contact_name: string | null } | null
  projects: { project_name: string } | null
}
type Paper = { vehicle_id: string | null; staff_id: string | null; kind: string; state: string; days_left: number | null; holder: string }

// A driver's day on a phone: their vehicle, the job they're on, what's next,
// and "Start a trip" for runs nobody booked. Every trip in our own vehicles
// starts and ends with the phone's location (563), so their work shows up in
// the records, not just the hired trucks'.
export default function MyTripsPage() {
  const { user } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: locations = [] } = useLocations()
  const { data: projects = [] } = useProjects()
  const [sheet, setSheet] = useState<null | { mode: 'start' | 'end'; job?: Job }>(null)
  // English, Amharic or both, so every driver can follow what each step records.
  const [lang, setLang] = useTripLang()

  const { data: me, isLoading: meLoading } = useQuery({
    queryKey: ['my-staff-and-vehicle', user?.id],
    queryFn: async () => {
      const { data: staff } = await supabase.from('staff').select('id, employee_name').eq('user_id', user!.id).maybeSingle()
      const { data: vehicle } = staff
        ? await supabase.from('vehicles').select('id, name, plate_number, status, energy_type, vehicle_type, fuel_tank_liters').eq('assigned_driver_id', staff.id).eq('active', true).maybeSingle()
        : { data: null }
      return { staff: staff as { id: string; employee_name: string } | null, vehicle: vehicle as { id: string; name: string; plate_number: string | null; status: string; energy_type: 'fuel' | 'electric'; vehicle_type: Vehicle['vehicle_type'] | null; fuel_tank_liters: number | null } | null }
    },
    enabled: !!user?.id,
  })
  const staffId = me?.staff?.id ?? null
  const vehicle = me?.vehicle ?? null
  // A truck's trips nearly always hire a crew to load and unload (migration 415).
  const truckId = vehicle?.vehicle_type === 'truck' ? vehicle.id : null

  // Home check-ins and fill-ups, for where the vehicle is and the fuel guess.
  const { data: allOdoPoints = [] } = useOdometerPoints(vehicle ? [vehicle.id] : [])
  const odoPoints = allOdoPoints.filter(p => p.vehicle_id === vehicle?.id)
  const fuel = vehicle ? estimateFuel(odoPoints, { fuel_tank_liters: vehicle.fuel_tank_liters, vehicle_type: vehicle.vehicle_type ?? 'other', energy_type: vehicle.energy_type }) : null

  const { data: jobs = [] } = useQuery({
    queryKey: ['my-trips', staffId, vehicle?.id],
    queryFn: async () => {
      const ors = [`assigned_staff_id.eq.${staffId}`, ...(vehicle ? [`vehicle_id.eq.${vehicle.id}`] : [])].join(',')
      const { data, error } = await supabase.from('transportation_requests')
        .select('id, request_name, job_status, job_type, pickup_location_text, dropoff_location_text, completed_at, created_at, vehicle_id, transport_mode, created_via, trip_purpose, started_at, pickup:locations!pickup_location_id(location_name, contact_phone), dropoff:locations!dropoff_location_id(location_name, contact_phone, contact_name), projects(project_name)')
        .or(ors)
        .gte('created_at', new Date(Date.now() - 60 * 86400000).toISOString())
        .order('created_at', { ascending: true })
      if (error) throw error
      // Open ones, and the ones finished today.
      const today = new Date().toDateString()
      return ((data ?? []) as unknown as Job[]).filter(j =>
        OPEN_JOB_STATUSES.includes(j.job_status) || (j.job_status === 'completed' && j.completed_at && new Date(j.completed_at).toDateString() === today))
    },
    enabled: !!staffId,
    refetchInterval: 60_000,
  })

  const { data: papers = [] } = useQuery({
    queryKey: ['my-papers', staffId, vehicle?.id],
    queryFn: async () => {
      const { data } = await supabase.from('v_fleet_papers').select('*')
      return ((data ?? []) as Paper[]).filter(p => (vehicle && p.vehicle_id === vehicle.id) || p.staff_id === staffId)
    },
    enabled: !!staffId,
    retry: false,
  })
  const papersToFix = papers.filter(p => p.state !== 'ok')
  const papersAllCurrent = papers.length > 0 && papersToFix.length === 0

  // Jobs this driver finished this month — theirs to see, nobody else's.
  const tripsKey = ['my-trips-month', staffId, vehicle?.id]
  const fetchTripsThisMonth = async () => {
    const ors = [`assigned_staff_id.eq.${staffId}`, ...(vehicle ? [`vehicle_id.eq.${vehicle.id}`] : [])].join(',')
    const { count, error } = await supabase.from('transportation_requests').select('id', { count: 'exact', head: true })
      .or(ors).eq('job_status', 'completed').gte('completed_at', monthStart())
    if (error) throw error
    return count ?? 0
  }
  const { data: tripsThisMonth = 0 } = useQuery({ queryKey: tripsKey, queryFn: fetchTripsThisMonth, enabled: !!staffId, retry: false })

  const onRoad = jobs.filter(j => j.job_status === 'in_progress')
  const upNext = jobs.filter(j => j.job_status === 'requested' || j.job_status === 'assigned')
  const doneToday = jobs.filter(j => j.job_status === 'completed')
  const { data: starts } = useTripStarts(onRoad.map(j => j.id))
  const myOpen = onRoad.find(j => j.transport_mode === 'own_fleet' && j.vehicle_id === vehicle?.id) ?? null

  const { data: fleet = [] } = useQuery({
    queryKey: ['vehicles', 'active-list'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vehicles').select('id, name, plate_number, energy_type').eq('active', true).order('name')
      if (error) throw error
      return (data ?? []) as { id: string; name: string; plate_number: string | null; energy_type: string | null }[]
    },
  })
  const vehicleOptions = useMemo(() => fleet.map(v => ({
    id: v.id, label: `${v.name}${v.plate_number ? ` · ${v.plate_number}` : ''}`, electric: v.energy_type === 'electric',
  })), [fleet])
  const projectOptions = useMemo(() => (projects as { id: string; project_name: string; active_for_year?: boolean | null }[])
    .filter(p => p.active_for_year !== false).map(p => ({ id: p.id, label: p.project_name })), [projects])
  const placeOptions = useMemo(() => locations.map(l => ({ id: l.id, label: l.location_name })), [locations])

  function refresh() {
    for (const k of ['my-trips', 'my-trips-month', 'my-staff-and-vehicle', 'transportation', 'vehicles', 'fleet-active-jobs', 'fleet-trip-starts', 'fleet-vehicle-log', 'fleet-reconcile']) qc.invalidateQueries({ queryKey: [k] })
  }

  // Our own vehicles' trips go through the location sheet; a hired job (where
  // this person is only following it) moves as before.
  async function advance(job: Job, button: HTMLElement | null) {
    if (job.transport_mode === 'own_fleet') { setSheet({ mode: job.job_status === 'in_progress' ? 'end' : 'start', job }); return }
    const step = NEXT_STEP[job.job_status]
    if (!step) return
    const { data, error } = await setJobStatus([job.id], step.to)
    if (error) { toast(error.message, 'error'); return }
    if (!data?.length) { toast("You can't change this job — ask logistics", 'error'); return }
    await moved(step.to === 'completed', button)
  }

  async function moved(completed: boolean, button: HTMLElement | null, summary?: string) {
    toast(summary ?? tw(lang, completed ? 'doneNice' : 'tripStarted'), 'success')
    if (completed) {
      buzz([20, 40, 20])
      confetti('burst', button)
      chime('success')
      // A landmark month: 10, 25, 50, 100 trips.
      const n = await qc.fetchQuery({ queryKey: tripsKey, queryFn: fetchTripsThisMonth, staleTime: 0 }).catch(() => 0)
      if (TRIP_LANDMARKS.includes(n) && firstTimeToday(`trips-${monthStart().slice(0, 7)}-${n}`)) {
        window.setTimeout(() => { confetti('big'); chime('fanfare') }, 500)
        toast(`🚚 ${n} trips this month — thank you for keeping the sites supplied`, 'success')
      }
    } else {
      buzz(30)
    }
    refresh()
  }

  async function takeBack(job: Job) {
    try { await discardTrip(job.id); toast(tw(lang, 'takenBack'), 'success'); refresh() } catch (e) { toast((e as Error).message, 'error') }
  }

  if (meLoading) return <LoadingRows rows={3} className="mx-auto max-w-xl py-6" />
  if (!staffId) {
    return (
      <div className="mx-auto max-w-md py-16 text-center">
        <Car className="mx-auto mb-3 h-8 w-8 text-slate-300" />
        <p className="text-sm text-slate-500"><TT lang={lang} k="notLinked" subClass="mt-1" /></p>
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-xl space-y-4 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="whitespace-nowrap text-xl font-bold text-slate-800 dark:text-slate-100">{tw(lang, 'myTrips')}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{me?.staff?.employee_name}</p>
        </div>
        <TripLangToggle lang={lang} onChange={setLang} />
        {vehicle && (
          <Link to={`/logistics/vehicles/${vehicle.id}`} className="flex min-w-0 items-center gap-2 rounded-xl border bg-white px-3 py-2 text-sm shadow-sm dark:border-slate-700 dark:bg-slate-800">
            <Car className="h-4 w-4 shrink-0 text-brand" />
            <span className="truncate font-semibold text-slate-800 dark:text-slate-100">{vehicle.name}</span>
            {vehicle.plate_number && <span className="whitespace-nowrap text-xs text-slate-400">{vehicle.plate_number}</span>}
          </Link>
        )}
      </div>

      {(papersAllCurrent || tripsThisMonth > 0) && (
        <div className="flex flex-wrap gap-2">
          {papersAllCurrent && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300">
              <ShieldCheck className="h-3.5 w-3.5" /> {tw(lang, 'papersCurrent')}
            </span>
          )}
          {tripsThisMonth > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-50 px-3 py-1 text-xs font-semibold text-violet-700 dark:bg-violet-900/20 dark:text-violet-300">
              🚚 {tp(lang, 'tripsThisMonth', String(tripsThisMonth))}
            </span>
          )}
        </div>
      )}

      {papersToFix.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800/40 dark:bg-amber-900/10 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold"><TT lang={lang} k="papersToFix" /></p>
            <p className="text-xs">
              {papersToFix.map(p => `${PAPER_LABEL[p.kind] ?? p.kind} ${p.state === 'missing' ? 'not on file' : p.state === 'expired' ? 'expired' : `expires in ${p.days_left} day${p.days_left === 1 ? '' : 's'}`}`).join(' · ')}
            </p>
          </div>
        </div>
      )}

      {vehicle && (
        <HomeCheckIn vehicleId={vehicle.id} staffId={staffId} points={odoPoints} isElectric={vehicle.energy_type === 'electric'}
          guessKm={fuel?.projected ? fuel.odometerNow : null} />
      )}

      {fuel && vehicle && (
        <section className="rounded-2xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <h2 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            <Fuel className="h-3.5 w-3.5" /> Fuel
          </h2>
          <DriverFuelCard estimate={fuel} vehicleId={vehicle.id} />
        </section>
      )}

      <div className="grid grid-cols-2 gap-3">
        <button onClick={() => myOpen ? setSheet({ mode: 'end', job: myOpen }) : setSheet({ mode: 'start' })}
          className={`flex items-center justify-center gap-2 rounded-2xl px-4 py-4 text-base font-semibold text-white shadow-sm active:scale-[.98] ${myOpen ? 'bg-emerald-600' : 'bg-brand'}`}>
          {myOpen ? <><Check className="h-5 w-5 shrink-0" /><span className="text-left leading-tight"><TT lang={lang} k="endTrip" /></span></>
            : <><Navigation className="h-5 w-5 shrink-0" /><span className="text-left leading-tight"><TT lang={lang} k="startTrip" /></span></>}
        </button>
        {vehicle?.energy_type === 'fuel' ? (
          <Link to={`/expenses/fuel/new?vehicle_id=${vehicle.id}`} className={`flex items-center justify-center gap-2 rounded-2xl border px-4 py-4 text-base font-semibold shadow-sm ${fuel?.low
            ? 'border-amber-400 bg-amber-500 text-white'
            : 'bg-white text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'}`}>
            <Fuel className={`h-5 w-5 shrink-0 ${fuel?.low ? 'text-white' : 'text-amber-500'}`} /><span className="text-left leading-tight"><TT lang={lang} k="fuel" /></span>
          </Link>
        ) : (
          <Link to="/transportation" className="flex items-center justify-center gap-2 rounded-2xl border bg-white px-4 py-4 text-base font-semibold text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
            <Truck className="h-5 w-5 shrink-0 text-slate-400" /><span className="text-left leading-tight"><TT lang={lang} k="allJobs" /></span>
          </Link>
        )}
      </div>

      <HowTripsWork lang={lang} />

      {sheet && (
        <TripSheet lang={lang} mode={sheet.mode} vehicles={vehicleOptions} defaultVehicle={vehicle?.id ?? null} projects={projectOptions} places={placeOptions}
          job={sheet.job ? { id: sheet.job.id, name: sheet.job.created_via === 'trip_log' && sheet.job.job_status === 'in_progress' ? tp(lang, 'tripFrom', sheet.job.pickup?.location_name ?? sheet.job.pickup_location_text ?? '?') : sheet.job.request_name, purpose: sheet.job.trip_purpose, vehicle_id: sheet.job.vehicle_id ?? vehicle?.id ?? null } : null}
          startOdometer={sheet.mode === 'end' && sheet.job ? (starts?.get(sheet.job.id)?.odometer_km ?? null) : null}
          startCharge={sheet.mode === 'end' && sheet.job ? (starts?.get(sheet.job.id)?.charge_percent ?? null) : null}
          mustName={sheet.mode === 'end' && !!sheet.job && sheet.job.created_via !== 'trip_log' && !sheet.job.dropoff && !sheet.job.dropoff_location_text?.trim()}
          onClose={() => setSheet(null)}
          onDone={r => {
            const ended = sheet.mode === 'end'
            setSheet(null)
            const km = r.km != null ? `${r.km} km` : r.line_km != null ? `~${r.line_km} km` : null
            void moved(ended, null, ended ? [tw(lang, 'tripEnded'), r.place, km, r.minutes != null && `${r.minutes} min`, r.charge_used != null && `${Math.round(r.charge_used)}% battery`].filter(Boolean).join(' · ') : tw(lang, 'tripStarted'))
          }} />
      )}

      <Section lang={lang} title={tw(lang, 'onTheRoad')} empty={null} jobs={onRoad} onAdvance={advance} truckId={truckId} highlight starts={starts} onTakeBack={takeBack} />
      <Section lang={lang} title={tw(lang, 'upNext')} empty={tw(lang, 'nothingWaiting')} jobs={upNext} onAdvance={advance} truckId={truckId} />
      <Section lang={lang} title={tw(lang, 'doneToday')} empty={null} jobs={doneToday} onAdvance={advance} truckId={truckId} />
    </div>
  )
}

function Section({ lang, title, jobs, empty, onAdvance, highlight, truckId, starts, onTakeBack }: {
  lang: TripLang; title: string; jobs: Job[]; empty: string | null; onAdvance: (j: Job, button: HTMLElement | null) => void; highlight?: boolean; truckId: string | null
  starts?: Map<string, { at: string }>; onTakeBack?: (j: Job) => void
}) {
  if (!jobs.length && !empty) return null
  return (
    <section>
      <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">{title}{jobs.length ? ` · ${jobs.length}` : ''}</h2>
      {!jobs.length ? <p className="rounded-xl border border-dashed bg-white px-4 py-6 text-center text-sm text-slate-400 dark:border-slate-700 dark:bg-slate-800">{empty}</p> : (
        <ul className="space-y-2">
          {jobs.map(j => {
            const from = j.pickup?.location_name ?? j.pickup_location_text
            const to = j.dropoff?.location_name ?? j.dropoff_location_text
            const step = NEXT_STEP[j.job_status]
            const phone = j.dropoff?.contact_phone ?? j.pickup?.contact_phone
            return (
              <li key={j.id} className={`rounded-2xl border bg-white p-4 shadow-sm dark:bg-slate-800 ${highlight ? 'border-violet-300! ring-2 ring-violet-100 dark:border-violet-700! dark:ring-violet-900/30' : 'dark:border-slate-700'}`}>
                <p className="text-base font-semibold text-slate-800 dark:text-slate-100">
                  {j.created_via === 'trip_log' && j.job_status === 'in_progress' ? tp(lang, 'tripFrom', from ?? '?') : (j.request_name ?? 'Trip')}
                </p>
                {(from || to) && (
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400">
                    <MapPin className="h-3.5 w-3.5" />{from ?? '?'} <ArrowRight className="h-3.5 w-3.5" /> {to ?? '?'}
                  </p>
                )}
                {(j.projects?.project_name || j.trip_purpose) && (
                  <p className="mt-0.5 text-xs text-slate-400">{[j.trip_purpose && (lang === 'am' ? PURPOSE_AM[j.trip_purpose]?.label ?? PURPOSE_LABEL[j.trip_purpose] : PURPOSE_LABEL[j.trip_purpose]), j.projects?.project_name].filter(Boolean).join(' · ')}</p>
                )}
                {j.job_status === 'in_progress' && (() => {
                  const at = starts?.get(j.id)?.at ?? j.started_at
                  const mins = at ? Math.round((Date.now() - new Date(at).getTime()) / 60000) : null
                  const time = at ? new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : null
                  return (
                    <>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium text-violet-700 dark:text-violet-300">
                        {time && <span>{tp(lang, 'since', time)}{mins != null && mins > 0 ? ` · ${mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`}` : ''}</span>}
                        {!starts?.get(j.id) && j.transport_mode === 'own_fleet' && <span className="text-xs font-normal text-amber-700 dark:text-amber-400">{tw(lang, 'startedNoLocation')}</span>}
                        {onTakeBack && j.created_via === 'trip_log' && mins != null && mins <= 30 && (
                          <button onClick={() => onTakeBack(j)} className="inline-flex items-center gap-1 text-xs font-normal text-slate-500 underline">
                            <Undo2 className="h-3 w-3" /> {tw(lang, 'startedByMistake')}
                          </button>
                        )}
                      </p>
                      {/* A trip left open for hours was most likely never ended on arrival. */}
                      {mins != null && mins >= LONG_OPEN_HOURS * 60 && (
                        <p className="mt-2 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-200">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <span><TP lang={lang} k="longOpen" args={[String(Math.floor(mins / 60))]} subClass="mt-0.5" /></span>
                        </p>
                      )}
                    </>
                  )
                })()}
                <TripCrewToggle lang={lang} jobId={j.id} isTruck={j.vehicle_id === truckId} />
                <div className="mt-3 flex gap-2">
                  {step && (
                    <button onClick={e => onAdvance(j, e.currentTarget)}
                      className={`flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-3 text-base font-semibold text-white active:scale-[.98] ${j.job_status === 'in_progress' ? 'bg-emerald-600' : 'bg-violet-600'}`}>
                      {j.job_status === 'in_progress' ? <Check className="h-5 w-5 shrink-0" /> : <Play className="h-5 w-5 shrink-0" />}
                      <span className="text-left leading-tight"><TT lang={lang} k={j.job_status === 'in_progress' ? (j.transport_mode === 'own_fleet' ? 'endHere' : 'arrivedDone') : 'start'} /></span>
                    </button>
                  )}
                  {phone && step && (
                    <a href={`tel:${phone}`} className="flex items-center justify-center rounded-xl border px-4 text-slate-600 dark:border-slate-600 dark:text-slate-300" aria-label="Call">
                      <Phone className="h-5 w-5" />
                    </a>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

// Loaders hired on the spot: recorded on the trip from the phone instead of a
// paper slip, and sent for payment from here.
function TripCrewToggle({ lang, jobId, isTruck }: { lang: TripLang; jobId: string; isTruck: boolean }) {
  const [open, setOpen] = useState(false)
  return open
    ? <div className="mt-3"><TripCrewPanel jobId={jobId} isTruck={isTruck} compact /></div>
    : (
      <button type="button" onClick={() => setOpen(true)}
        className={`mt-3 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium ${isTruck ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
        <Users className="h-4 w-4" /> {tw(lang, isTruck ? 'loadersForTrip' : 'loaders')}
      </button>
    )
}
