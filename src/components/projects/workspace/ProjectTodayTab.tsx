import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CheckCircle2 } from 'lucide-react'
import { formatDate } from '@/lib/utils'
import {
  birr, daysFromToday, useProjectDocs, useProjectToday, useProjectWeek, weekLink,
  type ProjectOverview, type WeekRow,
} from '@/lib/projectOverview'
import { ProjectWeekSummary } from '@/components/projects/ProjectWeekSummary'

type Who = 'TODAY' | 'OVERDUE' | 'FINANCE' | 'APPROVER' | 'PROCUREMENT' | 'PM' | 'EXECUTIVE' | 'CLIENT'
const WHO_CLS: Record<Who, string> = {
  TODAY: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  OVERDUE: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  FINANCE: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  APPROVER: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  PROCUREMENT: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  PM: 'bg-blue-100 text-blue-900 dark:bg-blue-900/40 dark:text-blue-200',
  EXECUTIVE: 'bg-violet-100 text-violet-900 dark:bg-violet-900/40 dark:text-violet-200',
  CLIENT: 'bg-slate-200 text-slate-800 dark:bg-slate-700 dark:text-slate-200',
}

interface Item { key: string; who: Who; title: string; detail?: string; action: string; to?: string; onClick?: () => void }

const short = (d: string | null) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '')
const dayHead = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

/**
 * A project's Today tab (594): what is waiting and on whom, what happened in
 * the last 7 days, and the dates, people and papers on the side.
 */
export function ProjectTodayTab({ o, moneyIn, goTo }: {
  o: ProjectOverview
  moneyIn: boolean
  /** Opens another tab, e.g. the Spending list filtered to what's waiting. */
  goTo: (tab: 'spending' | 'money' | 'scope', filter?: string) => void
}) {
  const id = o.project_id
  const { data: today } = useProjectToday(id)
  const { data: week = [], isLoading: weekLoading } = useProjectWeek(id, 7)
  const [allWeek, setAllWeek] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)

  const { data: docs } = useProjectDocs(id)

  const items = useMemo<Item[]>(() => {
    const out: Item[] = []
    const days = daysFromToday(o.handover_date)
    if (days != null && days <= 0 && !o.delivered_at && o.status !== 'closed') {
      out.push({
        key: 'handover', who: days < 0 ? 'OVERDUE' : 'TODAY',
        title: days < 0 ? `Handover was due ${short(o.handover_date)} — ${-days} day${days === -1 ? '' : 's'} ago` : 'Handover is due today',
        detail: `${o.target_handover_date ? 'Target handover' : 'Contract completion date'} · on ${o.pm_name ?? 'the project manager'}`,
        action: 'Close-out', onClick: () => goTo('scope'),
      })
    }
    if (!today) return out
    if (today.to_pay.n > 0) out.push({
      key: 'pay', who: 'FINANCE',
      title: `${today.to_pay.n} expense${today.to_pay.n === 1 ? '' : 's'} approved, not paid · ${birr(today.to_pay.amount)}`,
      detail: today.to_pay.examples.filter(Boolean).slice(0, 3).join(', ') + (today.to_pay.oldest ? ` · oldest ${short(today.to_pay.oldest)}` : ''),
      action: 'Open', onClick: () => goTo('spending', 'to_pay'),
    })
    if (today.to_approve.n > 0) out.push({
      key: 'approve', who: 'APPROVER',
      title: `${today.to_approve.n} expense${today.to_approve.n === 1 ? '' : 's'} waiting approval · ${birr(today.to_approve.amount)}`,
      detail: today.to_approve.examples.filter(Boolean).slice(0, 4).join(', ') + (today.to_approve.oldest ? ` · oldest ${short(today.to_approve.oldest)}` : ''),
      action: 'Review', onClick: () => goTo('spending', 'to_approve'),
    })
    if (today.orders_pending.n > 0) out.push({
      key: 'pr', who: 'PROCUREMENT',
      title: `${today.orders_pending.n} purchase request${today.orders_pending.n === 1 ? '' : 's'} not bought yet`,
      detail: today.orders_pending.first ? `Items still to buy · raised ${short(today.orders_pending.first)}${today.orders_pending.last && today.orders_pending.last !== today.orders_pending.first ? `–${short(today.orders_pending.last)}` : ''}` : undefined,
      action: 'Review', to: '/purchase-requests',
    })
    if (today.budget_variations > 0) out.push({
      key: 'bv', who: 'APPROVER', title: `${today.budget_variations} budget change${today.budget_variations === 1 ? '' : 's'} waiting a decision`,
      action: 'Open', onClick: () => goTo('spending', 'budget'),
    })
    if (today.labour_open.n > 0) out.push({
      key: 'labour', who: 'PM', title: `${today.labour_open.n} labour sheet${today.labour_open.n === 1 ? '' : 's'} not submitted`,
      detail: today.labour_open.first ? `From ${short(today.labour_open.first)}` : undefined, action: 'Open', to: `/labour/day?project=${id}`,
    })
    for (const v of today.vos) {
      out.push(v.status === 'awaiting_exec'
        ? { key: `vo-${v.id}`, who: 'EXECUTIVE', title: `${v.code} ${v.title} waiting approval · ${birr(v.total)}`, detail: 'Large against the contract — an executive approves it first', action: 'Open', to: `/variations/${v.id}` }
        : v.status === 'ready'
          ? { key: `vo-${v.id}`, who: 'PM', title: `${v.code} ${v.title} ready to send · ${birr(v.total)}`, detail: 'Send the addendum or get the acceptance link', action: 'Send to client', to: `/variations/${v.id}` }
          : { key: `vo-${v.id}`, who: 'CLIENT', title: `${v.code} ${v.title} with the client · ${birr(v.total)}`, detail: 'Waiting for them to accept or decline', action: 'Open', to: `/variations/${v.id}` })
    }
    if (moneyIn) {
      for (const r of today.requests) out.push({
        key: `rq-${r.id}`, who: 'CLIENT', title: `${r.kind === 'advance' ? 'Advance' : 'Payment'} ${r.number} not paid · ${birr(r.amount)}`,
        detail: `Requested ${short(r.date)}${o.client_name ? ` from ${o.client_name}` : ''}`, action: 'Follow up',
        to: `/clients/${r.client_id}/payment-request?request_id=${r.id}`,
      })
      for (const inv of today.invoices) {
        const late = inv.due ? daysFromToday(inv.due) : null
        out.push({
          key: `inv-${inv.id}`, who: late != null && late < 0 ? 'OVERDUE' : 'CLIENT',
          title: `Invoice ${inv.number ?? ''} unpaid · ${birr(inv.amount - inv.received)}`,
          detail: inv.due ? (late != null && late < 0 ? `Due ${short(inv.due)} — ${-late} days late` : `Due ${short(inv.due)}`) : undefined,
          action: 'Open', to: `/invoices/${inv.id}`,
        })
      }
    }
    return out
  }, [o, today, moneyIn, id, goTo])

  const byDay = useMemo(() => {
    const m = new Map<string, WeekRow[]>()
    for (const r of week) m.set(r.day, [...(m.get(r.day) ?? []), r])
    return [...m.entries()]
  }, [week])
  const shownDays = allWeek ? byDay : byDay.slice(0, 6)

  const daysOn = o.contract_signed_on ? -(daysFromToday(o.contract_signed_on) ?? 0) + 1 : null
  const handoverIn = daysFromToday(o.handover_date)

  return (
    <div className="flex flex-wrap items-start gap-4">
      <div className="min-w-0 flex-[999_1_560px] space-y-4">
        <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <header className="flex items-baseline justify-between border-b px-4 py-3 dark:border-slate-700">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Waiting on someone</h2>
            <span className="text-xs text-slate-500">{items.length} item{items.length === 1 ? '' : 's'}</span>
          </header>
          {items.length === 0 ? (
            <p className="flex items-center gap-2 px-4 py-4 text-sm text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-4 w-4" /> Nothing on this project is waiting on anyone.</p>
          ) : (
            <ul className="divide-y dark:divide-slate-700/60">
              {items.map(it => (
                <li key={it.key} className="flex items-center gap-3 px-4 py-3">
                  <span className={`shrink-0 rounded-md px-2 py-0.5 text-[10px] font-bold tracking-wide ${WHO_CLS[it.who]}`}>{it.who}</span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{it.title}</p>
                    {it.detail && <p className="truncate text-xs text-slate-500 dark:text-slate-400">{it.detail}</p>}
                  </div>
                  {it.to
                    ? <Link to={it.to} className="shrink-0 text-sm font-semibold text-brand hover:underline">{it.action}</Link>
                    : <button onClick={it.onClick} className="shrink-0 text-sm font-semibold text-brand hover:underline">{it.action}</button>}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <header className="flex items-baseline justify-between border-b px-4 py-3 dark:border-slate-700">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Last 7 days</h2>
            {byDay.length > 6 && <button onClick={() => setAllWeek(v => !v)} className="text-xs text-brand hover:underline">{allWeek ? 'Fewer days' : 'All days'}</button>}
          </header>
          {weekLoading ? <p className="px-4 py-4 text-sm text-slate-400">Loading…</p>
            : byDay.length === 0 ? <p className="px-4 py-4 text-sm text-slate-500">Nothing recorded on this project in the last 7 days.</p>
            : (
              <ol className="divide-y px-4 dark:divide-slate-700/60">
                {shownDays.map(([day, rows]) => (
                  <li key={day} className="grid grid-cols-[72px_minmax(0,1fr)] gap-3 py-2.5">
                    <span className="pt-0.5 text-xs font-semibold text-slate-500">{dayHead(day)}</span>
                    <ul className="space-y-1">
                      {rows.map(r => {
                        const to = weekLink(r)
                        const label = <>{r.title}{r.amount != null && <b className="tabular-nums"> · {birr(r.amount)}</b>}</>
                        return (
                          <li key={`${r.kind}-${r.ref_id}`} className="text-sm text-slate-700 dark:text-slate-200">
                            {to ? <Link to={to} className="hover:text-brand hover:underline">{label}</Link> : label}
                            {r.state && <span className={`text-xs ${r.state === 'waiting approval' || r.state === 'not bought yet' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500'}`}> · {r.state.replace(/_/g, ' ')}</span>}
                          </li>
                        )
                      })}
                    </ul>
                  </li>
                ))}
              </ol>
            )}
        </section>

        {/* Loaded only when opened: it is a full report of its own (480). */}
        <details onToggle={e => setReportOpen((e.target as HTMLDetailsElement).open)} className="rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-700 dark:text-slate-200">Weekly report</summary>
          {reportOpen && <div className="border-t p-4 dark:border-slate-700"><ProjectWeekSummary projectId={id} /></div>}
        </details>
      </div>

      <aside className="min-w-0 flex-[1_1_280px] space-y-4">
        <RailCard title="Dates" rows={[
          ['Contract signed', o.contract_signed_on ? formatDate(o.contract_signed_on) : '—'],
          ['Handover', o.handover_date
            ? <span className={handoverIn != null && handoverIn <= 0 && !o.delivered_at ? 'font-semibold text-amber-700 dark:text-amber-400' : ''}>
                {formatDate(o.handover_date)}{handoverIn === 0 ? ' · today' : handoverIn != null && handoverIn < 0 && !o.delivered_at ? ` · ${-handoverIn}d late` : handoverIn != null && handoverIn > 0 ? ` · in ${handoverIn}d` : ''}
              </span>
            : '—'],
          ...(o.delivered_at ? [['Handed over', formatDate(o.delivered_at)] as [string, React.ReactNode]] : []),
          ...(daysOn != null && daysOn > 0 ? [['Days on the job', String(daysOn)] as [string, React.ReactNode]] : []),
          ['Last activity', o.last_activity_at ? formatDate(o.last_activity_at) : '—'],
        ]} />
        <RailCard title="People" rows={[
          ['Project manager', o.pm_name ?? <span className="text-amber-700 dark:text-amber-400">None set</span>],
          ['Client', o.client_name ?? (o.own_work ? 'Our own work' : <span className="text-amber-700 dark:text-amber-400">None set</span>)],
          ['Site', o.location_name ?? '—'],
        ]} />
        <section className="space-y-2 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Documents</h2>
          {(docs?.contracts ?? []).map(c => <Link key={c.id} to={`/contracts/${c.id}/edit`} className="block text-sm text-brand hover:underline">Contract {c.contract_no ?? '(no number)'}</Link>)}
          {(docs?.proformas ?? []).map(p => <Link key={p.id} to={`/proformas/${p.id}`} className="block text-sm text-brand hover:underline">Proforma {p.proforma_number}</Link>)}
          {(today?.vos ?? []).map(v => <Link key={v.id} to={`/variations/${v.id}`} className="block text-sm text-brand hover:underline">{v.code} · {v.title}</Link>)}
          {!docs?.contracts.length && !docs?.proformas.length && !today?.vos.length && <p className="text-sm text-slate-500">No contract or proforma on this project.</p>}
          <button onClick={() => goTo('money')} className="text-xs text-slate-500 hover:text-brand hover:underline">Everything with the client →</button>
        </section>
      </aside>
    </div>
  )
}

function RailCard({ title, rows }: { title: string; rows: [string, React.ReactNode][] }) {
  return (
    <section className="space-y-2 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">{title}</h2>
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-3 text-sm">
          <span className="text-slate-500 dark:text-slate-400">{k}</span>
          <span className="text-right text-slate-800 dark:text-slate-200">{v}</span>
        </div>
      ))}
    </section>
  )
}
