import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { useMyJobIds } from '@/lib/workOrders'
import { formatDate } from '@/lib/utils'
import {
  TRADES, isOpen, maintCard, useIsMaintManager, useMaintChecks, useMaintCosts, useKeepsMachines, useMaintJobs, useMaintMachines, useMaintPlaces, useTradePeople,
  type MaintCheck, type MaintJob,
} from '@/lib/maintenance'
import { Empty, JobCard, ReportSheet } from './MaintParts'
import { ChecksTab, CheckRunSheet } from './MaintChecks'
import { MachinesTab } from './MaintMachines'
import { CostsTab } from './MaintCosts'
import { GarageTab } from './MaintGarage'
import { NeedSheet } from './MaintPay'
import { TradePeopleSheet } from './MaintTradePeople'
import { AlertOctagon, CheckCircle2, ClipboardCheck, Hammer, Plus, Search, ShoppingCart, Users, Wrench } from 'lucide-react'

type Tab = 'mine' | 'open' | 'checks' | 'machines' | 'garage' | 'done' | 'costs'
const COST_ROLES = ['admin', 'executive', 'operations_manager', 'project_manager', 'finance'] as const

// Stopped work first, then by priority, then the oldest.
const byUrgency = (a: MaintJob, b: MaintJob) =>
  Number(b.is_down) - Number(a.is_down) || a.priority_rank - b.priority_rank || a.reported_at.localeCompare(b.reported_at)

export default function MaintenancePage() {
  const [params, setParams] = useSearchParams()
  const { hasRole, isOpsManager } = useAuth()
  const canSeeCosts = hasRole(...COST_ROLES) || isOpsManager
  const { data: me } = useMyStaffId()
  const { data: manager = false } = useIsMaintManager()
  const { data: jobs = [], isLoading } = useMaintJobs()
  const { data: checks = [] } = useMaintChecks()
  const { data: machines = [] } = useMaintMachines()
  const { data: keeps = false } = useKeepsMachines()
  const { data: tradePeople = [] } = useTradePeople()
  const { data: costs } = useMaintCosts(canSeeCosts)
  const { data: places = [] } = useMaintPlaces()
  const [reporting, setReporting] = useState(false)
  const [peopleOpen, setPeopleOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [q, setQ] = useState('')
  const [trade, setTrade] = useState('')
  const [place, setPlace] = useState('')

  const myId = me?.id ?? null
  const myTrades = useMemo(() => new Set(tradePeople.filter(t => t.staff_id === myId).map(t => t.trade)), [tradePeople, myId])
  const mineJobs = useMemo(() => jobs.filter(j => isOpen(j.status) && !!myId && j.assigned_staff_id === myId).sort(byUrgency), [jobs, myId])
  const myChecks = useMemo(() => checks.filter(c => c.active && c.days_to_due <= 0
    && (c.assigned_staff_id === myId || (!c.assigned_staff_id && myTrades.has(c.trade)))), [checks, myId, myTrades])
  const worksHere = myTrades.size > 0 || mineJobs.length > 0
  const tab = (params.get('tab') as Tab) || (worksHere ? 'mine' : 'open')
  const setTab = (t: Tab) => setParams(p => { const n = new URLSearchParams(p); n.set('tab', t); return n }, { replace: true })

  const match = (j: MaintJob) => (!trade || j.trade === trade) && (!place || j.property_id === place)
    && (!q || `${j.code} ${j.title} ${j.machine_name ?? ''} ${j.location_note ?? ''} ${j.assigned_name ?? ''}`.toLowerCase().includes(q.toLowerCase()))
  const open = useMemo(() => jobs.filter(j => isOpen(j.status)).sort(byUrgency), [jobs])
  const down = open.filter(j => j.is_down)
  const checksDue = checks.filter(c => c.active && c.days_to_due <= 0)
  const done = useMemo(() => jobs.filter(j => !isOpen(j.status)), [jobs])

  const away = machines.filter(m => m.garage_trip_id)
  const today = new Date().toISOString().slice(0, 10)

  const tabs: { key: Tab; label: string; n?: number; alert?: boolean }[] = [
    ...(worksHere ? [{ key: 'mine' as Tab, label: 'My work', n: mineJobs.length + myChecks.length, alert: mineJobs.some(j => j.is_down) }] : []),
    { key: 'open', label: 'Open', n: open.length, alert: down.length > 0 },
    { key: 'checks', label: 'Planned checks', n: checksDue.length, alert: checksDue.some(c => c.days_to_due < 0) },
    { key: 'machines', label: 'Machines' },
    { key: 'garage', label: 'Garage', n: away.length, alert: away.some(m => !!m.garage_due && m.garage_due < today) },
    { key: 'done', label: 'Fixed' },
    ...(canSeeCosts ? [{ key: 'costs' as Tab, label: 'Costs' }] : []),
  ]

  return (
    <div className="space-y-4 pb-20 sm:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Wrench className="h-5 w-5 text-brand" /> Maintenance</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Looking after our own workshops, offices and machines, by trade. Report anything broken; the person for that trade picks it up.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manager && (
            <button onClick={() => setPeopleOpen(true)} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
              <Users className="h-4 w-4" /> Who does each trade
            </button>
          )}
          {(manager || myTrades.size > 0 || keeps) && (
            <button onClick={() => setAsking(true)} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
              <ShoppingCart className="h-4 w-4" /> Parts, payment or garage
            </button>
          )}
          <button onClick={() => setReporting(true)} className="hidden items-center gap-1.5 rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90 sm:inline-flex">
            <Plus className="h-4 w-4" /> Report a fault
          </button>
        </div>
      </div>

      {down.length > 0 && (
        <button onClick={() => setTab('open')} className="flex w-full items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-left text-sm text-red-800 dark:border-red-900/50 dark:bg-red-900/20 dark:text-red-200">
          <AlertOctagon className="h-4 w-4 shrink-0" />
          <span><b>{down.length}</b> {down.length === 1 ? 'fault is' : 'faults are'} stopping work: {down.slice(0, 3).map(j => j.machine_name ?? j.title).join(', ')}{down.length > 3 ? '…' : ''}</span>
        </button>
      )}

      <div className="flex gap-1 overflow-x-auto border-b dark:border-slate-700">
        {tabs.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`shrink-0 border-b-2 px-3 pb-2 text-sm font-medium ${tab === t.key ? 'border-brand text-brand' : 'border-transparent text-slate-500'}`}>
            {t.label}
            {t.n != null && <span className={`ml-1 rounded-full px-1.5 text-xs ${t.alert ? 'bg-red-100 text-red-700' : t.n > 0 ? 'bg-amber-100 text-amber-700' : 'text-slate-400'}`}>{t.n}</span>}
          </button>
        ))}
      </div>

      {(tab === 'open' || tab === 'done') && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[180px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search…" className="w-full rounded-lg border py-2 pl-9 pr-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
          </div>
          <select value={trade} onChange={e => setTrade(e.target.value)} aria-label="Trade" className="rounded-lg border px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            <option value="">All trades</option>
            {TRADES.map(t => <option key={t.value} value={t.value}>{t.emoji} {t.label}</option>)}
          </select>
          <select value={place} onChange={e => setPlace(e.target.value)} aria-label="Place" className="rounded-lg border px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            <option value="">All places</option>
            {places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
      )}

      {isLoading ? <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
        : tab === 'mine' ? <MyWork jobs={mineJobs} checks={myChecks} costs={costs} />
        : tab === 'open' ? <JobGrid jobs={open.filter(match)} costs={costs} empty={<><CheckCircle2 className="h-4 w-4 text-emerald-500" /> Nothing open. Report a fault when something breaks.</>} />
        : tab === 'checks' ? <ChecksTab manager={manager} />
        : tab === 'machines' ? <MachinesTab />
        : tab === 'garage' ? <GarageTab />
        : tab === 'done' ? <JobGrid jobs={done.filter(match).slice(0, 120)} costs={costs} empty="Nothing fixed yet." />
        : <CostsTab />}

      {/* On a phone the report button sits at the bottom, always in reach. */}
      <button onClick={() => setReporting(true)}
        className="fixed inset-x-4 bottom-4 z-30 inline-flex items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white shadow-lg sm:hidden">
        <Plus className="h-4 w-4" /> Report a fault
      </button>

      {reporting && <ReportSheet onClose={() => setReporting(false)} />}
      {asking && <NeedSheet work={manager || myTrades.size > 0} garage={keeps} onClose={() => setAsking(false)} />}
      {peopleOpen && <TradePeopleSheet onClose={() => setPeopleOpen(false)} />}
    </div>
  )
}

function JobGrid({ jobs, costs, empty }: { jobs: MaintJob[]; costs?: Map<string, { total: number }>; empty: React.ReactNode }) {
  if (!jobs.length) return <Empty>{empty}</Empty>
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
      {jobs.map(j => <JobCard key={j.id} j={j} cost={costs?.get(j.id)?.total} />)}
    </div>
  )
}

// The trade person's day: stopped work first, then their jobs, the checks
// due, and the project jobs they're on (work orders), all in one list.
function MyWork({ jobs, checks, costs }: { jobs: MaintJob[]; checks: MaintCheck[]; costs?: Map<string, { total: number }> }) {
  const [run, setRun] = useState<string | null>(null)
  const ids = useMyJobIds()
  const { data: projectJobs = [] } = useQuery({
    queryKey: ['my-open-work-orders', [...ids].sort().join(',')],
    queryFn: async () => {
      const { data, error } = await supabase.from('work_orders').select('id, code, title, scope_of_work, status, work_type, target_completion_date, current_progress_pct, projects(project_name)')
        .in('id', [...ids]).in('status', ['requested', 'in_progress']).order('target_completion_date', { ascending: true, nullsFirst: false })
      if (error) throw error
      return (data ?? []) as unknown as { id: string; code: string | null; title: string | null; scope_of_work: string | null; status: string; work_type: string; target_completion_date: string | null; current_progress_pct: number | null; projects: { project_name: string } | null }[]
    },
    enabled: ids.size > 0,
  })
  const urgent = jobs.filter(j => j.is_down || j.priority === 'urgent')
  const rest = jobs.filter(j => !urgent.includes(j))
  const checkToRun = checks.find(c => c.id === run)

  return (
    <div className="space-y-5">
      {urgent.length > 0 && (
        <section className="space-y-2">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-red-700 dark:text-red-300"><AlertOctagon className="h-4 w-4" /> Do these first</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{urgent.map(j => <JobCard key={j.id} j={j} cost={costs?.get(j.id)?.total} />)}</div>
        </section>
      )}
      <section className="space-y-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"><ClipboardCheck className="h-4 w-4" /> Checks due</h2>
        {checks.length === 0 ? <p className="text-sm text-slate-400">No checks due.</p> : (
          <ul className={`${maintCard} divide-y dark:divide-slate-700`}>
            {checks.map(c => (
              <li key={c.id} className="flex items-center gap-3 px-4 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{c.title}</p>
                  <p className="truncate text-xs text-slate-500">{c.items.length} thing{c.items.length === 1 ? "" : "s"} to check{c.place_name ? ` · ${c.place_name}` : ''}{c.machine_name ? ` · ${c.machine_name}` : ''}
                    {c.days_to_due < 0 ? <span className="font-medium text-red-600"> · {-c.days_to_due} day{c.days_to_due === -1 ? '' : 's'} late</span> : ' · today'}</p>
                </div>
                <button onClick={() => setRun(c.id)} className="shrink-0 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white">Do it</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"><Wrench className="h-4 w-4" /> My maintenance jobs</h2>
        {rest.length === 0 ? <p className="text-sm text-slate-400">{urgent.length ? 'Nothing else.' : 'None open.'}</p>
          : <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">{rest.map(j => <JobCard key={j.id} j={j} cost={costs?.get(j.id)?.total} />)}</div>}
      </section>
      {projectJobs.length > 0 && (
        <section className="space-y-2">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"><Hammer className="h-4 w-4" /> Project jobs I'm on</h2>
          <ul className={`${maintCard} divide-y dark:divide-slate-700`}>
            {projectJobs.map(w => (
              <li key={w.id}>
                <Link to={`/work-orders/${w.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{w.title || w.scope_of_work}</p>
                    <p className="truncate text-xs text-slate-500">{w.code ? `${w.code} · ` : ''}{w.projects?.project_name ?? ''} · {w.work_type === 'workshop' ? 'Workshop' : 'Site'}{w.target_completion_date ? ` · due ${formatDate(w.target_completion_date)}` : ''}</p>
                  </div>
                  <span className="text-xs font-semibold tabular-nums text-slate-600 dark:text-slate-300">{Math.round(Number(w.current_progress_pct ?? 0))}%</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {checkToRun && <CheckRunSheet check={checkToRun} onClose={() => setRun(null)} />}
    </div>
  )
}
