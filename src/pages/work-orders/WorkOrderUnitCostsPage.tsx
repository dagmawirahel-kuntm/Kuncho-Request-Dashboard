import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { formatCurrency } from '@/lib/utils'
import { useJobPartCosts, type JobPartCost } from '@/lib/jobDays'
import { ArrowLeft, Search } from 'lucide-react'

// What a unit of work cost us in labour on each job (605): a day's people go
// to the parts done that day, the rest of the job's labour by how much of
// each part is done. Subcontract rates for similar work in the same unit sit
// beside it, so "do it ourselves or give it out" has a number.

const fmtQty = (n: number | null | undefined) => n == null ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })

export default function WorkOrderUnitCostsPage() {
  const { data: rows = [], isLoading } = useJobPartCosts(null)
  const [q, setQ] = useState('')
  const [withSub, setWithSub] = useState(false)

  const needle = q.trim().toLowerCase()
  const done = useMemo(() => rows.filter(r => r.done_quantity > 0 && r.cost_per_unit != null), [rows])
  const shown = done.filter(r => (!withSub || r.sub_rate != null)
    && (!needle || `${r.description} ${r.title} ${r.code ?? ''} ${r.project_name}`.toLowerCase().includes(needle)))
  const byJob = useMemo(() => {
    const m = new Map<string, JobPartCost[]>()
    for (const r of shown) m.set(r.work_order_id, [...(m.get(r.work_order_id) ?? []), r])
    return [...m.values()]
  }, [shown])
  const compared = done.filter(r => r.sub_rate != null)
  const cheaper = compared.filter(r => Number(r.cost_per_unit) < Number(r.sub_rate)).length

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link to="/work-orders" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Work orders</Link>
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Labour cost per unit</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">What a m², a piece or a point of work cost us in labour on each job — our own staff at their salary, casual workers at their rate — next to what subcontractors charged for similar work.</p>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Stat label="Parts costed" value={String(done.length)} />
        <Stat label="With a subcontract rate" value={String(compared.length)} />
        <Stat label="Cheaper ourselves" value={compared.length ? `${cheaper} of ${compared.length}` : '—'} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search work, job or project…"
            className="w-full rounded-lg border py-2 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
        </div>
        <label className="inline-flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
          <input type="checkbox" checked={withSub} onChange={e => setWithSub(e.target.checked)} className="accent-brand" /> Only with a subcontract rate
        </label>
      </div>

      {isLoading ? <p className="py-12 text-center text-sm text-slate-400">Loading…</p> : byJob.length === 0 ? (
        <p className="rounded-xl border border-dashed p-8 text-center text-sm text-slate-500 dark:border-slate-700">
          {done.length === 0 ? 'Nothing to show yet. Once jobs have labour on them and parts recorded as done, each part\u2019s cost per unit shows here.' : 'Nothing matches.'}
        </p>
      ) : (
        <div className="space-y-3">
          {byJob.map(parts => {
            const j = parts[0]
            return (
              <section key={j.work_order_id} className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
                <Link to={`/work-orders/${j.work_order_id}`} className="block border-b px-4 py-2.5 hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-700/40">
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{j.code && <span className="mr-1.5 font-mono text-xs text-slate-400">{j.code}</span>}{j.title}</p>
                  <p className="text-xs text-slate-500">{j.project_name}</p>
                </Link>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase tracking-wide text-slate-400">
                      <th className="px-4 py-1.5 font-medium">Work</th>
                      <th className="px-2 py-1.5 text-right font-medium">Done</th>
                      <th className="px-2 py-1.5 text-right font-medium">Labour / unit</th>
                      <th className="px-4 py-1.5 text-right font-medium">Subcontract</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y dark:divide-slate-700">
                    {parts.map(p => {
                      const diff = p.sub_rate != null && p.cost_per_unit != null ? (Number(p.cost_per_unit) - Number(p.sub_rate)) / Number(p.sub_rate) : null
                      return (
                        <tr key={p.item_id}>
                          <td className="px-4 py-2 text-slate-700 dark:text-slate-200">{p.description}</td>
                          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-slate-500">{fmtQty(p.done_quantity)} {p.unit ?? ''}</td>
                          <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums font-semibold text-slate-800 dark:text-slate-100">{formatCurrency(Number(p.cost_per_unit))}</td>
                          <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">
                            {p.sub_rate == null ? <span className="text-slate-300 dark:text-slate-600">—</span> : (
                              <span title={p.sub_example ? `Like: ${p.sub_example} (${p.sub_lines} line${p.sub_lines === 1 ? '' : 's'})` : undefined}>
                                <span className="text-slate-600 dark:text-slate-300">{formatCurrency(Number(p.sub_rate))}</span>
                                {diff != null && (
                                  <span className={`ml-1.5 text-[11px] font-medium ${diff <= 0 ? 'text-emerald-600' : 'text-red-600'}`}>
                                    {diff <= 0 ? `${Math.round(-diff * 100)}% less ours` : `${Math.round(diff * 100)}% more ours`}
                                  </span>
                                )}
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </section>
            )
          })}
        </div>
      )}
      <p className="text-[11px] text-slate-400">Labour only — materials aren't in these numbers. A subcontract rate is the middle rate of subcontract lines in the same unit with a similar description; hover it to see an example.</p>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-800">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">{value}</p>
    </div>
  )
}
