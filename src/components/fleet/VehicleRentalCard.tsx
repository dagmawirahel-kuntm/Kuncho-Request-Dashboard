import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, KeyRound, Paperclip } from 'lucide-react'
import { Panel, Pill, FactList } from '@/components/record/Record'
import { PAY_STATE, birr } from '@/lib/maintenance'
import { formatDate, formatDateGC } from '@/lib/utils'
import { addDays, isoDay } from '@/lib/labour'
import { isSettled, payText, rateText, span, useVehicleRentals, type RentPeriod, type VehicleRental } from '@/lib/vehicleRental'
import { DepositSheet, PeriodSheet, RentalSheet, ReturnSheet } from './VehicleRentalSheets'

const btn = 'rounded-md border px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'
const note = 'flex items-start gap-2 rounded-lg px-3 py-2 text-sm'

type Open = { kind: 'terms' | 'return' | 'deposit'; rental: VehicleRental | null } | { kind: 'period'; rental: VehicleRental; period: RentPeriod }

/** A vehicle we rent: who owns it, the rent, and each rent payment (638). */
export function VehicleRentalCard({ vehicleId, vehicleName, ours }: { vehicleId: string; vehicleName: string; ours: boolean }) {
  const qc = useQueryClient()
  const { data: rentals, error } = useVehicleRentals(vehicleId)
  const [open, setOpen] = useState<Open | null>(null)

  const current = rentals?.find(r => !r.returned_on) ?? null
  const past = (rentals ?? []).filter(r => r.returned_on)
  function done() {
    setOpen(null)
    for (const k of ['vehicle-rentals', 'vehicle-month-costs', 'vehicle', 'vehicles', 'vehicles-lookup', 'expenses']) qc.invalidateQueries({ queryKey: [k] })
  }
  if (error) return <Panel title="Rental" icon={KeyRound}><p className="text-sm text-red-600 dark:text-red-400">The rental couldn't be loaded: {(error as Error).message}</p></Panel>
  if (!rentals || (ours && !rentals.length)) return null

  return (
    <>
      <Panel title="Rental" icon={KeyRound} action={current && <button onClick={() => setOpen({ kind: 'terms', rental: current })} className="text-xs font-medium text-brand hover:underline">Change</button>}>
        {current ? <Current r={current} onOpen={setOpen} /> : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 text-sm text-slate-500 dark:text-slate-400">{past.length ? 'It is not rented now.' : "It counts as our own. If we rent it, add the rent so it's paid on time and counted in what the vehicle costs."}</p>
            <button onClick={() => setOpen({ kind: 'terms', rental: null })} className={btn}>{past.length ? 'Rent it again' : 'We rent this vehicle'}</button>
          </div>
        )}
        {past.length > 0 && (
          <div className="mt-4 space-y-3 border-t pt-3 dark:border-slate-700">
            {past.map(r => <Past key={r.id} r={r} onOpen={setOpen} />)}
          </div>
        )}
      </Panel>
      {open?.kind === 'terms' && <RentalSheet vehicleId={vehicleId} vehicleName={vehicleName} rental={open.rental} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === 'return' && open.rental && <ReturnSheet rental={open.rental} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === 'deposit' && open.rental && <DepositSheet rental={open.rental} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === 'period' && <PeriodSheet rental={open.rental} period={open.period} onClose={() => setOpen(null)} onDone={done} />}
    </>
  )
}

function Current({ r, onOpen }: { r: VehicleRental; onOpen: (o: Open) => void }) {
  const today = isoDay(new Date())
  const over = !!r.ends_on && r.ends_on < today
  const soon = !!r.ends_on && !over && r.ends_on <= addDays(today, 14)
  return (
    <div className="space-y-4">
      {(over || soon) && (
        <p className={`${note} ${over ? 'bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-300' : 'bg-amber-50 text-amber-800 dark:bg-amber-900/10 dark:text-amber-300'}`}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {over ? `The rental ended on ${formatDateGC(r.ends_on)}. No rent is asked for after that: give the vehicle back, or change the end date.` : `The rental ends on ${formatDateGC(r.ends_on)}. Give the vehicle back by then, or change the end date to keep it.`}
        </p>
      )}
      <div>
        <p className="text-lg font-semibold text-slate-800 dark:text-slate-100">{rateText(r)}</p>
        <p className="text-sm text-slate-500 dark:text-slate-400">{payText(r)}, to {r.owner}{r.phone ? ` · ${r.phone}` : ''}</p>
      </div>
      <FactList facts={[
        { label: 'Next rent', value: r.next ? `${birr(r.next.amount)} for ${span(r.next.from, r.next.to)}` : 'None', hint: r.next ? `Goes to finance on ${formatDateGC(r.next.ask_on)}` : undefined },
        { label: 'Rented since', value: formatDate(r.starts_on) },
        { label: 'Until', value: r.ends_on ? formatDate(r.ends_on) : 'No end date', tone: over ? 'red' : soon ? 'amber' : undefined },
        ...(r.deposit ? [{ label: 'Deposit', value: birr(r.deposit), hint: 'Held by the owner' }] : []),
        ...(r.agreement_url ? [{ label: 'Agreement', value: <Agreement r={r} /> }] : []),
        ...(r.notes ? [{ label: 'Note', value: r.notes }] : []),
      ]} />
      <Periods r={r} onOpen={onOpen} />
      <button onClick={() => onOpen({ kind: 'return', rental: r })} className={btn}>Give it back</button>
    </div>
  )
}

const Agreement = ({ r }: { r: VehicleRental }) => (
  <a href={r.agreement_url!} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 text-brand hover:underline"><Paperclip className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{r.agreement_name ?? 'Open'}</span></a>
)

function Periods({ r, onOpen }: { r: VehicleRental; onOpen: (o: Open) => void }) {
  const [all, setAll] = useState(false)
  if (!r.periods.length) return <p className="text-sm text-slate-500 dark:text-slate-400">{r.paid_through ? `Paid up to ${formatDateGC(r.paid_through)} before it was recorded here.` : 'No rent has been asked for yet.'}</p>
  const shown = all ? r.periods : r.periods.slice(0, 4)
  return (
    <div>
      <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Rent payments</p>
      <ul className="divide-y text-sm dark:divide-slate-700">
        {shown.map(p => (
          <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <div className="min-w-0 flex-1 basis-48">
              <p className="font-medium text-slate-700 dark:text-slate-200">{span(p.from, p.to)}</p>
              {(p.skipped || p.reason || p.paid_back_to) && (
                <p className="text-xs text-slate-500 dark:text-slate-400">{p.skipped ?? (p.state === 'rejected' && p.reason ? p.reason : p.paid_back_to ? `Paid back to ${p.paid_back_to}` : '')}</p>
              )}
            </div>
            {p.expense_id && p.state ? (
              <Link to={`/expenses/${p.expense_id}`} className="flex items-center gap-2 hover:underline">
                <Pill tone={PAY_STATE[p.state].tone}>{PAY_STATE[p.state].label}</Pill>
                <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{birr(p.amount)}</span>
              </Link>
            ) : <Pill>{p.skipped ? 'Not owed' : 'Payment removed'}</Pill>}
            {!isSettled(p.state) && <button onClick={() => onOpen({ kind: 'period', rental: r, period: p })} aria-label={`Change the rent for ${span(p.from, p.to)}`} className="text-xs font-medium text-brand hover:underline">Change</button>}
          </li>
        ))}
      </ul>
      {r.periods.length > 4 && !all && <button onClick={() => setAll(true)} className="text-xs font-medium text-brand hover:underline">Show all {r.periods.length}</button>}
    </div>
  )
}

function Past({ r, onOpen }: { r: VehicleRental; onOpen: (o: Open) => void }) {
  const [open, setOpen] = useState(false)
  const waiting = r.periods.some(p => !isSettled(p.state) && !p.skipped)
  return (
    <div className="space-y-2 text-sm">
      <button onClick={() => setOpen(v => !v)} aria-expanded={open || waiting} className="block w-full text-left">
        <span className="block font-medium text-slate-700 dark:text-slate-200">{span(r.starts_on, r.returned_on!)} · {r.owner}</span>
        <span className="block text-xs text-slate-500 dark:text-slate-400">{rateText(r)}{r.return_note ? ` · ${r.return_note}` : ''}</span>
      </button>
      {r.paid_after_return != null && Number(r.paid_after_return) > 0 && (
        <p className={`${note} bg-amber-50 text-amber-800 dark:bg-amber-900/10 dark:text-amber-300`}><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{birr(Number(r.paid_after_return))} was approved for days after it went back. Ask the owner to return it.</p>
      )}
      {!!r.deposit && (r.deposit_back_on
        ? <p className="text-xs text-slate-500 dark:text-slate-400">The {birr(r.deposit)} deposit came back on {formatDateGC(r.deposit_back_on)}.</p>
        : <p className={`${note} items-center bg-amber-50 text-amber-800 dark:bg-amber-900/10 dark:text-amber-300`}><span className="flex-1">The {birr(r.deposit)} deposit has not come back.</span><button onClick={() => onOpen({ kind: 'deposit', rental: r })} className="shrink-0 text-xs font-semibold underline">It came back</button></p>)}
      {(open || waiting) && <Periods r={r} onOpen={onOpen} />}
      {open && r.agreement_url && <Agreement r={r} />}
    </div>
  )
}
