import { useMemo, useState } from 'react'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts'
import { Info } from 'lucide-react'
import { useCategoryIndex, type CategoryIndexRow } from '@/hooks/useMarketPrices'

const ALL = 'all'

function categoryLabel(c: string) {
  if (c === ALL) return 'All materials'
  if (c === 'not_categorised') return 'No category'
  const s = c.replace(/_/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

const monthLabel = (iso: string, withYear: boolean) => {
  const d = new Date(`${iso}T00:00:00`)
  return d.toLocaleString('en-GB', { month: 'short', ...(withYear ? { year: '2-digit' } : {}) })
}

const vsUsual = (v: number) => {
  const d = v - 100
  if (Math.abs(d) < 0.5) return 'about the usual price'
  return `${Math.abs(d).toFixed(1)}% ${d > 0 ? 'above' : 'below'} usual`
}

/**
 * What we pay against each item's usual price, month by month (migration
 * 598's market_category_index): 100 is the usual price, 105 is paying 5%
 * more than usual. Only items bought in two or more months count.
 */
export function PriceIndexTab() {
  const { data: rows = [], isLoading } = useCategoryIndex(12)
  const [cat, setCat] = useState(ALL)

  const { months, cats, byCat } = useMemo(() => {
    const months = [...new Set(rows.map(r => r.month))].sort()
    const byCat = new Map<string, Map<string, CategoryIndexRow>>()
    for (const r of rows) {
      if (!byCat.has(r.category)) byCat.set(r.category, new Map())
      byCat.get(r.category)!.set(r.month, r)
    }
    const weight = (c: string) => [...(byCat.get(c)?.values() ?? [])].reduce((s, r) => s + r.items, 0)
    const cats = [...byCat.keys()].filter(c => c !== ALL).sort((a, b) => (a === 'not_categorised' ? 1 : b === 'not_categorised' ? -1 : weight(b) - weight(a)))
    return { months, cats, byCat }
  }, [rows])

  const multiYear = new Set(months.map(m => m.slice(0, 4))).size > 1
  const data = months.map(m => ({
    month: m,
    label: monthLabel(m, multiYear),
    sel: byCat.get(cat)?.get(m)?.index_value ?? null,
    selItems: byCat.get(cat)?.get(m)?.items ?? 0,
    all: byCat.get(ALL)?.get(m)?.index_value ?? null,
    allItems: byCat.get(ALL)?.get(m)?.items ?? 0,
  }))
  const values = data.flatMap(d => [d.sel, cat === ALL ? null : d.all]).filter((v): v is number => v != null)
  const lo = Math.min(95, ...values), hi = Math.max(105, ...values)
  const pad = Math.max(1, (hi - lo) * 0.1)
  const last = [...data].reverse().find(d => d.sel != null)
  const first = data.find(d => d.sel != null)

  if (isLoading) return <p className="border-t py-12 text-center text-sm text-slate-400 dark:border-slate-700">Working out the index…</p>
  if (months.length < 2) return <p className="border-t py-12 text-center text-sm text-slate-400 dark:border-slate-700">Not enough months of prices yet — the index needs items bought in two or more months.</p>

  return (
    <div className="mt-index border-t dark:border-slate-700">
      <div className="flex flex-wrap gap-1.5 p-4 pb-2" role="group" aria-label="Category">
        {[ALL, ...cats].map(c => (
          <button key={c} onClick={() => setCat(c)} aria-pressed={cat === c}
            className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${cat === c ? 'border-brand bg-brand text-white' : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}>
            {categoryLabel(c)}
          </button>
        ))}
      </div>

      {last && (
        <div className="px-4 pt-1">
          <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-50">{last.sel!.toFixed(1)}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {categoryLabel(cat)} in {monthLabel(last.month, true)}: {vsUsual(last.sel!)}
            {first && first.month !== last.month && <> · {monthLabel(first.month, true)} was {first.sel!.toFixed(1)}</>}
            {' · '}{last.selItems} item{last.selItems === 1 ? '' : 's'} that month
          </p>
        </div>
      )}

      <div className="h-64 px-2 pt-3 sm:px-4">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 16, left: -8, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--mt-grid)" />
            <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--mt-axis)' }} axisLine={{ stroke: 'var(--mt-grid)' }} tickLine={false} />
            <YAxis domain={[Math.floor(lo - pad), Math.ceil(hi + pad)]} tick={{ fontSize: 11, fill: 'var(--mt-axis)' }} axisLine={false} tickLine={false} width={44} allowDecimals={false} />
            <ReferenceLine y={100} stroke="var(--mt-axis)" strokeDasharray="2 4"
              label={{ value: 'usual price = 100', position: 'insideTopLeft', fontSize: 10, fill: 'var(--mt-axis)' }} />
            <Tooltip cursor={{ stroke: 'var(--mt-axis)', strokeWidth: 1 }} content={<IndexTooltip cat={cat} />} />
            {cat !== ALL && (
              <Line type="monotone" dataKey="all" name="All materials" stroke="var(--mt-context)" strokeWidth={2} strokeDasharray="5 4"
                dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />
            )}
            <Line type="monotone" dataKey="sel" name={categoryLabel(cat)} stroke="var(--mt-series)" strokeWidth={2}
              dot={{ r: 4, strokeWidth: 2, stroke: 'var(--mt-surface)', fill: 'var(--mt-series)' }} activeDot={{ r: 6, strokeWidth: 2, stroke: 'var(--mt-surface)' }}
              connectNulls isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      {cat !== ALL && (
        <div className="flex flex-wrap items-center gap-4 px-4 pt-1 text-xs text-slate-600 dark:text-slate-300" aria-label="Legend">
          <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-5 rounded" style={{ background: 'var(--mt-series)' }} />{categoryLabel(cat)}</span>
          <span className="inline-flex items-center gap-1.5"><span className="w-5 border-t-2 border-dashed" style={{ borderColor: 'var(--mt-context)' }} />All materials</span>
        </div>
      )}

      <p className="flex items-start gap-1.5 px-4 pb-3 pt-3 text-xs text-slate-500 dark:text-slate-400">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Each item's price that month against its own usual price, averaged across the items bought. 100 is the usual price; 105 means paying 5% more. Only items bought in two or more months count, and prices still waiting for a check are left out.
      </p>

      <div className="overflow-x-auto border-t dark:border-slate-700">
        <table className="w-full min-w-[560px] text-sm">
          <caption className="sr-only">Price index by category and month</caption>
          <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
            <tr>
              <th className="px-4 py-2 text-left font-medium">Category</th>
              {months.map(m => <th key={m} className="px-2 py-2 text-right font-medium">{monthLabel(m, multiYear)}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y dark:divide-slate-700">
            {[ALL, ...cats].map(c => (
              <tr key={c} onClick={() => setCat(c)} className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40 ${c === cat ? 'bg-brand/5' : ''}`}>
                <td className={`px-4 py-2 ${c === ALL ? 'font-semibold' : ''} text-slate-700 dark:text-slate-200`}>{categoryLabel(c)}</td>
                {months.map(m => {
                  const r = byCat.get(c)?.get(m)
                  return (
                    <td key={m} className="px-2 py-2 text-right tabular-nums" title={r ? `${r.items} item${r.items === 1 ? '' : 's'}` : undefined}>
                      {r ? (
                        <span className={r.items < 3 ? 'text-slate-400' : r.index_value >= 103 ? 'text-red-600 dark:text-red-400' : r.index_value <= 97 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-700 dark:text-slate-200'}>
                          {r.index_value.toFixed(1)}
                        </span>
                      ) : <span className="text-slate-300 dark:text-slate-600">—</span>}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="px-4 py-2 text-[11px] text-slate-400">Grey numbers rest on fewer than three items. Red is 3% or more above usual, green 3% or more below.</p>
      </div>
    </div>
  )
}

type TipProps = { active?: boolean; payload?: { payload: { month: string; sel: number | null; selItems: number; all: number | null; allItems: number } }[]; cat: string }

function IndexTooltip({ active, payload, cat }: TipProps) {
  if (!active || !payload?.length) return null
  const d = payload[0].payload
  return (
    <div className="rounded-lg border bg-white px-3 py-2 text-xs shadow-md dark:border-slate-600 dark:bg-slate-800">
      <p className="font-semibold text-slate-800 dark:text-slate-100">{monthLabel(d.month, true)}</p>
      {d.sel != null && (
        <p className="mt-0.5 text-slate-600 dark:text-slate-300">
          {categoryLabel(cat)}: <b className="tabular-nums">{d.sel.toFixed(1)}</b> · {vsUsual(d.sel)} · {d.selItems} item{d.selItems === 1 ? '' : 's'}
        </p>
      )}
      {cat !== ALL && d.all != null && (
        <p className="text-slate-500 dark:text-slate-400">All materials: <b className="tabular-nums">{d.all.toFixed(1)}</b> · {d.allItems} items</p>
      )}
    </div>
  )
}
