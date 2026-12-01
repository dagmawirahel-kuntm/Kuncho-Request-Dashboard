// What makes up one line of a project's P&L from the ledger (552): every
// GRN, expense, invoice or petty-cash spend booked to that account for the
// project, net of later changes, with the items behind each one. A GRN's
// items are split out and scaled to what was booked, so they add up to the
// line; an expense raised from a PO lists that PO's items.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Search, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatCurrency, formatDate } from '@/lib/utils'

export interface LedgerDocItem {
  name: string | null
  qty: number | null
  unit: string | null
  unit_cost: number | null
  amount: number | null
}

export interface LedgerDocRow {
  account_id: string
  account_code: string
  account_name: string
  nature: string
  source_table: string | null
  source_id: string | null
  doc_date: string | null
  kind: string
  reference: string | null
  link: string | null
  po_id: string | null
  po_code: string | null
  party: string | null
  description: string | null
  amount: number
  items: LedgerDocItem[] | null
}

const qtyText = (n: number | null) =>
  n == null ? '' : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 })

export function LedgerAccountDetailModal({ projectId, account, onClose }: {
  projectId: string
  account: { account_id: string; account_code: string; account_name: string; amount: number }
  onClose: () => void
}) {
  const [q, setQ] = useState('')

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { data: docs = [], isLoading, error } = useQuery({
    queryKey: ['project-pl-account-detail', projectId, account.account_id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('project_pl_account_detail', {
        p_project: projectId, p_account: account.account_id,
      })
      if (error) throw error
      return (data ?? []) as LedgerDocRow[]
    },
  })

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return docs
    return docs.filter(d =>
      [d.reference, d.po_code, d.party, d.description, d.kind, ...(d.items ?? []).map(i => i.name)]
        .some(v => v?.toLowerCase().includes(needle)))
  }, [docs, q])

  const total = shown.reduce((s, d) => s + Number(d.amount), 0)
  const itemCount = shown.reduce((s, d) => s + (d.items?.length ?? 0), 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={`${account.account_code} ${account.account_name}`}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-800"
        onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4 border-b px-5 py-4 dark:border-slate-700">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Booked to this ledger</p>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
              <span className="mr-1.5 text-sm font-normal tabular-nums text-slate-400">{account.account_code}</span>
              {account.account_name}
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              {formatCurrency(Number(account.amount))} · {docs.length} {docs.length === 1 ? 'document' : 'documents'}
            </p>
          </div>
          <button onClick={onClose} aria-label="Close"
            className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700">
            <X className="h-4 w-4" />
          </button>
        </div>

        {docs.length > 5 && (
          <div className="border-b px-5 py-2.5 dark:border-slate-700">
            <label className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm dark:border-slate-600">
              <Search className="h-3.5 w-3.5 text-slate-400" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find an item, vendor, PO or code"
                className="w-full bg-transparent outline-none placeholder:text-slate-400 dark:text-slate-100" />
            </label>
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {isLoading && <p className="px-5 py-8 text-center text-sm text-slate-400">Loading…</p>}
          {error && <p className="px-5 py-8 text-center text-sm text-red-600">Couldn’t load this ledger: {(error as Error).message}</p>}
          {!isLoading && !error && shown.length === 0 && (
            <p className="px-5 py-8 text-center text-sm text-slate-400">{q ? 'Nothing matches' : 'Nothing booked here'}</p>
          )}
          <ul className="divide-y dark:divide-slate-700/60">
            {shown.map(d => (
              <li key={`${d.source_table}-${d.source_id}`} className="px-5 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <div className="min-w-0 text-sm">
                    <span className="mr-2 text-xs tabular-nums text-slate-400">{formatDate(d.doc_date)}</span>
                    <span className="mr-2 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">{d.kind}</span>
                    {d.reference && (d.link
                      ? <Link to={d.link} className="font-medium text-brand hover:underline">{d.reference}</Link>
                      : <span className="font-medium text-slate-700 dark:text-slate-200">{d.reference}</span>)}
                    {d.po_code && d.po_id && <>
                      <span className="mx-1 text-slate-300">·</span>
                      <Link to={`/sourcing/${d.po_id}`} className="text-brand hover:underline">{d.po_code}</Link>
                    </>}
                    {d.party && <span className="ml-2 text-slate-500 dark:text-slate-400">{d.party}</span>}
                  </div>
                  <span className={`text-sm font-semibold tabular-nums ${Number(d.amount) < 0 ? 'text-red-600 dark:text-red-400' : 'text-slate-800 dark:text-slate-100'}`}>
                    {formatCurrency(Number(d.amount))}
                  </span>
                </div>

                {d.items && d.items.length > 0 ? (
                  <table className="mt-2 w-full text-xs">
                    <tbody>
                      {d.items.map((it, i) => (
                        <tr key={i} className="text-slate-600 dark:text-slate-300">
                          <td className="py-0.5 pl-3">{it.name ?? 'Item'}</td>
                          <td className="w-36 py-0.5 text-right tabular-nums text-slate-500 dark:text-slate-400">
                            {it.qty != null && <>{qtyText(it.qty)} {it.unit ?? ''} × {formatCurrency(Number(it.unit_cost ?? 0))}</>}
                          </td>
                          <td className="w-32 py-0.5 text-right tabular-nums">{formatCurrency(Number(it.amount ?? 0))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : d.description ? (
                  <p className="mt-1 pl-3 text-xs text-slate-500 dark:text-slate-400">{d.description}</p>
                ) : null}
                {d.items && d.items.length > 0 && d.source_table !== 'grn_cost' && (
                  <p className="mt-1 pl-3 text-[11px] text-slate-400">Items on the purchase order for this project</p>
                )}
              </li>
            ))}
          </ul>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-2.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <span>
            {q ? `${shown.length} of ${docs.length} documents` : `${shown.length} documents`}
            {itemCount > 0 && ` · ${itemCount} items`}
          </span>
          <span className="font-semibold tabular-nums text-slate-700 dark:text-slate-200">Total {formatCurrency(total)}</span>
        </div>
        <p className="border-t px-5 py-2 text-[11px] text-slate-400 dark:border-slate-700">
          Each document shows its net amount after any later changes. Received goods include their share of VAT and the bill’s adjustments, so item amounts add up to what was booked.
        </p>
      </div>
    </div>
  )
}
