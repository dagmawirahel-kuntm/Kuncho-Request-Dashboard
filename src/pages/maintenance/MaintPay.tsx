import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { fieldCls } from '@/lib/formStyles'
import { formatDate } from '@/lib/utils'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import {
  birr, hasShop, isOpen, maintCard, refreshMaint, useDirectLimit, useGarageTrips, useJobPayments, useMaintJobs, useMaintMachines, type MaintJob, type Shop,
} from '@/lib/maintenance'
import type { DeliveryPhoto } from '@/types/database'
import { Label, Sheet } from './MaintParts'
import { RequestPartsSheet } from './MaintRequest'
import { BackSheet, SendSheet } from './MaintGarage'
import { Money, ShopPicker, WhoPaid } from './MaintPayParts'
import { Banknote, Pencil, Send, ShoppingCart, Undo2, Wrench } from 'lucide-react'

const TILE = 'flex flex-1 items-start gap-2.5 rounded-xl border p-3 text-left hover:border-brand hover:bg-brand/5 dark:border-slate-600'
export type Need = 'parts' | 'pay' | 'garage'

/** The three ways to get a repair what it needs. */
export function NeedTiles({ onPick, work, garage }: { onPick: (n: Need) => void; work: boolean; garage: boolean }) {
  const { data: rule } = useDirectLimit()
  const limit = Number(rule?.direct_limit_etb ?? 0)
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {work && limit > 0 && (
        <button type="button" onClick={() => onPick('pay')} className={TILE}>
          <Banknote className="mt-0.5 h-5 w-5 flex-none text-brand" />
          <span><span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">Pay directly</span>
            <span className="block text-xs text-slate-500">A small service or part, up to {birr(limit)}. Goes straight to finance.</span></span>
        </button>
      )}
      {garage && (
        <button type="button" onClick={() => onPick('garage')} className={TILE}>
          <Wrench className="mt-0.5 h-5 w-5 flex-none text-brand" />
          <span><span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">Send to a garage</span>
            <span className="block text-xs text-slate-500">Their price becomes the payment request by itself.</span></span>
        </button>
      )}
      {work && (
        <button type="button" onClick={() => onPick('parts')} className={TILE}>
          <ShoppingCart className="mt-0.5 h-5 w-5 flex-none text-brand" />
          <span><span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">Buy parts</span>
            <span className="block text-xs text-slate-500">Things to find, compare or keep in the store. Goes to purchasing.</span></span>
        </button>
      )}
    </div>
  )
}

/** From the maintenance page, with no repair picked yet. */
export function NeedSheet({ work, garage, onClose }: { work: boolean; garage: boolean; onClose: () => void }) {
  const [pick, setPick] = useState<Need | null>(null)
  if (pick === 'pay') return <PayDirectSheet onClose={onClose} />
  if (pick === 'garage') return <SendSheet onClose={onClose} />
  if (pick === 'parts') return <RequestPartsSheet onClose={onClose} />
  return <Sheet title="What does the repair need?" onClose={onClose} wide><NeedTiles onPick={setPick} work={work} garage={garage} /></Sheet>
}

/** A small service or part, straight to finance. */
export function PayDirectSheet({ job, onClose }: { job?: MaintJob; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: jobs = [] } = useMaintJobs()
  const { data: rule } = useDirectLimit()
  const [jobId, setJobId] = useState(job?.id ?? '')
  const { data: before = [] } = useJobPayments(jobId || undefined)
  const [kind, setKind] = useState<'service' | 'part'>('service')
  const [what, setWhat] = useState('')
  const [amount, setAmount] = useState<number | undefined>()
  const [shop, setShop] = useState<Shop>({ vendor_id: null, name: '' })
  const [mine, setMine] = useState(false)
  const [photos, setPhotos] = useState<DeliveryPhoto[]>([])
  const [saving, setSaving] = useState(false)
  const limit = Number(rule?.direct_limit_etb ?? 0)
  const used = before.filter(b => b.state !== 'rejected').reduce((s, b) => s + Number(b.amount ?? 0), 0)
  const over = !!rule && !!amount && used + amount > limit
  const ready = !!jobId && !!what.trim() && !!amount && amount > 0 && !over && (mine || hasShop(shop))

  async function send() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_pay_direct', {
      p_job: jobId, p: { kind, what: what.trim(), amount, vendor_id: shop.vendor_id, payee: shop.name.trim() || null, paid_by_me: mine, receipt: photos[0] ?? null },
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, jobId)
    toast(`${(data as { code: string | null }).code ?? 'The request'} sent to finance`, 'success')
    onClose()
  }

  return (
    <Sheet title="Pay directly" sub={`${job ? `For ${job.code}${job.machine_name ? `, ${job.machine_name}` : ''}. ` : ''}Goes to finance to approve and pay, without purchasing.`} onClose={onClose}>
      <div className="space-y-3">
        {!job && (
          <label className="block"><Label>For which repair?</Label>
            <select value={jobId} onChange={e => setJobId(e.target.value)} className={fieldCls}>
              <option value="">Pick the repair</option>
              {jobs.filter(j => isOpen(j.status)).map(j => <option key={j.id} value={j.id}>{j.code} · {j.machine_name ? `${j.machine_name}: ` : ''}{j.title}</option>)}
            </select>
          </label>
        )}
        <div className="grid grid-cols-2 gap-1.5">
          {([['service', 'A service', 'Someone does the work'], ['part', 'A part', 'Something small to fit']] as const).map(([v, l, h]) => (
            <button key={v} type="button" onClick={() => setKind(v)} aria-pressed={kind === v}
              className={`rounded-lg border px-3 py-2 text-left text-sm font-medium ${kind === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
              {l}<span className="block text-xs font-normal text-slate-500">{h}</span>
            </button>
          ))}
        </div>
        <label className="block"><Label>What is it?</Label><input value={what} onChange={e => setWhat(e.target.value)} placeholder={kind === 'service' ? 'e.g. Rewind the motor' : 'e.g. 2 carbon brushes'} className={fieldCls} /></label>
        <div>
          <label className="block" htmlFor="direct-amount"><Label>Amount in birr</Label></label>
          <FormattedNumberInput id="direct-amount" value={amount} onChange={setAmount} placeholder="0" className={fieldCls} />
          {over ? (
            <p className="mt-1.5 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
              Direct payments go up to {birr(limit)} for one repair{used > 0 ? `, and ${birr(used)} is already asked for on this one` : ''}. Ask through purchasing, or send it to a garage.
            </p>
          ) : rule && <p className="mt-1 text-xs text-slate-500">Up to {birr(Math.max(limit - used, 0))}{used > 0 ? ` more on this repair (${birr(used)} asked for so far)` : ' for one repair'}.</p>}
        </div>
        <WhoPaid mine={mine} onChange={setMine} shop="shop" />
        <div><Label hint={mine ? '(optional)' : undefined}>{mine ? 'Who did you pay?' : 'Who is paid?'}</Label><ShopPicker value={shop} onChange={setShop} placeholder="Pick a shop or person" /></div>
        <div><Label hint="(if they gave one)">Photo of the receipt</Label><PhotoUploader photos={photos} onChange={p => setPhotos(p.slice(-1))} folder="maintenance" label="Add photo" /></div>
        <button onClick={send} disabled={!ready || saving} className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4" /> {saving ? 'Sending…' : 'Send to finance'}</button>
      </div>
    </Sheet>
  )
}

/** On the repair: what it needs, and what was asked for outside purchasing. */
export function JobNeedsCard({ job, canWork, keeps }: { job: MaintJob; canWork: boolean; keeps: boolean }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: payments = [] } = useJobPayments(job.id)
  const { data: trips = [] } = useGarageTrips()
  const { data: machines = [] } = useMaintMachines()
  const [pick, setPick] = useState<Need | null>(null)
  const [back, setBack] = useState(false)
  const [busy, setBusy] = useState(false)
  const mine = trips.flatMap(t => t.items.filter(i => i.job_id === job.id).map(i => ({ t, i })))
  const away = mine.find(x => !x.i.back_on)
  const open = isOpen(job.status)
  const elsewhere = !!machines.find(m => m.id === job.machine_id)?.garage_trip_id
  const canAsk = open && (canWork || keeps)
  if (!canAsk && !payments.length && !mine.length) return null

  async function withdraw(id: string) {
    setBusy(true)
    const { error } = await supabase.rpc('maint_withdraw_payment', { p_payment: id })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, job.id)
    toast('Taken back', 'success')
  }

  return (
    <div className={`${maintCard} space-y-3 p-4`}>
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{canAsk ? 'What does it need?' : 'Paid outside purchasing'}</p>
      {away && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg bg-blue-50 px-3 py-2.5 text-sm text-blue-900 dark:bg-blue-900/20 dark:text-blue-200">
          <span className="min-w-0 flex-1">At <b>{away.t.garage}</b> since {formatDate(away.t.sent_on)}{away.t.due_back ? `, back by ${formatDate(away.t.due_back)}` : ''}.{!away.i.priced && ' No price yet.'}</span>
          {keeps && <button onClick={() => setBack(true)} className="rounded-lg bg-blue-700 px-3 py-1.5 text-sm font-semibold text-white">It's back</button>}
          <Link to="/maintenance?tab=garage" className="font-medium underline">Open the trip</Link>
        </div>
      )}
      {canAsk && <NeedTiles onPick={setPick} work={canWork} garage={keeps && !!job.machine_id && !elsewhere} />}
      {canAsk && keeps && !job.machine_id && <p className="text-xs text-slate-500">To send it to a garage, the job needs its machine{canWork ? ': set it with the pencil at the top' : ''}.</p>}
      {(payments.length > 0 || mine.length > 0) && (
        <ul className="divide-y rounded-lg border text-sm dark:divide-slate-700 dark:border-slate-700">
          {mine.map(({ t, i }) => (
            <li key={i.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
              <Wrench className="h-4 w-4 flex-none text-slate-400" />
              <span className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">{t.garage}: {i.work}
                <span className="block text-xs text-slate-500">{t.code} · {i.back_on ? `${i.fixed ? 'fixed' : 'not fixed'}, back ${formatDate(i.back_on)}` : `sent ${formatDate(t.sent_on)}`}{i.back_note ? ` · ${i.back_note}` : ''}</span></span>
              <Money amount={i.price} state={i.pay_state} to={i.expense_id} none={i.priced ? 'No charge' : 'No price yet'} />
            </li>
          ))}
          {payments.map(p => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2">
              <Banknote className="h-4 w-4 flex-none text-slate-400" />
              <span className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">{p.what}
                <span className="block text-xs text-slate-500">{[p.payee, p.code, formatDate(p.created_at), p.by_name].filter(Boolean).join(' · ')}</span>
                {p.state === 'rejected' && p.reason && <span className="block text-xs text-red-700 dark:text-red-400">{p.reason}</span>}</span>
              <Money amount={p.amount} state={p.state} to={p.expense_id} />
              {p.can_withdraw && <button disabled={busy} onClick={() => withdraw(p.id)} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium text-slate-600 dark:border-slate-600 dark:text-slate-300"><Undo2 className="h-3.5 w-3.5" /> Take back</button>}
            </li>
          ))}
        </ul>
      )}
      {pick === 'pay' && <PayDirectSheet job={job} onClose={() => setPick(null)} />}
      {pick === 'parts' && <RequestPartsSheet job={job} onClose={() => setPick(null)} />}
      {pick === 'garage' && <SendSheet job={job} onClose={() => setPick(null)} />}
      {back && away && <BackSheet trip={away.t} only={away.i.id} onClose={() => setBack(false)} />}
    </div>
  )
}

/** The limit, on the Costs tab. Finance changes it. */
export function DirectLimitCard() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { hasRole } = useAuth()
  const { data: rule } = useDirectLimit()
  const [value, setValue] = useState<number | undefined>()
  const [editing, setEditing] = useState(false)
  if (!rule) return null
  async function save() {
    const { error } = await supabase.rpc('set_maint_direct_limit', { p_limit: value ?? null })
    if (error) { toast(error.message, 'error'); return }
    void qc.invalidateQueries({ queryKey: ['maint-settings'] })
    setEditing(false)
    toast('Limit changed', 'success')
  }
  return (
    <div className={`${maintCard} flex flex-wrap items-center gap-3 px-4 py-3 text-sm`}>
      <Banknote className="h-5 w-5 flex-none text-slate-400" />
      <p className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">
        Paid directly, without purchasing: <b>{Number(rule.direct_limit_etb) > 0 ? `up to ${birr(Number(rule.direct_limit_etb))} for one repair` : 'switched off'}</b>
        {rule.updated_by_name && <span className="block text-xs text-slate-500">Set by {rule.updated_by_name}, {formatDate(rule.updated_at)}</span>}
      </p>
      {hasRole('admin', 'executive', 'finance') && (editing ? (
        <span className="flex items-center gap-2">
          <FormattedNumberInput value={value} onChange={setValue} className={`${fieldCls} w-32`} />
          <button onClick={save} disabled={value == null} className="rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Save</button>
          <button onClick={() => setEditing(false)} className="text-sm text-slate-500">Cancel</button>
        </span>
      ) : <button onClick={() => { setValue(Number(rule.direct_limit_etb)); setEditing(true) }} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200"><Pencil className="h-4 w-4" /> Change</button>)}
    </div>
  )
}
