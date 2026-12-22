import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useMarkEntityRead } from '@/lib/notifications'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { FileUpload } from '@/components/shared/FileUpload'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { Pill } from '@/components/record/Record'
import { ProjectOrOffice, type Charge } from '@/components/rides/ProjectOrOffice'
import { Ask, bigButton, field, panel, quiet, RideTrail } from '@/components/rides/RideBits'
import { chargedTo, dayClock, etb, OPEN, RIDE_STATUS, route, usualFare, useRide, useRideRules, whereNow, type Ride } from '@/lib/rides'

// One ride (619): the next tap on top, what has happened below it.
export default function RidePage() {
  const { id } = useParams<{ id: string }>()
  useMarkEntityRead(id)
  const { user } = useAuth()
  const { desk } = useRideRules()
  const { data: r, isLoading, error } = useRide(id)
  if (isLoading) return <p className="py-16 text-center text-sm text-slate-400">Loading the ride…</p>
  if (error || !r) return <p className="py-16 text-center text-sm text-slate-500">{error ? (error as Error).message : 'This ride isn’t yours to see, or it was removed.'}</p>
  const mine = r.rider_user_id === user?.id
  const s = RIDE_STATUS[r.status]
  return (
    <div className="mx-auto max-w-lg space-y-4 pb-10 animate-fade-in-up">
      <Link to="/rides" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Rides</Link>
      <div>
        <p className="flex items-center gap-2 text-xs text-slate-500"><span className="font-mono">{r.code}</span><Pill tone={s.tone}>{s.label}</Pill></p>
        <h1 className="mt-1 text-xl font-bold text-slate-800 dark:text-slate-100">{route(r)}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">{[mine ? null : r.rider_name, chargedTo(r), dayClock(r.needed_at)].filter(Boolean).join(' · ')}</p>
        {r.why && <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">{r.why}</p>}
      </div>
      {mine && OPEN.includes(r.status) ? <Next ride={r} /> : <Closed ride={r} />}
      {desk && OPEN.includes(r.status) && !mine && <Link to={`/rides/desk?ride=${r.id}`} className={`${quiet} block text-center`}>Open it on the ride desk</Link>}
      {r.status !== 'explain' && <section className={panel}><RideTrail ride={r} /></section>}
      <p className="text-xs text-slate-500">We save only where you got in and out, when you tap. Your phone is never followed in between.</p>
    </div>
  )
}

function Closed({ ride: r }: { ride: Ride }) {
  if (r.status === 'refused') return <section className={panel}><p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Refused by {r.decided_by_name ?? 'admin'}</p><p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{r.decision_note}</p></section>
  if (r.status === 'cancelled') return <section className={panel}><p className="text-sm text-slate-600 dark:text-slate-300">Not taken: {r.cancel_reason}</p></section>
  if (r.status !== 'done') return null
  return (
    <section className={panel}>
      <p className="text-xs text-slate-500">{r.paid_by === 'cash' ? 'Paid in cash, paid back to them' : 'On the company account'}</p>
      <p className="text-2xl font-bold tabular-nums text-slate-800 dark:text-slate-100">{etb(r.fare)}</p>
      <div className="mt-1 flex flex-wrap gap-3 text-sm">
        {r.expense_id && <Link to={`/expenses/${r.expense_id}`} className="font-medium text-brand hover:underline">See the payment</Link>}
        {r.receipt_url && <a href={r.receipt_url} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">Trip receipt</a>}
        {r.off_m != null && r.off_m > 1500 && <span className="text-amber-700 dark:text-amber-400">Ended {(r.off_m / 1000).toFixed(1)} km from {r.to_name}</span>}
      </div>
      {r.fare_note && <p className="mt-1 text-xs text-slate-500">{r.fare_note}</p>}
    </section>
  )
}

function Next({ ride: r }: { ride: Ride }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const [reason, setReason] = useState('')
  const refresh = () => qc.invalidateQueries({ queryKey: ['rides'] })

  async function call(fn: string, args: Record<string, unknown>, said?: string) {
    setBusy(true)
    const { data, error } = await supabase.rpc(fn, args)
    setBusy(false)
    if (error) { toast(error.message, 'error'); return null }
    if (said) toast(said, 'success')
    refresh()
    return data ?? true
  }
  async function tap(what: 'in' | 'out') {
    setBusy(true)
    const w = await whereNow()
    const ok = await call('ride_tap', { p_ride: r.id, p_what: what, p_lat: w?.lat ?? null, p_lng: w?.lng ?? null })
    if (ok && !w) toast('Saved without the place: your phone didn’t give its location', 'info')
  }

  return (
    <section className={`${panel} space-y-3 border-brand/40`}>
      {r.status === 'asked' && <>
        <p className="text-base font-semibold text-slate-800 dark:text-slate-100">Waiting for approval</p>
        <p className="text-sm text-slate-600 dark:text-slate-300">Don't request it in the RIDE app yet. You get a message here when it is approved.</p>
      </>}
      {r.status === 'approved' && (r.requested_there_at ? <>
        <p className="text-base font-semibold text-slate-800 dark:text-slate-100">Waiting on Ride Plus</p>
        <p className="text-sm text-slate-600 dark:text-slate-300">The ride desk was told to let it through. Got the car already?</p>
        <button type="button" disabled={busy} onClick={() => tap('in')} className={bigButton}>I got in</button>
      </> : <>
        <p className="text-base font-semibold text-slate-800 dark:text-slate-100">Approved. Request it in the RIDE app now</p>
        <p className="text-sm text-slate-600 dark:text-slate-300">Same places, with the phone {r.rider_phone ?? 'on your RIDE account'}. Then tap here so the desk lets it through.</p>
        <button type="button" disabled={busy} onClick={() => call('ride_requested_there', { p_ride: r.id }, 'The ride desk was told')} className={bigButton}>I requested it in RIDE</button>
      </>)}
      {r.status === 'let_through' && <>
        <p className="text-base font-semibold text-slate-800 dark:text-slate-100">Your ride is on its way</p>
        <button type="button" disabled={busy} onClick={() => tap('in')} className={bigButton}>{busy ? 'Saving…' : 'I got in'}</button>
      </>}
      {r.status === 'riding' && <>
        <p className="text-base font-semibold text-slate-800 dark:text-slate-100">Tap when you get out</p>
        <button type="button" disabled={busy} onClick={() => tap('out')} className={bigButton}>{busy ? 'Saving…' : 'I got out'}</button>
      </>}
      {r.status === 'arrived' && <Fare ride={r} busy={busy} onSave={async p => {
        const d = await call('ride_finish', { p_ride: r.id, p })
        if (d) toast((d as { expense_code?: string }).expense_code ? `Saved. ${(d as { expense_code: string }).expense_code} asks finance to pay you back` : 'Saved', 'success')
      }} />}
      {r.status === 'explain' && <Explain ride={r} busy={busy} onSave={p => call('ride_say_why', { p_ride: r.id, p }, 'Sent to the ride desk')} />}

      {!r.unasked && r.status !== 'arrived' && <button type="button" onClick={() => setCancelling(true)} className="w-full text-center text-sm font-medium text-slate-500 hover:underline">{r.status === 'asked' ? 'I don’t need it any more' : 'I didn’t take it'}</button>}
      {cancelling && (
        <ActionDialog title="It didn't happen" confirmLabel="Close the ride" onClose={() => setCancelling(false)} busy={busy} canConfirm={reason.trim().length > 2}
          onConfirm={async () => { if (await call('ride_cancel', { p_ride: r.id, p_reason: reason }, 'Closed')) setCancelling(false) }}>
          <input autoFocus className={field} value={reason} onChange={e => setReason(e.target.value)} placeholder="Went with our pickup" aria-label="Why it didn't happen" />
        </ActionDialog>
      )}
    </section>
  )
}

function Fare({ ride: r, busy, onSave }: { ride: Ride; busy: boolean; onSave: (p: Record<string, unknown>) => void }) {
  const [fare, setFare] = useState<number | null>(null)
  const [by, setBy] = useState<'company' | 'cash'>('company')
  const [file, setFile] = useState<{ url: string | null; name: string | null }>({ url: null, name: null })
  const [note, setNote] = useState('')
  const usual = usualFare(r)
  const high = fare != null && r.usual_high != null && fare > Number(r.usual_high) * 1.2
  const missing = !fare ? 'Enter the fare' : by === 'cash' && !file.url && note.trim().length < 3 ? 'Add the receipt, or say why there is none' : null
  return (
    <div className="space-y-4">
      <Ask label="How much was the ride?">
        <div className="flex items-center gap-2"><FormattedNumberInput id="fare" className={`${field} !text-2xl font-bold`} value={fare} onChange={n => setFare(n ?? null)} /><span className="text-sm text-slate-500">ETB</span></div>
        {usual && <p className={`mt-1 text-xs ${high ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-slate-500'}`}>{high ? `Higher than usual for this route (${usual}). Say why below.` : `Usual for this route: ${usual}`}</p>}
      </Ask>
      <Ask label="Who paid">
        <div className="grid grid-cols-2 gap-2">
          {([['company', 'Company account'], ['cash', 'I paid cash']] as const).map(([v, l]) => (
            <button key={v} type="button" aria-pressed={by === v} onClick={() => setBy(v)} className={`rounded-lg border px-3 py-2.5 text-sm font-medium ${by === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{l}</button>
          ))}
        </div>
        {by === 'cash' && <p className="mt-1 text-xs text-slate-500">Finance gets it as a payment back to you.</p>}
      </Ask>
      <FileUpload folder="ride-receipts" fileUrl={file.url} fileName={file.name} accept="image/*,application/pdf" label="Add the trip receipt screenshot"
        onUpload={(url, name) => setFile({ url, name })} onClear={() => setFile({ url: null, name: null })} />
      {(high || (by === 'cash' && !file.url)) && <input className={field} value={note} onChange={e => setNote(e.target.value)} placeholder={by === 'cash' && !file.url ? 'No receipt? Say why' : 'Why it cost more'} aria-label="Note" />}
      <button type="button" disabled={busy || !!missing} onClick={() => onSave({ fare, paid_by: by, receipt_url: file.url, receipt_name: file.name, note })} className={bigButton}>{busy ? 'Saving…' : 'Save the ride'}</button>
      {missing && <p className="text-center text-xs text-slate-500">{missing}</p>}
    </div>
  )
}

function Explain({ ride: r, busy, onSave }: { ride: Ride; busy: boolean; onSave: (p: Record<string, unknown>) => void }) {
  const [why, setWhy] = useState('')
  const [charge, setCharge] = useState<Charge>({ project_id: null, office_errand: false })
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const ok = why.trim().length > 3 && (charge.project_id || charge.office_errand) && (r.to_name || to.trim())
  return (
    <div className="space-y-4">
      <p className="text-base font-semibold text-slate-800 dark:text-slate-100">This ride wasn't asked for here. What was it for?</p>
      {!r.to_name && <div className="grid grid-cols-2 gap-3"><Ask label="From"><input className={field} value={from} onChange={e => setFrom(e.target.value)} aria-label="From" /></Ask><Ask label="To"><input className={field} value={to} onChange={e => setTo(e.target.value)} aria-label="To" /></Ask></div>}
      <Ask label="What for"><input className={field} value={why} onChange={e => setWhy(e.target.value)} aria-label="What for" /></Ask>
      <Ask label="For which project"><ProjectOrOffice value={charge} onChange={setCharge} /></Ask>
      <button type="button" disabled={busy || !ok} onClick={() => onSave({ why, ...charge, from_name: from, to_name: to })} className={bigButton}>Send it to the ride desk</button>
    </div>
  )
}
