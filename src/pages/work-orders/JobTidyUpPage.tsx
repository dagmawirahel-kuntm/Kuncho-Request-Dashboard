import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { KIND_LABEL, jobLabel, refreshRequests, requestHref, shortDate, suggestJob, useJobTidyUp, type TidyRequest } from '@/lib/jobRequests'
import { ArrowLeft, Check, Link2 } from 'lucide-react'

// The PM's weekly tidy-up (610): recent requests on their projects that name
// no job, with the likeliest job picked; and their open jobs with no update
// for two weeks. Linked requests and closed jobs are what make job cost right.

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const PAGE = 40
const daysAgo = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000))

export default function JobTidyUpPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data, isLoading, error } = useJobTidyUp()
  const [project, setProject] = useState<string | null>(null)
  const [picks, setPicks] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [moreReq, setMoreReq] = useState(false)
  const [moreJobs, setMoreJobs] = useState(false)

  const requests = data?.requests ?? []
  const stale = data?.stale ?? []
  const projects = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of requests) m.set(r.project_name, r.project_name)
    for (const j of stale) m.set(j.project_name, j.project_name)
    return [...m.keys()].sort().map(n => ({ id: n, label: n.trim() }))
  }, [requests, stale])
  const reqs = requests.filter(r => !project || r.project_name === project)
  const jobs = stale.filter(j => !project || j.project_name === project)
  const pct = data && data.all_week ? Math.round((data.linked_week / data.all_week) * 100) : null

  const [confirmClose, setConfirmClose] = useState<string | null>(null)
  const pickOf = (r: TidyRequest) => (r.id in picks ? picks[r.id] : suggestJob(r.what, r.jobs).job?.id ?? null)

  async function attach(r: TidyRequest) {
    const wo = pickOf(r)
    if (!wo) return
    setBusy(r.id)
    const { error } = await supabase.rpc('link_request_to_job', { p_kind: r.kind, p_id: r.id, p_wo: wo })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    toast(`${r.code ?? KIND_LABEL[r.kind]} attached to ${jobLabel(r.jobs.find(j => j.id === wo) ?? { code: null, title: 'the job' })}`, 'success')
    refreshRequests(qc, wo)
  }
  async function skip(r: TidyRequest, reason: 'stock' | 'general') {
    setBusy(r.id)
    const { error } = await supabase.rpc('skip_request_job', { p_kind: r.kind, p_id: r.id, p_reason: reason })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    refreshRequests(qc)
  }
  // A labour request that's finished: close it, which ends its workers on it.
  async function closeLabour(r: TidyRequest) {
    setBusy(r.id)
    const { error } = await supabase.rpc('close_labor_requisition', { p_id: r.id, p_reason: 'Done (weekly tidy-up)', p_end_workers: true })
    setBusy(null)
    setConfirmClose(null)
    if (error) { toast(error.message, 'error'); return }
    toast('Labour request closed', 'success')
    refreshRequests(qc)
    qc.invalidateQueries({ queryKey: ['labour-requests'] })
  }
  async function stillGoing(id: string) {
    setBusy(id)
    const { error } = await supabase.rpc('record_work_order_progress', { p_wo: id, p_items: [], p_note: 'Still going (weekly tidy-up)' })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    toast('Marked as still going', 'success')
    refreshRequests(qc)
    qc.invalidateQueries({ queryKey: ['work-order-board'] })
  }

  const btnDark = 'inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40'
  const btnLine = 'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-slate-400 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300'

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-10">
      <Link to="/work-orders" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Work orders</Link>
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Weekly tidy-up</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Two minutes a week: say which job each request was for, and close the jobs that are done. That's what makes each job's cost right.</p>
      </div>

      {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : isLoading ? <p className="text-sm text-slate-400">Loading…</p> : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className={`${card} p-4`}><p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{requests.length}</p><p className="text-xs text-slate-500">requests with no job: the last 30 days, and labour still open</p></div>
            <div className={`${card} p-4`}><p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{stale.length}</p><p className="text-xs text-slate-500">open jobs with no update for 14+ days</p></div>
            <div className={`${card} p-4`}><p className="text-2xl font-bold text-slate-800 dark:text-slate-100">{pct == null ? '—' : `${pct}%`}</p><p className="text-xs text-slate-500">of this week's purchase requests name a job (aim: 70%)</p></div>
          </div>

          {projects.length > 1 && (
            <div className="max-w-sm">
              <SearchableSelect value={project} onChange={setProject} options={projects} placeholder="All projects" />
            </div>
          )}

          <section className={card}>
            <div className="border-b px-4 py-3 dark:border-slate-700">
              <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Requests with no job · {reqs.length}</h2>
              <p className="text-[11px] text-slate-500">The job picked is the project's open job that shares the most words with the request. Check it, then attach.</p>
            </div>
            {reqs.length === 0 ? <p className="flex items-center gap-1.5 p-4 text-sm text-emerald-700 dark:text-emerald-400"><Check className="h-4 w-4" /> Nothing to attach.</p> : (
              <ul className="divide-y dark:divide-slate-700">
                {(moreReq ? reqs : reqs.slice(0, PAGE)).map(r => {
                  const pick = pickOf(r)
                  return (
                    <li key={`${r.kind}-${r.id}`} className="grid grid-cols-1 items-center gap-2 px-4 py-2.5 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.1fr)_19rem]">
                      <div className="min-w-0">
                        <Link to={requestHref(r.kind, r.id)} className="block truncate text-sm text-slate-800 hover:underline dark:text-slate-100">{r.what ?? KIND_LABEL[r.kind]}</Link>
                        <p className="text-[11px] text-slate-500">
                          {KIND_LABEL[r.kind]}{r.code ? ` · ${r.code}` : ''} · {r.project_name.trim()} · {shortDate(r.created_at)}
                          {r.open && <span className="ml-1.5 rounded-full bg-amber-100 px-1.5 py-px font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">still open</span>}
                        </p>
                        {r.copy_of && (
                          <p className="text-[11px] text-amber-700 dark:text-amber-300">
                            Looks like a copy of <Link to={requestHref('labour', r.copy_of)} className="underline">an earlier open request</Link> (same work, same price). Close the one not used.
                          </p>
                        )}
                      </div>
                      <SearchableSelect value={pick} onChange={v => setPicks(p => ({ ...p, [r.id]: v }))}
                        options={r.jobs.map(j => ({ id: j.id, label: jobLabel(j) }))} placeholder="Which job…" />
                      <div className="flex flex-wrap gap-1.5 md:justify-end">
                        <button onClick={() => attach(r)} disabled={!pick || busy === r.id} className={btnDark}><Link2 className="h-3.5 w-3.5" /> Attach</button>
                        {r.kind === 'purchase' && <button onClick={() => skip(r, 'stock')} disabled={busy === r.id} className={btnLine} title="Bought for the store: a job is charged when the store gives it out">For stock</button>}
                        <button onClick={() => skip(r, 'general')} disabled={busy === r.id} className={btnLine} title="Not for any one job">No job</button>
                        {r.kind === 'labour' && r.open && (confirmClose === r.id
                          ? <button onClick={() => closeLabour(r)} disabled={busy === r.id} className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 disabled:opacity-40 dark:border-rose-700 dark:bg-rose-900/30 dark:text-rose-200">Yes, close it</button>
                          : <button onClick={() => setConfirmClose(r.id)} disabled={busy === r.id} className={btnLine} title="The work is finished: close the request and end its workers on it">Done</button>)}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
            {!moreReq && reqs.length > PAGE && <button onClick={() => setMoreReq(true)} className="w-full border-t px-4 py-2 text-xs font-medium text-brand dark:border-slate-700">Show all {reqs.length}</button>}
          </section>

          <section className={card}>
            <div className="border-b px-4 py-3 dark:border-slate-700">
              <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Jobs with no update for 14+ days · {jobs.length}</h2>
              <p className="text-[11px] text-slate-500">A long list of old jobs is why people pick the wrong one, or none. Close what's done; mark the rest as still going.</p>
            </div>
            {jobs.length === 0 ? <p className="flex items-center gap-1.5 p-4 text-sm text-emerald-700 dark:text-emerald-400"><Check className="h-4 w-4" /> Every open job is up to date.</p> : (
              <ul className="divide-y dark:divide-slate-700">
                {(moreJobs ? jobs : jobs.slice(0, PAGE)).map(j => (
                  <li key={j.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2.5">
                    <span className="w-20 shrink-0 font-mono text-[11px] text-slate-500">{j.code ?? '—'}</span>
                    <div className="min-w-0 flex-1">
                      <Link to={`/work-orders/${j.id}`} className="block truncate text-sm text-slate-800 hover:underline dark:text-slate-100">{j.title}</Link>
                      <p className="text-[11px] text-slate-500">{j.project_name.trim()} · {Math.round(Number(j.progress ?? 0))}% · last update {shortDate(j.last_update)} ({daysAgo(j.last_update)} days ago)
                        {j.open_requests > 0 && <span className="text-amber-700 dark:text-amber-400"> · {j.open_requests} request{j.open_requests === 1 ? '' : 's'} still open</span>}</p>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <Link to={`/work-orders/${j.id}`} className={btnDark}>Open to close</Link>
                      <button onClick={() => stillGoing(j.id)} disabled={busy === j.id} className={btnLine}>Still going</button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {!moreJobs && jobs.length > PAGE && <button onClick={() => setMoreJobs(true)} className="w-full border-t px-4 py-2 text-xs font-medium text-brand dark:border-slate-700">Show all {jobs.length}</button>}
          </section>
        </>
      )}
    </div>
  )
}
