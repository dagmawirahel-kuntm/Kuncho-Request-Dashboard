import { birr, type ProjectOverview } from '@/lib/projectOverview'

// The money line under a project's name (594): what it's worth, what has
// gone out, and — for finance, who can see invoices — what has come in. It
// works without a budget, since most projects have none.
export function ProjectMoneyStrip({ o, moneyIn, onSetBudget }: { o: ProjectOverview; moneyIn: boolean; onSetBudget?: () => void }) {
  const value = o.value
  const pct = (n: number) => (value && value > 0 ? Math.min(100, (n / value) * 100) : 0)
  const spentPct = pct(o.spent)
  const billedPct = pct(o.billed)
  const valueSub = o.value_source === 'contract' ? 'contract'
    : o.value_source === 'proforma' ? `proforma ${o.proforma_number ?? ''} · no contract yet`
    : o.value_source === 'invoiced' ? 'what was invoiced · no contract' : 'no contract or proforma'

  const tile = (label: string, v: string, sub: React.ReactNode, tone?: 'amber' | 'red') => (
    <div className="min-w-0">
      <p className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</p>
      <p className="truncate text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100" title={v}>{v}</p>
      <p className={`text-xs ${tone === 'red' ? 'text-red-600 dark:text-red-400' : tone === 'amber' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`}>{sub}</p>
    </div>
  )

  return (
    <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:p-5">
      <div className={`grid grid-cols-2 gap-4 ${moneyIn ? 'md:grid-cols-5' : 'md:grid-cols-3'}`}>
        {tile('Value', value != null ? birr(value) : '—',
          <>{valueSub}{o.vo_open_n > 0 && <> · +{birr(o.vo_open_total)} in {o.vo_open_n} VO{o.vo_open_n === 1 ? '' : 's'} not agreed</>}</>,
          value == null && o.spent > 0 ? 'red' : undefined)}
        {tile('Spent', birr(o.spent),
          value ? `${Math.round((o.spent / value) * 100)}% of the value` : o.budget_total ? `${Math.round((o.spent / o.budget_total) * 100)}% of the budget` : 'every expense not rejected',
          o.budget_total && o.spent > o.budget_total ? 'red' : undefined)}
        {tile('Paid out', birr(o.paid),
          o.to_pay_amount > 0 ? `${birr(o.to_pay_amount)} approved, waiting payment` : o.to_approve_n > 0 ? `${o.to_approve_n} waiting approval` : 'nothing waiting',
          o.to_pay_amount > 0 ? 'amber' : undefined)}
        {moneyIn && tile('Billed to client', birr(o.billed),
          o.requested_open_n > 0 ? `${o.requested_open_n} payment request${o.requested_open_n === 1 ? '' : 's'} not invoiced yet` : o.invoiced > 0 ? 'invoiced' : 'nothing billed yet',
          o.spent > 0 && o.billed === 0 ? 'red' : undefined)}
        {moneyIn && tile('Received', birr(o.received),
          o.billed - o.received > 0 ? `${birr(o.billed - o.received)} still to come` : o.billed > 0 ? 'all billed is in' : '—',
          o.billed - o.received > 0 ? 'amber' : undefined)}
      </div>
      {value != null && value > 0 ? (
        <div className="space-y-1.5">
          <div className="relative h-2.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700" role="img"
            aria-label={`Spent ${Math.round(spentPct)}%${moneyIn ? `, billed ${Math.round(billedPct)}%` : ''} of the value`}>
            {moneyIn && <div className="absolute inset-y-0 left-0 bg-blue-200 dark:bg-blue-900/60" style={{ width: `${billedPct}%` }} />}
            <div className="absolute inset-y-0 left-0 bg-slate-900 dark:bg-slate-200" style={{ width: `${spentPct}%` }} />
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
            <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-slate-900 dark:bg-slate-200" />Spent {Math.round(spentPct)}%</span>
            {moneyIn && <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-blue-200 dark:bg-blue-900/60" />Billed {Math.round(billedPct)}%</span>}
            <span className="text-slate-500 dark:text-slate-400">
              of the value{o.budget_total ? ` · budget ${birr(o.budget_total)}` : <> · no cost budget{onSetBudget && <> — <button onClick={onSetBudget} className="text-brand hover:underline">set one</button></>} to see margin</>}
            </span>
          </div>
        </div>
      ) : o.spent > 0 ? (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-900/20 dark:text-red-300">
          {birr(o.spent)} spent with no contract, proforma or invoice on record — nothing to measure it against.
        </p>
      ) : null}
    </section>
  )
}
