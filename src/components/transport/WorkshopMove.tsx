import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeftRight, Car, ClipboardList, Clock, CornerDownLeft } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'

// Workshop moves, run by the operations manager (575). Our own vehicles come
// first: the day's free ones are shown, and hiring anyway keeps a one-tap
// reason. A hired move can be a round trip (priced as one, with waiting time
// as its own line), and the way back — fixtures back from an event — is
// booked as a linked trip so it can't be forgotten.

export const HIRE_REASONS = ['Too small for the load', 'Already out on another job', 'Urgent — can\'t wait', 'No driver for it', 'Other'] as const

type FreeRow = { vehicle_id: string; name: string; status: string; energy_type: string | null; free: boolean; busy_with: string | null }
const inputCls = 'w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

export function useFleetFreeOn(date: string | null | undefined, except?: string | null) {
  return useQuery({
    queryKey: ['fleet-free-on', date ?? null, except ?? null],
    enabled: !!date,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fleet_free_on', { p_date: date!, p_except: except ?? null })
      if (error) throw error
      return (data ?? []) as FreeRow[]
    },
  })
}

export function WorkshopMove({ jobId, date, mode, pickupId, dropoffId, roundTrip, waitingHours, waitingAmount, hireReason, onChange, onUseVehicle, hasDriver }: {
  jobId?: string | null
  date: string | null | undefined
  mode: string | null | undefined
  pickupId: string | null | undefined
  dropoffId: string | null | undefined
  roundTrip: boolean
  waitingHours: number | null | undefined
  waitingAmount: number | null | undefined
  hireReason: string | null | undefined
  onChange: (patch: { round_trip?: boolean; waiting_hours?: number | null; waiting_amount?: number | null; hire_reason?: string | null }) => void
  /** Switch the job to one of our free vehicles. */
  onUseVehicle: (vehicleId: string) => void
  hasDriver: boolean
}) {
  const { data: fleet = [] } = useFleetFreeOn(date, jobId)
  const free = fleet.filter(v => v.free)
  const hired = mode === 'hired'
  const reasonPick = HIRE_REASONS.find(r => r !== 'Other' && r === hireReason) ?? (hireReason ? 'Other' : null)
  const { data: usual } = useQuery({
    queryKey: ['round-trip-usual', pickupId ?? null, dropoffId ?? null],
    enabled: hired && roundTrip && !!pickupId && !!dropoffId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('transport_round_trip_usual', { p_pickup: pickupId!, p_dropoff: dropoffId! })
      if (error) throw error
      return data as { usual: number | null; basis: string | null; round_trips: number; one_ways: number } | null
    },
  })

  return (
    <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 dark:border-slate-700 dark:bg-slate-900/30">
      {fleet.length > 0 && (
        <div>
          <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"><Car className="h-3.5 w-3.5" /> Our vehicles that day</p>
          <div className="flex flex-wrap gap-1.5">
            {fleet.map(v => (
              <button key={v.vehicle_id} type="button" disabled={!v.free} onClick={() => onUseVehicle(v.vehicle_id)}
                title={v.free ? 'Use this vehicle instead' : v.busy_with ?? ''}
                className={`rounded-full border px-2.5 py-1 text-xs ${v.free ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800/50 dark:bg-emerald-900/20 dark:text-emerald-300' : 'cursor-default text-slate-400 dark:border-slate-700'}`}>
                {v.name} · {v.free ? 'free' : v.busy_with}
              </button>
            ))}
          </div>
        </div>
      )}

      {hired && free.length > 0 && (
        <div>
          <p className="text-xs font-medium text-amber-800 dark:text-amber-300">{free.map(v => v.name).join(', ')} {free.length === 1 ? 'is' : 'are'} free that day — why hire?</p>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {HIRE_REASONS.map(r => (
              <button key={r} type="button" onClick={() => onChange({ hire_reason: r })} aria-pressed={reasonPick === r}
                className={`rounded-full border px-2.5 py-1 text-xs ${reasonPick === r ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{r}</button>
            ))}
          </div>
          {reasonPick === 'Other' && (
            <input className={`${inputCls} mt-1.5`} value={hireReason === 'Other' ? '' : hireReason ?? ''} placeholder="Say why"
              onChange={e => onChange({ hire_reason: e.target.value || 'Other' })} />
          )}
        </div>
      )}

      {hired && (
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" checked={roundTrip} onChange={e => onChange({ round_trip: e.target.checked })} className="accent-brand" />
            <ArrowLeftRight className="h-4 w-4 text-slate-400" /> Round trip — there and back
          </label>
          {roundTrip && (
            <>
              <p className="text-[11px] text-slate-500">
                {usual?.usual ? `Usual round trip on this route: about ${Number(usual.usual).toLocaleString('en-US')} ETB (${usual.basis}). Agree the fare for the whole trip.`
                  : 'Agree the fare for the whole trip, there and back.'}
              </p>
              <div className="grid grid-cols-2 gap-2">
                <label className="text-[11px] text-slate-500"><Clock className="mr-1 inline h-3 w-3" />Waiting (hours)
                  <input className={`${inputCls} mt-0.5`} inputMode="decimal" value={waitingHours ?? ''}
                    onChange={e => onChange({ waiting_hours: e.target.value === '' ? null : Number(e.target.value) })} placeholder="e.g. 2" />
                </label>
                <label className="text-[11px] text-slate-500">Waiting charge (ETB)
                  <input className={`${inputCls} mt-0.5`} inputMode="decimal" value={waitingAmount ?? ''}
                    onChange={e => onChange({ waiting_amount: e.target.value === '' ? null : Number(e.target.value) })} placeholder="0 if none" />
                </label>
              </div>
            </>
          )}
          {jobId && !hasDriver && (
            <Link to="/transportation/dispatch" className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand/90">
              <ClipboardList className="h-3.5 w-3.5" /> Find a driver on the dispatch board
            </Link>
          )}
        </div>
      )}

      {jobId && <BookReturn jobId={jobId} date={date} />}
    </div>
  )
}

function BookReturn({ jobId, date }: { jobId: string; date: string | null | undefined }) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const [when, setWhen] = useState('')
  const [busy, setBusy] = useState(false)
  const { data: existing } = useQuery({
    queryKey: ['transport-return-of', jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from('transportation_requests').select('id, request_name, requested_date, job_status')
        .eq('return_of_id', jobId).neq('job_status', 'cancelled').maybeSingle()
      if (error) throw error
      return data as { id: string; request_name: string | null; requested_date: string | null; job_status: string } | null
    },
  })
  if (existing) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300"><CornerDownLeft className="h-3.5 w-3.5" />
        Way back booked for {existing.requested_date ?? 'a date'} — <Link to={`/transportation/${existing.id}/edit`} className="text-brand hover:underline">open it</Link>
      </p>
    )
  }
  async function book() {
    if (!when) { toast('When does it come back? (the event\'s end, say)', 'error'); return }
    setBusy(true)
    const { data, error } = await supabase.rpc('transport_book_return', { p_job: jobId, p_date: when })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Way back booked — it shows with the other jobs for that day', 'success')
    navigate(`/transportation/${data as string}/edit`)
  }
  return (
    <div>
      <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300"><CornerDownLeft className="h-3.5 w-3.5" /> Coming back later? Book the way back now</p>
      <div className="flex gap-2">
        <input type="date" className={`${inputCls} max-w-[11rem]`} value={when} min={date ?? undefined} onChange={e => setWhen(e.target.value)} aria-label="Return date" />
        <button type="button" onClick={book} disabled={busy} className="rounded-md border px-3 py-2 text-xs font-medium text-slate-700 hover:bg-white disabled:opacity-50 dark:border-slate-600 dark:text-slate-200">
          {busy ? 'Booking…' : 'Book the way back'}
        </button>
      </div>
    </div>
  )
}
