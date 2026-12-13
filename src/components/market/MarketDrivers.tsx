import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid, ReferenceLine } from 'recharts'
import { useFxRates, useSaveFxRate, useOriginIndex } from '@/hooks/useMarketLab'
import { useToast } from '@/contexts/ToastContext'

const monthLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleString('en-GB', { month: 'short', year: '2-digit' })

interface Point { month: string; label: string; v: number | null; items?: number }

/**
 * What moves our prices: the exchange rate next to the index for imported
 * items and for local ones — three small charts on the same months, never
 * one chart with two scales.
 */
export function MarketDrivers({ canEditFx }: { canEditFx: boolean }) {
  const { data: fx = [] } = useFxRates()
  const { data: origin = [] } = useOriginIndex(12)
  const save = useSaveFxRate()
  const { toast } = useToast()
  const [fxMonth, setFxMonth] = useState('')
  const [fxRate, setFxRate] = useState('')

  const { months, imported, local, rate, unset } = useMemo(() => {
    const months = [...new Set([...origin.map(r => r.month), ...fx.map(r => r.month)])].sort().slice(-12)
    const pick = (o: string) => months.map<Point>(m => {
      const r = origin.find(x => x.origin === o && x.month === m)
      return { month: m, label: monthLabel(m), v: r?.index_value ?? null, items: r?.items ?? 0 }
    })
    const rate = months.map<Point>(m => ({ month: m, label: monthLabel(m), v: fx.find(x => x.month === m)?.usd_etb ?? null }))
    const lastUnset = [...origin].reverse().find(r => r.origin === 'not_set')
    return { months, imported: pick('imported'), local: pick('local'), rate, unset: lastUnset?.items ?? 0 }
  }, [fx, origin])

  const hasOrigin = imported.some(p => p.v != null) || local.some(p => p.v != null)

  async function saveRate() {
    const n = Number(fxRate)
    if (!fxMonth || !(n > 0)) { toast('Pick a month and enter the rate', 'error'); return }
    try {
      await save.mutateAsync({ month: `${fxMonth}-01`, usd_etb: n })
      setFxRate('')
      toast('Exchange rate saved', 'success')
    } catch (e) { toast((e as Error).message, 'error') }
  }

  return (
    <section className="min-w-0 p-4" aria-labelledby="drivers-h">
      <h3 id="drivers-h" className="text-sm font-semibold text-slate-800 dark:text-slate-100">What moves our prices: imported vs local</h3>
      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Same months, separate charts. If imported items follow the exchange rate, the lag shows here.
      </p>

      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        <MiniChart title="Birr per US dollar" points={rate} color="var(--mt-fx)" empty="No rate entered yet" />
        <MiniChart title="Imported items" points={imported} color="var(--mt-series)" index empty="No items marked imported" />
        <MiniChart title="Local items" points={local} color="var(--mt-series)" index empty="No items marked local" />
      </div>

      {!hasOrigin && months.length > 0 && (
        <p className="mt-3 rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
          Mark categories or items as imported or local in{' '}
          <Link to="/procurement/volatility" className="font-medium text-brand hover:underline">Market Price Settings</Link>
          {unset > 0 && <> — {unset} items in last month's index aren't marked yet</>}.
        </p>
      )}

      {canEditFx && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-xs text-slate-600 dark:text-slate-300">
            <span className="block">Month</span>
            <input type="month" value={fxMonth} onChange={e => setFxMonth(e.target.value)}
              className="mt-0.5 rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
          </label>
          <label className="text-xs text-slate-600 dark:text-slate-300">
            <span className="block">Birr per dollar</span>
            <input inputMode="decimal" value={fxRate} onChange={e => setFxRate(e.target.value.replace(/[^\d.]/g, ''))} placeholder="e.g. 155.4"
              className="mt-0.5 w-28 rounded-md border px-2 py-1.5 text-right text-xs tabular-nums dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
          </label>
          <button type="button" onClick={saveRate} disabled={save.isPending}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900">
            Save rate
          </button>
          <span className="text-[11px] text-slate-400">The bank's selling rate on the 1st. Saving a month again replaces it.</span>
        </div>
      )}
    </section>
  )
}

function MiniChart({ title, points, color, index, empty }: { title: string; points: Point[]; color: string; index?: boolean; empty: string }) {
  const vals = points.map(p => p.v).filter((v): v is number => v != null)
  const last = [...points].reverse().find(p => p.v != null)
  const lo = Math.min(...vals), hi = Math.max(...vals)
  const pad = Math.max(index ? 1 : 0.5, (hi - lo) * 0.15)
  return (
    <figure className="min-w-0">
      <figcaption className="flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-slate-700 dark:text-slate-200">{title}</span>
        {last && <span className="tabular-nums text-slate-500 dark:text-slate-400">{last.v!.toFixed(1)}{last.items != null && index ? ` · ${last.items} items` : ''}</span>}
      </figcaption>
      {vals.length === 0 ? (
        <p className="mt-1 flex h-28 items-center justify-center rounded-md border border-dashed text-[11px] text-slate-400 dark:border-slate-700">{empty}</p>
      ) : (
        <div className="mt-1 h-28">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--mt-grid)" />
              <XAxis dataKey="label" tick={{ fontSize: 10, fill: 'var(--mt-axis)' }} axisLine={{ stroke: 'var(--mt-grid)' }} tickLine={false} interval="preserveStartEnd" />
              <YAxis domain={[Math.floor(lo - pad), Math.ceil(hi + pad)]} tick={{ fontSize: 10, fill: 'var(--mt-axis)' }} axisLine={false} tickLine={false} width={40} allowDecimals={false} />
              {index && <ReferenceLine y={100} stroke="var(--mt-axis)" strokeDasharray="2 4" />}
              <Tooltip cursor={{ stroke: 'var(--mt-axis)', strokeWidth: 1 }} content={<MiniTip title={title} index={index} />} />
              <Line type="monotone" dataKey="v" stroke={color} strokeWidth={2} dot={{ r: 3, strokeWidth: 2, stroke: 'var(--mt-surface)', fill: color }}
                activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </figure>
  )
}

function MiniTip({ active, payload, title, index }: { active?: boolean; payload?: { payload: Point }[]; title: string; index?: boolean }) {
  if (!active || !payload?.length || payload[0].payload.v == null) return null
  const p = payload[0].payload
  return (
    <div className="rounded-lg border bg-white px-2.5 py-1.5 text-xs shadow-md dark:border-slate-600 dark:bg-slate-800">
      <p className="font-semibold text-slate-800 dark:text-slate-100">{p.label}</p>
      <p className="text-slate-600 dark:text-slate-300">{title}: <b className="tabular-nums">{p.v!.toFixed(1)}</b>{index && p.items ? ` · ${p.items} items` : ''}</p>
    </div>
  )
}
