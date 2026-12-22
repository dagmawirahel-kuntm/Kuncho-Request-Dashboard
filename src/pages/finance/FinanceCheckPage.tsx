// Finance check (555): nine numbers finance reviews every Monday, each
// showing where the books drift from what happened. Every card's number is
// the sum or count of its own list (finance_check_list), so opening a card
// always shows exactly what made the number. A snapshot is saved each Monday
// (pg_cron, and on the first visit of the week) for the week-on-week arrow.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownRight, ArrowUpRight, Gauge, Minus, Search, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { ExportButton } from '@/components/shared/ExportButton'
import { downloadXlsxSheets, fileDate } from '@/lib/xlsxExport'
import { formatCurrency, formatCurrencyCompact, formatDate, formatDateGC } from '@/lib/utils'

type Key = 'waiting_ledger' | 'confirmed_ledgers' | 'no_project' | 'awaiting_30d' | 'failed_postings'
  | 'paid_ahead' | 'labour_no_payee' | 'approvals_7d' | 'receivables_30d'
type Tone = 'red' | 'amber' | 'green'

interface Metric {
  key: Key; value: number; item_count: number; oldest_days: number | null; extra: number | null
  prev_value: number | null; prev_count: number | null; prev_week: string | null
}
interface ListRow { ref_date: string | null; reference: string | null; link: string | null; party: string | null; detail: string | null; amount: number | null; age_days: number | null; struck?: boolean | null }

interface CardDef {
  key: Key
  group: 1 | 2
  title: string
  owner: string
  target: string
  // What the big number is: money, a share, or a count of items.
  shows: 'money' | 'percent' | 'count'
  // Which way is better, for the arrow's colour.
  better: 'down' | 'up'
  sub: (m: Metric) => string
  tone: (m: Metric) => Tone
  listTitle: string
  // Where the work on these items is done.
  goTo?: { to: string; label: string }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`

const CARDS: CardDef[] = [
  {
    key: 'waiting_ledger', group: 1, title: 'Received goods waiting for a ledger', owner: 'Bookkeeper · daily',
    target: 'Nothing older than 3 days', shows: 'money', better: 'down',
    sub: m => m.item_count ? `${plural(m.item_count, 'line')} · oldest ${m.oldest_days} days · on no project’s P&L until set` : 'Nothing waiting',
    tone: m => !m.item_count ? 'green' : (m.oldest_days ?? 0) > 3 ? 'red' : 'amber',
    listTitle: 'Received lines whose item has no ledger', goTo: { to: '/finance/item-ledgers', label: 'Set ledgers in Item Ledgers' },
  },
  {
    key: 'confirmed_ledgers', group: 1, title: 'Received value with a confirmed ledger', owner: 'Finance · weekly',
    target: 'Up every week, largest items first', shows: 'percent', better: 'up',
    sub: m => `${formatCurrencyCompact((m.extra ?? 0) * m.value / 100)} of ${formatCurrencyCompact(m.extra ?? 0)} received this year · ${plural(m.item_count, 'item')} still a guess`,
    tone: m => m.value >= 95 ? 'green' : 'amber',
    listTitle: 'Items whose ledger finance has not confirmed', goTo: { to: '/finance/item-ledgers', label: 'Confirm in Item Ledgers' },
  },
  {
    key: 'no_project', group: 1, title: 'Materials booked with no project', owner: 'Finance · weekly',
    target: 'Zero new each month', shows: 'money', better: 'down',
    sub: m => `Last 30 days · ${formatCurrencyCompact(m.extra ?? 0)} this fiscal year`,
    tone: m => m.value > 0 ? 'red' : 'green',
    listTitle: 'Material cost on no project, this fiscal year',
  },
  {
    key: 'awaiting_30d', group: 1, title: 'Billed over 30 days, goods not received', owner: 'Procurement · weekly',
    target: 'Each has a GRN or a chase date', shows: 'money', better: 'down',
    sub: m => m.item_count ? `${plural(m.item_count, 'purchase order')} · GRN missing or vendor late` : 'None',
    tone: m => m.item_count ? 'red' : 'green',
    listTitle: 'Purchase orders billed over 30 days ago, goods not received', goTo: { to: '/receiving', label: 'Open Receiving' },
  },
  {
    key: 'failed_postings', group: 1, title: 'Documents the books could not post', owner: 'Bookkeeper · daily',
    target: 'Zero', shows: 'count', better: 'down',
    sub: m => m.item_count ? 'Bills, sales and cash advances missing from the ledger' : 'Everything posted',
    tone: m => m.item_count ? 'red' : 'green',
    listTitle: 'Documents waiting to be posted, with the reason',
  },
  {
    key: 'paid_ahead', group: 2, title: 'Paid ahead, goods not received', owner: 'Finance · weekly',
    target: 'No new advance to a vendor who still owes goods', shows: 'money', better: 'down',
    sub: m => m.item_count ? `${plural(m.item_count, 'purchase order')} · cash out, nothing to show yet` : 'None',
    tone: m => m.value > 0 ? 'amber' : 'green',
    listTitle: 'Purchase orders paid ahead, goods not received', goTo: { to: '/receiving', label: 'Open Receiving' },
  },
  {
    key: 'labour_no_payee', group: 2, title: 'Labour bills with no named payee', owner: 'Bookkeeper · daily',
    target: 'Zero · no payee, no approval', shows: 'count', better: 'down',
    sub: m => m.item_count ? `${formatCurrencyCompact(m.value)} · pending or approved, not yet paid` : 'Every labour bill names its payee',
    tone: m => m.item_count ? 'red' : 'green',
    listTitle: 'Labour bills with no vendor, payee name or staff member', goTo: { to: '/expenses/approvals', label: 'Open Bills to Approve' },
  },
  {
    key: 'approvals_7d', group: 2, title: 'Bills waiting for approval over 7 days', owner: 'Finance · daily',
    target: 'Nothing older than 7 days', shows: 'count', better: 'down',
    sub: m => m.item_count ? `${formatCurrencyCompact(m.value)} hidden from the P&L · oldest ${m.oldest_days} days` : 'Approvals are current',
    tone: m => m.item_count ? 'red' : 'green',
    listTitle: 'Bills waiting for approval over 7 days', goTo: { to: '/expenses/approvals', label: 'Open Bills to Approve' },
  },
  {
    key: 'receivables_30d', group: 2, title: 'Invoices unpaid over 30 days', owner: 'Finance · weekly',
    target: 'Every one chased; payments received recorded', shows: 'money', better: 'down',
    sub: m => m.item_count ? `${plural(m.item_count, 'invoice')} · oldest ${m.oldest_days} days · record any already paid` : 'None',
    tone: m => m.value > 0 ? 'red' : 'green',
    listTitle: 'Invoices unpaid over 30 days', goTo: { to: '/invoices', label: 'Open Invoices' },
  },
]

const TONE: Record<Tone, { chip: string; dot: string; label: string }> = {
  red: { chip: 'bg-red-50 text-red-800 dark:bg-red-900/30 dark:text-red-300', dot: 'bg-red-600', label: 'Needs attention' },
  amber: { chip: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300', dot: 'bg-amber-500', label: 'To watch' },
  green: { chip: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300', dot: 'bg-emerald-600', label: 'On target' },
}

const bigNumber = (c: CardDef, m: Metric) =>
  c.shows === 'percent' ? `${Number(m.value).toFixed(1)}%` : c.shows === 'count' ? m.item_count.toLocaleString() : formatCurrencyCompact(m.value)
const exactNumber = (c: CardDef, m: Metric) =>
  c.shows === 'percent' ? `${Number(m.value).toFixed(1)}%` : c.shows === 'count' ? plural(m.item_count, 'item') : formatCurrency(m.value)

function Trend({ card, m }: { card: CardDef; m: Metric }) {
  if (m.prev_week == null) return <span className="text-xs text-slate-400">No earlier week yet</span>
  const now = card.shows === 'count' ? m.item_count : Number(m.value)
  const before = card.shows === 'count' ? Number(m.prev_count ?? 0) : Number(m.prev_value ?? 0)
  const diff = now - before
  if (Math.abs(diff) < 0.005) {
    return <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400"><Minus className="h-3.5 w-3.5" /> Same as week of {formatDateGC(m.prev_week)}</span>
  }
  const good = card.better === 'down' ? diff < 0 : diff > 0
  const Icon = diff > 0 ? ArrowUpRight : ArrowDownRight
  const text = card.shows === 'percent' ? `${Math.abs(diff).toFixed(1)} points`
    : card.shows === 'count' ? plural(Math.abs(diff), 'item') : formatCurrencyCompact(Math.abs(diff))
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${good ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'}`}>
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {diff > 0 ? 'Up' : 'Down'} {text} on week of {formatDateGC(m.prev_week)}
    </span>
  )
}

function ListModal({ card, metric, onClose }: { card: CardDef; metric: Metric; onClose: () => void }) {
  const [q, setQ] = useState('')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['finance-check-list', card.key],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('finance_check_list', { p_key: card.key })
      if (error) throw error
      return (data ?? []) as ListRow[]
    },
  })
  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return t ? rows.filter(r => [r.reference, r.party, r.detail].some(v => v?.toLowerCase().includes(t))) : rows
  }, [rows, q])
  // Struck rows (bought in bulk for projects, already moved onto them) are
  // shown for reference only: never in the total.
  const total = shown.reduce((s, r) => s + (r.struck ? 0 : Number(r.amount ?? 0)), 0)
  const struckCount = shown.filter(r => r.struck).length

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={card.listTitle} onClick={e => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-800">
        <div className="flex items-start justify-between gap-4 border-b px-5 py-4 dark:border-slate-700">
          <div>
            <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{card.title}</p>
            <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">{card.listTitle}</h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Card shows {exactNumber(card, metric)}{card.key === 'no_project' ? ' (last 30 days); this list is the whole fiscal year' : ''}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {card.goTo && <Link to={card.goTo.to} className="text-xs font-medium text-brand hover:underline">{card.goTo.label} →</Link>}
            <button onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
          </div>
        </div>
        {rows.length > 8 && (
          <div className="border-b px-5 py-2.5 dark:border-slate-700">
            <label className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm dark:border-slate-600">
              <Search className="h-3.5 w-3.5 text-slate-400" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a code, vendor, project or item"
                className="w-full bg-transparent outline-none placeholder:text-slate-400 dark:text-slate-100" />
            </label>
          </div>
        )}
        <div className="flex-1 overflow-auto">
          {isLoading && <p className="px-5 py-8 text-center text-sm text-slate-400">Loading…</p>}
          {error && <p className="px-5 py-8 text-center text-sm text-red-600">Couldn’t load this list: {(error as Error).message}</p>}
          {!isLoading && !error && shown.length === 0 && <p className="px-5 py-8 text-center text-sm text-slate-400">{q ? 'Nothing matches' : 'Nothing here'}</p>}
          {shown.length > 0 && (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 text-left text-xs text-slate-500 dark:bg-slate-900 dark:text-slate-400">
                <tr>
                  <th className="px-5 py-2 font-medium">Date</th>
                  <th className="px-3 py-2 font-medium">Reference</th>
                  <th className="px-3 py-2 font-medium">Who / where</th>
                  <th className="px-3 py-2 font-medium">Detail</th>
                  <th className="px-3 py-2 text-right font-medium">Days</th>
                  <th className="px-5 py-2 text-right font-medium">Amount (ETB)</th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-700/60">
                {shown.map((r, i) => (
                  <tr key={i} title={r.struck ? 'Bought in bulk for projects and already moved onto them: not counted' : undefined}
                    className={`align-top ${r.struck ? 'text-slate-400 line-through opacity-60 dark:text-slate-500' : 'text-slate-700 dark:text-slate-200'}`}>
                    <td className="whitespace-nowrap px-5 py-2 text-xs text-slate-500">{formatDateGC(r.ref_date)}</td>
                    <td className="px-3 py-2 font-medium">
                      {r.link ? <Link to={r.link} className="text-brand hover:underline">{r.reference ?? '—'}</Link> : (r.reference ?? '—')}
                    </td>
                    <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{r.party ?? '—'}</td>
                    <td className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">{r.detail}</td>
                    <td className="px-3 py-2 text-right text-xs tabular-nums text-slate-500">{r.age_days ?? ''}</td>
                    <td className="whitespace-nowrap px-5 py-2 text-right tabular-nums">{r.amount == null ? '—' : formatCurrency(Number(r.amount)).replace('ETB', '').trim()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="flex items-center justify-between border-t px-5 py-2.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <span>
            {q ? `${shown.length} of ${rows.length}` : plural(shown.length, 'row')}
            {struckCount > 0 && <> · <span className="line-through">{struckCount}</span> struck through: bought in bulk for projects, already moved onto them, not counted</>}
          </span>
          <span className="font-semibold tabular-nums text-slate-700 dark:text-slate-200">Total {formatCurrency(total)}</span>
        </div>
      </div>
    </div>
  )
}

export default function FinanceCheckPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [open, setOpen] = useState<Key | null>(null)
  const [saving, setSaving] = useState(false)

  const { data: metrics = [], isLoading, error } = useQuery({
    queryKey: ['finance-check'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('finance_check_metrics')
      if (error) throw error
      return ((data ?? []) as Metric[]).map(m => ({ ...m, value: Number(m.value ?? 0), item_count: Number(m.item_count ?? 0) }))
    },
  })

  // The week's snapshot, if Monday's scheduled one didn't run: saved once,
  // on the first visit of the week; it never overwrites one already saved.
  useEffect(() => {
    supabase.rpc('save_finance_check_snapshot', { p_overwrite: false }).then(() => undefined, () => undefined)
  }, [])

  const byKey = useMemo(() => new Map(metrics.map(m => [m.key, m])), [metrics])
  const tones = CARDS.map(c => { const m = byKey.get(c.key); return m ? c.tone(m) : null })
  const count = (t: Tone) => tones.filter(x => x === t).length

  async function saveSnapshot() {
    setSaving(true)
    const { error } = await supabase.rpc('save_finance_check_snapshot', { p_overwrite: true })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    toast('This week’s numbers saved', 'success')
    qc.invalidateQueries({ queryKey: ['finance-check'] })
  }

  async function exportWorkbook() {
    const lists = await Promise.all(CARDS.map(async c => {
      const { data, error } = await supabase.rpc('finance_check_list', { p_key: c.key })
      if (error) throw error
      return { card: c, rows: (data ?? []) as ListRow[] }
    }))
    await downloadXlsxSheets(`Finance check ${fileDate()}`, [
      {
        name: 'Summary',
        rows: CARDS.map(c => ({ c, m: byKey.get(c.key) })).filter(x => x.m),
        columns: [
          { header: 'Measure', value: (x: { c: CardDef }) => x.c.title, width: 42 },
          { header: 'Status', value: (x: { c: CardDef; m?: Metric }) => TONE[x.c.tone(x.m!)].label, width: 16 },
          { header: 'Amount or share', value: (x: { c: CardDef; m?: Metric }) => x.c.shows === 'count' ? null : Number(x.m!.value), kind: 'money', width: 16 },
          { header: 'Items', value: (x: { m?: Metric }) => x.m!.item_count, kind: 'number', width: 8 },
          { header: 'Oldest (days)', value: (x: { m?: Metric }) => x.m!.oldest_days, kind: 'number', width: 12 },
          { header: 'Target', value: (x: { c: CardDef }) => x.c.target, width: 40 },
          { header: 'Owner', value: (x: { c: CardDef }) => x.c.owner, width: 20 },
        ],
      },
      ...lists.map(({ card, rows }) => ({
        name: card.title.slice(0, 31),
        rows,
        columns: [
          { header: 'Date', value: (r: ListRow) => r.ref_date, kind: 'date' as const, width: 13 },
          { header: 'Reference', value: (r: ListRow) => r.reference, width: 22 },
          { header: 'Who / where', value: (r: ListRow) => r.party, width: 30 },
          { header: 'Detail', value: (r: ListRow) => r.detail, width: 60 },
          { header: 'Days', value: (r: ListRow) => r.age_days, kind: 'number' as const, width: 8 },
          { header: 'Amount (ETB)', value: (r: ListRow) => r.amount, kind: 'money' as const, width: 16 },
          ...(rows.some(r => r.struck)
            ? [{ header: 'Counted', value: (r: ListRow) => r.struck ? 'No: moved onto its projects' : 'Yes', width: 28 }]
            : []),
        ],
      })),
    ])
  }

  const today = new Date().toISOString().slice(0, 10)
  const openCard = open ? CARDS.find(c => c.key === open) : null
  const openMetric = open ? byKey.get(open) : undefined

  const card = (c: CardDef) => {
    const m = byKey.get(c.key)
    if (!m) return null
    const tone = TONE[c.tone(m)]
    return (
      <article key={c.key} className="flex flex-col gap-2 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="flex items-center justify-between gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold ${tone.chip}`}>
            <span className={`h-2 w-2 rounded-full ${tone.dot}`} aria-hidden="true" />{tone.label}
          </span>
          <span className="text-xs text-slate-500 dark:text-slate-400">{c.owner}</span>
        </div>
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200">{c.title}</h3>
        <p className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-50" title={exactNumber(c, m)}>{bigNumber(c, m)}</p>
        {c.shows === 'percent' && (
          <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-700" role="img" aria-label={`${m.value}% confirmed`}>
            <div className="h-1.5 rounded-full bg-amber-500" style={{ width: `${Math.max(1, Math.min(100, m.value))}%` }} />
          </div>
        )}
        <p className="text-[13px] text-slate-600 dark:text-slate-300">{c.sub(m)}</p>
        <p className="text-xs text-slate-500 dark:text-slate-400">Target: {c.target}</p>
        <Trend card={c} m={m} />
        <button type="button" onClick={() => setOpen(c.key)}
          className="mt-auto self-start pt-1 text-[13px] font-semibold text-slate-800 hover:text-brand hover:underline dark:text-slate-100">
          See the list →
        </button>
      </article>
    )
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-800 dark:text-slate-100"><Gauge className="h-5 w-5 text-brand" /> Finance check</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Monday review · {formatDate(today)} · nine numbers that show where the books drift from what happened
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ExportButton onExport={exportWorkbook} label="Export to Excel" disabled={!metrics.length} title="The summary and all nine lists, one sheet each" />
          <button type="button" onClick={saveSnapshot} disabled={saving || !metrics.length}
            className="btn-primary rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-60">
            {saving ? 'Saving…' : 'Save this week’s numbers'}
          </button>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-300">
          The finance check didn’t load: {(error as Error).message}
        </p>
      )}
      {isLoading && <p className="text-sm text-slate-400">Working out this week’s numbers…</p>}

      {metrics.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-white px-4 py-3 text-sm shadow-sm dark:border-slate-700 dark:bg-slate-800">
            {(['red', 'amber', 'green'] as Tone[]).map(t => (
              <span key={t} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold ${TONE[t].chip}`}>
                <span className={`h-2 w-2 rounded-full ${TONE[t].dot}`} aria-hidden="true" />
                {count(t)} {t === 'red' ? 'need attention' : t === 'amber' ? 'to watch' : 'on target'}
              </span>
            ))}
            <span className="ml-auto text-xs text-slate-500 dark:text-slate-400">
              {metrics[0]?.prev_week ? `Arrows compare with the week of ${formatDateGC(metrics[0].prev_week)}` : 'Arrows start once a second week is saved (every Monday, automatically)'}
            </span>
          </div>

          <section className="space-y-2">
            <h2 className="text-sm font-bold text-slate-700 dark:text-slate-200">Is project cost complete and on the right project?</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{CARDS.filter(c => c.group === 1).map(card)}</div>
          </section>
          <section className="space-y-2">
            <h2 className="text-sm font-bold text-slate-700 dark:text-slate-200">Is cash safe?</h2>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{CARDS.filter(c => c.group === 2).map(card)}</div>
          </section>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Each number is worked out from the ledger when the page opens, and its list shows exactly what made it. This week’s numbers are saved every Monday morning for the arrows.
          </p>
        </>
      )}

      {openCard && openMetric && <ListModal card={openCard} metric={openMetric} onClose={() => setOpen(null)} />}
    </div>
  )
}
