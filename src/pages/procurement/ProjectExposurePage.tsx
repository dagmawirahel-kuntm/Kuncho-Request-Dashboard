import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, Info, Building2, ChevronDown, ChevronRight } from 'lucide-react'
import { useProjectDrift, useProjectDriftItems, type ProjectDriftRow } from '@/hooks/useMarketLab'
import { formatCurrency, formatCurrencyCompact, formatDate } from '@/lib/utils'

/** Where our price history begins: a project started before this is measured from here. */
const PRICES_BEGIN = '2026-07-25'

type Show = 'open' | 'all'

function Change({ extra, pct }: { extra: number; pct: number | null }) {
  if (Math.abs(extra) < 1) return <span className="text-slate-500">no change</span>
  const up = extra > 0
  return (
    <span className={`font-semibold tabular-nums ${up ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
      {up ? '+' : '−'}{formatCurrencyCompact(Math.abs(extra))}
      {pct != null && <span className="ml-1 text-[11px] font-normal text-slate-500 dark:text-slate-400">({up ? '+' : '−'}{Math.abs(pct).toFixed(1)}%)</span>}
    </span>
  )
}

/** A bar either side of zero, scaled to the largest swing in view. */
function SwingBar({ value, max }: { value: number; max: number }) {
  const w = max > 0 ? Math.min(50, (Math.abs(value) / max) * 50) : 0
  return (
    <div className="relative h-2 w-28 rounded-full bg-slate-100 dark:bg-slate-700" aria-hidden>
      <div className="absolute inset-y-0 left-1/2 w-px bg-slate-300 dark:bg-slate-500" />
      <div className={`absolute inset-y-0 rounded-full ${value > 0 ? 'bg-red-500 dark:bg-red-400' : 'bg-emerald-600 dark:bg-emerald-400'}`}
        style={value > 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} />
    </div>
  )
}

/**
 * What price moves did to each project: for every item a project bought,
 * the price paid against the item's usual price when the project started.
 * Positive = prices rose and the project paid more; negative = it gained.
 */
export default function ProjectExposurePage() {
  const { data: rows = [], isLoading } = useProjectDrift()
  const [show, setShow] = useState<Show>('open')
  const [openId, setOpenId] = useState<string | null>(null)

  const shown = useMemo(() => rows.filter(r => show === 'all' || r.is_open).sort((a, b) => Math.abs(b.extra) - Math.abs(a.extra)), [rows, show])
  const totals = useMemo(() => shown.reduce((t, r) => ({
    spend: t.spend + r.spend, extra: t.extra + r.extra,
    up: t.up + (r.extra > 0 ? 1 : 0), down: t.down + (r.extra < 0 ? 1 : 0),
  }), { spend: 0, extra: 0, up: 0, down: 0 }), [shown])
  const maxSwing = Math.max(0, ...shown.map(r => Math.abs(r.extra_pct ?? 0)))
  const totalPct = totals.spend - totals.extra > 0 ? (totals.extra / (totals.spend - totals.extra)) * 100 : null

  return (
    <div className="max-w-6xl space-y-4">
      <div>
        <Link to="/procurement/market-trends" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand">
          <ArrowLeft className="h-3.5 w-3.5" /> Market Trends
        </Link>
        <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-slate-800 dark:text-slate-100">
          <Building2 className="h-6 w-6 text-brand" /> Project price exposure
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-slate-400">
          How much each project paid more (or less) because material prices moved after it started. Each item is compared with its usual price in the first 45 days.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Card label={show === 'open' ? 'Open projects' : 'Projects'} value={isLoading ? '…' : String(shown.length)} sub={`${totals.up} paying more · ${totals.down} paying less`} />
        <Card label="Bought for them" value={isLoading ? '…' : formatCurrencyCompact(totals.spend)} sub="items with a price history" />
        <Card label="Price moves cost" value={isLoading ? '…' : `${totals.extra > 0 ? '+' : totals.extra < 0 ? '−' : ''}${formatCurrencyCompact(Math.abs(totals.extra))}`}
          sub={totalPct == null ? '—' : `${totalPct > 0 ? '+' : ''}${totalPct.toFixed(1)}% on those purchases`}
          tone={totals.extra > 0 ? 'red' : totals.extra < 0 ? 'green' : undefined} />
        <Card label="Measured from" value={formatDate(PRICES_BEGIN)} sub="or the project start, if later" />
      </div>

      <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-300">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <p>
          Projects have no material estimate to compare against yet, so this measures from what was bought: since the project started, or since our prices began on 25 Jul for older projects.
          Only items with prices in the first 45 days count. Open a project to see which items moved it.
        </p>
      </div>

      <div className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="flex items-center gap-1.5 p-3" role="group" aria-label="Which projects">
          {([['open', 'Open projects'], ['all', 'All, including handed over']] as const).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setShow(id)} aria-pressed={show === id}
              className={`rounded-full border px-3 py-1 text-xs ${show === id ? 'border-brand bg-brand text-white' : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}>
              {label}
            </button>
          ))}
        </div>
        {isLoading ? (
          <div className="space-y-2 border-t p-3 dark:border-slate-700">{[0, 1, 2, 3, 4].map(i => <div key={i} className="h-10 rounded-lg shimmer" />)}</div>
        ) : shown.length === 0 ? (
          <p className="border-t py-12 text-center text-sm text-slate-400 dark:border-slate-700">No project has bought items with a price history yet.</p>
        ) : (
          <div className="overflow-x-auto border-t dark:border-slate-700">
            <table className="w-full min-w-[820px] text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">Project</th>
                  <th className="px-2 py-2 text-left font-medium">Measured from</th>
                  <th className="px-2 py-2 text-right font-medium">Items · buys</th>
                  <th className="px-2 py-2 text-right font-medium">Bought</th>
                  <th className="px-2 py-2 text-right font-medium">Price moves cost</th>
                  <th className="px-4 py-2 text-left font-medium"><span className="sr-only">Share</span></th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-700">
                {shown.map(r => <ProjectRow key={r.project_id} r={r} max={maxSwing} open={openId === r.project_id} onToggle={() => setOpenId(openId === r.project_id ? null : r.project_id)} />)}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function ProjectRow({ r, max, open, onToggle }: { r: ProjectDriftRow; max: number; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr onClick={onToggle} aria-expanded={open} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40">
        <td className="px-4 py-2">
          <span className="flex items-center gap-1.5">
            {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
            <span className="min-w-0">
              <Link to={`/projects/${r.project_id}`} onClick={e => e.stopPropagation()} className="block max-w-[280px] truncate font-medium text-slate-700 hover:text-brand dark:text-slate-200">{r.project_name}</Link>
              <span className="text-[11px] text-slate-400">{r.is_open ? 'open' : 'handed over'}{r.start_date ? ` · started ${formatDate(r.start_date)}` : ''}</span>
            </span>
          </span>
        </td>
        <td className="whitespace-nowrap px-2 py-2 text-xs text-slate-600 dark:text-slate-300">{formatDate(r.base_from)}</td>
        <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums text-slate-600 dark:text-slate-300">{r.items} · {r.buys}</td>
        <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums text-slate-700 dark:text-slate-200" title={formatCurrency(r.spend)}>{formatCurrencyCompact(r.spend)}</td>
        <td className="whitespace-nowrap px-2 py-2 text-right text-xs"><Change extra={r.extra} pct={r.extra_pct} /></td>
        <td className="px-4 py-2"><SwingBar value={r.extra_pct ?? 0} max={max} /></td>
      </tr>
      {open && <tr className="bg-slate-50/70 dark:bg-slate-900/30"><td colSpan={6} className="px-4 py-3"><ProjectItems projectId={r.project_id} /></td></tr>}
    </>
  )
}

function ProjectItems({ projectId }: { projectId: string }) {
  const { data: items = [], isLoading } = useProjectDriftItems(projectId)
  if (isLoading) return <div className="h-16 rounded-lg shimmer" />
  const top = [...items].sort((a, b) => Math.abs(b.extra) - Math.abs(a.extra)).slice(0, 12)
  if (!top.length) return <p className="text-xs text-slate-500">No items to show.</p>
  return (
    <div>
      <p className="mb-2 text-xs font-medium text-slate-600 dark:text-slate-300">What moved it{items.length > top.length ? ` — top ${top.length} of ${items.length} items` : ''}</p>
      <ul className="grid gap-1.5 md:grid-cols-2">
        {top.map(i => {
          return (
            <li key={`${i.stock_item_id}-${i.vkey}`} className="flex items-center justify-between gap-3 rounded-md border bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800">
              <span className="min-w-0">
                <span className="block truncate font-medium text-slate-700 dark:text-slate-200">{i.item_name}</span>
                <span className="text-[10px] text-slate-400">{i.buys} buy{i.buys === 1 ? '' : 's'} · {formatCurrencyCompact(i.spend)} · usual {formatCurrency(i.base_pb)} / {i.unit} from {formatDate(i.base_from)}</span>
              </span>
              <span className="shrink-0"><Change extra={i.extra} pct={i.spend - i.extra > 0 ? (i.extra / (i.spend - i.extra)) * 100 : null} /></span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function Card({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: 'red' | 'green' }) {
  const color = tone === 'red' ? 'text-red-600 dark:text-red-400' : tone === 'green' ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-800 dark:text-slate-100'
  return (
    <div className="min-w-0 rounded-xl border bg-white px-3 py-2.5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
      <p className={`mt-0.5 text-lg font-bold tabular-nums ${color}`}>{value}</p>
      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">{sub}</p>
    </div>
  )
}
