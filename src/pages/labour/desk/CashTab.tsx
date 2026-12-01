import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Banknote, CheckCircle2, ExternalLink, Printer } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { useAuth } from '@/contexts/AuthContext'
import { addDays, isoDay } from '@/lib/labour'
import { CASH_STATE, birr, birr2, cashProblem, daysSince, shortDay, useCash } from '@/lib/labourDesk'
import { buildCashierSheetHtml } from '@/lib/documents/cashierSheet'
import { printHtml } from '@/lib/documents/issue'
import { Detail, Empty, Loading, Pane, Split, Toggle } from './ui'

// Labour pay with the cashier: each batch, who it pays and how much, and
// whether its payment request still agrees with it. Prints the sheet the
// cashier pays from, with a line for each person to sign.
export function CashTab() {
  const { profile } = useAuth()
  const from = useMemo(() => addDays(isoDay(new Date()), -45), [])
  const { data = [], isLoading } = useCash(from)
  const [filter, setFilter] = useState<'open' | 'all'>('open')
  const [sel, setSel] = useState<string | null>(null)
  const shown = data.filter(b => filter === 'all' || b.state !== 'paid')
  const selected = data.find(b => b.batch_id === sel) ?? null
  const openTotal = data.filter(b => b.state !== 'paid').reduce((s, b) => s + Number(b.total), 0)
  const problems = data.filter(b => cashProblem(b)).length

  return (
    <Split onClose={() => setSel(null)} wide
      list={
        <Pane title={<span className="flex items-center gap-2"><Banknote className="h-4 w-4 text-brand" /> With the cashier</span>}
          sub={<>{birr(openTotal)} ETB not marked paid{problems > 0 ? ` · ${problems} with paperwork to fix` : ''}</>}
          right={<Toggle value={filter} onChange={setFilter} options={[{ id: 'open', label: 'Not paid' }, { id: 'all', label: 'Last 45 days' }]} />}>
          {isLoading ? <Loading /> : shown.length === 0 ? <Empty>Nothing with the cashier.</Empty> : (
            <ul className="divide-y dark:divide-slate-700">
              {shown.map(b => {
                const problem = cashProblem(b)
                const age = daysSince(b.created_at)
                return (
                  <li key={b.batch_id}>
                    <button onClick={() => setSel(b.batch_id)}
                      className={`flex w-full items-start gap-3 px-4 py-3 text-left ${sel === b.batch_id ? 'bg-brand/5 dark:bg-brand/10' : 'hover:bg-slate-50 dark:hover:bg-slate-700/40'}`}>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-slate-800 dark:text-slate-100">{b.code ?? 'Batch'}</span>
                          <Pill tone={CASH_STATE[b.state].tone}>{CASH_STATE[b.state].label}</Pill>
                          {b.prq_code && <span className="font-mono text-xs text-slate-500">{b.prq_code}{b.prq_status !== 'issued' ? ` · ${b.prq_status}` : ''}</span>}
                        </div>
                        <div className="mt-0.5 truncate text-xs text-slate-500">
                          {b.sites.join(', ')} · {b.payees.length} payee{b.payees.length === 1 ? '' : 's'} · {(b.method ?? '').replace(/_/g, ' ') || '—'}
                          {b.assignee ? ` · ${b.assignee}` : ''}
                        </div>
                        {problem && <div className="mt-1 flex items-center gap-1 text-xs font-medium text-red-600 dark:text-red-400"><AlertTriangle className="h-3.5 w-3.5" />{problem}</div>}
                      </div>
                      <div className="shrink-0 text-right">
                        <div className="font-semibold tabular-nums">{birr(b.total)}</div>
                        <div className={`text-xs ${b.state !== 'paid' && (age ?? 0) > 4 ? 'font-semibold text-amber-600' : 'text-slate-400'}`}>
                          {b.paid_date ? `paid ${shortDay(b.paid_date)}` : `${shortDay(b.created_at.slice(0, 10))}${age ? ` · ${age}d` : ''}`}
                        </div>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </Pane>
      }
      detail={selected && (() => {
        const problem = cashProblem(selected)
        return (
          <Detail onClose={() => setSel(null)} title={selected.code ?? 'Batch'}
            sub={<>{selected.sites.join(', ')} · created {shortDay(selected.created_at.slice(0, 10))}</>}
            actions={<>
              <button onClick={() => printHtml(buildCashierSheetHtml(selected, profile?.full_name ?? null), `${selected.code ?? 'Batch'} — cashier sheet`)}
                className="btn btn-primary btn-sm"><Printer className="h-4 w-4" /> Print cashier sheet</button>
              <Link to={`/batch-payments/${selected.batch_id}`} className="btn btn-secondary btn-sm"><ExternalLink className="h-4 w-4" /> Open the batch</Link>
            </>}>
            <div className="space-y-3 text-sm">
              {problem ? (
                <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span>{problem}. Fix this on the batch before the cashier pays.</span>
                </div>
              ) : selected.prq_code && (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-800 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" />Agrees with {selected.prq_code}{selected.prq_revision && selected.prq_revision > 1 ? ` (rev ${selected.prq_revision})` : ''}
                </div>
              )}
              <table className="w-full">
                <thead><tr className="border-b text-left text-[11px] uppercase tracking-wide text-slate-400 dark:border-slate-700">
                  <th className="py-1.5">Payee</th><th className="py-1.5">Account</th><th className="py-1.5 text-right">Amount</th>
                </tr></thead>
                <tbody>
                  {selected.payees.map((p, i) => (
                    <tr key={i} className="border-b last:border-0 dark:border-slate-700/60">
                      <td className="py-2 pr-2 font-medium">{p.name}</td>
                      <td className="py-2 pr-2">{p.account ? <><div className="font-mono text-xs">{p.account}</div><div className="text-[11px] text-slate-400">{p.bank}</div></> : <span className="text-slate-400">—</span>}</td>
                      <td className="py-2 text-right font-semibold tabular-nums">{birr2(p.amount)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot><tr className="border-t-2 dark:border-slate-600">
                  <td className="pt-2 font-semibold" colSpan={2}>Total</td>
                  <td className="pt-2 text-right font-bold tabular-nums">{birr2(selected.payees.reduce((s, p) => s + Number(p.amount), 0))}</td>
                </tr></tfoot>
              </table>
            </div>
          </Detail>
        )
      })()}
    />
  )
}
