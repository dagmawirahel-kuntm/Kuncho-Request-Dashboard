import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { BASIS_LABEL, dayLabel, fmtMoney } from '@/lib/labour'
import { DAYS, prepareWeekPay, setAutoPrepare, usePayPipeline, usePayWeek, type PipelineRow } from '@/lib/labourGives'
import { usePayableDrafts, usePayRequestList, type RequestRow } from '@/lib/labourPayRequests'
import { PIPELINE_STAGES, daysSince } from '@/lib/labourDesk'
import type { Unpaid } from '@/components/labour/ConfirmPay'
import { FoldButton, FoldedColumn } from '@/components/shared/FoldedColumn'
import { useFolded } from '@/lib/useFolded'

const FINANCE = ['admin', 'executive', 'finance']
const clock = (h: number) => `${h % 12 || 12}${h < 12 ? ' am' : ' pm'}`
const STAGE = new Map(PIPELINE_STAGES.map(s => [s.key, s]))
const sum = (rows: { amount: number | string | null }[]) => rows.reduce((t, r) => t + Number(r.amount ?? 0), 0)
const MAX_CARDS = 6

type Col = { n: number; title: string; who: string; keys: PipelineRow['key'][] }
// Each week moves left to right. The stages (516) fall into four columns, and
// the requests and pay sheets behind them are listed as cards.
const COLS: Col[] = [
  { n: 1, title: 'To confirm', who: 'Recorded on site, checked and locked', keys: ['open', 'review', 'locked', 'held'] },
  { n: 2, title: 'To request', who: 'Confirmed, not sent to finance yet', keys: ['to_send'] },
  { n: 3, title: 'With finance', who: 'Waiting for approval, or approved and not with the cashier', keys: ['with_finance', 'approved'] },
  { n: 4, title: 'Sent for payment', who: 'With the cashier or the bank, not recorded as paid', keys: ['sent'] },
]

function Card({ to, onClick, top, amount, title, meta, tone = 'slate' }: {
  to?: string; onClick?: () => void; top: ReactNode; amount?: ReactNode; title: ReactNode; meta?: ReactNode; tone?: 'slate' | 'amber' | 'red'
}) {
  const ring = tone === 'red' ? 'border-red-200 dark:border-red-800/50' : tone === 'amber' ? 'border-amber-200 dark:border-amber-800/50' : 'dark:border-slate-700'
  const body = <>
    <span className="flex items-baseline justify-between gap-2">
      <span className="truncate text-xs font-semibold text-slate-500">{top}</span>
      {amount != null && <span className="shrink-0 text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">{amount}</span>}
    </span>
    <span className="mt-0.5 block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</span>
    {meta && <span className="block truncate text-xs text-slate-500">{meta}</span>}
  </>
  const cls = `block w-full rounded-xl border bg-white px-3 py-2.5 text-left hover:border-brand dark:bg-slate-800 ${ring}`
  return to ? <Link to={to} className={cls}>{body}</Link> : <button onClick={onClick} className={cls}>{body}</button>
}

const ageText = (d: string | null) => { const a = daysSince(d); return a == null ? '' : a === 0 ? 'today' : `oldest ${a} day${a === 1 ? '' : 's'}` }

/**
 * The Pay page's Pipeline: where every birr of labour pay is, in four columns.
 * Each column shows its total and who it waits on, a card per site manager at
 * each stage, and the requests and pay sheets themselves. A site manager sees
 * their own; operations, finance, HR and admin see everyone's.
 */
export function PipelineBoard({ onConfirm }: { onConfirm: (id: string) => void }) {
  const { hasRole } = useAuth()
  const finance = hasRole(...FINANCE)
  const canPrepare = hasRole('admin', 'operations_manager')
  const { data: stages = [], isLoading } = usePayPipeline()
  const { data: mine = [] } = usePayRequestList('mine')
  const { data: queue = [] } = usePayRequestList('finance', finance)
  const { data: drafts = [] } = usePayableDrafts()
  const { isFolded, toggle } = useFolded('labour-pay-pipeline')
  const { data: unpaid = [] } = useQuery({
    queryKey: ['labour-unpaid'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_labour_unpaid').select('*').order('first_day')
      if (error) throw error
      return (data ?? []) as Unpaid[]
    },
  })

  // Every request the viewer can see, once.
  const requests = [...new Map([...mine, ...queue].map(r => [r.id, r])).values()]
  const reqsIn = (n: number): RequestRow[] => requests.filter(r =>
    n === 2 ? r.status === 'draft' || r.status === 'returned'
      : n === 3 ? r.status === 'submitted' || r.status === 'approved'
        : n === 4 ? r.status === 'sent' && !r.batch_paid : false)
  const notPaid = sum(stages.filter(s => s.key !== 'paid'))
  const paid = sum(stages.filter(s => s.key === 'paid'))

  const reqCard = (r: RequestRow) => (
    <Card key={r.id} to={`/labour/requests/${r.id}`} top={r.code} amount={fmtMoney(Number(r.net ?? r.gross ?? 0))}
      title={r.projects ?? 'No site on it'} tone={r.status === 'returned' ? 'red' : 'slate'}
      meta={r.status === 'returned' ? `Sent back${r.returned_reason ? `: ${r.returned_reason}` : ''}`
        : r.status === 'draft' ? `Draft${r.created_by_name === 'Kuncho (automatic)' ? ', prepared at the cut-off' : ''} · ${dayLabel(r.created_at.slice(0, 10))}`
          : r.status === 'submitted' ? `To approve · sent ${r.submitted_at ? dayLabel(r.submitted_at.slice(0, 10)) : ''}`
            : r.status === 'approved' ? `Approved ${r.approved_at ? dayLabel(r.approved_at.slice(0, 10)) : ''} · not with the cashier`
              : `${r.batch_code ?? 'Sent'} · not recorded as paid`} />
  )

  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        {isLoading ? 'Loading…' : <><b className="text-slate-800 dark:text-slate-100">{fmtMoney(notPaid)}</b> of labour pay is on its way{paid > 0 && <>, and {fmtMoney(paid)} was paid recently</>}. Each week moves left to right.</>}
      </p>

      <div>
        {/* Columns fold away to a strip; the open ones share the width. */}
        <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-start xl:flex-nowrap">
          {COLS.map(c => {
            const rows = stages.filter(s => c.keys.includes(s.key))
            const items: ReactNode[] = []
            if (c.n === 1) for (const u of unpaid) items.push(
              <Card key={u.labor_requisition_id} onClick={() => onConfirm(u.labor_requisition_id)} top={`Crew-leader job · ${u.ready ? 'due' : 'this week'}`} tone={u.ready ? 'amber' : 'slate'}
                title={u.project_name ?? 'No site'} meta={`${u.role_needed} · ${BASIS_LABEL[u.payment_basis]} · ${u.days_recorded} day${u.days_recorded === 1 ? '' : 's'}, ${dayLabel(u.first_day)} – ${dayLabel(u.last_day)}`} />)
            if (c.n === 2) for (const d of drafts) items.push(
              <Card key={d.expense_id} to="/labour/pay?tab=requests&view=mine" top={d.pay_sheet_code ?? d.expense_code ?? 'Pay sheet'} amount={fmtMoney(Number(d.amount))}
                title={d.project_name ?? 'No site'} tone={d.held ? 'amber' : 'slate'}
                meta={`${d.period_start && d.period_end ? `${dayLabel(d.period_start)} – ${dayLabel(d.period_end)} · ` : ''}${d.workers} worker${d.workers === 1 ? '' : 's'} · not in a request${d.held ? ' · held' : ''}`} />)
            items.push(...reqsIn(c.n).map(reqCard))
            const total = sum(rows)
            if (isFolded(c.title)) return <FoldedColumn key={c.n} title={c.title} count={rows.length + items.length} sub={fmtMoney(total)} onOpen={() => toggle(c.title)} />
            return (
              <section key={c.n} className="min-w-0 overflow-hidden rounded-2xl border bg-white md:flex-[1_1_calc(50%-0.75rem)] xl:flex-1 dark:border-slate-700 dark:bg-slate-800">
                <header className="border-b px-3.5 py-3 dark:border-slate-700">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand text-[11px] font-bold text-brand-foreground">{c.n}</span>
                    <h2 className="flex-1 text-sm font-bold text-slate-800 dark:text-slate-100">{c.title}</h2>
                    <FoldButton title={c.title} onFold={() => toggle(c.title)} />
                  </div>
                  <p className="mt-2 text-xl font-bold tabular-nums text-slate-800 dark:text-slate-100">{fmtMoney(total)}</p>
                  <p className="text-xs text-slate-500">{c.who}</p>
                </header>
                <div className="space-y-2 bg-slate-50 p-2.5 dark:bg-slate-900/30">
                  {rows.map(r => {
                    const st = STAGE.get(r.key)
                    const stuck = r.key !== 'locked' && (daysSince(r.oldest) ?? 0) >= 7
                    return <Card key={`${r.key}-${r.pm_staff_id}`} to={st?.to} top={st?.label ?? r.key} amount={fmtMoney(Number(r.amount))}
                      title={r.pm_name} tone={r.key === 'held' ? 'red' : stuck ? 'amber' : 'slate'}
                      meta={`${r.items} item${r.items === 1 ? '' : 's'}${r.oldest ? ` · ${ageText(r.oldest)}` : ''}`} />
                  })}
                  {items.slice(0, MAX_CARDS)}
                  {items.length > MAX_CARDS && (
                    <Link to="/labour/pay?tab=requests" className="block px-1 text-xs font-semibold text-brand">{items.length - MAX_CARDS} more</Link>
                  )}
                  {!rows.length && !items.length && <p className="px-1 py-2 text-xs text-slate-400">{isLoading ? 'Loading…' : 'Nothing here.'}</p>}
                  {c.n === 3 && finance && <Link to="/finance/labor-expense-drafts" className="block px-1 pt-1 text-xs font-semibold text-brand">Approve and send to the cashier</Link>}
                  {c.n === 4 && <Link to="/labour/pay?tab=cash" className="block px-1 pt-1 text-xs font-semibold text-brand">Open the Cashier tab</Link>}
                </div>
              </section>
            )
          })}
        </div>
      </div>

      <CutOff canPrepare={canPrepare} />
    </div>
  )
}

/** When each week's locked days become a pay request, and (for admin and operations) prepare it now or turn it off. */
function CutOff({ canPrepare }: { canPrepare: boolean }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: week } = usePayWeek()
  const [busy, setBusy] = useState(false)
  const cutoff = week ? `${DAYS[week.cutoff_dow]} ${clock(week.cutoff_hour)}` : 'the cut-off'
  const auto = week?.auto_prepare !== false

  async function prepare() {
    setBusy(true)
    try {
      const r = await prepareWeekPay()
      const made = (r.requests ?? []).filter(x => x.code)
      const skipped = (r.requests ?? []).flatMap(x => x.skipped.map(s => `${x.pm}: ${s}`))
      toast(made.length ? `Prepared ${made.map(x => `${x.code} for ${x.pm}`).join(', ')}${skipped.length ? `. Left out: ${skipped.join('; ')}` : ''}`
        : skipped.length ? `Nothing could be prepared. ${skipped.join('; ')}` : 'Nothing is waiting to be prepared', made.length ? 'success' : 'info')
      for (const k of ['labour-pay-pipeline', 'labour-pay-requests', 'labour-payable-drafts', 'labour-unpaid', 'labour-day-unpaid', 'labour-week-pay-sites', 'labour-pay-sheets-recent']) qc.invalidateQueries({ queryKey: [k] })
    } catch (e) { toast((e as Error).message, 'error') }
    setBusy(false)
  }
  async function toggle() {
    try { await setAutoPrepare(!auto); qc.invalidateQueries({ queryKey: ['labour-pay-week'] }); toast(auto ? 'The pay will no longer be prepared automatically' : `The pay will be prepared every ${cutoff}`, 'success') }
    catch (e) { toast((e as Error).message, 'error') }
  }

  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500">
      <span className="min-w-0 flex-1">
        {auto ? <>Every <b className="text-slate-700 dark:text-slate-200">{cutoff}</b> each PM's locked days become one pay request per week, ready to sign and send.</>
          : 'Pay requests are not prepared automatically.'}
      </span>
      {canPrepare && <button onClick={toggle} className="font-medium text-slate-500 hover:text-brand">{auto ? 'Turn off' : 'Turn on'}</button>}
      {canPrepare && <button onClick={prepare} disabled={busy} className="font-medium text-brand disabled:opacity-50">{busy ? 'Preparing…' : 'Prepare it now'}</button>}
    </p>
  )
}
