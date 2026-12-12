import { useQueryClient } from '@tanstack/react-query'
import { useSearchParams, Link, useNavigate } from 'react-router-dom'
import { useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { formatDate } from '@/lib/utils'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { Pill } from '@/components/record/Record'
import { useProjectBoqStatuses, boqLabel } from '@/lib/boq'
import { ProjectCloseReview } from '@/components/projects/ProjectCloseReview'
import {
  MONEY_IN_ROLES, STATUS_META, birr, daysFromToday, deptKey, deptLabel, projectFlag, useProjectOverviews,
  type ProjectOverview, type ProjectStatus,
} from '@/lib/projectOverview'
import { exportProjectsCost } from '@/lib/projectCost'
import { ChevronRight, FileSpreadsheet, Layers, Pencil, Plus, Search, Trash2 } from 'lucide-react'

// The Projects list (594), in step with the project page: the same status
// (worked out from what's recorded, not picked), the same money columns and
// the same "waiting" counts, with a flag where something is off.

type StatusFilter = 'active' | ProjectStatus | 'flagged' | 'all'
const STATUS_CHIPS: [StatusFilter, string][] = [
  ['active', 'Active'], ['quoting', 'Quoting'], ['starting', 'Starting'], ['running', 'Running'], ['wrapping_up', 'Wrapping up'],
  ['quiet', 'Quiet'], ['closed', 'Closed'], ['flagged', 'Needs a look'], ['all', 'All'],
]
const ACTIVE: ProjectStatus[] = ['quoting', 'starting', 'running', 'wrapping_up']
type Sort = 'last' | 'spent' | 'name'

const ago = (iso: string | null) => {
  if (!iso) return '—'
  const d = -(daysFromToday(iso) ?? 0)
  return d <= 0 ? 'Today' : d === 1 ? 'Yesterday' : d < 7 ? `${d} days ago` : formatDate(iso).split(' · ')[0]
}

export default function ProjectsPage() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { toast } = useToast()
  const qc = useQueryClient()
  // The operations manager runs every project but doesn't open new ones (447).
  const { hasRole } = useAuth()
  const canCreate = hasRole('admin', 'executive', 'finance', 'project_manager')
  const moneyIn = hasRole(...MONEY_IN_ROLES)
  const [search, setSearch] = useState(searchParams.get('q') ?? '')
  const [status, setStatus] = useState<StatusFilter>('active')
  const [dept, setDept] = useState<string | null>(null)
  const [missingBoqOnly, setMissingBoqOnly] = useState(false)
  const [sort, setSort] = useState<Sort>('last')
  const [exporting, setExporting] = useState(false)

  const { data = [], isLoading, error: loadError } = useProjectOverviews()
  const { data: boqStatuses = [] } = useProjectBoqStatuses()
  const boqBy = useMemo(() => new Map(boqStatuses.map(b => [b.project_id, b])), [boqStatuses])
  const missingBoq = (id: string) => { const b = boqBy.get(id); return !!b && b.needs_boq && b.boq_status === 'none' }

  const jobs = useMemo(() => data.filter(p => !p.is_internal), [data])
  const bucketCount = data.length - jobs.length
  const active = useMemo(() => jobs.filter(p => ACTIVE.includes(p.status)), [jobs])
  const flags = useMemo(() => new Map(jobs.map(p => [p.project_id, projectFlag(p)])), [jobs])

  const stats = useMemo(() => {
    const unbilled = active.filter(p => p.spent > 0 && p.value == null && (!moneyIn || p.billed === 0))
    return {
      active: active.length,
      toApprove: active.reduce((s, p) => s + p.to_approve_n, 0),
      toPayN: active.reduce((s, p) => s + p.to_pay_n, 0),
      toPay: active.reduce((s, p) => s + p.to_pay_amount, 0),
      unbilledN: unbilled.length,
      unbilled: unbilled.reduce((s, p) => s + p.spent, 0),
      noBoq: jobs.filter(p => missingBoq(p.project_id)).length,
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, jobs, boqBy, moneyIn])

  const byStatus = (p: ProjectOverview) =>
    status === 'all' ? true : status === 'active' ? ACTIVE.includes(p.status) : status === 'flagged' ? !!flags.get(p.project_id) : p.status === status
  const departments = useMemo(() => {
    const m = new Map<string, number>()
    for (const p of jobs) if (byStatus(p)) m.set(deptKey(p.department), (m.get(deptKey(p.department)) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, status, flags])

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = jobs.filter(p => byStatus(p)
      && (dept == null || deptKey(p.department) === dept)
      && (!missingBoqOnly || missingBoq(p.project_id))
      && (!q || [p.project_name, p.client_name, p.pm_name, p.location_name].some(v => v?.toLowerCase().includes(q))))
    return list.sort((a, b) => sort === 'name' ? a.project_name.localeCompare(b.project_name)
      : sort === 'spent' ? b.spent - a.spent
      : (b.last_activity_at ?? '').localeCompare(a.last_activity_at ?? ''))
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, status, dept, missingBoqOnly, search, sort, flags, boqBy])

  async function handleDelete(id: string, name: string) {
    if (!window.confirm(`Delete project "${name}"? This cannot be undone.`)) return
    const { error } = await supabase.from('projects').delete().eq('id', id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['project-overview'] })
    qc.invalidateQueries({ queryKey: ['projects'] })
    qc.invalidateQueries({ queryKey: ['projects-lookup'] })
    toast('Project deleted', 'success')
  }
  async function doExport() {
    setExporting(true)
    try { await exportProjectsCost(rows, moneyIn) } catch (e) { toast((e as Error).message, 'error') } finally { setExporting(false) }
  }

  const chip = (on: boolean) => `inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors ${on
    ? 'bg-brand text-white'
    : 'border bg-white text-slate-700 hover:border-brand dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'}`
  const tile = (label: string, value: string, sub: string, tone?: 'red' | 'amber', onClick?: () => void) => {
    const body = (
      <>
        <p className={`text-xs font-semibold ${tone === 'red' ? 'text-red-800 dark:text-red-300' : 'text-slate-500 dark:text-slate-400'}`}>{label}</p>
        <p className="text-xl font-bold tabular-nums text-slate-900 dark:text-slate-100">{value}</p>
        <p className={`text-xs ${tone === 'red' ? 'text-red-700 dark:text-red-300' : tone === 'amber' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'}`}>{sub}</p>
      </>
    )
    const cls = `rounded-xl border bg-white px-4 py-3 text-left shadow-sm dark:bg-slate-800 ${tone === 'red' ? 'border-red-200 dark:border-red-900/60' : 'dark:border-slate-700'}`
    return onClick ? <button type="button" onClick={onClick} className={`${cls} hover:border-brand`}>{body}</button> : <div className={cls}>{body}</div>
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">Projects</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">The status is worked out from what's recorded. Cost buckets are on the Overhead page.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={doExport} disabled={exporting || rows.length === 0}
            className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">
            <FileSpreadsheet className="h-4 w-4" /> {exporting ? 'Preparing…' : 'Export cost'}
          </button>
          {canCreate && (
            <Link to="/projects/new" className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand/90">
              <Plus className="h-4 w-4" /> New project
            </Link>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tile('Active projects', String(stats.active), 'quoting, starting, running or wrapping up')}
        {tile('Waiting approval', String(stats.toApprove), 'expenses on active projects', stats.toApprove > 0 ? 'amber' : undefined)}
        {tile('Approved, not paid', birr(stats.toPay), `${stats.toPayN} expenses waiting for finance`, stats.toPayN > 0 ? 'amber' : undefined)}
        {tile(moneyIn ? 'Spent, nothing billed' : 'Spent, no contract', birr(stats.unbilled),
          `${stats.unbilledN} project${stats.unbilledN === 1 ? '' : 's'} with no contract${moneyIn ? ', request or invoice' : ' or proforma'}`,
          stats.unbilledN > 0 ? 'red' : undefined, stats.unbilledN > 0 ? () => setStatus('flagged') : undefined)}
      </div>

      <ProjectCloseReview />

      {loadError && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600 dark:border-red-700/50 dark:bg-red-900/20 dark:text-red-400">
          Couldn't load projects: {(loadError as { message?: string }).message ?? String(loadError)}
        </div>
      )}

      <div className="space-y-2">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]" role="group" aria-label="Status">
            {STATUS_CHIPS.map(([v, l]) => (
              <button key={v} onClick={() => { setStatus(v); setDept(null) }} aria-pressed={status === v} className={chip(status === v)} title={v in STATUS_META ? STATUS_META[v as ProjectStatus].hint : undefined}>{l}</button>
            ))}
            {stats.noBoq > 0 && (
              <button onClick={() => setMissingBoqOnly(v => !v)} aria-pressed={missingBoqOnly} className={chip(missingBoqOnly)}>
                Missing BOQ <span className={`rounded-full px-1.5 text-[10px] ${missingBoqOnly ? 'bg-white/20' : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300'}`}>{stats.noBoq}</span>
              </button>
            )}
          </div>
          <div className="flex flex-1 items-center gap-2 lg:justify-end">
            <div className="relative min-w-0 flex-1 lg:max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input type="search" placeholder="Project, client, PM or site…" value={search} onChange={e => setSearch(e.target.value)} aria-label="Search projects"
                className="min-h-[40px] w-full rounded-lg border bg-white py-2 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800" />
            </div>
            <select value={sort} onChange={e => setSort(e.target.value as Sort)} aria-label="Sort"
              className="min-h-[40px] rounded-lg border bg-white px-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
              <option value="last">Latest activity</option><option value="spent">Most spent</option><option value="name">Name</option>
            </select>
          </div>
        </div>
        {departments.length > 1 && (
          <div className="flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]" role="group" aria-label="Department">
            <button onClick={() => setDept(null)} aria-pressed={dept == null} className={chip(dept == null)}>Every department</button>
            {departments.map(([k, n]) => (
              <button key={k || 'none'} onClick={() => setDept(dept === k ? null : k)} aria-pressed={dept === k} className={chip(dept === k)}>
                {deptLabel(k)}<span className={`rounded-full px-1.5 text-[10px] ${dept === k ? 'bg-white/20' : 'bg-slate-100 dark:bg-slate-700'}`}>{n}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {isLoading ? (
        <div className="py-12 text-center text-sm text-slate-400">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed bg-white py-14 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800">No projects match.</div>
      ) : (
        <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                <tr className="border-b dark:border-slate-700">
                  <th className="px-4 py-2.5">Project</th><th className="px-2 py-2.5">Status</th>
                  <th className="px-2 py-2.5 text-right">Value</th><th className="px-2 py-2.5 text-right">Spent</th>
                  {moneyIn && <><th className="px-2 py-2.5 text-right">Billed</th><th className="px-2 py-2.5 text-right">Received</th></>}
                  <th className="px-2 py-2.5">Waiting</th><th className="px-2 py-2.5">Last</th><th className="w-20 px-2 py-2.5"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-700/60">
                {rows.map(p => {
                  const flag = flags.get(p.project_id)
                  const st = STATUS_META[p.status]
                  const boq = boqLabel(boqBy.get(p.project_id))
                  const waiting = [p.to_approve_n ? `${p.to_approve_n} to approve` : '', p.to_pay_n ? `${p.to_pay_n} to pay` : '', p.pr_pending_n ? `${p.pr_pending_n} to buy` : ''].filter(Boolean).join(' · ')
                  return (
                    <tr key={p.project_id} onClick={() => navigate(`/projects/${p.project_id}`)} className="group cursor-pointer align-top hover:bg-slate-50 dark:hover:bg-slate-700/30">
                      <td className="min-w-[260px] px-4 py-3">
                        <Link to={`/projects/${p.project_id}`} onClick={e => e.stopPropagation()} className="font-semibold text-slate-900 hover:text-brand hover:underline dark:text-slate-100">{p.project_name}</Link>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {[p.client_name ?? (p.own_work ? 'Our own work' : 'No client set'), p.pm_name ?? 'No PM', p.department ? deptLabel(deptKey(p.department)) : null].filter(Boolean).join(' · ')}
                        </p>
                        {/* Phones: the money in words, since the columns are off to the right. */}
                        <p className="mt-0.5 text-xs tabular-nums text-slate-700 md:hidden dark:text-slate-300">
                          Spent {p.spent ? birr(p.spent) : '0'}{p.value != null ? ` of ${birr(p.value)}` : ''}{waiting ? ` · ${waiting}` : ''}
                        </p>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {flag && <span className={`text-xs font-semibold ${flag.tone === 'red' ? 'text-red-700 dark:text-red-400' : 'text-amber-700 dark:text-amber-400'}`}>{flag.text}</span>}
                          {boq && boq.tone !== 'green' && <Pill tone={boq.tone === 'red' ? 'red' : 'amber'}>{boq.text}</Pill>}
                          {!p.active_for_year && p.status !== 'closed' && <Pill tone="amber" title="Switched off the old way: costs can still land on it until it closes">Off, not closed</Pill>}
                        </div>
                      </td>
                      <td className="px-2 py-3"><span title={st.hint} className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-semibold ${st.cls}`}>{st.label}</span></td>
                      <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums">
                        {p.value != null ? birr(p.value) : '—'}
                        {p.value_source && p.value_source !== 'contract' && <p className="text-[11px] text-slate-400">{p.value_source}</p>}
                      </td>
                      <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums">
                        {p.spent ? birr(p.spent) : '—'}
                        {p.budget_total ? <p className={`text-[11px] ${p.spent > p.budget_total ? 'font-semibold text-red-600 dark:text-red-400' : 'text-slate-400'}`}>{Math.round((p.spent / p.budget_total) * 100)}% of budget</p> : null}
                      </td>
                      {moneyIn && <>
                        <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums">{p.billed ? birr(p.billed) : '—'}</td>
                        <td className="whitespace-nowrap px-2 py-3 text-right tabular-nums">{p.received ? birr(p.received) : '—'}</td>
                      </>}
                      <td className="whitespace-nowrap px-2 py-3 text-xs text-slate-600 dark:text-slate-300">{waiting || '—'}</td>
                      <td className="whitespace-nowrap px-2 py-3 text-xs text-slate-500">{ago(p.last_activity_at)}</td>
                      <td className="px-2 py-3" onClick={e => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-0.5">
                          <Link to={`/projects/${p.project_id}/edit`} title="Edit" aria-label={`Edit ${p.project_name}`} className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700"><Pencil className="h-3.5 w-3.5" /></Link>
                          <button onClick={() => handleDelete(p.project_id, p.project_name)} title="Delete" aria-label={`Delete ${p.project_name}`} className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20"><Trash2 className="h-3.5 w-3.5" /></button>
                          <ChevronRight className="hidden h-4 w-4 text-slate-300 group-hover:text-slate-400 sm:block dark:text-slate-600" />
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t px-4 py-2 text-xs text-slate-500 dark:border-slate-700">{rows.length} project{rows.length === 1 ? '' : 's'} · amounts in ETB{!moneyIn && ' · billed and received are with finance'}</p>
        </section>
      )}

      {bucketCount > 0 && (
        <Link to="/overhead" className="flex items-center justify-between rounded-xl border bg-white px-4 py-3 text-sm shadow-sm hover:border-brand dark:border-slate-700 dark:bg-slate-800">
          <span className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300">
            <Layers className="h-4 w-4 text-slate-400" />
            {bucketCount} cost bucket{bucketCount === 1 ? '' : 's'} (workshop, taxes, salaries, office…) are on the Overhead page, month by month
          </span>
          <ChevronRight className="h-4 w-4 text-slate-400" />
        </Link>
      )}
      {!isLoading && status === 'active' && jobs.length > active.length && (
        <p className="text-center text-xs text-slate-400">
          {jobs.length - active.length} quiet or closed project{jobs.length - active.length === 1 ? ' is' : 's are'} hidden — <button onClick={() => setStatus('all')} className="text-brand hover:underline">show all</button>
        </p>
      )}
    </div>
  )
}
