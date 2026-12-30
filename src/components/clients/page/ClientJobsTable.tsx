import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, RotateCcw } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency } from '@/lib/utils'
import { daysSince } from '@/lib/clientHistory'
import { money, shortDate, type ClientTableMode } from '@/lib/clientTable'
import { agreedWork, type ClientJob, type ClientSale } from '@/lib/clientPage'
import type { SalesEngagementRow } from '@/types/database'
import { JobBar } from './JobBar'
import { jobLine, panel, TONE } from './look'
import { useRefreshClient } from './useClientFile'

interface Col { label: string; cell: (j: ClientJob) => { n: number; tone?: string; note?: string }; total?: (jobs: ClientJob[]) => number; main?: boolean }
const add = (f: (j: ClientJob) => number) => (jobs: ClientJob[]) => jobs.reduce((s, j) => s + f(j), 0)

/** Every job on one line; opening one shows its invoices and where to go for the rest. */
export function ClientJobsTable({ mode, jobs, deals, clientId, canRefund }: { mode: ClientTableMode; jobs: ClientJob[]; deals: SalesEngagementRow[]; clientId: string; canRefund: boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  const cols: Col[] = mode === 'sales'
    ? [{ label: 'Value', main: true, cell: j => ({ n: j.value }) }, { label: 'Papers missing', cell: j => ({ n: j.papers }), total: add(j => j.papers) }]
    : [
      { label: 'Value', cell: j => ({ n: j.value }) },
      { label: 'Billed', cell: j => ({ n: j.billed }), total: add(j => j.billed) },
      { label: 'Received', cell: j => ({ n: j.received }), total: add(j => j.received) },
      { label: 'Not billed', cell: j => ({ n: j.left }), total: add(j => j.left) },
      { label: 'Owes us', main: true, cell: j => (j.owed > 0 || !j.said ? { n: j.owed, tone: TONE.owed } : { n: j.said, tone: TONE.said, note: 'said paid' }), total: add(j => j.owed) },
    ]
  cols[0].total = () => agreedWork(jobs, deals)
  if (!jobs.length) return <p className={`${panel} p-8 text-center text-sm text-slate-500 dark:text-slate-400`}>No jobs, deals or invoices with this client yet.</p>
  const th = 'px-2.5 py-2.5 text-[13px] font-semibold text-slate-500 dark:text-slate-400'
  return (
    <section className={panel}>
      <table className="w-full table-fixed text-sm tabular-nums">
        <thead>
          <tr className="border-b dark:border-slate-700">
            <th scope="col" className={`${th} pl-4 text-left @3xl:w-[36%]`}>Job</th>
            {mode === 'sales' && <th scope="col" className={`${th} hidden text-left @3xl:table-cell`}>Stage</th>}
            {cols.map(c => <th key={c.label} scope="col" className={`${th} text-right last:pr-4 ${c.main ? 'w-28 @3xl:w-auto' : 'hidden @3xl:table-cell'}`}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y dark:divide-slate-700">
          {jobs.map(j => (
            <JobRows key={j.key} j={j} mode={mode} cols={cols} open={open === j.key} onToggle={() => setOpen(o => (o === j.key ? null : j.key))} clientId={clientId} canRefund={canRefund} />
          ))}
        </tbody>
        <tfoot>
          <tr className="border-t-2 font-bold text-slate-800 dark:border-slate-600 dark:text-slate-100">
            <td className="py-3 pl-4 pr-2">{jobs.length} job{jobs.length === 1 ? '' : 's'}</td>
            {mode === 'sales' && <td className="hidden @3xl:table-cell" />}
            {cols.map(c => <td key={c.label} className={`px-2.5 py-3 text-right last:pr-4 ${c.main ? '' : 'hidden @3xl:table-cell'}`}>{money(c.total!(jobs))}</td>)}
          </tr>
        </tfoot>
      </table>
    </section>
  )
}

function JobRows({ j, mode, cols, open, onToggle, clientId, canRefund }: { j: ClientJob; mode: ClientTableMode; cols: Col[]; open: boolean; onToggle: () => void; clientId: string; canRefund: boolean }) {
  return (
    <>
      <tr onClick={onToggle} className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40 ${j.closed ? 'opacity-65' : ''}`}>
        <td className="py-1 pl-4 pr-2">
          <button type="button" onClick={e => { e.stopPropagation(); onToggle() }} aria-expanded={open} className="flex min-h-10 w-full items-start gap-2 py-1.5 text-left">
            <ChevronDown className={`mt-0.5 h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} />
            <span className="min-w-0">
              <span className="block break-words font-semibold leading-snug text-slate-800 dark:text-slate-100">{j.name}</span>
              <span className={`block text-[13px] text-slate-500 dark:text-slate-400 ${mode === 'sales' ? '@3xl:hidden' : ''}`}>
                {mode === 'sales' ? `${j.stage}${j.papers ? `, ${j.papers} papers missing` : ''}` : <><span className="@3xl:hidden">{jobLine(j)}</span><span className="hidden @3xl:inline">{j.stage}</span></>}
              </span>
            </span>
          </button>
        </td>
        {mode === 'sales' && <td className="hidden px-2.5 py-2.5 text-slate-700 dark:text-slate-200 @3xl:table-cell">{j.stage}</td>}
        {cols.map(c => {
          const { n, tone, note } = c.cell(j)
          return (
            <td key={c.label} className={`whitespace-nowrap px-2.5 py-2.5 text-right last:pr-4 ${c.main ? '' : 'hidden @3xl:table-cell'} ${!n ? 'text-slate-400 dark:text-slate-500' : tone ? `font-semibold ${tone}` : 'text-slate-700 dark:text-slate-200'}`}>
              {n ? money(n) : '–'}{n > 0 && note && <span className="block text-[13px] font-normal">{note}</span>}
            </td>
          )
        })}
      </tr>
      {open && (
        <tr className="bg-slate-50 dark:bg-slate-900/40">
          <td colSpan={cols.length + (mode === 'sales' ? 2 : 1)} className="px-4 py-3">
            {!j.asked && <JobBar job={j} />}
            <p className="text-sm text-slate-600 dark:text-slate-300">{jobLine(j)}</p>
            {j.invoices.length > 0 && <ul className="mt-2 divide-y border-y dark:divide-slate-700 dark:border-slate-700">{j.invoices.map(s => <InvoiceLine key={s.id} s={s} clientId={clientId} canRefund={canRefund} />)}</ul>}
            <p className="mt-2 flex flex-wrap gap-x-5 text-sm">
              {[
                ...(j.projectId ? [{ to: `/projects/${j.projectId}`, label: 'Open the project' }] : []),
                ...j.deals.filter(d => d.opportunity_id).map(d => ({ to: `/opportunities/${d.opportunity_id}/edit`, label: 'Open the deal' })),
                ...j.deals.filter(d => d.contract_id).map(d => ({ to: `/contracts/${d.contract_id}/edit`, label: `Contract ${d.contract_no ?? ''}` })),
              ].map(l => <Link key={l.to} to={l.to} className="inline-flex min-h-10 items-center font-medium text-slate-700 underline underline-offset-4 dark:text-slate-200">{l.label}</Link>)}
            </p>
          </td>
        </tr>
      )}
    </>
  )
}

function InvoiceLine({ s, clientId, canRefund }: { s: ClientSale; clientId: string; canRefund: boolean }) {
  const { toast } = useToast()
  const refresh = useRefreshClient(clientId)
  const [busy, setBusy] = useState(false)
  const paid = s.sales_status === 'Paid'
  async function refund() {
    if (!window.confirm(`Mark ${s.invoice_number ?? 'this invoice'} (${formatCurrency(Number(s.amount ?? 0))}) as refunded?`)) return
    setBusy(true)
    const { data, error } = await supabase.from('sales').update({ sales_status: 'Refunded' }).eq('id', s.id).select('id')
    setBusy(false)
    if (error || !data?.length) { toast(error?.message ?? 'You cannot change this invoice', 'error'); return }
    refresh()
    toast('Marked as refunded', 'success')
  }
  return (
    <li className="flex flex-wrap items-center gap-x-4 py-1.5 text-sm">
      <Link to={`/sales/${s.id}`} className="min-w-0 flex-1 basis-48 py-1.5 hover:underline">
        <span className="font-medium text-slate-800 dark:text-slate-100">{s.invoice_number ?? 'No number'}</span>
        <span className="block text-[13px] text-slate-500 dark:text-slate-400">{s.sales_description}, {shortDate(s.date ?? s.created_at)}</span>
      </Link>
      <span className="tabular-nums text-slate-700 dark:text-slate-200">{money(Number(s.amount ?? 0))}</span>
      <span className={`w-32 text-right text-[13px] ${paid ? 'text-slate-500 dark:text-slate-400' : s.said_paid ? TONE.said : TONE.owed}`}>
        {paid ? `Paid${s.payment_date ? ` ${shortDate(s.payment_date)}` : ''}` : s.said_paid ? 'Said paid' : `Waiting ${daysSince(s.due_date ?? s.date) ?? 0} days`}
      </span>
      {canRefund && paid && (
        <button type="button" disabled={busy} onClick={() => void refund()} className="inline-flex min-h-10 items-center gap-1 rounded-lg px-2 text-[13px] font-medium text-slate-500 hover:bg-slate-100 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-slate-700">
          <RotateCcw className="h-3.5 w-3.5" /> Refund
        </button>
      )}
    </li>
  )
}
