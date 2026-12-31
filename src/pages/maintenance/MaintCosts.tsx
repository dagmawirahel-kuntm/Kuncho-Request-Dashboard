import { useMemo, useState } from 'react'
import { maintCard, tradeOf, useMaintCostByMonth, type MaintMonthCost } from '@/lib/maintenance'
import { Empty } from './MaintParts'
import { DirectLimitCard } from './MaintPay'

const etb = (n: number | null | undefined) => n == null ? '—' : Math.round(n).toLocaleString('en-US')
const monthName = (m: string) => new Date(`${m.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'short', year: 'numeric' })

type Sum = { jobs: number; faults: number; labour: number; materials: number; total: number; down: number }
const zero = (): Sum => ({ jobs: 0, faults: 0, labour: 0, materials: 0, total: 0, down: 0 })
function add(s: Sum, r: MaintMonthCost) {
  s.jobs += r.jobs; s.faults += r.faults; s.labour += r.labour ?? 0; s.materials += r.materials ?? 0; s.total += r.total ?? 0; s.down += r.down_hours ?? 0
}
function group(rows: MaintMonthCost[], key: (r: MaintMonthCost) => string) {
  const m = new Map<string, Sum>()
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, zero()); add(m.get(k)!, r) }
  return m
}

/** What maintenance costs: hours at each person's day rate plus materials, by month, place and trade. */
export function CostsTab() {
  const [months, setMonths] = useState(6)
  const { data: rows = [], isLoading } = useMaintCostByMonth(months)
  const byMonth = useMemo(() => [...group(rows, r => r.month.slice(0, 7))].sort((a, b) => b[0].localeCompare(a[0])), [rows])
  const byPlace = useMemo(() => [...group(rows, r => r.place_name || 'Not a place')].sort((a, b) => b[1].total - a[1].total), [rows])
  const byTrade = useMemo(() => [...group(rows, r => r.trade)].sort((a, b) => b[1].total - a[1].total), [rows])
  const all = useMemo(() => { const s = zero(); rows.forEach(r => add(s, r)); return s }, [rows])

  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500">Hours are costed at each person's day rate ÷ 8; store items at their average price. Garage repairs and direct payments count once asked for. All of it goes to the Workshop Maintenance cost bucket.</p>
        <select value={months} onChange={e => setMonths(Number(e.target.value))} aria-label="Period" className="rounded-md border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800">
          <option value={3}>Last 3 months</option><option value={6}>Last 6 months</option><option value={12}>Last 12 months</option>
        </select>
      </div>
      <DirectLimitCard />
      {rows.length === 0 ? <Empty>No maintenance costs in this period yet.</Empty> : (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ['Total', `ETB ${etb(all.total)}`], ['Labour', `ETB ${etb(all.labour)}`], ['Parts and services', `ETB ${etb(all.materials)}`],
              ['Work stopped', `${Math.round(all.down)} h · ${all.faults} faults`],
            ].map(([k, v]) => (
              <div key={k} className={`${maintCard} px-3 py-2.5`}>
                <p className="text-xs text-slate-500">{k}</p><p className="text-lg font-semibold tabular-nums text-slate-800 dark:text-slate-100">{v}</p>
              </div>
            ))}
          </div>
          <Table title="By month" rows={byMonth.map(([k, s]) => [monthName(k), s])} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Table title="By place" rows={byPlace.map(([k, s]) => [k, s])} />
            <Table title="By trade" rows={byTrade.map(([k, s]) => [`${tradeOf(k).emoji} ${tradeOf(k).label}`, s])} />
          </div>
        </>
      )}
    </div>
  )
}

function Table({ title, rows }: { title: string; rows: [string, Sum][] }) {
  return (
    <div className={`${maintCard} overflow-x-auto`}>
      <p className="border-b px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700">{title}</p>
      <table className="w-full text-sm">
        <thead className="text-xs text-slate-500">
          <tr><th className="px-3 py-1.5 text-left font-medium"></th><th className="px-3 py-1.5 text-right font-medium">Jobs</th><th className="px-3 py-1.5 text-right font-medium">Stopped</th><th className="px-3 py-1.5 text-right font-medium">Labour</th><th className="px-3 py-1.5 text-right font-medium">Parts and services</th><th className="px-3 py-1.5 text-right font-medium">Total</th></tr>
        </thead>
        <tbody className="divide-y dark:divide-slate-700">
          {rows.map(([k, s]) => (
            <tr key={k} className="tabular-nums text-slate-700 dark:text-slate-200">
              <td className="whitespace-nowrap px-3 py-1.5">{k}</td>
              <td className="px-3 py-1.5 text-right">{s.jobs}</td>
              <td className="whitespace-nowrap px-3 py-1.5 text-right">{s.down ? `${Math.round(s.down)} h` : '—'}</td>
              <td className="px-3 py-1.5 text-right">{etb(s.labour)}</td>
              <td className="px-3 py-1.5 text-right">{etb(s.materials)}</td>
              <td className="px-3 py-1.5 text-right font-semibold">{etb(s.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
