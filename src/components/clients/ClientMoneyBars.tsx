import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { clientPath, money, moneyBars, shortDate, waitingDays, type ClientTableMode } from '@/lib/clientTable'
import type { ClientRelationshipRow } from '@/types/database'

// Checked for colour-blind separation and contrast on both surfaces.
const IN = 'bg-[#0b7350] dark:bg-[#18845e]'
const OWED = 'bg-[#e0701c] dark:bg-[#e67c35]'
const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'

interface Props {
  mode: ClientTableMode
  rows: ClientRelationshipRow[]
  total: ClientRelationshipRow[]
  searching: boolean
  onPeek?: (r: ClientRelationshipRow | null) => void
}

const status = (r: ClientRelationshipRow) => {
  if (Number(r.outstanding) > 0) return `Owes ${money(r.outstanding)}, waiting ${waitingDays(r)} days`
  return r.last_payment_at ? `All paid, last on ${shortDate(r.last_payment_at)}` : 'All paid'
}

/**
 * One bar per client, as long as what we billed: received, then still owed.
 * All bars share one scale. An event's package clients, too small to see as
 * bars, stand together as one square each.
 */
export function ClientMoneyBars({ mode, rows, total, searching, onPeek }: Props) {
  const [by, setBy] = useState<'billed' | 'owes'>('billed')
  // The scale comes from every client, so a search does not stretch the bars.
  const biggest = useMemo(() => Math.max(1, ...total.map(r => Number(r.invoiced))), [total])
  const { bars, blocks, notBilled } = useMemo(() => moneyBars(rows, by, biggest, !searching), [rows, by, biggest, searching])
  const sum = (k: 'received' | 'outstanding', list = rows) => list.reduce((s, r) => s + Number(r[k]), 0)

  if (!bars.length && !blocks.length) {
    return <p className={`${card} p-6 text-center text-sm text-slate-500 dark:text-slate-400`}>Not billed yet, so there is no bar to show.</p>
  }
  const row = (r: ClientRelationshipRow) => <BarRow key={r.client_id} r={r} mode={mode} biggest={biggest} onPeek={onPeek} />

  return (
    <div onMouseLeave={() => onPeek?.(null)}>
      <div className="mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-slate-700 dark:text-slate-200">
        <span className="flex items-center gap-2"><i className={`h-3.5 w-3.5 rounded-sm ${IN}`} /> Received, ETB {money(sum('received'))}</span>
        <span className="flex items-center gap-2"><i className={`h-3.5 w-3.5 rounded-sm ${OWED}`} /> Still owed, ETB {money(sum('outstanding'))}</span>
        <span className="text-[13px] text-slate-500 dark:text-slate-400">The number at the end is all we billed.</span>
        <label className="flex items-center gap-2 @2xl:ml-auto">
          Order
          <select value={by} onChange={e => setBy(e.target.value as 'billed' | 'owes')}
            className="min-h-10 rounded-lg border bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-800">
            <option value="billed">Billed most first</option>
            <option value="owes">Owes most first</option>
          </select>
        </label>
      </div>
      <div className={`${card} divide-y dark:divide-slate-700`}>
        {bars.map(row)}
        {blocks.map(b => <Block key={b.event} event={b.event} clients={b.clients} mode={mode} owed={sum('outstanding', b.clients)} row={row} />)}
      </div>
      {notBilled > 0 && (
        <p className="mt-2 text-[13px] text-slate-500 dark:text-slate-400">
          {notBilled} client{notBilled === 1 ? ' has' : 's have'} not been billed, so {notBilled === 1 ? 'it has' : 'they have'} no bar.
        </p>
      )}
    </div>
  )
}

function BarRow({ r, mode, biggest, onPeek }: { r: ClientRelationshipRow; mode: ClientTableMode; biggest: number; onPeek?: Props['onPeek'] }) {
  const got = Number(r.received), owed = Number(r.outstanding)
  const width = (n: number) => `${(n / biggest) * 100}%`
  return (
    <Link to={clientPath(r.client_id, mode)} viewTransition={mode === 'sales'} onMouseEnter={() => onPeek?.(r)}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-700/40 @3xl:grid-cols-[17rem_minmax(0,1fr)_7rem]">
      <span className="min-w-0">
        <span className="block break-words text-sm font-semibold leading-snug text-slate-800 dark:text-slate-100">{r.client_name}</span>
        <span className="block text-[13px] text-slate-500 dark:text-slate-400">{status(r)}</span>
      </span>
      <span aria-hidden className="order-last col-span-2 flex h-4 gap-0.5 @3xl:order-none @3xl:col-span-1">
        {got > 0 && <i className={`h-full min-w-0.5 ${IN} ${owed > 0 ? '' : 'rounded-r'}`} style={{ width: width(got) }} />}
        {owed > 0 && <i className={`h-full min-w-0.5 rounded-r ${OWED}`} style={{ width: width(owed) }} />}
      </span>
      <span className="text-right text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">
        <span className="sr-only">Billed </span>{money(r.invoiced)}
      </span>
    </Link>
  )
}

function Block({ event, clients, mode, owed, row }: { event: string; clients: ClientRelationshipRow[]; mode: ClientTableMode; owed: number; row: (r: ClientRelationshipRow) => React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const unpaid = clients.filter(r => Number(r.outstanding) > 0)
  return (
    <div>
      <div className="px-4 py-3">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{event} package clients</p>
        <p className="text-[13px] text-slate-500 dark:text-slate-400">
          {clients.length} clients, one square each. {unpaid.length ? `${unpaid.length} still owe, ETB ${money(owed)} in all.` : 'All have paid.'}
        </p>
        {!open && (
          <div className="mt-2.5 grid max-w-xl grid-cols-[repeat(auto-fill,1.5rem)] gap-1">
            {clients.map(r => (
              <Link key={r.client_id} to={clientPath(r.client_id, mode)} title={`${r.client_name}. ${status(r)}`} aria-label={`${r.client_name}. ${status(r)}`}
                className={`h-6 w-6 rounded-sm hover:opacity-75 ${Number(r.outstanding) > 0 ? OWED : IN}`} />
            ))}
          </div>
        )}
        <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
          className="mt-2 min-h-10 text-sm font-medium text-slate-700 underline underline-offset-4 hover:text-slate-900 dark:text-slate-200 dark:hover:text-white">
          {open ? 'Back to squares' : `See all ${clients.length} by name`}
        </button>
      </div>
      {open && <div className="divide-y border-t dark:divide-slate-700 dark:border-slate-700">{clients.map(row)}</div>}
    </div>
  )
}
