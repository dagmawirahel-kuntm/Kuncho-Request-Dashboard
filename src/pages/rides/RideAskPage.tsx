import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, LocateFixed, Truck } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { locationPickerOptions, useLocations } from '@/hooks/useLookups'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { submitted } from '@/lib/celebrate'
import { areaName } from '@/components/map/geo'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { ProjectOrOffice, type Charge } from '@/components/rides/ProjectOrOffice'
import { Ask, bigButton, field, panel, quiet } from '@/components/rides/RideBits'
import { OWED, usualFare, useMyRides, useRideRules, whereNow, type RideHints } from '@/lib/rides'

interface Spot { id: string | null; name: string; lat: number | null; lng: number | null }
const NOWHERE: Spot = { id: null, name: '', lat: null, lng: null }

// Ask for a ride (619): where, what for, which project. Admin answers.
export default function RideAskPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [params] = useSearchParams()
  const { desk, logistics } = useRideRules()
  const { data: mine = [] } = useMyRides()
  const { data: me } = useMyStaffId()
  const { data: locations = [] } = useLocations()
  const places = useMemo(() => locationPickerOptions(locations), [locations])
  const [from, setFrom] = useState<Spot>({ ...NOWHERE, id: params.get('pickup') })
  const [to, setTo] = useState<Spot>({ ...NOWHERE, id: params.get('dropoff') })
  const [typeTo, setTypeTo] = useState(false)
  const [locating, setLocating] = useState(false)
  const [charge, setCharge] = useState<Charge>({ project_id: params.get('project_id'), office_errand: false })
  const [why, setWhy] = useState('')
  const [later, setLater] = useState(false)
  const [at, setAt] = useState('')
  const [phone, setPhone] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const lastPhone = mine.find(r => r.rider_phone)?.rider_phone ?? (me as { phone_number?: string | null } | null | undefined)?.phone_number ?? ''
  const thePhone = phone ?? lastPhone
  const owed = mine.find(r => OWED.includes(r.status))

  const { data: hints } = useQuery({
    queryKey: ['ride-hints', from.id, from.lat, to.id, charge.project_id],
    enabled: !!to.id && !!(from.id || from.lat),
    queryFn: async () => {
      const { data, error } = await supabase.rpc('ride_hints', { p_from: from.id, p_from_lat: from.lat, p_from_lng: from.lng, p_to: to.id, p_project: charge.project_id })
      if (error) throw error
      return data as RideHints
    },
  })
  const fare = hints ? usualFare({ usual_low: hints.low, usual_high: hints.high }) : null

  async function here() {
    setLocating(true)
    const w = await whereNow()
    if (!w) { setLocating(false); toast('Your phone didn’t give its location. Pick the place from the list', 'error'); return }
    const { data } = await supabase.rpc('fleet_place_at', { p_lat: w.lat, p_lng: w.lng })
    const near = ((data ?? []) as { place_id: string; place_name: string; distance_m: number }[])[0]
    const name = near && near.distance_m <= 300 ? near.place_name : await areaName(w.lat, w.lng).catch(() => null)
    setFrom({ id: near && near.distance_m <= 300 ? near.place_id : null, name: name ?? 'Where I am now', lat: w.lat, lng: w.lng })
    setLocating(false)
  }

  const missing = !from.id && !from.name ? 'Where from?' : !to.id && !to.name.trim() ? 'Where to?' : from.id && from.id === to.id ? 'From and to are the same place'
    : why.trim().length < 4 ? 'Say what it is for' : !charge.project_id && !charge.office_errand ? 'Pick the project' : later && !at ? 'Say when' : null

  async function send() {
    setBusy(true)
    const { data, error } = await supabase.rpc('ride_ask', { p: {
      from_id: from.id, from_name: from.name, from_lat: from.lat, from_lng: from.lng, to_id: to.id, to_name: to.name, why, phone: thePhone, ...charge,
      needed_at: later && at ? new Date(at).toISOString() : null,
    } })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { id: string; code: string; status: string }
    qc.invalidateQueries({ queryKey: ['rides'] })
    if (r.status === 'approved') toast(`${r.code} is approved. Request it in the RIDE app now`, 'success')
    else submitted(toast, `${r.code} sent`, 'You get a message when it is approved')
    navigate(`/rides/${r.id}`, { replace: true })
  }

  return (
    <div className="mx-auto max-w-lg space-y-4 pb-10 animate-fade-in-up">
      <Link to="/rides" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Rides</Link>
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Ask for a ride</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Ask here first. A ride nobody approved here isn't let through on Ride Plus.</p>
      </div>

      {owed ? (
        <div className={panel}>
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Finish {owed.code} first</p>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{owed.status === 'explain' ? 'Say what it was for.' : 'Say what it cost, or that you didn’t take it.'} Then you can ask for the next one.</p>
          <Link to={`/rides/${owed.id}`} className={`${bigButton} mt-3`}>Open {owed.code}</Link>
        </div>
      ) : (
        <div className={`${panel} space-y-5`}>
          <Ask label="From">
            {from.lat != null && !from.id ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-sm dark:border-slate-600"><span className="text-slate-800 dark:text-slate-100">{from.name}</span>
                <button type="button" onClick={() => setFrom(NOWHERE)} className="text-xs font-medium text-brand hover:underline">Change</button></div>
            ) : <SearchableSelect value={from.id} options={places} placeholder="Pick the place" onChange={id => setFrom(id ? { id, name: '', lat: null, lng: null } : NOWHERE)} />}
            <button type="button" onClick={here} disabled={locating} className="mt-1.5 inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline disabled:opacity-60">
              <LocateFixed className="h-4 w-4" /> {locating ? 'Finding you…' : 'Use where I am now'}
            </button>
          </Ask>
          <Ask label="To">
            {typeTo ? <input className={field} value={to.name} onChange={e => setTo({ ...NOWHERE, name: e.target.value })} placeholder="The place or area" aria-label="Where to" />
              : <SearchableSelect value={to.id} options={places} placeholder="Pick the place" onChange={id => setTo(id ? { id, name: '', lat: null, lng: null } : NOWHERE)} />}
            <button type="button" onClick={() => { setTypeTo(v => !v); setTo(NOWHERE) }} className="mt-1.5 text-xs font-medium text-brand hover:underline">{typeTo ? 'Pick from the list instead' : 'Not in the list? Type it'}</button>
          </Ask>
          <Ask label="What for"><input className={field} value={why} onChange={e => setWhy(e.target.value)} placeholder="Check the steel tables before delivery" aria-label="What for" /></Ask>
          <Ask label="For which project"><ProjectOrOffice value={charge} onChange={setCharge} /></Ask>
          <Ask label="When">
            <div className="flex flex-wrap gap-2">
              {([[false, 'Now'], [true, 'Later']] as const).map(([v, l]) => (
                <button key={l} type="button" aria-pressed={later === v} onClick={() => setLater(v)} className={`rounded-lg border px-4 py-2 text-sm font-medium ${later === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{l}</button>
              ))}
              {later && <input type="datetime-local" className={`${field} !w-auto`} value={at} onChange={e => setAt(e.target.value)} aria-label="When" />}
            </div>
          </Ask>
          <Ask label="Phone on your RIDE app" hint="The bill is matched by it."><input className={field} inputMode="tel" value={thePhone} onChange={e => setPhone(e.target.value)} aria-label="Phone on your RIDE app" /></Ask>

          {!!hints?.ours.length && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 dark:border-emerald-800/40 dark:bg-emerald-900/10">
              {hints.ours.slice(0, 2).map(o => (
                <p key={o.id} className="flex items-start gap-2 text-sm text-emerald-900 dark:text-emerald-200"><Truck className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{o.vehicle ?? 'Our car'} {o.status === 'in_progress' ? 'is on its way' : 'is going'} to {o.going_to ?? 'there'} today{o.driver ? `, with ${o.driver}` : ''}. Can you go with it? It costs nothing extra.</span></p>
              ))}
            </div>
          )}
          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm dark:bg-slate-900/40">
            <div><dt className="text-xs text-slate-500">Usual fare for this route</dt><dd className="font-semibold text-slate-800 dark:text-slate-100">{fare ?? 'Not known yet'}</dd></div>
            <div><dt className="text-xs text-slate-500">Who approves</dt><dd className="font-semibold text-slate-800 dark:text-slate-100">{desk ? 'You run the desk' : logistics ? 'Admin or logistics' : 'Admin'}</dd></div>
          </dl>
          <div>
            <button type="button" onClick={send} disabled={busy || !!missing} className={bigButton}>{busy ? 'Sending…' : 'Send the request'}</button>
            {missing && <p className="mt-2 text-center text-xs text-slate-500">{missing}</p>}
          </div>
        </div>
      )}
      <p className="text-xs text-slate-500">Need something carried? <Link to="/transportation/new" className={`${quiet} !inline !border-0 !p-0 text-brand hover:underline`}>Ask for a vehicle</Link> instead.</p>
    </div>
  )
}
