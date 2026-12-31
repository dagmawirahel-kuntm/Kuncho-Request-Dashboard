import { useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Plus, Search, Table2, Waypoints } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useUserProfiles } from '@/hooks/useLookups'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import { useBucketOwners } from '@/lib/buckets'
import { formatCurrency, formatCurrencyCompact } from '@/lib/utils'
import { EXPENSE_TYPE_THEME } from '@/lib/expenseTypeTheme'
import { useApprovalQueue } from '@/lib/expenseQuality'
import { Segmented } from '@/components/shared/Segmented'
import { LoadingRows } from '@/components/shared/LoadingRows'
import { PaymentRequestCard, type CardContext } from '@/components/expenses/PaymentRequestCard'
import {
  isPending, isRejected, needOf, stepOf, useLatestQuestions, usePaymentRequests, waitedDays, type PaymentRequest,
} from '@/lib/paymentRequests'
import { ExpenseRecords } from './ExpenseRecords'
import type { ExpenseType } from '@/types/database'

// Payment Requests: "where is my money?" Each request on a four-step line
// (raised, approved, sent, paid) with what it waits for, and what only the
// requester can clear (a missing project, a question) done on the card.
// Finance decides on Bills to Approve (/expenses/approvals), not here.

type Filter = 'open' | 'you' | 'sent' | 'paid' | 'rejected' | 'every'
const PAGE = 20

export default function ExpensesPage() {
  const { role, user, isOpsManager } = useAuth()
  const me = user?.id ?? null
  const [params, setParams] = useSearchParams()
  const finance = role === 'admin' || role === 'executive' || role === 'finance'
  // The operations manager reads every project's costs (447).
  const seesAll = finance || isOpsManager
  const canCreate = role !== 'procurement_officer'

  // The view lives in the address, so Back from a request lands on the same one.
  const asked = params.get('view')
  const view: 'mine' | 'all' | 'records' = asked === 'records' && finance ? 'records'
    : asked === 'mine' || !seesAll ? 'mine' : 'all'
  const show = (v: string) => setParams({ view: v }, { replace: true })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Payment Requests</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Ask for something to be paid, and see how far it has got.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {seesAll && (
            <Segmented ariaLabel="Whose requests" value={view === 'mine' ? 'mine' : 'all'} onChange={show}
              options={[{ value: 'mine', label: 'Mine' }, { value: 'all', label: 'Everyone’s' }]} />
          )}
          {canCreate && (
            <Link to="/expenses/new" className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand/90">
              <Plus className="h-4 w-4" /> New request
            </Link>
          )}
        </div>
      </div>

      {finance && view !== 'mine' && (
        <Segmented size="sm" ariaLabel="How to show them" value={view} onChange={show}
          options={[{ value: 'all', label: 'Step by step', icon: Waypoints }, { value: 'records', label: 'All records', icon: Table2 }]} />
      )}
      {view === 'records' ? <ExpenseRecords /> : <Requests key={view} scope={view} me={me} finance={finance} onRecords={() => show('records')} />}
    </div>
  )
}

const sum = (rows: PaymentRequest[]) => rows.reduce((s, r) => s + Number(r.amount_etb ?? 0), 0)

function Requests({ scope, me, finance, onRecords }: { scope: 'mine' | 'all'; me: string | null; finance: boolean; onRecords: () => void }) {
  const { role, isOpsManager } = useAuth()
  const { data: rows = [], isLoading, error } = usePaymentRequests(scope, me)
  const { data: queue = [], isLoading: queueLoading } = useApprovalQueue()
  const { data: questions } = useLatestQuestions()
  const { data: owners } = useBucketOwners()
  const { data: people = [] } = useUserProfiles()
  // Pinned once: waits are in whole days, so they shouldn't shift on a re-render.
  const [now] = useState(() => Date.now())
  const [filter, setFilter] = useState<Filter>('open')
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [shownCount, setShownCount] = useState(PAGE)
  useScrollMemory(`payment-requests:${scope}`, !isLoading)

  const ctx = useMemo(() => {
    const issues = new Map(queue.map(r => [r.id, r.issues]))
    const names = new Map((people as { id: string; full_name: string | null }[]).map(p => [p.id, p.full_name]))
    return new Map(rows.map((r): [string, CardContext] => {
      const by = r.purchaser_user_id ?? r.bundle?.procurement_officer_id ?? null
      const question = questions?.get(r.id)
      const owner = r.project_id ? owners?.get(r.project_id) : undefined
      return [r.id, {
        issues: issues.get(r.id), question, need: needOf(r, issues.get(r.id), question),
        ownerName: owner && owner.owner_id !== me ? owner.owner_name ?? 'the budget’s owner' : null,
        requester: by ? names.get(by) ?? null : null,
        mine: !!me && (r.purchaser_user_id === me || r.bundle?.procurement_officer_id === me),
      }]
    }))
  }, [rows, queue, questions, owners, people, me])
  const needs = (r: PaymentRequest) => !!ctx.get(r.id)?.need

  // The projects this person used lately, for the one-tap buttons.
  const suggested = useMemo(() => {
    const n = new Map<string, number>()
    for (const r of rows.filter(r => ctx.get(r.id)?.mine).slice(0, 40)) if (r.project_id) n.set(r.project_id, (n.get(r.project_id) ?? 0) + 1)
    return [...n].sort((a, b) => b[1] - a[1]).map(([id]) => id)
  }, [rows, ctx])

  const needle = q.trim().toLowerCase()
  const found = rows.filter(r => (!type || (r.expense_type ?? 'general') === type)
    && (!needle || `${r.expense_code ?? ''} ${r.item_service_description ?? ''} ${r.projects?.project_name ?? r.project_name ?? ''} ${r.vendors?.vendor_name ?? r.vendors_name ?? ''} ${ctx.get(r.id)?.requester ?? ''} ${r.bundle?.bundle_code ?? ''}`.toLowerCase().includes(needle)))
  const isOpen = (r: PaymentRequest) => !isRejected(r) && stepOf(r) < 3
  const sets: Record<Filter, PaymentRequest[]> = {
    open: found.filter(isOpen),
    you: found.filter(needs),
    sent: found.filter(r => stepOf(r) === 2),
    paid: found.filter(r => stepOf(r) === 3),
    rejected: found.filter(isRejected),
    every: found,
  }
  const list = [...sets[filter]]
  // Your own: what needs you first. Sent money by how long it has gone unconfirmed.
  if (scope === 'mine' && (filter === 'open' || filter === 'every')) list.sort((a, b) => Number(needs(b)) - Number(needs(a)))
  if (filter === 'you' || filter === 'sent') list.sort((a, b) => (waitedDays(b, now) ?? 0) - (waitedDays(a, now) ?? 0))

  const chips: [Filter, string][] = [
    ['open', 'Open'], ['you', scope === 'mine' ? 'Needs you' : 'Needs the requester'],
    ...(scope === 'all' || sets.sent.length ? [['sent', 'Sent, not confirmed'] as [Filter, string]] : []),
    ['paid', 'Paid'],
    ...(sets.rejected.length ? [['rejected', 'Not approved'] as [Filter, string]] : []),
    ['every', 'All'],
  ]
  const pick = (f: Filter) => { setFilter(f); setShownCount(PAGE) }
  const canPlaceAny = finance || isOpsManager || role === 'procurement_officer'

  if (error) return <p className="py-10 text-center text-sm text-red-600">Could not load the requests: {(error as Error).message}</p>
  if (isLoading || queueLoading) return <LoadingRows rows={5} />

  return (
    <div className="space-y-4">
      {scope === 'all' && <StageCards rows={rows} now={now} finance={finance} onSent={() => pick('sent')} onPaid={finance ? onRecords : () => pick('paid')} />}
      {scope === 'mine' && role === 'procurement_officer' && me && <MyOrders me={me} />}

      <div className="flex flex-wrap items-center gap-2">
        {chips.map(([k, label]) => {
          const on = filter === k
          const amber = k === 'you' && sets.you.length > 0
          return (
            <button key={k} type="button" aria-pressed={on} onClick={() => pick(k)}
              className={`min-h-9 rounded-full border px-3.5 text-sm font-medium ${on ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                : amber ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200'
                : 'bg-white text-slate-700 hover:border-slate-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'}`}>
              {label} · <span className="tabular-nums">{sets[k].length}</span>
            </button>
          )
        })}
        {rows.length > 8 && (
          <div className="flex w-full gap-2 sm:ml-auto sm:w-auto">
            <div className="relative min-w-0 flex-1 sm:w-60">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input value={q} onChange={e => { setQ(e.target.value); setShownCount(PAGE) }} placeholder="Search" aria-label="Search the requests"
                className="min-h-9 w-full rounded-lg border bg-white pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
            </div>
            <select value={type} onChange={e => { setType(e.target.value); setShownCount(PAGE) }} aria-label="Kind of expense"
              className="min-h-9 min-w-0 max-w-36 rounded-lg border bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
              <option value="">Every kind</option>
              {(Object.keys(EXPENSE_TYPE_THEME) as ExpenseType[]).map(t => <option key={t} value={t}>{EXPENSE_TYPE_THEME[t].label}</option>)}
            </select>
          </div>
        )}
      </div>

      {list.length === 0 ? (
        <p className="rounded-xl border bg-white px-4 py-12 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
          {needle || type ? 'Nothing matches.' : filter === 'you' ? 'Nothing needs you.' : rows.length === 0 ? 'You have not asked for a payment yet.' : 'Nothing here.'}
        </p>
      ) : (
        <div className="space-y-3">
          {list.slice(0, shownCount).map(r => {
            const x = ctx.get(r.id)!
            return <PaymentRequestCard key={r.id} r={r} x={x} now={now} suggested={suggested} canPlace={x.mine || canPlaceAny} />
          })}
          {list.length > shownCount && (
            <button type="button" onClick={() => setShownCount(n => n + PAGE)}
              className="min-h-10 w-full rounded-lg border bg-white text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
              Show more ({list.length - shownCount} left)
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** The four steps as totals, each opening where that step is worked. */
function StageCards({ rows, now, finance, onSent, onPaid }: { rows: PaymentRequest[]; now: number; finance: boolean; onSent: () => void; onPaid: () => void }) {
  const waiting = rows.filter(isPending)
  const approved = rows.filter(r => !isRejected(r) && stepOf(r) === 1)
  const sent = rows.filter(r => stepOf(r) === 2)
  const paid = rows.filter(r => r.payment_state === 'paid')
  const ahead = rows.filter(r => r.payment_state === 'advance')
  const old = waiting.filter(r => (waitedDays(r, now) ?? 0) >= 15).length
  // Money gone with no landing recorded: the one state that gets worse with age.
  const stale = sent.filter(r => (waitedDays(r, now) ?? 0) > 30)
  return (
    <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-4">
      <StageCard label="Waiting for approval" rows={waiting} note={old ? `${old} for over 2 weeks` : undefined} link="Open Bills to Approve" to={finance ? '/expenses/approvals' : undefined} />
      <StageCard label="Approved, to pay" rows={approved} link="Open Payments" to={finance ? '/finance/payments' : undefined} />
      <StageCard label="Sent, not confirmed" rows={sent} note={stale.length ? `${stale.length} sent over 30 days ago, ${formatCurrencyCompact(sum(stale))}` : undefined} link="See the oldest first" onClick={onSent} />
      <StageCard label="Paid" rows={paid} quiet={ahead.length ? `and ${ahead.length} paid ahead, ${formatCurrencyCompact(sum(ahead))}` : undefined} link={finance ? 'All records' : 'See them'} onClick={onPaid} />
    </div>
  )
}

function StageCard({ label, rows, note, quiet, link, to, onClick }: {
  label: string; rows: PaymentRequest[]; note?: string; quiet?: string; link: string; to?: string; onClick?: () => void
}) {
  const body: ReactNode = (
    <>
      <span className="text-sm font-medium text-slate-600 dark:text-slate-300">{label}</span>
      <span className="mt-1 flex flex-wrap items-baseline gap-x-2">
        <span className="text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{rows.length}</span>
        <span className="text-sm tabular-nums text-slate-600 dark:text-slate-300" title={formatCurrency(sum(rows))}>{formatCurrencyCompact(sum(rows))}</span>
      </span>
      {note && <span className="text-xs font-medium text-amber-700 dark:text-amber-400">{note}</span>}
      {quiet && <span className="text-xs text-slate-500 dark:text-slate-400">{quiet}</span>}
      {(to || onClick) && <span className="mt-auto inline-flex items-center gap-1 pt-2 text-sm font-medium text-brand">{link} <ArrowRight className="h-3.5 w-3.5" /></span>}
    </>
  )
  const cls = 'flex flex-col rounded-xl border bg-white p-3 sm:p-4 text-left dark:border-slate-700 dark:bg-slate-800'
  if (to) return <Link to={to} className={`${cls} hover:border-brand dark:hover:border-brand`}>{body}</Link>
  if (onClick) return <button type="button" onClick={onClick} className={`${cls} hover:border-brand dark:hover:border-brand`}>{body}</button>
  return <div className={cls}>{body}</div>
}

/** A purchase order has no bill until it is placed, so its officer's open ones are counted here. */
function MyOrders({ me }: { me: string }) {
  const { data = [] } = useQuery({
    queryKey: ['my-open-purchase-orders', me],
    queryFn: async () => {
      const { data, error } = await supabase.from('sourcing_bundles').select('id, status').eq('procurement_officer_id', me).in('status', ['drafting', 'submitted', 'approved'])
      if (error) throw error
      return (data ?? []) as { id: string; status: string }[]
    },
  })
  const n = (s: string) => data.filter(b => b.status === s).length
  const parts = [n('drafting') && `${n('drafting')} being drafted`, n('submitted') && `${n('submitted')} waiting for approval`, n('approved') && `${n('approved')} approved, to order`].filter(Boolean)
  if (!parts.length) return null
  return (
    <Link to="/sourcing" className="flex flex-wrap items-center gap-x-2 rounded-xl border bg-white px-4 py-3 text-sm text-slate-700 hover:border-brand dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
      <span className="font-semibold">Your purchase orders:</span> {parts.join(' · ')}
      <span className="ml-auto inline-flex items-center gap-1 font-medium text-brand">Open them <ArrowRight className="h-3.5 w-3.5" /></span>
    </Link>
  )
}
