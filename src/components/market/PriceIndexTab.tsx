import { useMemo, useState } from 'react'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts'
import { Info, Trash2 } from 'lucide-react'
import { useCategoryIndex, type CategoryIndexRow } from '@/hooks/useMarketPrices'
import { useIndexNotes, useAddIndexNote, useDeleteIndexNote } from '@/hooks/useMarketLab'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { indexConfidence } from '@/lib/confidence'
import { ConfidenceChip } from '@/components/market/ConfidenceChip'
import { MarketDrivers } from '@/components/market/MarketDrivers'
import { BuySignalsPanel } from '@/components/market/BuySignalsPanel'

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
/** Below this many items a month's reading is drawn dashed with a hollow dot. */
const SOLID_ITEMS = 30

export function PriceIndexTab({ canEdit, canEditFx }: { canEdit: boolean; canEditFx: boolean }) {
  const { data: rows = [], isLoading } = useCategoryIndex(12)
  const [cat, setCat] = useState(ALL)
  const { user, role } = useAuth()
  const { toast } = useToast()
  const { data: allNotes = [] } = useIndexNotes()
  const addNote = useAddIndexNote()
  const delNote = useDeleteIndexNote()
  const [noteMonth, setNoteMonth] = useState('')
  const [noteText, setNoteText] = useState('')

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
  const base = months.map(m => ({
    month: m,
    label: monthLabel(m, multiYear),
    sel: byCat.get(cat)?.get(m)?.index_value ?? null,
    selItems: byCat.get(cat)?.get(m)?.items ?? 0,
    all: byCat.get(ALL)?.get(m)?.index_value ?? null,
    allItems: byCat.get(ALL)?.get(m)?.items ?? 0,
  }))
  // Months resting on few items are drawn dashed: the solid line joins
  // well-backed months, the dashed one runs through and next to thin ones.
  const thin = (i: number) => base[i]?.sel != null && base[i].selItems < SOLID_ITEMS
  const data = base.map((d, i) => ({
    ...d,
    solid: d.sel != null && !thin(i) ? d.sel : null,
    dashed: d.sel != null && (thin(i) || thin(i - 1) || thin(i + 1)) ? d.sel : null,
    thin: thin(i),
  }))
  const notes = allNotes.filter(n => (n.category === ALL || n.category === cat) && months.includes(n.month))
  const noteNo = new Map(notes.map((n, i) => [n.id, i + 1]))
  async function saveNote() {
    const month = noteMonth || months[months.length - 1]
    if (!noteText.trim()) return
    try {
      await addNote.mutateAsync({ month, body: noteText, category: cat })
      setNoteText('')
      toast('Note added', 'success')
    } catch (e) { toast((e as Error).message, 'error') }
  }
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
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-50">{last.sel!.toFixed(1)}</p>
            <ConfidenceChip level={indexConfidence(last.selItems)} detail={`${last.selItems} item${last.selItems === 1 ? '' : 's'}`} />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {categoryLabel(cat)} in {monthLabel(last.month, true)}: {vsUsual(last.sel!)}
            {first && first.month !== last.month && <> · {monthLabel(first.month, true)} was {first.sel!.toFixed(1)}</>}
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
            {notes.map(n => (
              <ReferenceLine key={n.id} x={monthLabel(n.month, multiYear)} stroke="#f59e0b" strokeWidth={1.5}
                label={<NoteBadge n={noteNo.get(n.id)!} />} />
            ))}
            <Line type="monotone" dataKey="dashed" name={categoryLabel(cat)} stroke="var(--mt-series)" strokeWidth={2} strokeDasharray="6 5"
              dot={(p: DotProps) => <ThinDot key={`t${p.index}`} {...p} />} activeDot={false} legendType="none" isAnimationActive={false} />
            <Line type="monotone" dataKey="solid" name={categoryLabel(cat)} stroke="var(--mt-series)" strokeWidth={2}
              dot={{ r: 4, strokeWidth: 2, stroke: 'var(--mt-surface)', fill: 'var(--mt-series)' }} activeDot={{ r: 6, strokeWidth: 2, stroke: 'var(--mt-surface)' }}
              isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="flex flex-wrap items-center gap-4 px-4 pt-1 text-xs text-slate-600 dark:text-slate-300" aria-label="Legend">
        {cat !== ALL && <>
          <span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-5 rounded" style={{ background: 'var(--mt-series)' }} />{categoryLabel(cat)}</span>
          <span className="inline-flex items-center gap-1.5"><span className="w-5 border-t-2 border-dashed" style={{ borderColor: 'var(--mt-context)' }} />All materials</span>
        </>}
        {data.some(d => d.thin) && (
          <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
            <span className="inline-block h-2.5 w-2.5 rounded-full border-2" style={{ borderColor: 'var(--mt-series)' }} />
            Hollow, dashed: fewer than {SOLID_ITEMS} items that month
          </span>
        )}
      </div>

      <section className="px-4 pt-4" aria-label="Notes on the index">
        {notes.length > 0 && (
          <ol className="grid gap-2 sm:grid-cols-2">
            {notes.map(n => (
              <li key={n.id} className="flex items-start gap-2.5 rounded-lg bg-amber-50 px-3 py-2 dark:bg-amber-900/20">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-amber-500 text-[11px] font-bold text-white">{noteNo.get(n.id)}</span>
                <p className="min-w-0 flex-1 text-xs leading-relaxed text-amber-950 dark:text-amber-100">
                  <b>{monthLabel(n.month, true)}{n.category !== ALL ? ` · ${categoryLabel(n.category)}` : ''}.</b> {n.body}
                  {n.created_by_name && <span className="text-amber-800/80 dark:text-amber-300/80"> — {n.created_by_name}</span>}
                </p>
                {(n.created_by === user?.id || role === 'admin') && (
                  <button type="button" onClick={() => delNote.mutate(n.id)} aria-label="Delete note"
                    className="rounded p-0.5 text-amber-700/60 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
                )}
              </li>
            ))}
          </ol>
        )}
        {canEdit && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="note-month">Month</label>
            <select id="note-month" value={noteMonth || months[months.length - 1]} onChange={e => setNoteMonth(e.target.value)}
              className="rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
              {months.map(m => <option key={m} value={m}>{monthLabel(m, true)}</option>)}
            </select>
            <label className="sr-only" htmlFor="note-text">Note</label>
            <input id="note-text" value={noteText} onChange={e => setNoteText(e.target.value)} maxLength={500}
              onKeyDown={e => { if (e.key === 'Enter') saveNote() }}
              placeholder={`What happened that month${cat !== ALL ? ` for ${categoryLabel(cat).toLowerCase()}` : ''}? e.g. rainy season ended, factory price change`}
              className="min-w-0 flex-1 basis-64 rounded-md border px-2.5 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
            <button type="button" onClick={saveNote} disabled={!noteText.trim() || addNote.isPending}
              className="rounded-md border border-dashed border-slate-400 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:text-slate-200 dark:hover:bg-slate-700">
              + Add note
            </button>
          </div>
        )}
      </section>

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

      <div className="grid gap-0 border-t dark:border-slate-700 lg:grid-cols-[minmax(0,1fr)_340px]">
        <MarketDrivers canEditFx={canEditFx} />
        <BuySignalsPanel />
      </div>
    </div>
  )
}

type DotProps = { cx?: number; cy?: number; index?: number; payload?: { thin: boolean } }

function ThinDot({ cx, cy, payload }: DotProps) {
  if (cx == null || cy == null || !payload?.thin) return <g />
  return <circle cx={cx} cy={cy} r={4} fill="var(--mt-surface)" stroke="var(--mt-series)" strokeWidth={2} />
}

function NoteBadge({ viewBox, n }: { viewBox?: { x: number; y: number; height: number }; n: number }) {
  if (!viewBox) return null
  const y = viewBox.y + viewBox.height - 10
  return (
    <g aria-hidden="true">
      <circle cx={viewBox.x} cy={y} r={9} fill="#f59e0b" />
      <text x={viewBox.x} y={y + 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="#ffffff">{n}</text>
    </g>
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
