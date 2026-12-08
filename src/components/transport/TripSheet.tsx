import { useMemo, useState } from 'react'
import { BatteryCharging, Check, Crosshair, Gauge, Loader2, MapPin, Navigation, RotateCw, X } from 'lucide-react'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { useToast } from '@/contexts/ToastContext'
import {
  CHARGE_PICKS, HERE_M, TRIP_PURPOSES, distanceLabel, endTrip, placeFor, setTripArea, startTrip, useAreaName, useGeoFix, usePlaceAt, usePlaceChoices,
  type PlaceChoice, type TripPurpose,
} from '@/lib/fleetTrips'
import { PURPOSE_AM, tp, tph, tw, type TripLang } from '@/lib/tripWords'
import { TP, TT } from '@/components/transport/TripLang'

type Option = { id: string; label: string }
/** A vehicle to pick; electric ones ask for the battery (573). */
type VehicleOption = Option & { electric?: boolean }

const inputCls = 'w-full rounded-xl border bg-white px-3 py-3 text-base text-slate-800 outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'

/**
 * Start or end a trip in one of our vehicles. The phone's location is
 * required both times; it snaps to the nearest saved place. Where none is
 * near (571), the job's vendor or site is offered first — picked already
 * when the driver is plainly at it — then saved places nearby and the
 * area's name from the map, with typing last. A spot nobody names keeps
 * the area's name, so no one reads map numbers.
 */
export function TripSheet({ lang = 'en', mode, job, vehicles, defaultVehicle, projects, places, startOdometer, startCharge, presetPurpose, mustName = false, onClose, onDone }: {
  /** The driver's language (tripWords.ts). */
  lang?: TripLang
  mode: 'start' | 'end'
  /** A requested trip being started, or the trip being ended. */
  job?: { id: string; name: string | null; purpose?: string | null; vehicle_id?: string | null } | null
  vehicles: VehicleOption[]
  defaultVehicle: string | null
  projects: Option[]
  places: Option[]
  startOdometer?: number | null
  /** The battery % the trip started with, when ending an electric vehicle's trip. */
  startCharge?: number | null
  presetPurpose?: TripPurpose | null
  /** Logistics sent this trip without naming where it goes: ending it needs a name. */
  mustName?: boolean
  onClose: () => void
  onDone: (result: { km?: number | null; line_km?: number | null; minutes?: number | null; place?: string | null; charge_used?: number | null }) => void
}) {
  const { toast } = useToast()
  const { fix, retry } = useGeoFix()
  const { data: near, isFetching: placing } = usePlaceAt(fix)
  const here = near && near.distance_m <= Math.max(HERE_M, fix.state === 'ok' ? Math.min(fix.accuracy, 800) : 0) ? near : null
  const { data: choices = [] } = usePlaceChoices(job?.id ?? null, fix)
  const { data: area = null } = useAreaName(fix)

  const isRequested = mode === 'start' && !!job
  const [vehicle, setVehicle] = useState<string | null>(job?.vehicle_id ?? defaultVehicle)
  const [purpose, setPurpose] = useState<TripPurpose | null>((presetPurpose ?? (job?.purpose as TripPurpose | null)) ?? null)
  const [project, setProject] = useState<string | null>(null)
  const [odometer, setOdometer] = useState('')
  const [charge, setCharge] = useState('')
  const [note, setNote] = useState('')
  const [place, setPlace] = useState<string | null>(null)
  const [placeName, setPlaceName] = useState('')
  const [busy, setBusy] = useState(false)
  // The job's vendor or site, picked for the driver when they're plainly at
  // it (its map position is within 500 m) — until they choose otherwise.
  const [touched, setTouched] = useState(false)
  const [picked, setPicked] = useState<PlaceChoice | null>(null)
  const jobChoices = choices.filter(c => c.kind !== 'nearby' && c.fits)
  const autoPick = !here ? jobChoices.find(c => c.distance_m != null && c.distance_m <= 500) ?? null : null
  const pick = touched ? picked : autoPick
  // Standing at a saved place (a market, say) but at the job's vendor in it.
  const overrides = here ? jobChoices.filter(c => c.location_id !== here.place_id) : []
  const offered = choices.filter(c => c.kind === 'nearby' || c.fits)
  const named = !!here || !!pick || !!place || placeName.trim().length > 1
  function choose(c: PlaceChoice | null) { setTouched(true); setPicked(c); setPlace(null); setPlaceName('') }

  const projectFromHere = here?.project_id ?? null
  const needsProject = mode === 'start' && !isRequested && purpose === 'site' && !project && !projectFromHere
  const odo = odometer.trim() === '' ? null : Number(odometer.replace(/[, ]/g, ''))
  const odoBad = odo != null && (!Number.isFinite(odo) || odo < 0 || (startOdometer != null && odo < startOdometer))
  // An electric vehicle is measured by its battery, as a fuel one is by its fuel bills.
  const electric = !!vehicles.find(v => v.id === vehicle)?.electric
  const chg = electric && charge.trim() !== '' ? Number(charge.replace(/[% ]/g, '')) : null
  const chgBad = chg != null && (!Number.isFinite(chg) || chg < 0 || chg > 100)
  const ready = fix.state === 'ok' && !busy && !odoBad && !chgBad && (mode === 'end' || isRequested || (!!purpose && !needsProject)) && (mode === 'end' || !!vehicle)
    && !(mustName && mode === 'end' && !named)

  const title = tw(lang, mode === 'end' ? 'endTrip' : isRequested ? 'startThisTrip' : 'startTrip')
  const placeOptions = useMemo(() => places, [places])

  async function submit() {
    if (fix.state !== 'ok') return
    setBusy(true)
    try {
      const chosen = pick ? await placeFor(pick) : here ? null : place
      const typed = here || chosen ? '' : placeName
      // Nothing names the spot: keep the area's name on it instead.
      const unnamed = !here && !chosen && !typed.trim()
      if (mode === 'start') {
        const r = await startTrip({ vehicle, fix, purpose, project: project ?? (purpose === 'site' ? projectFromHere : null), odometer: odo, note,
          place: chosen, placeName: typed, job: job?.id ?? null, charge: chgBad ? null : chg })
        if (unnamed) void setTripArea(r.request_id, 'start', area)
        onDone({})
      } else {
        const r = await endTrip({ job: job!.id, fix, odometer: odo, note, place: chosen, placeName: typed, charge: chgBad ? null : chg })
        if (unnamed) void setTripArea(job!.id, 'end', area)
        onDone(r)
      }
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 sm:items-center" onClick={onClose}>
      <div onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={title}
        className="flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl bg-white shadow-2xl sm:rounded-3xl dark:bg-slate-800">
        <header className="flex items-start justify-between gap-3 border-b px-5 pb-3 pt-4 dark:border-slate-700">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100"><TT lang={lang} k={mode === 'end' ? 'endTrip' : isRequested ? 'startThisTrip' : 'startTrip'} /></h2>
            {job?.name && <p className="truncate text-sm text-slate-500">{job.name}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Where you are — required */}
          {/* The app's base stylesheet colours every border, so the state's colour is set here. */}
          <section style={{ borderColor: fix.state === 'ok' ? '#6ee7b7' : fix.state === 'locating' ? undefined : '#fca5a5' }}
            className={`rounded-2xl border-2 p-3 ${fix.state === 'ok' ? 'bg-emerald-50/60 dark:bg-emerald-900/10' : fix.state === 'locating' ? '' : 'bg-red-50 dark:bg-red-900/10'}`}>
            <div className="flex items-start gap-3">
              <div className={`mt-0.5 rounded-full p-2 ${fix.state === 'ok' ? 'bg-emerald-600 text-white' : fix.state === 'locating' ? 'bg-slate-100 text-slate-500 dark:bg-slate-700' : 'bg-red-600 text-white'}`}>
                {fix.state === 'locating' ? <Loader2 className="h-5 w-5 animate-spin" /> : fix.state === 'ok' ? <Navigation className="h-5 w-5" /> : <Crosshair className="h-5 w-5" />}
              </div>
              <div className="min-w-0 flex-1">
                {fix.state === 'locating' && <><p className="font-semibold text-slate-800 dark:text-slate-100"><TT lang={lang} k="finding" /></p><p className="text-sm text-slate-500"><TT lang={lang} k="allowLocation" /></p></>}
                {fix.state === 'ok' && (
                  here ? <>
                    <p className="font-semibold text-emerald-800 dark:text-emerald-300"><TP lang={lang} k="youreAt" args={[here.place_name]} /></p>
                    <p className="text-sm text-emerald-700/80 dark:text-emerald-400/80">{distanceLabel(here.distance_m)} away · accurate to {fix.accuracy} m</p>
                  </> : <>
                    <p className="font-semibold text-slate-800 dark:text-slate-100"><TT lang={lang} k={placing ? 'checkingPlace' : 'locationFound'} /></p>
                    <p className="text-sm text-slate-500">
                      {area ? `Near ${area} · accurate` : 'Accurate'} to {fix.accuracy} m{near ? ` · nearest saved place ${near.place_name}, ${distanceLabel(near.distance_m)} away` : ''}
                    </p>
                  </>
                )}
                {(fix.state === 'denied' || fix.state === 'unavailable' || fix.state === 'error') && <>
                  <p className="font-semibold text-red-800 dark:text-red-300"><TP lang={lang} k="noLocation" args={[mode]} /></p>
                  <p className="text-sm text-red-700 dark:text-red-400">{fix.message}</p>
                </>}
              </div>
              {fix.state !== 'locating' && (
                <button onClick={retry} className="rounded-lg p-2 text-slate-500 hover:bg-white/60 dark:hover:bg-slate-700" aria-label="Find again"><RotateCw className="h-4 w-4" /></button>
              )}
            </div>
            {fix.state === 'ok' && here && overrides.length > 0 && (
              <div className="mt-3 space-y-1.5 border-t border-slate-200 pt-3 dark:border-slate-700">
                <p className="text-sm text-slate-600 dark:text-slate-300">At this job’s place inside {here.place_name}?</p>
                {overrides.map(c => (
                  <ChoiceRow key={c.ref_id} c={c} on={pick?.ref_id === c.ref_id} onClick={() => choose(pick?.ref_id === c.ref_id ? null : c)} />
                ))}
              </div>
            )}
            {fix.state === 'ok' && !here && !placing && (
              <div className="mt-3 space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  {tw(lang, 'whereIsThis')}{' '}
                  {mustName && mode === 'end'
                    ? <span className="font-normal text-amber-700 dark:text-amber-400">{tw(lang, 'neededNoDest')}</span>
                    : <span className="font-normal text-slate-400">{tw(lang, 'optional')}</span>}
                </p>
                {offered.map(c => (
                  <ChoiceRow key={c.ref_id} c={c} on={pick?.ref_id === c.ref_id} onClick={() => choose(pick?.ref_id === c.ref_id ? null : c)} />
                ))}
                {area && (
                  <ChoiceRow c={{ kind: 'nearby', ref_id: 'area', location_id: null, label: area, detail: 'The area, from the map', distance_m: null, fits: true }}
                    on={!pick && !place && placeName === area}
                    onClick={() => { const on = !pick && !place && placeName === area; choose(null); setPlaceName(on ? '' : area) }} />
                )}
                <SearchableSelect value={place} onChange={v => { setTouched(true); setPicked(null); setPlace(v); if (v) setPlaceName('') }} options={placeOptions} placeholder={tph(lang, 'anotherPlace')} />
                {!place && <input className={inputCls} placeholder={tph(lang, 'typeName')} value={placeName}
                  onChange={e => { setTouched(true); setPicked(null); setPlaceName(e.target.value) }} />}
              </div>
            )}
          </section>

          {mode === 'start' && !isRequested && (
            <>
              {vehicles.length > 1 && (
                <label className="block">
                  <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">{tw(lang, 'vehicle')}</span>
                  <select id="trip-vehicle" value={vehicle ?? ''} onChange={e => setVehicle(e.target.value || null)} className={inputCls}>
                    <option value="">{tw(lang, 'pickVehicle')}</option>
                    {vehicles.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
                  </select>
                </label>
              )}
              <fieldset>
                <legend className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">{tw(lang, 'tripFor')}</legend>
                <div className="grid grid-cols-2 gap-2">
                  {TRIP_PURPOSES.map(p => (
                    <button key={p.id} type="button" onClick={() => setPurpose(p.id)} aria-pressed={purpose === p.id}
                      style={purpose === p.id ? { borderColor: 'var(--color-brand)' } : undefined}
                      className={`rounded-xl border-2 px-3 py-2.5 text-left text-sm ${purpose === p.id ? 'bg-brand/10 font-semibold text-slate-900 dark:text-white' : 'text-slate-700 dark:text-slate-200'}`}>
                      {lang === 'am' ? PURPOSE_AM[p.id].label : p.label}
                      {lang === 'both' && <span lang="am" className="block font-ethiopic text-xs font-normal opacity-85">{PURPOSE_AM[p.id].label}</span>}
                    </button>
                  ))}
                </div>
                {purpose && <p className="mt-1.5 text-xs text-slate-500">{[lang !== 'am' && TRIP_PURPOSES.find(p => p.id === purpose)?.hint, lang !== 'en' && PURPOSE_AM[purpose].hint].filter(Boolean).join(' · ')}</p>}
              </fieldset>
              {purpose === 'site' && (
                <label className="block">
                  <span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">{tw(lang, 'whichSite')}{projectFromHere && !project ? <span className="font-normal text-slate-400"> {tw(lang, 'youreAtIt')}</span> : ''}</span>
                  <SearchableSelect value={project ?? projectFromHere} onChange={setProject} options={projects} placeholder={tph(lang, 'pickSite')} />
                </label>
              )}
            </>
          )}

          <label className="block">
            <span className="mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
              <Gauge className="h-4 w-4 shrink-0 text-slate-400" /> <span><TT lang={lang} k="odometer" /> <span className="font-normal text-slate-400">{lang === 'am' ? tw(lang, 'odometerHint') : tw('en', 'odometerHint')}</span></span>
            </span>
            <input id="trip-odometer" inputMode="numeric" className={`${inputCls} ${odoBad ? 'border-red-400 ring-2 ring-red-200' : ''}`}
              placeholder={startOdometer != null ? `More than ${startOdometer.toLocaleString('en-US')}` : 'e.g. 312600'} value={odometer} onChange={e => setOdometer(e.target.value)} />
            {odoBad && <span className="mt-1 block text-xs text-red-600">{startOdometer != null && odo != null && odo < startOdometer ? `It started at ${startOdometer.toLocaleString('en-US')} km` : tw(lang, 'numbersOnly')}</span>}
          </label>

          {electric && (
            <div>
              <span className="mb-1 flex items-center gap-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">
                <BatteryCharging className="h-4 w-4 shrink-0 text-slate-400" /> <TT lang={lang} k="battery" />
                <span className="font-normal text-slate-400">{mode === 'end' && startCharge != null ? tp(lang, 'startedAt', String(Math.round(startCharge))) : tw(lang, 'batteryHint')}</span>
              </span>
              <div className="flex gap-1.5">
                {CHARGE_PICKS.map(c => (
                  <button key={c.pct} type="button" onClick={() => setCharge(String(c.pct))} aria-pressed={chg === c.pct}
                    className={`flex-1 rounded-xl border px-1 py-2.5 text-sm font-semibold ${chg === c.pct ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
                    {c.label}
                  </button>
                ))}
                <input id="trip-charge" inputMode="numeric" aria-label="Battery percent" placeholder="%" value={charge} onChange={e => setCharge(e.target.value)}
                  className={`w-20 rounded-xl border bg-white px-2 py-2.5 text-center text-base text-slate-800 outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 ${chgBad ? 'border-red-400 ring-2 ring-red-200' : ''}`} />
              </div>
              {chgBad && <span className="mt-1 block text-xs text-red-600">{tw(lang, 'between0and100')}</span>}
            </div>
          )}

          <input id="trip-note" className={inputCls} placeholder={tph(lang, mode === 'end' ? 'noteEnd' : 'noteStart')}
            value={note} onChange={e => setNote(e.target.value)} />
        </div>

        <footer className="border-t px-5 py-3 dark:border-slate-700" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          <button onClick={submit} disabled={!ready}
            className={`flex w-full items-center justify-center gap-2 rounded-2xl py-3.5 text-base font-semibold text-white disabled:opacity-40 ${mode === 'end' ? 'bg-emerald-600' : 'bg-brand'}`}>
            {busy ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> : <MapPin className="h-5 w-5 shrink-0" />}
            <span className="text-left leading-tight"><TT lang={lang} k={mode === 'end' ? 'endHere' : 'startHere'} /></span>
          </button>
          {/* Ending is what records the arrival: done on the spot, not later. */}
          {mode === 'end' && <p className="mt-1.5 text-center text-xs text-slate-500"><TT lang={lang} k="endNow" /></p>}
          {mode === 'start' && !isRequested && !purpose && fix.state === 'ok' && <p className="mt-1.5 text-center text-xs text-slate-500">Pick what the trip is for.</p>}
          {needsProject && <p className="mt-1.5 text-center text-xs text-slate-500">Pick the site.</p>}
          {mustName && mode === 'end' && fix.state === 'ok' && !named && <p className="mt-1.5 text-center text-xs text-amber-700 dark:text-amber-400">Say where you are first.</p>}
        </footer>
      </div>
    </div>
  )
}

const CHOICE_WORD: Record<PlaceChoice['kind'], string> = {
  job_vendor: 'Vendor', job_site: 'Site', job_place: 'Planned', nearby: 'Saved',
}

/** One tap names the spot: the place, what it is, and how far it is. */
function ChoiceRow({ c, on, onClick }: { c: PlaceChoice; on: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on}
      style={on ? { borderColor: 'var(--color-brand)' } : undefined}
      className={`flex w-full items-center gap-3 rounded-xl border-2 px-3 py-2.5 text-left ${on ? 'bg-brand/10' : 'bg-white dark:bg-slate-900'}`}>
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${on ? 'border-brand bg-brand text-white' : 'border-slate-300 dark:border-slate-500'}`}>
        {on && <Check className="h-3 w-3" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{c.label}</span>
        <span className="block truncate text-xs text-slate-500">
          {c.ref_id === 'area' ? c.detail : [CHOICE_WORD[c.kind], c.kind === 'nearby' ? c.detail : null].filter(Boolean).join(' · ')}
          {c.distance_m != null ? ` · ${distanceLabel(c.distance_m)} away` : c.ref_id !== 'area' && c.kind !== 'nearby' ? ' · not on the map yet: this spot will be saved as it' : ''}
        </span>
      </span>
    </button>
  )
}
