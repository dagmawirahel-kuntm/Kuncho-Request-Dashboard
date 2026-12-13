import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ArrowLeft, Printer, FileBarChart } from 'lucide-react'
import { useCategoryIndex, useVendorCompare, useLatestPrices, useItemSpend, useOrderLineChecks, usePriceJumps } from '@/hooks/useMarketPrices'
import { useIndexNotes, useFxRates, useOriginIndex, useProjectDrift, useSurveys, useSurveyItems, useBuySignals } from '@/hooks/useMarketLab'
import { indexConfidence } from '@/lib/confidence'
import { ConfidenceChip } from '@/components/market/ConfidenceChip'
import { formatCurrency, formatCurrencyCompact } from '@/lib/utils'

const ym = (d: string) => d.slice(0, 7)
const monthName = (m: string, opts: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' }) =>
  new Date(`${m}-01T00:00:00`).toLocaleDateString('en-GB', opts)
function shiftMonth(m: string, by: number) {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(Date.UTC(y, mo - 1 + by, 1))
  return d.toISOString().slice(0, 7)
}
const signed = (v: number, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(digits)}%`
const CATEGORY_LABEL = (c: string) => c === 'not_categorised' ? 'Not categorised' : c.charAt(0).toUpperCase() + c.slice(1)

/**
 * One printable page per month: where prices went, what that did to our
 * projects and what we could have saved. Linked from the notification sent
 * on the 1st (market_monthly_run, migration 599).
 */
export default function MarketReportPage() {
  const [params, setParams] = useSearchParams()
  const [lastMonth] = useState(() => shiftMonth(new Date().toISOString().slice(0, 7), -1))
  const month = /^\d{4}-\d{2}$/.test(params.get('month') ?? '') ? params.get('month')! : lastMonth
  const prev = shiftMonth(month, -1)

  const { data: index = [], isLoading: loadingIndex } = useCategoryIndex(13)
  const { data: origin = [] } = useOriginIndex(13)
  const { data: fx = [] } = useFxRates()
  const { data: notes = [] } = useIndexNotes()
  const { data: drift = [], isLoading: loadingDrift } = useProjectDrift()
  const { data: compare = [] } = useVendorCompare()
  const { data: latest = [] } = useLatestPrices()
  const { data: spend = [] } = useItemSpend()
  const { data: lineChecks = [] } = useOrderLineChecks()
  const { data: jumps = [] } = usePriceJumps()
  const { data: signals = [] } = useBuySignals()
  const { data: surveys = [] } = useSurveys()
  const survey = surveys.find(s => ym(s.month) === month)
  const { data: surveyItems = [] } = useSurveyItems(survey?.id)

  const at = (cat: string, m: string) => index.find(r => r.category === cat && ym(r.month) === m)
  const all = at('all', month)
  const allPrev = at('all', prev)
  const change = all && allPrev ? (all.index_value / allPrev.index_value - 1) * 100 : null

  const movers = [...new Set(index.map(r => r.category))].filter(c => c !== 'all')
    .map(c => {
      const a = index.find(r => r.category === c && ym(r.month) === month)
      const b = index.find(r => r.category === c && ym(r.month) === prev)
      return a && b ? { category: c, value: a.index_value, items: a.items, change: (a.index_value / b.index_value - 1) * 100 } : null
    }).filter((x): x is NonNullable<typeof x> => !!x && x.items >= 5).sort((x, y) => Math.abs(y.change) - Math.abs(x.change)).slice(0, 6)

  const originRows = (['imported', 'local'] as const).map(o => {
    const a = origin.find(r => r.origin === o && ym(r.month) === month)
    const b = origin.find(r => r.origin === o && ym(r.month) === prev)
    return { origin: o, a, change: a && b ? (a.index_value / b.index_value - 1) * 100 : null }
  })
  const fxNow = fx.find(r => ym(r.month) === month)
  const fxPrev = fx.find(r => ym(r.month) === prev)

  const openDrift = drift.filter(r => r.is_open)
  const driftTotal = openDrift.reduce((t, r) => ({ spend: t.spend + r.spend, extra: t.extra + r.extra }), { spend: 0, extra: 0 })
  const driftTop = [...openDrift].sort((a, b) => Math.abs(b.extra) - Math.abs(a.extra)).slice(0, 5)

  const overpaid = compare.reduce((s, r) => s + r.overpaid_180d, 0)
  const overpaidTop = compare.filter(r => r.overpaid_180d > 0).slice(0, 5)

  const keyIds = new Set(spend.filter(s => s.is_key).map(s => s.stock_item_id))
  const itemMoves = latest
    .filter(r => keyIds.has(r.stock_item_id) && r.change_vs_previous_pct != null && r.display_price_sourced_at && ym(r.display_price_sourced_at) === month)
    .sort((a, b) => Math.abs(b.change_vs_previous_pct!) - Math.abs(a.change_vs_previous_pct!)).slice(0, 8)

  const monthNotes = notes.filter(n => ym(n.month) === month)
  const surveyDone = surveyItems.filter(i => i.vendors >= 3).length
  const readySignals = signals.filter(s => s.signal !== 'not_enough')

  const months = [...new Set(index.filter(r => r.category === 'all').map(r => ym(r.month)))].sort().reverse()

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <Link to="/procurement/market-trends" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand">
          <ArrowLeft className="h-3.5 w-3.5" /> Market Trends
        </Link>
        <div className="flex items-center gap-2">
          <select value={month} onChange={e => setParams({ month: e.target.value })} aria-label="Month"
            className="rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            {(months.includes(month) ? months : [month, ...months]).map(m => <option key={m} value={m}>{monthName(m)}</option>)}
          </select>
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white">
            <Printer className="h-3.5 w-3.5" /> Print
          </button>
        </div>
      </div>

      <article className="space-y-6 rounded-xl border bg-white p-5 text-slate-800 shadow-sm dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 sm:p-8 print:border-0 print:p-0 print:shadow-none print:dark:bg-white print:dark:text-black">
        <header className="border-b pb-4 dark:border-slate-700">
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-brand"><FileBarChart className="h-3.5 w-3.5" /> Market report</p>
          <h1 className="mt-1 text-2xl font-bold">{monthName(month)}</h1>
          {loadingIndex ? <div className="mt-2 h-5 w-2/3 rounded shimmer" /> : (
            <p className="mt-2 text-base leading-relaxed text-slate-700 dark:text-slate-200">
              {all ? (
                <>Material prices stood at <b>{all.index_value.toFixed(1)}</b> against their usual level (100)
                  {change != null && <>, <b className={change > 0 ? 'text-red-600 dark:text-red-400' : change < 0 ? 'text-emerald-700 dark:text-emerald-400' : ''}>{signed(change)}</b> on {monthName(prev, { month: 'long' })}</>}.
                  {' '}<ConfidenceChip level={indexConfidence(all.items)} detail={`${all.items} items`} />
                </>
              ) : <>Not enough prices in {monthName(month, { month: 'long' })} to measure the market.</>}
            </p>
          )}
        </header>

        <Section title="By category" note="Categories with 5 or more items priced in both months, biggest moves first.">
          {movers.length === 0 ? <Empty>Not enough prices in both months yet.</Empty> : (
            <Table head={['Category', 'Level', `vs ${monthName(prev, { month: 'short' })}`, 'Items']}
              rows={movers.map(m => [CATEGORY_LABEL(m.category), m.value.toFixed(1), <Move key="c" v={m.change} />, String(m.items)])} />
          )}
        </Section>

        <Section title="What drives it" note="Imported against local items, and the birr–dollar rate entered on Market Trends.">
          <div className="grid gap-2 sm:grid-cols-3">
            {originRows.map(o => (
              <Fact key={o.origin} label={o.origin === 'imported' ? 'Imported items' : 'Local items'}
                value={o.a ? o.a.index_value.toFixed(1) : '—'}
                sub={o.a ? <>{o.change != null ? <Move v={o.change} /> : 'first month'} · {o.a.items} items</> : 'tag items as imported or local'} />
            ))}
            <Fact label="Birr per US dollar" value={fxNow ? fxNow.usd_etb.toFixed(2) : '—'}
              sub={fxNow && fxPrev ? <Move v={(fxNow.usd_etb / fxPrev.usd_etb - 1) * 100} /> : 'not entered for this month'} />
          </div>
        </Section>

        <Section title="Our projects" note="Open projects: what price moves since each started have cost on what was bought.">
          {loadingDrift ? <div className="h-20 rounded shimmer" /> : openDrift.length === 0 ? <Empty>No open project has bought priced items.</Empty> : (
            <>
              <p className="mb-2 text-sm">
                Across {openDrift.length} open projects, {formatCurrencyCompact(driftTotal.spend)} was bought; price moves {driftTotal.extra >= 0 ? 'added' : 'saved'}{' '}
                <b className={driftTotal.extra > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>{formatCurrencyCompact(Math.abs(driftTotal.extra))}</b>.
              </p>
              <Table head={['Project', 'Bought', 'Price moves cost']}
                rows={driftTop.map(r => [r.project_name, formatCurrencyCompact(r.spend),
                  <span key="x" className={r.extra > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>
                    {r.extra > 0 ? '+' : '−'}{formatCurrencyCompact(Math.abs(r.extra))}{r.extra_pct != null ? ` (${signed(r.extra_pct)})` : ''}
                  </span>])} />
              <MoreLink to="/procurement/project-exposure">All projects</MoreLink>
            </>
          )}
        </Section>

        <Section title="Where we paid more than we had to" note="Last 6 months: each buy against the cheapest other vendor's price within 45 days.">
          {overpaidTop.length === 0 ? <Empty>No item bought from two or more vendors cost more than the cheapest.</Empty> : (
            <>
              <p className="mb-2 text-sm">Buying from the cheapest vendor we already knew would have saved <b>{formatCurrencyCompact(overpaid)}</b>.</p>
              <Table head={['Item', 'Paid over', 'Cheapest was']}
                rows={overpaidTop.map(r => [r.item_name, formatCurrencyCompact(r.overpaid_180d), `${formatCurrency(r.best_price)} · ${r.best_vendor_name ?? '—'}`])} />
            </>
          )}
        </Section>

        <Section title="Biggest item moves" note={`Key items whose latest price was set in ${monthName(month, { month: 'long' })}, against the price before it.`}>
          {itemMoves.length === 0 ? <Empty>No key item changed price this month.</Empty> : (
            <Table head={['Item', 'Now', 'Change']}
              rows={itemMoves.map(r => [r.item_name, `${formatCurrency(r.display_price ?? 0)} / ${r.unit}`, <Move key="m" v={r.change_vs_previous_pct!} />])} />
          )}
        </Section>

        <Section title="Buy or wait" note="Needs 9 months of prices per item.">
          {readySignals.length === 0
            ? <Empty>Not enough history yet. {signals.length ? `The first items are ready around ${[...signals].sort((a, b) => a.ready_on.localeCompare(b.ready_on))[0].ready_on.slice(0, 7)}.` : ''}</Empty>
            : <Table head={['Item', 'Signal', 'Why']} rows={readySignals.slice(0, 8).map(s => [s.item_name, s.signal === 'stock_up' ? 'Stock up' : s.signal === 'wait' ? 'Wait' : 'Buy as needed', s.reason])} />}
        </Section>

        <Section title="What happened" note="Notes the team pinned to this month on the price index.">
          {monthNotes.length === 0 ? <Empty>No notes for this month.</Empty> : (
            <ul className="space-y-1.5 text-sm">
              {monthNotes.map(n => <li key={n.id}>• {n.body} <span className="text-xs text-slate-500">— {n.created_by_name ?? 'someone'}</span></li>)}
            </ul>
          )}
        </Section>

        <Section title="How good is the data">
          <div className="grid gap-2 sm:grid-cols-3">
            <Fact label="Price survey" value={survey ? `${surveyDone} of ${surveyItems.length}` : '—'} sub={survey ? 'items with 3+ vendors' : 'no survey this month'} />
            <Fact label="Order lines to check" value={String(lineChecks.length)} sub="price or quantity looks off" />
            <Fact label="Price jumps to check" value={String(jumps.length)} sub="held out of the trends" />
          </div>
        </Section>
      </article>
    </div>
  )
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="break-inside-avoid">
      <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200 print:text-black">{title}</h2>
      {note && <p className="mb-2 text-xs text-slate-500 dark:text-slate-400">{note}</p>}
      {children}
    </section>
  )
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="border-b text-xs text-slate-500 dark:border-slate-700">
          {head.map((h, i) => <th key={h} className={`py-1.5 font-medium ${i === 0 ? 'text-left' : 'text-right'}`}>{h}</th>)}
        </tr></thead>
        <tbody className="divide-y dark:divide-slate-700">
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => <td key={j} className={`py-1.5 ${j === 0 ? 'max-w-[320px] truncate pr-3' : 'whitespace-nowrap pl-3 text-right tabular-nums'}`}>{c}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Fact({ label, value, sub }: { label: string; value: string; sub: ReactNode }) {
  return (
    <div className="rounded-lg border px-3 py-2 dark:border-slate-700">
      <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
      <p className="text-lg font-bold tabular-nums">{value}</p>
      <p className="text-[11px] text-slate-500 dark:text-slate-400">{sub}</p>
    </div>
  )
}

function Move({ v }: { v: number }) {
  return <span className={Math.abs(v) < 0.5 ? 'text-slate-500' : v > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>{signed(v)}</span>
}

const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-slate-500 dark:text-slate-400">{children}</p>
const MoreLink = ({ to, children }: { to: string; children: ReactNode }) => (
  <Link to={to} className="mt-2 inline-block text-xs font-medium text-brand print:hidden">{children} →</Link>
)
