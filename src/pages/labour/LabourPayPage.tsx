import { useCallback, useEffect, type ElementType } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useLabourSites } from '@/lib/labour'
import { mondayOf, thisMonday, useAttention } from '@/lib/labourDesk'
import { WeekPay } from '@/components/labour/WeekPay'
import { PayWeekSettings } from '@/components/labour/LabourGives'
import { ConfirmPay, type Unpaid } from '@/components/labour/ConfirmPay'
import { PipelineBoard } from './pay/PipelineBoard'
import { PayRequestsPanel } from './LabourPayRequestsPage'
import { BoardTab } from './desk/BoardTab'
import { WorkersTab } from './desk/WorkersTab'
import { AttentionTab } from './desk/AttentionTab'
import { JobsTab } from './desk/JobsTab'
import { CashTab } from './desk/CashTab'
import { AttendanceTab } from './desk/AttendanceTab'
import { AlertTriangle, ArrowLeft, Banknote, CalendarDays, FileCheck2, Hammer, LayoutGrid, RefreshCw, Users, Wallet, Workflow } from 'lucide-react'

// Tab ids keep the labour pay desk's (552), so its old links open the same view.
type TabId = 'pipeline' | 'attention' | 'requests' | 'board' | 'workers' | 'cash' | 'jobs' | 'attendance'
const TABS: { id: TabId; label: string; icon: ElementType; hint: string; desk?: boolean }[] = [
  { id: 'pipeline', label: 'Pipeline', icon: Workflow, hint: 'Where each week’s pay is: to confirm, to request, with finance, sent for payment' },
  { id: 'attention', label: 'Needs attention', icon: AlertTriangle, hint: 'What is wrong or stuck: pay that could go out twice or wrong first', desk: true },
  { id: 'requests', label: 'Requests', icon: FileCheck2, hint: 'Make and send payment requests; finance approves them here' },
  { id: 'board', label: 'By site', icon: LayoutGrid, hint: 'Each site’s week and where its pay is', desk: true },
  { id: 'workers', label: 'By person', icon: Users, hint: 'Each person’s pay', desk: true },
  { id: 'cash', label: 'Cashier', icon: Banknote, hint: 'Batches with the cashier, and the sheet to pay from', desk: true },
  { id: 'jobs', label: 'Piece work', icon: Hammer, hint: 'Jobs, estimates and crews', desk: true },
  { id: 'attendance', label: 'Day by day', icon: CalendarDays, hint: 'A site’s week, worker by day', desk: true },
]

/**
 * Labour pay in one place: the Pay page, the payment requests and the labour
 * pay desk together. The Pipeline and Requests tabs are ordinary pages; the
 * desk's views keep their fixed desk screen from a tablet up, with panes that
 * scroll on their own. Keys 1–8 switch tabs.
 */
export default function LabourPayPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { hasRole } = useAuth()
  const { managedIds } = useLabourSites()
  const [params, setParams] = useSearchParams()
  const tab = (TABS.some(t => t.id === params.get('tab')) ? params.get('tab') : 'pipeline') as TabId
  const desk = TABS.find(t => t.id === tab)?.desk ?? false
  const week = mondayOf(params.get('week') ?? thisMonday())
  const project = params.get('project')
  const selected = params.get('req')
  const { data: attention = [] } = useAttention()
  const high = attention.filter(a => a.severity === 'high').length

  const set = useCallback((patch: Record<string, string | null>) => setParams(p => {
    const n = new URLSearchParams(p)
    for (const [k, v] of Object.entries(patch)) { if (v == null) n.delete(k); else n.set(k, v) }
    return n
  }, { replace: true }), [setParams])
  const goTo = useCallback((t: string, extra: Record<string, string> = {}) => set({ tab: t, req: null, ...extra }), [set])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)))) return
      const i = Number(e.key) - 1
      if (i >= 0 && i < TABS.length) set({ tab: TABS[i].id, req: null })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [set])

  // Crew-leader work to confirm, opened from a Pipeline card or a request's "Confirm" link.
  const { data: unpaid = [] } = useQuery({
    queryKey: ['labour-unpaid'],
    enabled: !!selected,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_labour_unpaid').select('*').order('first_day')
      if (error) throw error
      return (data ?? []) as Unpaid[]
    },
  })
  const current = selected ? unpaid.find(u => u.labor_requisition_id === selected) ?? null : null

  const refresh = () => ['labour-pay-weeks', 'labour-pay-pipeline', 'labour-desk-workers', 'labour-desk-attention', 'labour-desk-jobs', 'labour-desk-cash', 'labour-desk-attendance', 'labour-pay-requests', 'labour-payable-drafts', 'labour-unpaid']
    .forEach(k => qc.invalidateQueries({ queryKey: [k] }))

  return (
    <div className={desk ? 'flex flex-col gap-3 pb-6 md:absolute md:inset-0 md:overflow-hidden md:p-5 md:pb-5 lg:p-6' : 'mx-auto max-w-6xl space-y-4 pb-10'}>
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1">
        <div className="mr-auto min-w-0">
          <Link to="/labour" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Labour</Link>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Wallet className="h-5 w-5 text-brand" /> Pay</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">{TABS.find(t => t.id === tab)?.hint}</p>
        </div>
        <button onClick={refresh} className="btn btn-ghost btn-sm" title="Reload everything"><RefreshCw className="h-4 w-4" /> Refresh</button>
      </header>

      <nav role="tablist" aria-label="Labour pay"
        className="-mx-4 flex shrink-0 gap-1 overflow-x-auto border-b px-4 pb-px md:mx-0 md:px-0 dark:border-slate-700">
        {TABS.map((t, i) => {
          const on = t.id === tab
          return (
            <button key={t.id} role="tab" aria-selected={on} onClick={() => set({ tab: t.id, req: null })} title={`${t.hint} (${i + 1})`}
              // The app's base stylesheet colours every border, so the idle underline is cleared here.
              style={{ borderBottomColor: on ? 'var(--color-brand)' : 'transparent' }}
              className={`relative -mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition ${on
                ? 'text-brand' : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'}`}>
              <t.icon className="h-4 w-4" />{t.label}
              {t.id === 'attention' && attention.length > 0 && (
                <span className={`rounded-full px-1.5 text-[10px] font-bold leading-4 text-white ${high > 0 ? 'bg-red-500' : 'bg-amber-500'}`}>{attention.length}</span>
              )}
              <kbd className="ml-1 hidden rounded border px-1 text-[10px] font-normal text-slate-400 xl:inline dark:border-slate-600">{i + 1}</kbd>
            </button>
          )
        })}
      </nav>

      <div className={desk ? 'flex flex-col md:min-h-0 md:flex-1' : ''}>
        {tab === 'pipeline' && (current ? (
          <div className="mx-auto max-w-2xl">
            <ConfirmPay key={current.labor_requisition_id} u={current} allowed={hasRole('admin', 'operations_manager') || managedIds.has(current.project_id)}
              onBack={() => set({ req: null })} toast={toast}
              onDone={() => {
                set({ req: null })
                for (const k of ['labour-unpaid', 'labour-pay-sheets-recent', 'labour-payable-drafts', 'labour-pay-pipeline']) qc.invalidateQueries({ queryKey: [k] })
                qc.invalidateQueries({ queryKey: ['labour-request-sheets', current.labor_requisition_id] })
                qc.invalidateQueries({ queryKey: ['labour-request-events', current.labor_requisition_id] })
              }} />
          </div>
        ) : selected && unpaid.length > 0 ? (
          <p className="rounded-xl border bg-white p-5 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800">
            Nothing is waiting to be confirmed on that request. <button onClick={() => set({ req: null })} className="font-medium text-brand">Back to the pipeline</button>
          </p>
        ) : (
          <div className="space-y-4">
            <PipelineBoard onConfirm={id => set({ req: id })} />
            <WeekPay />
            <PayWeekSettings canEdit={hasRole('admin', 'operations_manager')} />
          </div>
        ))}
        {tab === 'requests' && <PayRequestsPanel />}
        {tab === 'board' && <BoardTab goTo={goTo} />}
        {tab === 'attention' && <AttentionTab />}
        {tab === 'workers' && <WorkersTab week={week} setWeek={w => set({ week: w })} />}
        {tab === 'jobs' && <JobsTab />}
        {tab === 'cash' && <CashTab />}
        {tab === 'attendance' && <AttendanceTab week={week} setWeek={w => set({ week: w })} project={project} setProject={p => set({ project: p })} />}
      </div>
    </div>
  )
}
