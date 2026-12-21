import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { Pill } from '@/components/record/Record'
import { usePayableDrafts } from '@/lib/labourPayRequests'
import { useMyWorkers } from '@/lib/workerDetails'
import { useDayPeople, useDaySettings } from '@/lib/labourDay'
import { useNotificationPrefs } from '@/lib/notifications'
import { LabourFlagsPanel } from '@/components/labour/LabourFlagsPanel'
import { APPROVER_ROLES, BASIS_LABEL, addDays, dayLabel, estimateOf, fmtMoney, isoDay, overtimeSummary, stageOf, useLabourSites, useOvertimeSettings, type LabourRequest, type RequestStage } from '@/lib/labour'
import { ChevronDown, ChevronRight, ClipboardCheck, HardHat, Inbox, Printer, Search, Sheet, UserPlus } from 'lucide-react'

const card = 'rounded-2xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const TABS: { stage: RequestStage; label: string }[] = [
  { stage: 'active', label: 'Open' }, { stage: 'waiting', label: 'Waiting' }, { stage: 'ended', label: 'Ended' }, { stage: 'declined', label: 'Declined' },
]
const STALE_DAYS = 14
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

type Todo = { key: string; n: number; tone: string; label: string; why?: string; act: string; to?: string; onClick?: () => void; busy?: boolean; extra?: ReactNode }

/**
 * Labour in one place. Across the top: this week in numbers and the three
 * things people do most. Then what's waiting on you, each with its reason
 * and its button, and every job grouped by site. On the side, the three
 * steps (Crew, Days, Pay) with all their pages listed.
 */
export default function LabourHomePage() {
  const { role, hasRole } = useAuth()
  const { sites, managedIds, everywhere } = useLabourSites()
  const approver = hasRole(...APPROVER_ROLES)
  const { data: otSettings } = useOvertimeSettings()
  // Reminders reach a phone only through Telegram; most people haven't linked it (514).
  const { data: prefs } = useNotificationPrefs()
  const finance = role === 'finance'
  const siteIds = new Set(sites.map(s => s.id))
  const [tab, setTab] = useState<RequestStage>('active')
  const [q, setQ] = useState('')
  const [openSites, setOpenSites] = useState<Set<string>>(new Set())
  const today = isoDay(new Date())

  const { data: requests = [], isLoading } = useQuery({
    queryKey: ['labour-requests'],
    queryFn: async () => {
      const { data, error } = await supabase.from('labor_requisitions')
        .select('*, projects(project_name), vendors:gang_leader_vendor_id(vendor_name)')
        .order('created_at', { ascending: false }).limit(400)
      if (error) throw error
      return (data ?? []) as LabourRequest[]
    },
  })
  const { data: unpaid = [] } = useQuery({
    queryKey: ['labour-unpaid'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_labour_unpaid').select('*').order('first_day')
      if (error) throw error
      return (data ?? []) as { labor_requisition_id: string; project_id: string; ready: boolean }[]
    },
  })
  // Payment requests (479) the viewer can see: with finance, and drafts not sent yet.
  const { data: payReqs } = useQuery({
    queryKey: ['labour-home-pay-requests'],
    queryFn: async () => {
      const [withFinance, drafts] = await Promise.all([
        supabase.from('labour_pay_requests').select('id', { count: 'exact', head: true }).in('status', ['submitted', 'approved']),
        supabase.from('labour_pay_requests').select('id', { count: 'exact', head: true }).eq('status', 'draft'),
      ])
      return { withFinance: withFinance.count ?? 0, drafts: drafts.count ?? 0 }
    },
  })
  // The PM's side: confirmed pay not yet put in a request.
  const { data: toRequest = [] } = usePayableDrafts(!finance)
  // Workers whose details the site team still has to fill in, or fix (482).
  const { data: myWorkers = [] } = useMyWorkers(!finance)
  const detailsReturned = myWorkers.filter(w => w.returned_reason).length
  const detailsMissing = myWorkers.filter(w => !w.returned_reason && !w.verified && (w.gaps?.length ?? 0) > 0).length

  // Day-rate labour by day (489): asked for by trade, recorded on the PM's
  // day sheet against projects, locked by operations. Dormant until the
  // start date is set.
  const { data: daySettings } = useDaySettings()
  const dayStarted = !!daySettings?.starts_on
  const { me, approver: dayApprover } = useDayPeople()
  const { data: dayTodo } = useQuery({
    queryKey: ['labour-day-todo', dayApprover, me?.id],
    enabled: dayStarted,
    queryFn: async () => {
      const [req, days, unpaidDays] = await Promise.all([
        dayApprover ? supabase.from('labour_day_requests').select('id', { count: 'exact', head: true }).eq('status', 'submitted') : Promise.resolve({ count: 0 }),
        dayApprover ? supabase.from('labour_days').select('id', { count: 'exact', head: true }).eq('status', 'submitted') : Promise.resolve({ count: 0 }),
        supabase.rpc('labour_day_unpaid'),
      ])
      const pay = ((unpaidDays.data ?? []) as { pm_staff_id: string; locked_days: number }[])
        .filter(u => u.locked_days > 0 && (dayApprover || u.pm_staff_id === me?.id)).length
      return { requests: req.count ?? 0, days: days.count ?? 0, pay }
    },
  })
  // Day sheets kept in the last seven days, on the sites the viewer can see.
  const { data: recentDays = 0 } = useQuery({
    queryKey: ['labour-home-recent-days', today],
    enabled: dayStarted,
    queryFn: async () => {
      const { count } = await supabase.from('labour_days').select('id', { count: 'exact', head: true }).gte('work_date', addDays(today, -6))
      return count ?? 0
    },
  })

  // Labour still open on jobs that are already finished (migration 408).
  const { toast } = useToast()
  const canBulkClose = hasRole('admin', 'executive', 'operations_manager', 'hr_officer')
  const { data: onFinished = 0, refetch: refetchFinished } = useQuery({
    queryKey: ['labour-open-on-finished-orders'],
    enabled: canBulkClose,
    queryFn: async () => {
      const { count, error } = await supabase.from('labor_requisitions').select('id, work_orders!inner(status)', { count: 'exact', head: true })
        .eq('status', 'approved').is('closed_at', null).in('work_orders.status', ['completed', 'cancelled'])
      if (error) throw error
      return count ?? 0
    },
  })
  const [closing, setClosing] = useState(false)
  async function closeFinished() {
    if (!confirm(`End the ${onFinished} labour request${onFinished === 1 ? '' : 's'} on finished jobs? Workers are released; days already recorded can still be paid.`)) return
    setClosing(true)
    const { data, error } = await supabase.rpc('close_labour_of_finished_orders')
    setClosing(false)
    if (error) { toast(error.message, 'error'); return }
    refetchFinished()
    toast(`${Number(data ?? 0)} labour request${Number(data) === 1 ? '' : 's'} ended`, 'success')
  }

  // Requests with no work recorded for three weeks (migration 476): end
  // them, or record the work, so "on this job" keeps meaning something.
  type Quiet = { id: string; role_needed: string; project_name: string | null; work_order: string | null; workers: number; last_day: string | null; created_at: string }
  const { data: quiet = [], refetch: refetchQuiet } = useQuery({
    queryKey: ['labour-quiet-requests'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_quiet_requests')
      if (error) throw error
      return (data ?? []) as Quiet[]
    },
  })
  const [showQuiet, setShowQuiet] = useState(false)
  const [ending, setEnding] = useState<string | null>(null)
  async function endQuiet(ids: string[]) {
    if (ids.length > 1 && !confirm(`End all ${ids.length} quiet labour requests? Their workers are released from the jobs; days already recorded can still be paid.`)) return
    setEnding(ids.length > 1 ? 'all' : ids[0])
    let done = 0
    for (const id of ids) {
      const { error } = await supabase.rpc('close_labor_requisition', { p_id: id, p_reason: 'No work recorded for three weeks', p_end_workers: true })
      if (error) { toast(error.message, 'error'); break }
      done++
    }
    setEnding(null)
    refetchQuiet()
    if (done) toast(`${done} labour request${done === 1 ? '' : 's'} ended`, 'success')
  }

  // Everyone who isn't an approver or finance sees their own sites' requests.
  const mine = everywhere || finance ? requests : requests.filter(r => siteIds.has(r.project_id))
  const toApprove = approver ? requests.filter(r => r.status === 'pending') : []
  const staleCutoff = addDays(today, -STALE_DAYS)
  const staleToApprove = toApprove.filter(r => r.created_at < staleCutoff).length
  const toConfirm = unpaid.filter(u => u.ready && (hasRole('admin', 'operations_manager') || managedIds.has(u.project_id)))
  const active = mine.filter(r => stageOf(r) === 'active')
  const waiting = mine.filter(r => stageOf(r) === 'waiting')
  const noWorkers = active.filter(r => !r.slots_filled && siteIds.has(r.project_id))
  const activeSites = new Set(active.map(r => r.project_id)).size
  const activeWorkers = active.reduce((n, r) => n + Number(r.slots_filled ?? 0), 0)
  const staleWaiting = waiting.filter(r => r.created_at < staleCutoff).length

  // Said as who is waiting and for how much, not as a count of sheets.
  const waitingWorkers = toRequest.reduce((n, d) => n + Number(d.workers ?? 0), 0)
  const waitingPay = toRequest.reduce((n, d) => n + Number(d.amount ?? 0), 0)
  const showTab = (s: RequestStage) => () => { setTab(s); document.getElementById('labour-jobs')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  const todo: Todo[] = [
    ...(toApprove.length ? [{ key: 'approve', n: toApprove.length, tone: 'bg-amber-500', label: 'Requests to approve', act: 'Review', onClick: showTab('waiting'),
      why: staleToApprove ? `${plural(staleToApprove, 'has', 'have')} waited over two weeks: approve them or decline the stale ones` : 'Approve them so the PM can add workers' }] : []),
    ...(dayTodo?.requests ? [{ key: 'crew', n: dayTodo.requests, tone: 'bg-amber-500', label: 'Crew changes to approve', act: 'Review', to: '/labour/day-requests' }] : []),
    ...(detailsReturned ? [{ key: 'returned', n: detailsReturned, tone: 'bg-red-600', label: 'Worker details sent back by HR', why: 'Fix them so these workers can be paid', act: 'Fix', to: '/labour/workers' }] : []),
    ...(dayTodo?.days ? [{ key: 'lock', n: dayTodo.days, tone: 'bg-blue-600', label: `${dayTodo.days === 1 ? 'Day sheet' : 'Day sheets'} to review and lock`, why: 'Locked days go to pay', act: 'Open', to: '/labour/days' }] : []),
    ...(dayTodo?.pay ? [{ key: 'daypay', n: dayTodo.pay, tone: 'bg-blue-600', label: 'Locked day sheets to confirm for pay', act: 'Confirm', to: '/labour/pay' }] : []),
    ...(toConfirm.length ? [{ key: 'weeks', n: toConfirm.length, tone: 'bg-blue-600', label: `${toConfirm.length === 1 ? 'Week' : 'Weeks'} to confirm for pay`, why: 'Crew-leader work recorded and ready', act: 'Confirm', to: '/labour/pay' }] : []),
    ...(toRequest.length ? [{ key: 'request', n: toRequest.length, tone: 'bg-blue-600', act: 'Request', to: '/labour/pay?tab=requests&view=mine',
      label: `${plural(waitingWorkers, 'worker is', 'workers are')} waiting for ${fmtMoney(waitingPay)}`, why: 'Confirmed pay to send in a payment request' }] : []),
    ...(payReqs?.drafts && !finance ? [{ key: 'drafts', n: payReqs.drafts, tone: 'bg-blue-600', label: 'Payment requests still in draft', why: "Confirmed pay that hasn't gone to finance yet", act: 'Send', to: '/labour/pay?tab=requests&view=mine' }] : []),
    ...((finance || role === 'admin') && payReqs?.withFinance ? [{ key: 'finance', n: payReqs.withFinance, tone: 'bg-emerald-600', label: 'Payment requests to approve or pay', act: 'Open', to: '/labour/pay?tab=requests' }] : []),
    ...(detailsMissing ? [{ key: 'missing', n: detailsMissing, tone: 'bg-amber-500', label: 'Workers with details missing', why: 'Their pay waits until the details are in', act: 'Fill in', to: '/labour/workers' }] : []),
    ...(noWorkers.length ? [{ key: 'noworkers', n: noWorkers.length, tone: 'bg-slate-500', label: 'Approved, no workers added yet', act: 'Show', onClick: showTab('active') }] : []),
    ...(canBulkClose && onFinished > 0 ? [{ key: 'finished', n: onFinished, tone: 'bg-amber-500', label: 'Labour still open on finished work orders', why: 'Workers are released; days already recorded can still be paid', act: closing ? 'Ending…' : 'End them', onClick: closeFinished, busy: closing }] : []),
    ...(quiet.length ? [{ key: 'quiet', n: quiet.length, tone: 'bg-slate-500', label: 'Gone quiet', why: 'Approved labour with no work recorded for three weeks: end it, or record the work', act: showQuiet ? 'Hide' : 'Show', onClick: () => setShowQuiet(v => !v),
      extra: showQuiet && (
        <div className="border-t bg-slate-50/60 dark:border-slate-700 dark:bg-slate-900/20">
          <ul className="divide-y dark:divide-slate-700">
            {quiet.map(r => (
              <li key={r.id} className="flex items-center gap-3 py-2.5 pl-14 pr-4">
                <Link to={`/labour/${r.id}`} className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{r.role_needed} <span className="font-normal text-slate-500">· {r.project_name}</span></p>
                  <p className="truncate text-xs text-slate-500">{r.work_order ?? 'No work order'} · {plural(r.workers, 'worker')} · {r.last_day ? `last worked ${dayLabel(r.last_day)}` : 'never worked'}</p>
                </Link>
                <button onClick={() => endQuiet([r.id])} disabled={!!ending} className="shrink-0 rounded-lg border px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-white disabled:opacity-50 dark:border-slate-600 dark:text-slate-300">
                  {ending === r.id ? 'Ending…' : 'End'}
                </button>
              </li>
            ))}
          </ul>
          <div className="flex justify-end border-t px-4 py-2.5 dark:border-slate-700">
            <button onClick={() => endQuiet(quiet.map(r => r.id))} disabled={!!ending} className="rounded-lg bg-slate-700 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
              {ending === 'all' ? 'Ending…' : `End all ${quiet.length}`}
            </button>
          </div>
        </div>
      ) }] : []),
  ]

  // The jobs, by site.
  const needle = q.trim().toLowerCase()
  const shown = mine.filter(r => stageOf(r) === tab)
    .filter(r => !needle || `${r.role_needed} ${r.projects?.project_name ?? ''} ${r.scope_of_work ?? ''}`.toLowerCase().includes(needle))
  const count = (s: RequestStage) => mine.filter(r => stageOf(r) === s).length
  const bySite = [...shown.reduce((m, r) => {
    const g = m.get(r.project_id) ?? { id: r.project_id, name: r.projects?.project_name?.trim() || 'No project', jobs: [] as LabourRequest[], workers: 0 }
    g.jobs.push(r); g.workers += Number(r.slots_filled ?? 0)
    return m.set(r.project_id, g)
  }, new Map<string, { id: string; name: string; jobs: LabourRequest[]; workers: number }>()).values()].sort((a, b) => b.jobs.length - a.jobs.length || a.name.localeCompare(b.name))
  // A search, or a single site, opens everything; otherwise sites open on a tap.
  const isOpen = (id: string) => !!needle || bySite.length === 1 || openSites.has(id)
  const toggleSite = (id: string) => setOpenSites(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  // Crew, Days, Pay: each step's main page and everything else that belongs to it.
  const steps: { n: number; word: string; does: string; main: { to: string; label: string }; links: { to: string; label: string; n?: number }[] }[] = [
    { n: 1, word: 'Crew', does: 'Who is working', main: { to: '/labour/crew', label: 'Open the crew' },
      links: [{ to: '/labour/new', label: 'New job' }, ...(dayStarted ? [{ to: '/labour/day-requests', label: 'Change the crew', n: dayTodo?.requests }] : []),
        { to: '/labour/crew/workers', label: 'Workers by PM' }, { to: '/labour/workers', label: 'Worker details', n: detailsReturned + detailsMissing }, { to: '/labour/rates', label: 'Trades & rates' }] },
    dayStarted
      ? { n: 2, word: 'Days', does: 'What they worked', main: { to: '/labour/day', label: "Today's day sheet" },
          links: [{ to: '/labour/week-sheet', label: 'Week sheet' }, { to: '/labour/week-by-job', label: 'Week by work order' }, { to: '/labour/site-sheets', label: 'Site week sheets' }, { to: '/labour/site-staff', label: 'Our staff on site' },
            { to: '/labour/days', label: 'Review days', n: dayTodo?.days }, { to: '/labour/record', label: 'Crew-leader jobs' }, { to: '/labour/overtime', label: 'Overtime' }] }
      : { n: 2, word: 'Days', does: 'What they worked', main: { to: '/labour/record', label: 'Record today' },
          links: [{ to: '/labour/record/week', label: 'Record a week' }, { to: '/labour/site-sheets', label: 'Site week sheets' }, { to: '/labour/site-staff', label: 'Our staff on site' }, { to: '/labour/overtime', label: 'Overtime' }] },
    { n: 3, word: 'Pay', does: 'What they are owed', main: { to: '/labour/pay', label: 'Send the pay' },
      links: [{ to: '/labour/pay?tab=requests', label: 'Payment requests', n: (payReqs?.drafts ?? 0) + (payReqs?.withFinance ?? 0) }, ...(hasRole('admin', 'finance', 'operations_manager') ? [{ to: '/labour/pay?tab=attention', label: 'Needs attention' }, { to: '/labour/pay?tab=cash', label: 'Cashier' }] : [])] },
  ]
  const recordTo = dayStarted ? '/labour/day' : '/labour/record'
  const monday = addDays(today, -((new Date(`${today}T00:00:00`).getDay() + 6) % 7))

  const tiles: { label: string; n: number; sub: string; warn?: boolean; onClick?: () => void; to?: string }[] = [
    { label: 'Jobs open', n: active.length, sub: `on ${plural(activeSites, 'site')} · ${plural(activeWorkers, 'worker')}`, onClick: showTab('active') },
    { label: 'Waiting for approval', n: waiting.length, sub: staleWaiting ? `${staleWaiting} older than two weeks` : 'none older than two weeks', warn: staleWaiting > 0, onClick: showTab('waiting') },
    dayStarted
      ? { label: 'Day sheets, last 7 days', n: recentDays, sub: dayTodo?.days ? `${dayTodo.days} to review and lock` : 'none waiting to lock', to: dayApprover ? '/labour/days' : '/labour/day' }
      : { label: 'Weeks to confirm', n: toConfirm.length, sub: 'crew-leader work ready for pay', to: '/labour/pay' },
    { label: 'Pay', n: payReqs?.withFinance ?? 0, sub: `${payReqs?.withFinance === 1 ? 'request' : 'requests'} with finance${payReqs?.drafts ? ` · ${payReqs.drafts} draft${payReqs.drafts === 1 ? '' : 's'}` : ''}`, to: '/labour/pay?tab=requests' },
  ]

  return (
    <div className="mx-auto max-w-6xl space-y-5 pb-10">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-[999_1_280px]">
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><HardHat className="h-5 w-5 text-brand" /> Labour</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">This week, {dayLabel(monday)} – {dayLabel(addDays(monday, 5))} · {activeSites ? `work open on ${plural(activeSites, 'site')}` : 'no work open'}</p>
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Link to={recordTo} className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-brand px-4 text-sm font-semibold text-brand-foreground sm:flex-none"><ClipboardCheck className="h-4 w-4" /> Record today</Link>
          <Link to="/labour/new" className="hidden h-11 items-center gap-2 rounded-xl border bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 sm:inline-flex dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"><UserPlus className="h-4 w-4" /> Ask for workers</Link>
          <Link to="/labour/site-sheets" className="hidden h-11 items-center gap-2 rounded-xl border bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 sm:inline-flex dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"><Printer className="h-4 w-4" /> Print site sheets</Link>
        </div>
      </div>

      {/* On a phone the three steps come first, as three buttons; their pages are listed at the bottom. */}
      <div className="grid grid-cols-3 gap-2 lg:hidden">
        {steps.map(s => (
          <Link key={s.word} to={s.main.to} className={`${card} flex flex-col items-center gap-0.5 px-1.5 py-3 text-center hover:border-brand`}>
            <span className="text-base font-bold text-slate-800 dark:text-slate-100">{s.word}</span>
            <span className="text-[11px] text-slate-500">{s.does}</span>
          </Link>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
        {tiles.map(t => {
          const cls = `rounded-2xl border p-3 text-left sm:p-4 ${t.warn ? 'border-amber-200 bg-amber-50 dark:border-amber-800/40 dark:bg-amber-900/10' : 'bg-white hover:border-brand dark:border-slate-700 dark:bg-slate-800'}`
          const inner = <>
            <span className={`block text-xs font-semibold ${t.warn ? 'text-amber-800 dark:text-amber-200' : 'text-slate-500'}`}>{t.label}</span>
            <span className={`mt-1 block text-2xl font-bold sm:text-3xl ${t.warn ? 'text-amber-900 dark:text-amber-100' : 'text-slate-800 dark:text-slate-100'}`}>{t.n}</span>
            <span className={`block text-xs ${t.warn ? 'text-amber-800 dark:text-amber-200' : 'text-slate-500'}`}>{t.sub}</span>
          </>
          return t.to ? <Link key={t.label} to={t.to} className={cls}>{inner}</Link> : <button key={t.label} onClick={t.onClick} className={cls}>{inner}</button>
        })}
      </div>

      <div className="flex flex-wrap items-start gap-5">
        <div className="min-w-0 flex-[999_1_560px] space-y-5">
          {todo.length > 0 && (
            <section className={`${card} overflow-hidden`}>
              <h2 className="flex items-center gap-2 border-b px-4 py-3 font-semibold text-slate-800 dark:border-slate-700 dark:text-slate-100"><Inbox className="h-4 w-4 text-slate-400" /> Waiting on you</h2>
              <ul className="divide-y dark:divide-slate-700">
                {todo.map(t => {
                  const btn = 'inline-flex h-9 shrink-0 items-center rounded-lg border px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'
                  return (
                    <li key={t.key}>
                      <div className="flex items-center gap-3 px-4 py-3">
                        <span className={`min-w-[2rem] rounded-full px-2 py-0.5 text-center text-xs font-bold text-white ${t.tone}`}>{t.n}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{t.label}</span>
                          {t.why && <span className="block text-xs text-slate-500">{t.why}</span>}
                        </span>
                        {t.to ? <Link to={t.to} className={btn}>{t.act}</Link> : <button onClick={t.onClick} disabled={t.busy} className={btn}>{t.act}</button>}
                      </div>
                      {t.extra}
                    </li>
                  )
                })}
              </ul>
            </section>
          )}

          {dayApprover && <LabourFlagsPanel compact />}

          <section id="labour-jobs" className={`${card} scroll-mt-4 overflow-hidden`}>
            <div className="flex flex-wrap items-center gap-2.5 border-b px-4 py-3 dark:border-slate-700">
              <h2 className="flex-auto font-semibold text-slate-800 dark:text-slate-100">Jobs by site</h2>
              <div className="flex flex-wrap gap-1.5">
                {TABS.map(t => (
                  <button key={t.stage} onClick={() => setTab(t.stage)}
                    className={`h-8 rounded-full px-3 text-xs ${tab === t.stage ? 'bg-brand font-semibold text-brand-foreground' : 'border font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700'}`}>
                    {t.label} {count(t.stage)}
                  </button>
                ))}
              </div>
              <label className="relative flex-[1_1_200px]">
                <span className="sr-only">Search jobs</span>
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search work or site…"
                  className="h-9 w-full rounded-lg border bg-slate-50 pl-8 pr-3 text-base outline-none sm:text-sm dark:border-slate-700 dark:bg-slate-900/40 dark:text-slate-100" />
              </label>
            </div>
            {tab === 'waiting' && staleWaiting > 0 && (
              <p className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-slate-700 dark:bg-amber-900/10 dark:text-amber-200">{staleWaiting} of these have waited over two weeks. Approve them, or decline the ones no longer needed.</p>
            )}
            {isLoading ? <p className="p-6 text-center text-sm text-slate-400">Loading…</p> : bySite.length === 0 ? (
              <p className="p-6 text-center text-sm text-slate-400">{needle ? 'Nothing matches.' : 'Nothing here.'}</p>
            ) : (
              <ul className="divide-y dark:divide-slate-700">
                {bySite.map(s => {
                  const open = isOpen(s.id)
                  return (
                    <li key={s.id}>
                      <button onClick={() => toggleSite(s.id)} aria-expanded={open}
                        className={`flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 dark:hover:bg-slate-700/40 ${open ? 'bg-slate-50 dark:bg-slate-900/30' : ''}`}>
                        {open ? <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" /> : <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />}
                        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{s.name}</span>
                        <span className="shrink-0 text-xs text-slate-500">{plural(s.jobs.length, 'job')}{tab === 'active' ? ` · ${plural(s.workers, 'worker')}` : ''}</span>
                      </button>
                      {open && (
                        <ul className="divide-y border-t dark:divide-slate-700 dark:border-slate-700">
                          {s.jobs.map(r => {
                            const est = estimateOf(r)
                            const old = tab === 'waiting' && r.created_at < staleCutoff
                            return (
                              <li key={r.id}>
                                <Link to={`/labour/${r.id}`} className="flex items-center gap-3 py-2.5 pl-11 pr-4 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium text-slate-800 dark:text-slate-100">{r.role_needed}{r.headcount > 1 ? ` × ${r.headcount}` : ''}</span>
                                    <span className="block truncate text-xs text-slate-500">
                                      {r.start_date ? dayLabel(r.start_date) : 'No start date'}{r.end_date ? ` → ${dayLabel(r.end_date)}` : ''}
                                      {tab === 'waiting' ? ` · asked ${dayLabel(r.created_at.slice(0, 10))}` : ''}
                                    </span>
                                  </span>
                                  {old && <Pill tone="amber">Over two weeks</Pill>}
                                  <span className="hidden shrink-0 rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-600 sm:inline dark:bg-slate-700 dark:text-slate-300">{BASIS_LABEL[r.payment_basis]}</span>
                                  {tab === 'active' && <span className="w-20 shrink-0 text-right text-xs text-slate-500">{r.slots_filled ? plural(r.slots_filled, 'worker') : 'No workers'}</span>}
                                  {tab === 'waiting' && est != null && <span className="w-24 shrink-0 text-right text-xs text-slate-500">{fmtMoney(est)}</span>}
                                </Link>
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          {sites.length === 0 && !everywhere && !finance && (
            <p className="text-center text-xs text-slate-400">You'll see requests here once you manage or run a site. <Pill>Tip</Pill> anyone can open a request link they're sent.</p>
          )}
        </div>

        <aside className="min-w-0 flex-[1_1_300px] space-y-3">
          {steps.map(s => (
            <section key={s.word} className={`${card} p-4`}>
              <div className="flex items-center gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand text-sm font-bold text-brand-foreground">{s.n}</span>
                <span className="flex-1">
                  <span className="block font-bold text-slate-800 dark:text-slate-100">{s.word}</span>
                  <span className="block text-xs text-slate-500">{s.does}</span>
                </span>
              </div>
              <Link to={s.main.to} className="mt-3 hidden h-10 items-center justify-center rounded-lg bg-slate-100 text-sm font-semibold text-slate-800 hover:bg-slate-200 lg:flex dark:bg-slate-700 dark:text-slate-100 dark:hover:bg-slate-600">{s.main.label}</Link>
              <div className="mt-2 flex flex-col">
                {s.links.map(l => (
                  <Link key={l.to} to={l.to} className="flex items-center justify-between border-b border-slate-100 px-0.5 py-2 text-sm text-slate-700 last:border-0 hover:text-brand dark:border-slate-700 dark:text-slate-300">
                    <span>{l.label}</span>
                    {l.n ? <span className="rounded-full bg-blue-600 px-1.5 text-[11px] font-bold text-white">{l.n}</span> : <ChevronRight className="h-3.5 w-3.5 text-slate-300" />}
                  </Link>
                ))}
              </div>
            </section>
          ))}
          {!dayStarted && hasRole('admin', 'operations_manager') && (
            <Link to="/labour/days" className={`${card} flex items-center gap-3 px-4 py-3 text-sm hover:border-brand`}>
              <Sheet className="h-4 w-4 shrink-0 text-brand" />
              <span className="flex-1 text-slate-700 dark:text-slate-200">Day sheets aren't started yet: day-rate workers are still asked for and recorded on work orders. <span className="text-brand">Set a start date</span></span>
            </Link>
          )}
          <p className="px-1 text-xs text-slate-500">
            Overtime: {overtimeSummary({ overtime_rule: 'company', overtime_multiplier: null, overtime_hour_rate: null }, otSettings)}.
            {prefs !== undefined && !prefs?.telegram_chat_id && <> Get what's waiting each morning, and "who worked today?" at 5:30 pm, on Telegram: <Link to="/settings/notifications" className="font-medium text-brand">connect</Link>.</>}
          </p>
        </aside>
      </div>
    </div>
  )
}
