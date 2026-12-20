import { Link } from 'react-router-dom'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency } from '@/lib/utils'
import { KIND_LABEL, requestHref, shortDate, useWorkOrderRequests, type JobRequest, type RequestKind, type RequestState } from '@/lib/jobRequests'
import type { WorkOrder } from '@/types/database'
import { Clock, Plus } from 'lucide-react'

// Everything requested for this job (610): purchase, labour and transport
// requests, each with where it stands, and what the job is waiting for.

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const COST_ROLES = ['admin', 'executive', 'operations_manager', 'project_manager', 'finance']
const PILL: Record<RequestState, string> = {
  waiting: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  moving: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
  done: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  cancelled: 'bg-slate-100 text-slate-500 line-through dark:bg-slate-700 dark:text-slate-400',
}
const ORDER: RequestKind[] = ['purchase', 'labour', 'transport']

export function JobRequestsCard({ wo, canRequest }: { wo: WorkOrder; canRequest: boolean }) {
  const { hasRole } = useAuth()
  const seeCost = hasRole(...COST_ROLES)
  const { data: rows = [], isLoading } = useWorkOrderRequests(wo.id)
  const open = wo.status !== 'cancelled' && wo.status !== 'completed'
  const waiting = rows.filter(r => r.state === 'waiting' || r.state === 'moving')
  const q = `project_id=${wo.project_id}&work_order=${wo.id}`

  const btn = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold text-brand dark:border-slate-600'
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
        <div>
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Requests for this job</h2>
          <p className="text-[11px] text-slate-500">New ones from here open with this job filled in.</p>
        </div>
        {open && canRequest && (
          <div className="flex flex-wrap gap-2">
            <Link to={`/purchase-requests/new?${q}`} className={btn}><Plus className="h-3.5 w-3.5" /> Purchase</Link>
            <Link to={`/labour/new?project=${wo.project_id}&work_order=${wo.id}`} className={btn}><Plus className="h-3.5 w-3.5" /> Labour</Link>
            <Link to={`/transportation/new?${q}`} className={btn}><Plus className="h-3.5 w-3.5" /> Transport</Link>
          </div>
        )}
      </div>

      {waiting.length > 0 && open && (
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-800/40 dark:bg-amber-900/15 dark:text-amber-100">
          <span className="inline-flex items-center gap-1 text-sm font-semibold"><Clock className="h-3.5 w-3.5" /> Waiting for {waiting.length} request{waiting.length === 1 ? '' : 's'}</span>
          {waiting.slice(0, 3).map(r => (
            <span key={r.id}>{r.what ?? KIND_LABEL[r.kind]}: {r.state_label.toLowerCase()}{r.due && r.state === 'moving' ? `, ${shortDate(r.due)}` : ''}</span>
          ))}
          {waiting.length > 3 && <span>and {waiting.length - 3} more</span>}
        </div>
      )}

      {isLoading ? <p className="p-4 text-center text-sm text-slate-400">Loading…</p> : rows.length === 0 ? (
        <p className="p-4 text-sm text-slate-500">Nothing requested for this job yet. Requests made from here are linked to it; others can be attached from the weekly tidy-up.</p>
      ) : (
        ORDER.filter(k => rows.some(r => r.kind === k)).map(k => {
          const list = rows.filter(r => r.kind === k)
          return (
            <div key={k}>
              <h3 className="border-b bg-slate-50 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-900/40">{KIND_LABEL[k]} · {list.length}</h3>
              <ul className="divide-y dark:divide-slate-700">
                {list.map(r => <RequestRow key={r.id} r={r} seeCost={seeCost} />)}
              </ul>
            </div>
          )
        })
      )}
    </section>
  )
}

function RequestRow({ r, seeCost }: { r: JobRequest; seeCost: boolean }) {
  return (
    <li>
      <Link to={requestHref(r.kind, r.id)} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 hover:bg-slate-50 dark:hover:bg-slate-700/40">
        <span className="w-28 shrink-0 font-mono text-[11px] text-slate-500">{r.code ?? `asked ${shortDate(r.created_at)}`}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-slate-800 dark:text-slate-100">{r.what ?? KIND_LABEL[r.kind]}</span>
          {r.detail && <span className="block text-[11px] text-slate-500">{r.detail}</span>}
        </span>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${PILL[r.state]}`}>
          {r.state_label}{r.due && r.state === 'moving' && r.kind === 'purchase' ? ` · ${shortDate(r.due)}` : ''}
        </span>
        {seeCost && (
          <span className={`w-32 shrink-0 whitespace-nowrap text-right text-sm tabular-nums ${r.amount_is_estimate ? 'text-slate-400' : 'text-slate-700 dark:text-slate-200'}`}>
            {r.amount ? `${r.amount_is_estimate ? 'est. ' : ''}${formatCurrency(r.amount)}` : '—'}
          </span>
        )}
      </Link>
    </li>
  )
}
