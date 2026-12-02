import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { BankLine } from '@/lib/bankReconciliation'
import { CheckCircle2, HardHat, Link2 } from 'lucide-react'

// Labour is paid worker by worker (560): a labour pay batch (LPR) or a bill
// alone pays each person by their own transfer — one transfer for someone on
// two bills, or for a gang through its leader's account. The people are the
// ones behind the line's account (else its name); tick the pay this line
// covered, worked out for you where it can be, and match. Their bill turns
// paid when everyone on it is.

interface Row {
  row_id: string; staff_id: string; name: string; how: string
  expense_id: string; expense_code: string | null; group_id: string; group_label: string | null
  project_name: string | null; period_end: string | null; amount: number; ready: boolean; suggested: boolean
}

const FEE = 25

export function LabourLine({ line, accounts, onDone }: {
  line: BankLine
  accounts: { id: string; account_name: string }[]
  onDone: () => void
}) {
  const { toast } = useToast()
  const accountName = useMemo(() => new Map(accounts.map(a => [a.id, a.account_name])), [accounts])

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['bank-labour-rows', line.line_id],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('bank_line_labour_rows', { p_line_id: line.line_id })
      if (error) throw error
      return (data ?? []) as Row[]
    },
  })

  const [ticked, setTicked] = useState<Set<string> | null>(null)
  const picked = ticked ?? new Set(rows.filter(r => r.suggested && r.ready).map(r => r.row_id))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const groups = useMemo(() => {
    const m = new Map<string, { label: string; rows: Row[] }>()
    for (const r of rows) {
      const g = m.get(r.group_id) ?? { label: r.group_label ?? r.expense_code ?? 'Labour pay', rows: [] }
      g.rows.push(r)
      m.set(r.group_id, g)
    }
    return [...m.entries()]
  }, [rows])
  const people = useMemo(() => [...new Map(rows.map(r => [r.staff_id, r])).values()], [rows])

  const total = rows.filter(r => picked.has(r.row_id)).reduce((n, r) => n + Number(r.amount), 0)
  const diff = Math.round((Number(line.amount) - total) * 100) / 100
  const fits = picked.size > 0 && diff >= -0.01 && diff <= FEE
  const needsNote = picked.size > 0 && diff > FEE
  const notReady = rows.some(r => picked.has(r.row_id) && !r.ready)
  const canMatch = picked.size > 0 && diff >= -0.01 && !notReady && (!needsNote || note.trim().length > 2)

  function toggle(id: string) { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setTicked(n) }

  async function match() {
    setBusy(true)
    const { error } = await supabase.rpc('match_bank_line_to_labour', {
      p_line_id: line.line_id, p_row_ids: [...picked], p_note: note.trim() || null,
    })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(`Matched: this line paid ${picked.size} labour ${picked.size === 1 ? 'share' : 'shares'}`, 'success')
    onDone()
  }

  if (!isLoading && rows.length === 0) {
    return (
      <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-slate-500 dark:border-slate-600">
        No open labour pay for {line.counterparty_name ? <b>{line.counterparty_name}</b> : 'whoever this line paid'}.
        Labour is found through the worker's bank account on their staff record (or a payee link): add it there, or link the payee from this line.
      </p>
    )
  }

  return (
    <div className="space-y-2.5">
      {people.length > 0 && (
        <p className="text-[11px] text-slate-500">
          Behind this {people.some(p => p.how === 'account') ? 'account' : 'name'}: {people.map(p => p.name).join(', ')}
          {people.length > 1 && ' — one account for several people (a gang leader, or one person recorded twice)'}
        </p>
      )}
      <div className="rounded-lg border bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-3 py-2 text-xs dark:border-slate-700">
          <span className="flex items-center gap-1 font-semibold text-slate-700 dark:text-slate-200"><HardHat className="h-3.5 w-3.5" /> {picked.size} ticked</span>
          <span className="tabular-nums text-slate-600 dark:text-slate-300">{formatCurrency(total)} of {formatCurrency(Number(line.amount))}</span>
          {picked.size > 0 && (fits
            ? <span className="flex items-center gap-1 font-semibold text-emerald-600"><CheckCircle2 className="h-3.5 w-3.5" /> Adds up{diff > 0.005 ? ` (plus a ${formatCurrency(diff)} fee)` : ''}</span>
            : <span className={`font-semibold tabular-nums ${diff > 0 ? 'text-amber-600' : 'text-red-600'}`}>{diff > 0 ? `${formatCurrency(diff)} not explained` : `${formatCurrency(-diff)} more than the line`}</span>)}
          {ticked && <button type="button" onClick={() => setTicked(null)} className="text-[11px] text-slate-400 hover:text-slate-600">Back to suggested</button>}
        </div>
        <div className="max-h-80 overflow-y-auto text-xs">
          {isLoading && <p className="px-3 py-2 text-slate-400">Loading…</p>}
          {groups.map(([gid, g]) => (
            <div key={gid} className="border-b last:border-b-0 dark:border-slate-700">
              <div className="flex items-center gap-2 bg-slate-50 px-3 py-1 text-[11px] font-semibold text-slate-500 dark:bg-slate-900/40 dark:text-slate-400">
                <span className="flex-1 truncate">{g.label}</span>
                <span>{formatDate(g.rows[0]?.period_end)}</span>
              </div>
              {g.rows.map(r => (
                <label key={r.row_id} className={`flex items-center gap-2 px-3 py-1.5 ${r.ready ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40' : 'opacity-60'}`}>
                  <input type="checkbox" disabled={!r.ready} checked={picked.has(r.row_id)} onChange={() => toggle(r.row_id)} className="h-3.5 w-3.5 accent-brand" />
                  <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">
                    {r.name}
                    <Link to={`/expenses/${r.expense_id}`} target="_blank" className="ml-1.5 text-[11px] text-slate-400 hover:text-brand hover:underline">{r.expense_code}</Link>
                    {r.project_name && <span className="ml-1.5 text-[11px] text-slate-400">· {r.project_name}</span>}
                    {!r.ready && <span className="ml-1.5 text-[11px] text-amber-600">· not approved for payment yet</span>}
                    {r.suggested && r.ready && <span className="ml-1.5 text-[11px] text-emerald-600">· suggested</span>}
                  </span>
                  <span className="w-24 text-right tabular-nums text-slate-700 dark:text-slate-200">{formatCurrency(Number(r.amount))}</span>
                </label>
              ))}
            </div>
          ))}
        </div>
        <div className="space-y-2 border-t px-3 py-2.5 dark:border-slate-700">
          {needsNote && (
            <input value={note} onChange={e => setNote(e.target.value)} placeholder={`Why the line is ${formatCurrency(diff)} more than the pay ticked`}
              className="w-full rounded-md border px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
          )}
          <button onClick={match} disabled={busy || !canMatch}
            className="flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
            <Link2 className="h-3.5 w-3.5" /> {busy ? 'Matching…' : `Match: this line paid ${picked.size} labour ${picked.size === 1 ? 'share' : 'shares'}`}
          </button>
          <p className="text-[11px] text-slate-400">
            Their pay leaves wages payable on each bill's project against {accountName.get(line.account_id) ?? 'this account'}, on the bank's date; a bill turns paid once everyone on it is.
          </p>
        </div>
      </div>
    </div>
  )
}
