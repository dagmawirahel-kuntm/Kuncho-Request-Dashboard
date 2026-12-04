import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { BankLine } from '@/lib/bankReconciliation'
import { CheckCircle2, Link2, Receipt } from 'lucide-react'

// One payment in for several invoices (563): a client settles invoices from
// different projects with a single transfer. Tick what it paid — the ones
// that add up are ticked for you — and each invoice is settled on its own
// project, with the line shared out by what each should bring after
// withholding. A short line needs a note; the rest stays owed on the
// invoices it was short on.

interface Row {
  sale_id: string; invoice_number: string | null; client_id: string | null; client_name: string | null
  project_name: string | null; sale_date: string | null; amount: number; expected: number
  payer: boolean; suggested: boolean; already_paid: boolean
}

export function SeveralInvoices({ line, onDone }: { line: BankLine; onDone: () => void }) {
  const { toast } = useToast()
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['bank-sale-options', line.line_id],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('bank_line_sale_options', { p_line_id: line.line_id })
      if (error) throw error
      return (data ?? []) as Row[]
    },
  })

  const [ticked, setTicked] = useState<Set<string> | null>(null)
  const picked = ticked ?? new Set(rows.filter(r => r.suggested).map(r => r.sale_id))
  const [showAll, setShowAll] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const hasPayer = rows.some(r => r.payer)
  // The payer's invoices first; everyone else's on request (or when the payer isn't known).
  const shown = rows.filter(r => showAll || !hasPayer || r.payer || picked.has(r.sale_id))
  const clients = useMemo(() => {
    const m = new Map<string, Row[]>()
    for (const r of shown) {
      const k = r.client_name ?? 'No client'
      m.set(k, [...(m.get(k) ?? []), r])
    }
    return [...m.entries()]
  }, [shown])

  const sel = rows.filter(r => picked.has(r.sale_id))
  const full = sel.reduce((n, r) => n + Number(r.amount), 0)
  const expected = sel.reduce((n, r) => n + Number(r.expected), 0)
  const lineAmt = Number(line.amount)
  const over = Math.round((lineAmt - full) * 100) / 100
  const short = Math.round((expected - lineAmt) * 100) / 100
  const tol = Math.max(1, lineAmt * 0.01)
  const fits = sel.length > 0 && over <= 1 && short <= tol
  const needsNote = sel.length > 0 && over <= 1 && short > tol
  const canMatch = sel.length > 0 && over <= 1 && (!needsNote || note.trim().length > 2)
  const projects = new Set(sel.map(r => r.project_name ?? '—')).size

  function toggle(id: string) { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setTicked(n) }

  async function match() {
    setBusy(true)
    const { error } = await supabase.rpc('match_bank_line_to_sales', {
      p_line_id: line.line_id, p_sale_ids: [...picked], p_note: note.trim() || null,
    })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(`Matched: this line paid ${sel.length} invoice${sel.length === 1 ? '' : 's'}`, 'success')
    onDone()
  }

  if (!isLoading && rows.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-slate-500 dark:border-slate-600">
        No open invoices to settle. Record the sale first, or use Record the sale.
      </p>
    )
  }

  let status: React.ReactNode = null
  if (sel.length > 0) {
    if (over > 1) status = <span className="font-semibold tabular-nums text-amber-600">Line is {formatCurrency(over)} more than these in full — tick the rest</span>
    else if (fits) status = <span className="flex items-center gap-1 font-semibold text-emerald-600"><CheckCircle2 className="h-3.5 w-3.5" /> Adds up{full - lineAmt > 1 ? ` (${formatCurrency(full - lineAmt)} withheld)` : ''}</span>
    else status = <span className="font-semibold tabular-nums text-red-600">{formatCurrency(short)} short of what these should bring</span>
  }

  return (
    <div className="space-y-2.5">
      <div className="rounded-lg border bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-2 text-xs dark:border-slate-700">
          <span className="flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200">
            <Receipt className="h-3.5 w-3.5" /> {sel.length} ticked{projects > 1 ? ` · ${projects} projects` : ''}
          </span>
          <span className="tabular-nums text-slate-600 dark:text-slate-300">
            {formatCurrency(expected)}{full - expected > 1 ? `–${formatCurrency(full)}` : ''} for {formatCurrency(lineAmt)}
          </span>
          {status}
          {ticked && <button type="button" onClick={() => setTicked(null)} className="text-[11px] text-slate-400 hover:text-slate-600">Back to suggested</button>}
        </div>
        <div className="max-h-80 overflow-y-auto text-xs">
          {isLoading && <p className="px-3 py-2 text-slate-400">Loading…</p>}
          {clients.map(([name, rs]) => (
            <div key={name} className="border-b last:border-b-0 dark:border-slate-700">
              <div className="flex items-center gap-2 bg-slate-50 px-3 py-1 text-[11px] font-semibold text-slate-500 dark:bg-slate-900/40 dark:text-slate-400">
                <span className="flex-1 truncate">{name}</span>
                {rs[0]?.payer && <span className="text-emerald-600">paid by them</span>}
              </div>
              {rs.map(r => (
                <label key={r.sale_id} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                  <input type="checkbox" checked={picked.has(r.sale_id)} onChange={() => toggle(r.sale_id)} className="h-3.5 w-3.5 accent-brand" />
                  <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">
                    <Link to={`/sales/${r.sale_id}`} target="_blank" className="hover:text-brand hover:underline">{r.invoice_number ?? 'Invoice'}</Link>
                    {r.project_name && <span className="ml-1.5 text-[11px] text-slate-400">· {r.project_name}</span>}
                    <span className="ml-1.5 text-[11px] text-slate-400">· {formatDate(r.sale_date)}</span>
                    {r.already_paid && <span className="ml-1.5 text-[11px] text-sky-600">· marked paid, not seen in the bank</span>}
                    {r.suggested && <span className="ml-1.5 text-[11px] text-emerald-600">· suggested</span>}
                  </span>
                  <span className="w-28 text-right tabular-nums text-slate-700 dark:text-slate-200" title={`${formatCurrency(Number(r.amount))} invoiced`}>
                    {formatCurrency(Number(r.expected))}
                    {Number(r.amount) - Number(r.expected) > 1 && <span className="block text-[10px] text-slate-400">of {formatCurrency(Number(r.amount))}</span>}
                  </span>
                </label>
              ))}
            </div>
          ))}
          {hasPayer && !showAll && rows.length > shown.length && (
            <button type="button" onClick={() => setShowAll(true)} className="w-full px-3 py-1.5 text-left text-[11px] text-slate-500 hover:text-brand">
              Show other clients' open invoices ({rows.length - shown.length})
            </button>
          )}
        </div>
        <div className="space-y-2 border-t px-3 py-2.5 dark:border-slate-700">
          {needsNote && (
            <input value={note} onChange={e => setNote(e.target.value)} placeholder={`Why the line is ${formatCurrency(short)} short (charges, a deduction…)`}
              className="w-full rounded-md border px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
          )}
          <button onClick={match} disabled={busy || !canMatch}
            className="flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
            <Link2 className="h-3.5 w-3.5" /> {busy ? 'Matching…' : `Match: this line paid ${sel.length} invoice${sel.length === 1 ? '' : 's'}`}
          </button>
          <p className="text-[11px] text-slate-400">
            Amounts are what each invoice should bring after withholding. Each is settled on its own project; whatever the line is short stays owed on the invoices.
          </p>
        </div>
      </div>
    </div>
  )
}
