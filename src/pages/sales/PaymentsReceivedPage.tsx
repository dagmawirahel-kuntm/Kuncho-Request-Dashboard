// Payments received (migration 630): the money in, listed apart from the
// invoices it settles. One sale row is still one record, so the ledger keeps
// its totals; this page reads v_client_payments.
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { formatCurrency, formatDate } from '@/lib/utils'

interface PaymentRow {
  sale_id: string
  invoice_number: string | null
  client_id: string | null
  client_name: string | null
  project_id: string | null
  project_name: string | null
  payment_date: string | null
  amount_received: number | null
  withheld_by_client: number | null
  bank_ref: string | null
  payment_method: string | null
}

export default function PaymentsReceivedPage() {
  const [q, setQ] = useState('')
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['client-payments'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_client_payments').select('*').order('payment_date', { ascending: false, nullsFirst: false })
      if (error) throw error
      return (data ?? []) as PaymentRow[]
    },
  })
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? rows.filter(r => [r.client_name, r.project_name, r.invoice_number, r.bank_ref].some(v => v?.toLowerCase().includes(t))) : rows
  }, [rows, q])
  const total = shown.reduce((s, r) => s + Number(r.amount_received ?? 0), 0)

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Payments received</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Money clients have paid, each against the invoice it settles.</p>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search client, project, invoice or bank reference"
          className="w-full max-w-md rounded-md border px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" />
        <p className="text-sm tabular-nums text-slate-600 dark:text-slate-300">{shown.length} payments · <b>{formatCurrency(total)}</b></p>
      </div>
      {error && <p className="text-sm text-red-600">{(error as Error).message}</p>}
      {isLoading ? <p className="text-sm text-slate-500">Loading…</p> : (
        <div className="overflow-x-auto rounded-lg border dark:border-slate-700">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              <tr><th className="px-3 py-2">Paid on</th><th className="px-3 py-2">Client</th><th className="px-3 py-2">Project</th><th className="px-3 py-2">Invoice</th><th className="px-3 py-2 text-right">Received</th><th className="px-3 py-2">Bank ref</th></tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700">
              {shown.map(r => (
                <tr key={r.sale_id}>
                  <td className="whitespace-nowrap px-3 py-2">{r.payment_date ? formatDate(r.payment_date) : '—'}</td>
                  <td className="px-3 py-2">{r.client_name ?? '—'}</td>
                  <td className="px-3 py-2">{r.project_id ? <Link to={`/projects/${r.project_id}`} className="hover:text-brand">{r.project_name}</Link> : '—'}</td>
                  <td className="px-3 py-2"><Link to={`/sales/${r.sale_id}`} className="text-indigo-600 hover:underline dark:text-indigo-300">{r.invoice_number ?? 'Open'}</Link></td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatCurrency(Number(r.amount_received ?? 0))}{r.withheld_by_client ? <span className="block text-[11px] text-slate-500">{formatCurrency(Number(r.withheld_by_client))} withheld</span> : null}</td>
                  <td className="px-3 py-2 text-slate-500">{r.bank_ref ?? '—'}</td>
                </tr>
              ))}
              {!shown.length && <tr><td colSpan={6} className="px-3 py-6 text-center text-slate-400">No payments yet</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
