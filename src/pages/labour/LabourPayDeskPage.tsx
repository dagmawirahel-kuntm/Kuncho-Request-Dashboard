import { useCallback, useEffect, type ElementType } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Banknote, CalendarDays, CalendarRange, Hammer, LayoutGrid, RefreshCw, Users, Workflow } from 'lucide-react'
import { mondayOf, thisMonday, useAttention } from '@/lib/labourDesk'
import { BoardTab } from './desk/BoardTab'
import { WorkersTab } from './desk/WorkersTab'
import { AttentionTab } from './desk/AttentionTab'
import { PipelineTab } from './desk/PipelineTab'
import { JobsTab } from './desk/JobsTab'
import { CashTab } from './desk/CashTab'
import { AttendanceTab } from './desk/AttendanceTab'

type TabId = 'board' | 'attention' | 'workers' | 'pipeline' | 'jobs' | 'cash' | 'attendance'
const TABS: { id: TabId; label: string; icon: ElementType; hint: string }[] = [
  { id: 'board', label: 'Sites by week', icon: LayoutGrid, hint: 'Each site’s week and where its pay is' },
  { id: 'attention', label: 'Needs attention', icon: AlertTriangle, hint: 'What is wrong or stuck' },
  { id: 'workers', label: 'People', icon: Users, hint: 'Each person’s pay' },
  { id: 'pipeline', label: 'Pipeline', icon: Workflow, hint: 'Pay by stage' },
  { id: 'jobs', label: 'Piece work', icon: Hammer, hint: 'Jobs, estimates and crews' },
  { id: 'cash', label: 'Cashier', icon: Banknote, hint: 'Batches with the cashier' },
  { id: 'attendance', label: 'Day by day', icon: CalendarDays, hint: 'A site’s week, worker by day' },
]

// The labour pay desk (552): the same pay from seven sides. From a tablet up
// it is a fixed screen — tabs and headings stay put, panes scroll on their
// own, details open beside the list — so it works like a desk, not a long
// phone page. Keys 1–7 switch tabs.
export default function LabourPayDeskPage() {
  const qc = useQueryClient()
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'board') as TabId
  const week = mondayOf(params.get('week') ?? thisMonday())
  const project = params.get('project')
  const { data: attention = [] } = useAttention()
  const high = attention.filter(a => a.severity === 'high').length

  const set = useCallback((patch: Record<string, string | null>) => setParams(p => {
    const n = new URLSearchParams(p)
    for (const [k, v] of Object.entries(patch)) { if (v == null) n.delete(k); else n.set(k, v) }
    return n
  }, { replace: true }), [setParams])
  const goTo = useCallback((t: string, extra: Record<string, string> = {}) => set({ tab: t, ...extra }), [set])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)))) return
      const i = Number(e.key) - 1
      if (i >= 0 && i < TABS.length) set({ tab: TABS[i].id })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [set])

  const refresh = () => ['labour-pay-weeks', 'labour-pay-pipeline', 'labour-desk-workers', 'labour-desk-attention', 'labour-desk-jobs', 'labour-desk-cash', 'labour-desk-attendance']
    .forEach(k => qc.invalidateQueries({ queryKey: [k] }))

  return (
    <div className="flex flex-col gap-3 pb-6 md:absolute md:inset-0 md:overflow-hidden md:p-5 md:pb-5 lg:p-6">
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="mr-auto min-w-0">
          <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100">
            <CalendarRange className="h-5 w-5 text-brand" /> Labour pay desk
          </h1>
          <p className="hidden text-xs text-slate-500 lg:block dark:text-slate-400">{TABS.find(t => t.id === tab)?.hint}</p>
        </div>
        <button onClick={refresh} className="btn btn-ghost btn-sm order-last md:order-none" title="Reload everything"><RefreshCw className="h-4 w-4" /> Refresh</button>
      </header>

      <nav role="tablist" aria-label="Labour pay views"
        className="-mx-4 flex shrink-0 gap-1 overflow-x-auto border-b px-4 pb-px md:mx-0 md:px-0 dark:border-slate-700">
        {TABS.map((t, i) => {
          const on = t.id === tab
          return (
            <button key={t.id} role="tab" aria-selected={on} onClick={() => set({ tab: t.id })} title={`${t.hint} (${i + 1})`}
              // The app's base stylesheet colours every border, so the idle underline is cleared here.
              style={{ borderBottomColor: on ? 'var(--color-brand)' : 'transparent' }}
              className={`relative -mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition ${on
                ? 'text-brand' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}>
              <t.icon className="h-4 w-4" />{t.label}
              {t.id === 'attention' && high > 0 && <span className="rounded-full bg-red-500 px-1.5 text-[10px] font-bold leading-4 text-white">{high}</span>}
              <kbd className="ml-1 hidden rounded border px-1 text-[10px] font-normal text-slate-400 xl:inline dark:border-slate-600">{i + 1}</kbd>
            </button>
          )
        })}
      </nav>

      <div className="flex flex-col md:min-h-0 md:flex-1">
        {tab === 'board' && <BoardTab goTo={goTo} />}
        {tab === 'attention' && <AttentionTab />}
        {tab === 'workers' && <WorkersTab week={week} setWeek={w => set({ week: w })} />}
        {tab === 'pipeline' && <PipelineTab />}
        {tab === 'jobs' && <JobsTab />}
        {tab === 'cash' && <CashTab />}
        {tab === 'attendance' && <AttendanceTab week={week} setWeek={w => set({ week: w })} project={project} setProject={p => set({ project: p })} />}
      </div>
    </div>
  )
}
