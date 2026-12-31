import { useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory, useVendors } from '@/hooks/useLookups'
import { Sheet, Label } from '@/pages/maintenance/MaintParts'
import { PayeePicker } from '@/components/expenses/PayeePicker'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FileUpload } from '@/components/shared/FileUpload'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { NOBODY, hasPayee, payeePayload, type Payee } from '@/lib/expenseRouting'
import { fieldCls } from '@/lib/formStyles'
import { birr } from '@/lib/maintenance'
import { formatDateGC } from '@/lib/utils'
import { isoDay } from '@/lib/labour'
import { everyFor, isSettled, span, type PayEvery, type RatePer, type RentPeriod, type RentPreview, type RentVat, type VehicleRental } from '@/lib/vehicleRental'

const primary = 'rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-50'
const plain = 'rounded-md border px-4 py-2 text-sm font-medium text-slate-600 dark:border-slate-600 dark:text-slate-300'
type Upload = { url: string; name: string } | null
type Shared = { onClose: () => void; onDone: () => void }

function useSend(onDone: () => void) {
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  async function send(fn: string, args: Record<string, unknown>, said: (d: unknown) => string) {
    setBusy(true)
    const { data, error } = await supabase.rpc(fn, args)
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(said(data), 'success')
    onDone()
  }
  return { busy, send }
}

function Pick<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: readonly (readonly [T, string])[]; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={`flex-1 whitespace-nowrap rounded-lg border px-3 py-2 text-sm font-medium ${value === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{l}</button>
      ))}
    </div>
  )
}
const Two = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">{children}</div>
const DateField = ({ label, hint, value, onChange, min, max }: { label: string; hint?: string; value: string; onChange: (v: string) => void; min?: string; max?: string }) => (
  <label className="block"><Label hint={hint}>{label}</Label><input type="date" value={value} min={min} max={max} onChange={e => onChange(e.target.value)} className={fieldCls} /></label>
)

/** The terms of a rental, and what saving them asks finance for. */
export function RentalSheet({ vehicleId, vehicleName, rental: r, onClose, onDone }: Shared & { vehicleId: string; vehicleName: string; rental: VehicleRental | null }) {
  const { busy, send } = useSend(onDone)
  const { data: vendors = [] } = useVendors()
  const [owner, setOwner] = useState<Payee>(r ? { vendor_id: r.owner_vendor_id, staff_id: r.owner_staff_id, name: r.owner_name ?? '' } : NOBODY)
  const [typing, setTyping] = useState(!!r?.owner_name)
  const [account, setAccount] = useState(r?.account ?? '')
  const [rate, setRate] = useState<number | undefined>(r ? Number(r.rate) : undefined)
  const [per, setPer] = useState<RatePer>(r?.per ?? 'month')
  const [every, setEvery] = useState<PayEvery>(r?.every ?? '1 month')
  const [when, setWhen] = useState<'start' | 'end'>(r?.when ?? 'start')
  const [vat, setVat] = useState<RentVat>(r?.vat ?? 'none')
  const [starts, setStarts] = useState(r?.starts_on ?? '')
  const [paidTo, setPaidTo] = useState(r?.paid_through ?? '')
  const [ends, setEnds] = useState(r?.ends_on ?? '')
  const [deposit, setDeposit] = useState<number | undefined>(r?.deposit != null ? Number(r.deposit) : undefined)
  const [agreement, setAgreement] = useState<Upload>(r?.agreement_url ? { url: r.agreement_url, name: r.agreement_name ?? 'Agreement' } : null)
  const [notes, setNotes] = useState(r?.notes ?? '')
  const [removing, setRemoving] = useState(false)
  const started = !!r?.periods.length
  const vendorAccount = (vendors as { id: string; bank_account: string | null }[]).find(v => v.id === owner.vendor_id)?.bank_account

  const terms = { ...(r ? { id: r.id } : { vehicle_id: vehicleId }), rate: rate ?? null, per, every, when, vat, starts_on: starts || null, paid_through: paidTo || null, ends_on: ends || null }
  const canPreview = !!rate && rate > 0 && !!starts
  const { data: plan, error } = useQuery({
    queryKey: ['vehicle-rental-preview', terms],
    enabled: canPreview, retry: false, placeholderData: keepPreviousData, gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('vehicle_rental_preview', { p: terms })
      if (error) throw error
      return data as RentPreview
    },
  })
  const missing = !hasPayee(owner) ? 'Say who the rent is paid to' : !rate ? 'Enter the rent' : !starts ? 'Enter the day it started' : null
  const save = () => send('vehicle_rental_save', { p: { ...terms, owner: payeePayload(owner), account, deposit: deposit ?? null, agreement, notes } }, d => {
    const n = (d as { asked: number }).asked
    return `Rental saved${n ? `, ${n} payment${n === 1 ? '' : 's'} sent to finance` : ''}`
  })

  return (
    <Sheet title={r ? 'Change the rental' : `We rent ${vehicleName}`} sub="Rent goes to finance by itself each time it is due" onClose={onClose}>
      <div className="space-y-4">
        <div><Label>Rent is paid to</Label><PayeePicker value={owner} onChange={setOwner} typing={typing} onTyping={setTyping} workersFirst={false} placeholder="The owner" /></div>
        <label className="block"><Label hint="(optional)">Their bank account</Label><input value={account} onChange={e => setAccount(e.target.value)} placeholder={vendorAccount ? `On file: ${vendorAccount}` : 'Bank and account number'} className={fieldCls} /></label>
        <div>
          <Label>Rent</Label>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <FormattedNumberInput value={rate} onChange={setRate} placeholder="Amount in ETB" className={fieldCls} />
            <Pick label="The rent is for" value={per} options={[['day', 'a day'], ['week', 'a week'], ['month', 'a month']]} onChange={v => { setPer(v); if (!everyFor(v).some(e => e.value === every)) setEvery('1 month') }} />
          </div>
        </div>
        <Two>
          <label className="block"><Label>Paid</Label>
            <select value={every} onChange={e => setEvery(e.target.value as PayEvery)} className={fieldCls}>{everyFor(per).map(e => <option key={e.value} value={e.value}>{e.label[0].toUpperCase() + e.label.slice(1)}</option>)}</select>
          </label>
          <div><Label>At the start or the end?</Label><Pick label="Paid at the" value={when} options={[['start', 'Start'], ['end', 'End']]} onChange={setWhen} /></div>
        </Two>
        <div><Label>VAT</Label><Pick label="VAT" value={vat} options={[['none', 'No VAT'], ['included', 'Included'], ['added', 'Add 15%']]} onChange={setVat} /></div>
        {started ? <p className="text-xs text-slate-500">Rented since {formatDateGC(starts)}. Payments already sent stay as they are; the new terms count from the next one.</p> : (
          <Two>
            <DateField label="Rented since" value={starts} onChange={setStarts} />
            <DateField label="Already paid up to" hint="(if anything was)" value={paidTo} onChange={setPaidTo} min={starts || undefined} />
          </Two>
        )}
        <Two>
          <DateField label="Ends on" hint="(optional)" value={ends} onChange={setEnds} min={starts || undefined} />
          <div><Label hint="(optional)">Deposit with the owner</Label><FormattedNumberInput value={deposit} onChange={setDeposit} placeholder="ETB" className={fieldCls} /></div>
        </Two>
        <FileUpload bucket="documents" folder="vehicle-rentals" fileUrl={agreement?.url ?? null} fileName={agreement?.name ?? null} onUpload={(url, name) => setAgreement({ url, name })} onClear={() => setAgreement(null)} label="Rental agreement" />
        <label className="block"><Label hint="(optional)">Note</Label><textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} className={fieldCls} /></label>

        {canPreview && (error ? <p className="text-sm text-red-600 dark:text-red-400">{(error as Error).message}</p> : plan && <WhatHappens plan={plan} first={!started} />)}

        {removing ? (
          <div className="rounded-lg border border-red-200 p-3 text-sm dark:border-red-900/50">
            <p className="text-slate-700 dark:text-slate-200">Remove this rental? Its payments still waiting for finance are taken off too.</p>
            <div className="mt-2 flex gap-2">
              <button onClick={() => setRemoving(false)} className={plain}>Keep it</button>
              <button disabled={busy} onClick={() => send('vehicle_rental_remove', { p_rental: r!.id }, () => 'Rental removed')} className="rounded-md bg-red-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Remove rental</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={save} disabled={busy || !!missing || !!error} className={primary}>{busy ? 'Saving…' : 'Save rental'}</button>
            <button onClick={onClose} className={plain}>Cancel</button>
            {missing && <span className="text-xs text-slate-500">{missing}</span>}
            {r && !r.periods.some(p => isSettled(p.state)) && <button onClick={() => setRemoving(true)} className="ml-auto text-xs font-medium text-red-600 hover:underline dark:text-red-400">Added by mistake</button>}
          </div>
        )}
      </div>
    </Sheet>
  )
}

function WhatHappens({ plan, first }: { plan: RentPreview; first: boolean }) {
  const total = plan.now.reduce((s, p) => s + Number(p.amount), 0)
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700 dark:bg-slate-900/40 dark:text-slate-200">
      {plan.now.length > 0 ? (
        <>
          <p className="font-medium">Saving sends {plan.now.length === 1 ? 'one payment' : `${plan.now.length} payments, ${birr(total)} in all,`} to finance:</p>
          <ul className="mt-1 max-h-32 overflow-y-auto text-xs">{plan.now.map(p => <li key={p.from} className="flex justify-between gap-3 py-0.5"><span>{span(p.from, p.to)}</span><span className="tabular-nums">{birr(p.amount)}</span></li>)}</ul>
          {first && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">If some of these are paid, fill in “Already paid up to”.</p>}
        </>
      ) : !plan.next && <p>No rent is left to pay before it ends.</p>}
      {plan.next && <p className={plan.now.length ? 'mt-1 text-xs' : ''}>{plan.now.length ? 'Then' : 'Next is'} {birr(plan.next.amount)} for {span(plan.next.from, plan.next.to)}, sent on {formatDateGC(plan.next.ask_on)}.</p>}
    </div>
  )
}

/** One rent payment finance hasn't approved: another amount, paid by one of us, or not owed. */
export function PeriodSheet({ rental, period: p, onClose, onDone }: Shared & { rental: VehicleRental; period: RentPeriod }) {
  const { busy, send } = useSend(onDone)
  const [how, setHow] = useState<'pay' | 'back' | 'skip'>(p.paid_back_to ? 'back' : 'pay')
  const [amount, setAmount] = useState<number | undefined>(Number(p.amount))
  const [who, setWho] = useState<string | null>(null)
  const { data: staff = [] } = useStaffDirectory()
  const [receipt, setReceipt] = useState<Upload>(null)
  const [why, setWhy] = useState('')
  const ready = how === 'skip' ? !!why.trim() : !!amount && (how === 'pay' || !!who)
  const save = () => send('vehicle_rent_change', { p_period: p.id, p: how === 'skip' ? { skip: why } : { amount, staff_id: how === 'back' ? who : null, receipt } },
    () => (how === 'skip' ? 'Taken off: this rent is not owed' : 'Sent to finance'))
  return (
    <Sheet title={`Rent for ${span(p.from, p.to)}`} sub={rental.vehicle} onClose={onClose}>
      <div className="space-y-4">
        <Pick label="What happened" value={how} onChange={setHow} options={[['pay', 'Pay the owner'], ['back', 'One of us paid'], ['skip', 'Not owed']]} />
        {how === 'skip' ? (
          <label className="block"><Label>Why isn't it owed?</Label><textarea rows={2} value={why} onChange={e => setWhy(e.target.value)} placeholder="For example: it was in the owner's garage" className={fieldCls} /></label>
        ) : (
          <>
            <div><Label>Amount in ETB</Label><FormattedNumberInput value={amount} onChange={setAmount} className={fieldCls} /></div>
            {how === 'back' && (
              <>
                <div><Label>Who paid it? Finance pays them back</Label><SearchableSelect value={who} onChange={setWho} placeholder="Choose the person" options={(staff as { id: string; employee_name: string; role: string | null }[]).map(s => ({ id: s.id, label: s.employee_name, sub: s.role ?? undefined }))} /></div>
                <FileUpload bucket="documents" folder="receipts" fileUrl={receipt?.url ?? null} fileName={receipt?.name ?? null} onUpload={(url, name) => setReceipt({ url, name })} onClear={() => setReceipt(null)} label="Receipt" />
              </>
            )}
          </>
        )}
        <div className="flex gap-2">
          <button onClick={save} disabled={busy || !ready} className={primary}>{busy ? 'Saving…' : how === 'skip' ? 'Take it off' : 'Send to finance'}</button>
          <button onClick={onClose} className={plain}>Cancel</button>
        </div>
      </div>
    </Sheet>
  )
}

export function ReturnSheet({ rental: r, onClose, onDone }: Shared & { rental: VehicleRental }) {
  const { busy, send } = useSend(onDone)
  const today = isoDay(new Date())
  const [on, setOn] = useState(today)
  const [note, setNote] = useState('')
  const [back, setBack] = useState(false)
  return (
    <Sheet title={`Give back ${r.vehicle}`} sub={`To ${r.owner}`} onClose={onClose}>
      <div className="space-y-4">
        <DateField label="Went back on" value={on} onChange={setOn} min={r.starts_on} max={today} />
        <label className="block"><Label hint="(optional)">What condition was it in?</Label><textarea rows={2} value={note} onChange={e => setNote(e.target.value)} className={fieldCls} /></label>
        {!!r.deposit && <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200"><input type="checkbox" checked={back} onChange={e => setBack(e.target.checked)} /> The {birr(r.deposit)} deposit came back</label>}
        <p className="text-sm text-slate-500 dark:text-slate-400">Rent stops on this day. Rent finance hasn't approved yet is cut to the days used, and the vehicle leaves the fleet page.</p>
        <div className="flex gap-2">
          <button disabled={busy || !on} onClick={() => send('vehicle_rental_return', { p_rental: r.id, p_on: on, p_note: note, p_deposit_back: back }, () => `${r.vehicle} given back`)} className={primary}>{busy ? 'Saving…' : 'It went back'}</button>
          <button onClick={onClose} className={plain}>Cancel</button>
        </div>
      </div>
    </Sheet>
  )
}

export function DepositSheet({ rental: r, onClose, onDone }: Shared & { rental: VehicleRental }) {
  const { busy, send } = useSend(onDone)
  const today = isoDay(new Date())
  const [on, setOn] = useState(today)
  return (
    <Sheet title="The deposit came back" sub={`${birr(r.deposit ?? 0)} from ${r.owner}`} onClose={onClose}>
      <div className="space-y-4">
        <DateField label="Came back on" value={on} onChange={setOn} max={today} />
        <button disabled={busy || !on} onClick={() => send('vehicle_rental_deposit_back', { p_rental: r.id, p_on: on }, () => 'Deposit recorded')} className={primary}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </Sheet>
  )
}
