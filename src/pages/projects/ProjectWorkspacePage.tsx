import { useParams, Link, Navigate, useLocation, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, useMemo, useCallback, useEffect } from 'react'
import { supabase } from '@/lib/supabase'
import { formatCurrency, formatCurrencyCompact, formatDate } from '@/lib/utils'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { BudgetGroupBar } from '@/components/shared/BudgetGroupBar'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { TrainerHintBanner } from '@/components/shared/TrainerHintBanner'
import { ProjectPlanTab } from '@/components/projects/workspace/ProjectPlanTab'
import { BoqSection } from '@/components/projects/BoqSection'
import { PaymentMilestonesSection } from '@/components/projects/PaymentMilestonesSection'
import { ProjectVariationsPanel } from '@/components/projects/ProjectVariationsPanel'
import { ProjectClientsPanel } from '@/components/projects/ProjectClientsPanel'
import { resolveHint } from '@/lib/trainerHints'
import { ProjectWorkBoard } from './ProjectWorkBoard'
import { ProjectClosingPanel } from '@/components/projects/ProjectClosingPanel'
import { Panel, Pill, RecordTabs, Stat, StatusSteps, type TabDef } from '@/components/record/Record'
import { useStaff, useStaffDirectory } from '@/hooks/useLookups'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { useProjectBoqStatus } from '@/lib/boq'
import { ProjectMoneyStrip } from '@/components/projects/workspace/ProjectMoneyStrip'
import { ProjectTodayTab } from '@/components/projects/workspace/ProjectTodayTab'
import { ProjectSpendingTab, type SpendFilter } from '@/components/projects/workspace/ProjectSpendingTab'
import { ProjectCrewTab } from '@/components/projects/workspace/ProjectCrewTab'
import { ProjectCpoPanel } from '@/components/projects/ProjectCpoPanel'
import { ProjectMoneyTab } from '@/components/projects/workspace/ProjectMoneyTab'
import { STATUS_META, MONEY_IN_ROLES, daysFromToday, deptKey, deptLabel, useProjectOverview } from '@/lib/projectOverview'
import type {
  Project, ProjectStage, ProjectHealth, ProjectCostGroupBudget, ProjectBudgetSummary,
  CostGroup, BudgetVariation, BudgetCheckMode, LaborAllocation, LaborAllocationInsert, LaborAllocationStatus,
  StockReturnRequest, StockReturnRequestStatus,
} from '@/types/database'
import {
  ShieldCheck, Package, HardHat, Pencil, X, Plus, History, Check, Trash2, UserPlus, PackageOpen, Hammer,
  CalendarDays, Wallet, Users, Banknote, Layers, ShoppingCart, Truck, Receipt, MoreHorizontal, Flag, Boxes,
} from 'lucide-react'

type ProjectDetail = Project & {
  staff: { employee_name: string } | null
  clients: { client_name: string } | null
  locations: { location_name: string } | null
}

// Operations manual §6.1 — seven lifecycle gates, in order. Optional since
// the redesign (594): few projects use it, so it sits on the Scope tab.
const STAGE_STEPS: { stage: ProjectStage; label: string }[] = [
  { stage: 'business_development', label: 'Business Dev' },
  { stage: 'design_approvals', label: 'Design' },
  { stage: 'pre_construction_mobilization', label: 'Mobilization' },
  { stage: 'procurement_logistics', label: 'Procurement' },
  { stage: 'site_execution', label: 'Site Execution' },
  { stage: 'quality_snagging_handover', label: 'Snagging' },
  { stage: 'closeout_final_accounts', label: 'Closeout' },
]

// Five tabs, the way work runs (594). Old links (?tab=budget, #closing …)
// land on the tab that now holds what they pointed at.
// The Plan tab (626) holds the job's work plan, and the older Schedule where a job still has one.
const PROJECT_TABS = ['today', 'plan', 'spending', 'crew', 'money', 'scope'] as const
type ProjectTab = typeof PROJECT_TABS[number]
const OLD_TABS: Record<string, ProjectTab> = {
  overview: 'today', summary: 'today', activity: 'today', budget: 'spending', team: 'crew',
  variations: 'money', payments: 'money', boq: 'scope', schedule: 'plan', workplan: 'plan', 'work-plan': 'plan', materials: 'scope', closing: 'scope', stage: 'scope',
}
const HEALTH_OPTIONS: ProjectHealth[] = ['On Track', 'At Risk', 'Off Track']

const inputCls = 'w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-brand focus:border-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100'


// ── Labor Tier 1: routine staff assignment, no approval ─────────────────────
// Deliberately as fast as logging a verbal assignment — a PM/site lead adds a
// row directly, no gate to route around, per the two-tier labor design.
const ALLOCATION_STATUSES: LaborAllocationStatus[] = ['planned', 'active', 'completed', 'cancelled']

function LaborAllocationsSection({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const { toast } = useToast()
  const { profile } = useAuth()
  const qc = useQueryClient()
  const { data: staff = [] } = useStaff()
  // Tier 2 casuals are excluded below — this section is deliberately
  // gate-free for Tier 1 ("as fast as a verbal assignment"), but that
  // same lack of a gate let a Tier 2 hire slip in with no labor
  // requisition behind it at all, untraceable to any HR approval. Tier
  // 2 always goes through the requisition path (the "Request it" link
  // below, or the roster picker on a work order) instead.
  const { data: staffDirectory = [] } = useStaffDirectory()
  const tier2Ids = useMemo(() => new Set(staffDirectory.filter((s: any) => s.employment_type === 'tier_2_casual').map((s: any) => s.id)), [staffDirectory])
  const [showAdd, setShowAdd] = useState(false)
  const [saving, setSaving] = useState(false)
  const [form, setForm] = useState<Partial<LaborAllocationInsert>>({ status: 'active' })

  const staffOptions = staff.filter((s: any) => !tier2Ids.has(s.id)).map((s: any) => ({ id: s.id, label: s.employee_name }))

  const { data = [], isLoading } = useQuery({
    queryKey: ['project-labor-allocations', projectId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('labor_allocations')
        .select('*, staff(employee_name)')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data as (LaborAllocation & { staff: { employee_name: string } | null })[]
    },
  })

  function set(key: keyof LaborAllocationInsert, value: unknown) { setForm(f => ({ ...f, [key]: value })) }
  function resetForm() { setForm({ status: 'active' }) }

  async function handleAdd() {
    if (!form.staff_id || !form.start_date) { toast('Staff member and start date are required', 'error'); return }
    setSaving(true)
    const { error } = await supabase.from('labor_allocations').insert([{
      ...form, project_id: projectId, assigned_by: profile?.id ?? null,
    }])
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['project-labor-allocations', projectId] })
    qc.invalidateQueries({ queryKey: ['project-budget-groups', projectId] })
    toast('Staff assigned', 'success')
    resetForm()
    setShowAdd(false)
  }

  async function handleDelete(allocId: string) {
    if (!window.confirm('Remove this labor allocation? This cannot be undone.')) return
    const { error } = await supabase.from('labor_allocations').delete().eq('id', allocId)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['project-labor-allocations', projectId] })
    qc.invalidateQueries({ queryKey: ['project-budget-groups', projectId] })
    toast('Allocation removed', 'success')
  }

  const STATUS_CLS: Record<LaborAllocationStatus, string> = {
    planned:   'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
    active:    'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
    completed: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
    cancelled: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400',
  }

  return (
    <div className="rounded-xl border dark:border-slate-700 bg-white dark:bg-slate-800 p-5 shadow-sm space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <HardHat className="h-4 w-4" /> Labor Assignments
        </h3>
        <div className="flex items-center gap-2">
          {canManage && (
            <Link to={`/labor-requisitions/new?project_id=${projectId}`}
              className="text-xs text-slate-400 hover:text-brand transition-colors">
              Need Tier 2 casual labor? Request it →
            </Link>
          )}
          {canManage && (
            <button
              onClick={() => setShowAdd(s => !s)}
              className="flex items-center gap-1.5 rounded-md border dark:border-slate-600 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700"
            >
              {showAdd ? <X className="h-3.5 w-3.5" /> : <UserPlus className="h-3.5 w-3.5" />} {showAdd ? 'Cancel' : 'Assign Staff'}
            </button>
          )}
        </div>
      </div>

      {showAdd && (
        <div className="rounded-lg border dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-4 space-y-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="col-span-2">
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Staff Member *</label>
              <SearchableSelect value={form.staff_id ?? null} onChange={v => set('staff_id', v)} options={staffOptions} placeholder="Select staff…" />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Start Date *</label>
              <input type="date" className={inputCls} value={form.start_date ?? ''} onChange={e => set('start_date', e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">End Date</label>
              <input type="date" className={inputCls} value={form.end_date ?? ''} onChange={e => set('end_date', e.target.value || null)} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Status</label>
              <select className={inputCls} value={form.status ?? 'active'} onChange={e => set('status', e.target.value as LaborAllocationStatus)}>
                {ALLOCATION_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="col-span-2 sm:col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Notes</label>
              <input type="text" className={inputCls} value={form.notes ?? ''} onChange={e => set('notes', e.target.value)} />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button onClick={() => { setShowAdd(false); resetForm() }} className="rounded-md px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700">Cancel</button>
            <button onClick={handleAdd} disabled={saving} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand/90 disabled:opacity-60">
              {saving ? 'Saving…' : 'Assign'}
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">Loading…</div>
      ) : data.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">No staff assigned to this project yet</p>
      ) : (
        <div className="divide-y dark:divide-slate-700">
          {data.map(a => (
            <div key={a.id} className="py-2.5 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-sm text-slate-700 dark:text-slate-200">
                  <span className="font-medium">{a.staff?.employee_name ?? '—'}</span>
                  {a.day_rate_snapshot != null && <span className="text-xs text-slate-400"> · {formatCurrency(a.day_rate_snapshot)}/day</span>}
                </p>
                <p className="text-xs text-slate-400">
                  {formatDate(a.start_date)} – {a.end_date ? formatDate(a.end_date) : 'ongoing'}
                  {a.notes && <> · {a.notes}</>}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${STATUS_CLS[a.status]}`}>{a.status}</span>
                {canManage && (
                  <button onClick={() => handleDelete(a.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20" title="Remove">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Return to stock (148) ────────────────────────────────────────────
// Two-sided by design, mirroring GRN's own segregation of duties: this
// side only ever creates a 'pending' request — the actual stock effect
// (a real stock_receipts row) happens when stock_manager confirms
// receipt back, from their own queue on StockManagerViewPage.
const RETURN_STATUS_CLS: Record<StockReturnRequestStatus, string> = {
  pending:  'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  received: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
  rejected: 'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400',
}

// What's been purchased and placed at this project vs. what's already
// gone back — the answer to "how much of what I bought is still here."
// v_project_material_balance has no notion of per-work-order
// consumption (nothing in this system tracks that granularly yet), so
// this is placed-vs-returned, not a live depletion meter.
function MaterialsBalanceSection({ projectId }: { projectId: string }) {
  const { data = [], isLoading } = useQuery({
    queryKey: ['project-material-balance-full', projectId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('v_project_material_balance')
        .select('stock_item_id, item_name, unit, qty_placed, qty_returned, qty_pending, qty_available_to_return')
        .eq('project_id', projectId)
        .order('item_name')
      if (error) throw error
      return data as { stock_item_id: string; item_name: string; unit: string | null; qty_placed: number; qty_returned: number; qty_pending: number; qty_available_to_return: number }[]
    },
  })

  return (
    <div className="rounded-xl border dark:border-slate-700 bg-white dark:bg-slate-800 p-5 shadow-sm space-y-3">
      <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
        <Package className="h-4 w-4" /> Materials Balance
      </h3>
      <p className="text-[11px] text-slate-400">
        Every item purchased and placed at this project (warehouse-issued or delivered straight to site), less whatever's already been returned or is pending return.
      </p>
      {isLoading ? (
        <div className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">Loading…</div>
      ) : data.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">No materials placed at this project yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b dark:border-slate-700 text-left text-xs font-medium uppercase tracking-wide text-slate-400">
                <th className="pb-2 pr-3">Item</th>
                <th className="pb-2 pr-3 text-right">Placed</th>
                <th className="pb-2 pr-3 text-right">Returned</th>
                <th className="pb-2 pr-3 text-right">Pending Return</th>
                <th className="pb-2 text-right">Still On Site</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700">
              {data.map(r => (
                <tr key={r.stock_item_id}>
                  <td className="py-2 pr-3 text-slate-700 dark:text-slate-200">{r.item_name}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{r.qty_placed} {r.unit ?? ''}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-slate-500 dark:text-slate-400">{r.qty_returned || '—'}</td>
                  <td className="py-2 pr-3 text-right tabular-nums text-slate-500 dark:text-slate-400">{r.qty_pending || '—'}</td>
                  <td className="py-2 text-right tabular-nums font-medium text-slate-700 dark:text-slate-200">{r.qty_available_to_return} {r.unit ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function ReturnToStockSection({ projectId, projectManagerId }: { projectId: string; projectManagerId: string | null }) {
  const { toast } = useToast()
  const { role, hasRole } = useAuth()
  const { data: myStaff } = useMyStaffId()
  const qc = useQueryClient()
  const [showAdd, setShowAdd] = useState(false)
  const [saving, setSaving] = useState(false)
  const [stockItemId, setStockItemId] = useState<string | null>(null)
  const [quantity, setQuantity] = useState('')
  const [notes, setNotes] = useState('')
  const [destinationProjectId, setDestinationProjectId] = useState<string | null>(null)

  const canRequest = hasRole('admin', 'executive', 'operations_manager')
    || (role === 'project_manager' && !!myStaff?.id && myStaff.id === projectManagerId)

  // Only material this project was actually issued, less whatever has
  // already gone back or is awaiting confirmation. Offering the whole
  // catalogue let a project "return" things it was never sent, which the
  // database now refuses outright (migration 159) — this is the picker
  // telling the same truth rather than letting someone hit the error.
  const { data: onSite = [] } = useQuery({
    queryKey: ['project-material-balance', projectId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('v_project_material_balance')
        .select('stock_item_id, item_name, unit, qty_available_to_return')
        .eq('project_id', projectId)
        .gt('qty_available_to_return', 0)
        .order('item_name')
      if (error) throw error
      return data as { stock_item_id: string; item_name: string; unit: string | null; qty_available_to_return: number }[]
    },
  })

  // Transfer target: any other project. Sending surplus straight to the
  // site that needs it skips a pointless warehouse round trip.
  const { data: otherProjects = [] } = useQuery({
    queryKey: ['transfer-target-projects', projectId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('projects').select('id, project_name').neq('id', projectId).is('costing_closed_at', null).order('project_name')
      if (error) throw error
      return data as { id: string; project_name: string }[]
    },
  })

  const stockItemOptions = onSite.map(s => ({
    id: s.stock_item_id,
    label: s.item_name,
    sub: `${s.qty_available_to_return}${s.unit ? ' ' + s.unit : ''} on site`,
  }))
  const projectOptions = otherProjects.map(p => ({ id: p.id, label: p.project_name }))
  const selected = onSite.find(s => s.stock_item_id === stockItemId)

  const { data = [], isLoading } = useQuery({
    queryKey: ['project-stock-returns', projectId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('stock_return_requests')
        .select('*, stock_items(item_name, unit)')
        .eq('project_id', projectId)
        .order('requested_at', { ascending: false })
      if (error) throw error
      return data as (StockReturnRequest & { stock_items: { item_name: string; unit: string } | null })[]
    },
  })

  function resetForm() { setStockItemId(null); setQuantity(''); setNotes(''); setDestinationProjectId(null) }

  async function handleAdd() {
    const qty = parseFloat(quantity)
    if (!stockItemId || isNaN(qty) || qty <= 0) { toast('Select an item and a valid quantity', 'error'); return }
    if (selected && qty > selected.qty_available_to_return) {
      toast(`Only ${selected.qty_available_to_return} on site — pending requests already count against that`, 'error')
      return
    }
    setSaving(true)
    const { error } = await supabase.from('stock_return_requests').insert([{
      stock_item_id: stockItemId, project_id: projectId, quantity_requested: qty, notes: notes || null,
      destination_project_id: destinationProjectId,
    }])
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['project-stock-returns', projectId] })
    qc.invalidateQueries({ queryKey: ['project-material-balance', projectId] })
    toast(
      destinationProjectId
        ? 'Transfer requested — awaiting stock manager confirmation'
        : 'Return request recorded — awaiting stock manager confirmation',
      'success'
    )
    resetForm()
    setShowAdd(false)
  }

  return (
    <div className="rounded-xl border dark:border-slate-700 bg-white dark:bg-slate-800 p-5 shadow-sm space-y-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
          <PackageOpen className="h-4 w-4" /> Return &amp; Transfer
        </h3>
        {canRequest && (
          <button
            onClick={() => setShowAdd(s => !s)}
            className="flex items-center gap-1.5 rounded-md border dark:border-slate-600 px-3 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700"
          >
            {showAdd ? <X className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />} {showAdd ? 'Cancel' : 'Send Material'}
          </button>
        )}
      </div>

      {showAdd && (
        <div className="rounded-lg border dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-4 space-y-3">
          {stockItemOptions.length === 0 ? (
            <p className="py-2 text-xs text-slate-500 dark:text-slate-400">
              Nothing to send back — no material has been issued to this project yet, or all of it is already accounted for.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Item *</label>
                  <SearchableSelect value={stockItemId} onChange={setStockItemId} options={stockItemOptions} placeholder="Select from what's on site…" />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Quantity *</label>
                  <input type="number" min={0} step="any" className={inputCls} value={quantity} onChange={e => setQuantity(e.target.value)} />
                  {selected && (
                    <p className="mt-1 text-[11px] text-slate-400">
                      {selected.qty_available_to_return}{selected.unit ? ` ${selected.unit}` : ''} available
                    </p>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Notes</label>
                  <input type="text" className={inputCls} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Optional" />
                </div>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Send to</label>
                <SearchableSelect
                  value={destinationProjectId}
                  onChange={setDestinationProjectId}
                  options={projectOptions}
                  placeholder="Back to warehouse (default) — or pick another project…"
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  Leave empty to return it to the warehouse. Pick a project to move it straight there instead, with no warehouse leg.
                </p>
              </div>
              <p className="text-[11px] text-slate-400">
                This records what's leaving — stock only updates once a stock manager confirms it actually arrived
                {destinationProjectId ? ' at the receiving project.' : ' at the warehouse.'}
              </p>
            </>
          )}
          <div className="flex items-center justify-end gap-2">
            <button onClick={() => { setShowAdd(false); resetForm() }} className="rounded-md px-3 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700">Cancel</button>
            <button onClick={handleAdd} disabled={saving} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand/90 disabled:opacity-60">
              {saving ? 'Saving…' : destinationProjectId ? 'Submit Transfer' : 'Submit Return'}
            </button>
          </div>
        </div>
      )}

      {isLoading ? (
        <div className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">Loading…</div>
      ) : data.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400 dark:text-slate-500">No returns recorded for this project yet</p>
      ) : (
        <div className="divide-y dark:divide-slate-700">
          {data.map(r => (
            <div key={r.id} className="py-2.5 flex items-center justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <p className="text-sm text-slate-700 dark:text-slate-200">
                  <span className="font-medium">{r.stock_items?.item_name ?? '—'}</span>
                  <span className="text-xs text-slate-400"> · requested {r.quantity_requested} {r.stock_items?.unit ?? ''}{r.quantity_received != null ? ` · confirmed ${r.quantity_received}` : ''}</span>
                </p>
                <p className="text-xs text-slate-400">
                  {formatDate(r.requested_at)}
                  {r.notes && <> · {r.notes}</>}
                </p>
              </div>
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium capitalize shrink-0 ${RETURN_STATUS_CLS[r.status]}`}>{r.status}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}


// ── Budget: shown on the Spending tab, set and varied by finance ─────────────
// Loaded only when the Spending tab opens: the budget views are the slowest
// on the page, and most projects have no budget.
function ProjectBudgetSection({ project, canManageBudget }: { project: ProjectDetail; canManageBudget: boolean }) {
  const id = project.id
  const { profile } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const isLocked = !!project.budget_baseline_locked_at

  const { data: summary } = useQuery({
    queryKey: ['project-budget-summary', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_project_budget_summary').select('*').eq('project_id', id).maybeSingle()
      if (error) throw error
      return data as ProjectBudgetSummary | null
    },
  })
  const { data: groups = [] } = useQuery({
    queryKey: ['project-budget-groups', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_project_cost_group_budget').select('*').eq('project_id', id).order('sort_order')
      if (error) throw error
      return data as ProjectCostGroupBudget[]
    },
  })
  const { data: costGroups = [] } = useQuery({
    queryKey: ['cost-groups'],
    queryFn: async () => {
      const { data, error } = await supabase.from('cost_groups').select('*').order('sort_order')
      if (error) throw error
      return data as CostGroup[]
    },
  })
  const { data: checkMode } = useQuery({
    queryKey: ['budget-check-mode'],
    queryFn: async () => {
      const { data, error } = await supabase.from('budget_check_mode').select('*').maybeSingle()
      if (error) throw error
      return data as BudgetCheckMode | null
    },
  })
  const { data: variations = [] } = useQuery({
    queryKey: ['project-budget-variations', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('budget_variations')
        .select('*, cost_groups(name), requester:user_profiles!budget_variations_requested_by_fkey(full_name), approver:user_profiles!budget_variations_approved_by_fkey(full_name)')
        .eq('project_id', id)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data as unknown as (BudgetVariation & { cost_groups: { name: string } | null; requester: { full_name: string } | null; approver: { full_name: string } | null })[]
    },
  })

  const [editingBudget, setEditingBudget] = useState(false)
  const [budgetForm, setBudgetForm] = useState<Record<string, string>>({})
  const [savingBudget, setSavingBudget] = useState(false)
  function openBudgetEditor() {
    const next: Record<string, string> = {}
    for (const g of costGroups) {
      const row = groups.find(r => r.cost_group_id === g.id)
      next[g.id] = row ? String(row.budgeted_amount) : '0'
    }
    setBudgetForm(next)
    setEditingBudget(true)
  }
  function refresh() {
    for (const k of ['project-budget-groups', 'project-budget-summary', 'project-budget-variations', 'project-workspace']) qc.invalidateQueries({ queryKey: [k, id] })
    qc.invalidateQueries({ queryKey: ['project-overview'] })
  }
  async function saveBudget() {
    setSavingBudget(true)
    const rows = costGroups.map(g => ({
      project_id: id, cost_group_id: g.id, budgeted_amount: parseFloat(budgetForm[g.id] || '0') || 0,
      version: project.budget_version, created_by: profile?.id ?? null,
    }))
    const { error } = await supabase.from('project_budgets').upsert(rows, { onConflict: 'project_id,cost_group_id,version' })
    setSavingBudget(false)
    if (error) { toast(error.message, 'error'); return }
    refresh()
    toast('Budget saved', 'success')
    setEditingBudget(false)
  }

  const [variationGroup, setVariationGroup] = useState<ProjectCostGroupBudget | null>(null)
  const [variationDelta, setVariationDelta] = useState('')
  const [variationReason, setVariationReason] = useState('')
  const [savingVariation, setSavingVariation] = useState(false)
  async function submitVariation() {
    if (!variationGroup?.cost_group_id || !variationDelta || !variationReason.trim()) { toast('Enter an amount and a reason', 'error'); return }
    setSavingVariation(true)
    const { error } = await supabase.from('budget_variations').insert([{
      project_id: id, cost_group_id: variationGroup.cost_group_id, requested_amount_delta: parseFloat(variationDelta),
      reason: variationReason.trim(), requested_by: profile?.id ?? null,
    }])
    setSavingVariation(false)
    if (error) { toast(error.message, 'error'); return }
    refresh()
    toast('Variation requested', 'success')
    setVariationGroup(null); setVariationDelta(''); setVariationReason('')
  }
  async function decideVariation(variationId: string, status: 'approved' | 'rejected') {
    const { error } = await supabase.from('budget_variations').update({ status, approved_by: profile?.id ?? null }).eq('id', variationId)
    if (error) { toast(error.message, 'error'); return }
    refresh()
    toast(`Variation ${status}`, status === 'approved' ? 'success' : 'error')
  }

  const hasBudget = !!summary && summary.total_budget > 0
  const remaining = summary ? summary.total_budget - summary.total_actual_core - summary.total_committed_core : null
  const marginBelowBid = summary?.projected_margin_core != null && summary.bid_margin != null && summary.projected_margin_core < summary.bid_margin

  if (!hasBudget && !editingBudget && variations.length === 0) {
    return (
      <div id="project-budget" className="rounded-xl border border-dashed bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:border-slate-600 dark:bg-slate-900/30 dark:text-slate-300">
        No cost budget on this project. Budget against actual by cost group, and the margin, show here once one is set.
        {canManageBudget && !isLocked && <> <button onClick={openBudgetEditor} className="font-medium text-brand hover:underline">Set a budget</button></>}
      </div>
    )
  }

  return (
    <div id="project-budget" className="space-y-4">
      {hasBudget && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <Stat label="Remaining" value={remaining != null ? formatCurrencyCompact(remaining) : '—'} title={remaining != null ? formatCurrency(remaining) : undefined} tone={summary?.any_group_over_budget ? 'red' : undefined} />
          <Stat label="Coming" value={formatCurrencyCompact(summary!.total_committed_core)} title={formatCurrency(summary!.total_committed_core)} sub="ordered or billed, not received" />
          <Stat label="Cost budget" value={formatCurrencyCompact(summary!.total_budget)} title={formatCurrency(summary!.total_budget)} sub={project.budget_version ? `version ${project.budget_version}` : undefined} />
          <Stat label="Cost booked" value={formatCurrencyCompact(summary!.total_actual_core)} title={formatCurrency(summary!.total_actual_core)} sub="from the ledger" />
          <Stat label="Contract" value={project.contract_value != null ? formatCurrencyCompact(project.contract_value) : '—'} title={project.contract_value != null ? formatCurrency(project.contract_value) : undefined} />
          <Stat label="Margin" value={summary?.projected_margin_core != null ? `${(summary.projected_margin_core * 100).toFixed(1)}%` : '—'} tone={marginBelowBid ? 'amber' : undefined}
            sub={summary?.bid_margin != null ? `bid ${(summary.bid_margin * 100).toFixed(1)}%` : undefined} />
        </div>
      )}
      {hasBudget && <BudgetGroupBar title="Budget against actual by cost group" groups={groups} />}
      <p className="flex flex-wrap gap-1.5 text-[11px]">
        {isLocked && <Pill icon={ShieldCheck}>Baseline locked {formatDate(summary?.budget_baseline_locked_at ?? project.budget_baseline_locked_at)}</Pill>}
        {checkMode && <Pill tone={checkMode.enforcing ? 'green' : 'amber'}>Budget checks {checkMode.enforcing ? 'enforcing' : 'preview only'}</Pill>}
      </p>
      {canManageBudget && (
        <div className="flex flex-wrap items-center gap-2">
          {!isLocked && (
            <button onClick={editingBudget ? saveBudget : openBudgetEditor} disabled={savingBudget}
              className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
              <Pencil className="h-3.5 w-3.5" /> {savingBudget ? 'Saving…' : editingBudget ? 'Save budget' : 'Set budget'}
            </button>
          )}
          {groups.filter(g => g.cost_group_id).map(g => (
            <button key={g.cost_group_id} onClick={() => { setVariationGroup(g); setVariationDelta(''); setVariationReason('') }}
              className="flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] text-slate-500 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-400 dark:hover:bg-slate-700">
              <Plus className="h-3 w-3" /> Vary {g.cost_group_name}
            </button>
          ))}
        </div>
      )}
      {editingBudget && !isLocked && (
        <Panel title="Set budget by cost group" icon={Pencil} action={
          <button onClick={() => setEditingBudget(false)} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
        }>
          <div className="space-y-2">
            {costGroups.map(g => (
              <div key={g.id} className="flex items-center justify-between gap-3">
                <label className="w-32 shrink-0 text-xs font-medium text-slate-600 dark:text-slate-300">{g.name}</label>
                <input type="number" step="0.01" className={inputCls} value={budgetForm[g.id] ?? ''} onChange={e => setBudgetForm(f => ({ ...f, [g.id]: e.target.value }))} />
              </div>
            ))}
            <button onClick={saveBudget} disabled={savingBudget} className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-60">{savingBudget ? 'Saving…' : 'Save budget'}</button>
          </div>
        </Panel>
      )}
      {variations.length > 0 && (
        <Panel title="Budget changes" icon={History} count={variations.length} padded={false}>
          <div className="divide-y dark:divide-slate-700">
            {variations.map(v => (
              <div key={v.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                <div className="min-w-0">
                  <p className="text-sm text-slate-700 dark:text-slate-200">
                    <span className="font-medium">{v.cost_groups?.name ?? '—'}</span>
                    {' '}{v.requested_amount_delta >= 0 ? '+' : ''}{formatCurrency(v.requested_amount_delta)}
                    {v.resulting_version && <span className="text-xs text-slate-400"> · v{v.resulting_version}</span>}
                  </p>
                  <p className="max-w-md truncate text-xs text-slate-400">{v.reason} — {v.requester?.full_name ?? 'unknown'}, {formatDate(v.created_at)}</p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {v.status === 'pending' && canManageBudget ? (
                    <>
                      <button onClick={() => decideVariation(v.id, 'approved')} className="flex items-center gap-1 rounded-md bg-green-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-green-700"><Check className="h-3 w-3" /> Approve</button>
                      <button onClick={() => decideVariation(v.id, 'rejected')} className="flex items-center gap-1 rounded-md border border-red-200 px-2.5 py-1 text-[11px] font-medium text-red-600 hover:bg-red-50 dark:border-red-800/40 dark:hover:bg-red-900/20"><X className="h-3 w-3" /> Reject</button>
                    </>
                  ) : (
                    <Pill tone={v.status === 'approved' ? 'green' : v.status === 'rejected' ? 'red' : 'amber'}>{v.status}</Pill>
                  )}
                </div>
              </div>
            ))}
          </div>
        </Panel>
      )}

      {variationGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-sm space-y-3 rounded-xl bg-white p-5 shadow-xl dark:bg-slate-800">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Request a budget change — {variationGroup.cost_group_name}</h3>
              <button onClick={() => setVariationGroup(null)} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Remaining now: <span className="font-medium text-slate-700 dark:text-slate-200">{formatCurrency(variationGroup.remaining_amount)}</span>
              {variationDelta && !isNaN(parseFloat(variationDelta)) && (
                <> → after: <span className="font-medium text-slate-700 dark:text-slate-200">{formatCurrency(variationGroup.remaining_amount + parseFloat(variationDelta))}</span></>
              )}
            </p>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Change (ETB, negative to reduce)
              <input type="number" step="0.01" className={`${inputCls} mt-1`} value={variationDelta} onChange={e => setVariationDelta(e.target.value)} placeholder="e.g. 25000" />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Reason *
              <textarea rows={2} className={`${inputCls} mt-1`} value={variationReason} onChange={e => setVariationReason(e.target.value)} placeholder="Why this change is needed…" />
            </label>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button onClick={() => setVariationGroup(null)} className="rounded-md px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700">Cancel</button>
              <button onClick={submitVariation} disabled={savingVariation} className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-60">{savingVariation ? 'Submitting…' : 'Submit request'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * One project (594): its name and the four things people log on it, the
 * money line, and five tabs — Today, Spending, Crew, Client & money, Scope &
 * close-out — in the order the work happens.
 */
export default function ProjectWorkspacePage() {
  const { id } = useParams<{ id: string }>()
  const [params, setParams] = useSearchParams()
  const { hash } = useLocation()
  const raw = params.get('tab') ?? hash.replace('#', '')
  const tab: ProjectTab = (PROJECT_TABS as readonly string[]).includes(raw) ? (raw as ProjectTab) : OLD_TABS[raw] ?? 'today'
  const show = params.get('show')
  const spendFilter: SpendFilter = show === 'to_approve' || show === 'to_pay' || show === 'paid' ? show : 'all'

  const { role, hasRole } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const canManageBudget = role === 'admin' || role === 'executive' || role === 'finance'
  // Matches labor_allocations' RLS write policy (093)
  const canManageLabor = hasRole('admin', 'executive', 'project_manager', 'operations_manager')
  // Same set as WorkOrdersPage's own gate.
  const canManageWorkOrders = hasRole('admin', 'executive', 'operations_manager', 'project_manager')
  const moneyIn = hasRole(...MONEY_IN_ROLES)
  const [moreOpen, setMoreOpen] = useState(false)

  const setTab = useCallback((t: ProjectTab, filter?: string) => {
    setParams(p => {
      const next = new URLSearchParams(p)
      if (t === 'today') next.delete('tab'); else next.set('tab', t)
      if (filter) next.set('show', filter); else next.delete('show')
      return next
    })
  }, [setParams])

  const { data: project, isLoading: loadingProject, error: projectError } = useQuery({
    queryKey: ['project-workspace', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('projects')
        .select('*, staff(employee_name), clients(client_name), locations!location_id(location_name)')
        .eq('id', id!)
        .single()
      if (error) throw error
      return data as unknown as ProjectDetail
    },
    enabled: !!id,
  })
  const { data: overview } = useProjectOverview(id)

  // Old anchors (#closing, #schedule, #boq …) and "set a budget": scroll there.
  useEffect(() => {
    const target = show === 'budget' ? 'project-budget' : hash ? `section-${hash.replace('#', '')}` : null
    if (!target) return
    const t = setTimeout(() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 400)
    return () => clearTimeout(t)
  }, [show, hash, tab])

  // Trainer hint: does this project have a linked contract, and does that
  // contract have an upstream opportunity. Where other clients pay their own
  // part too, it is the project client's contract that counts.
  const mainClientId = project?.client_id ?? null
  const { data: projectContract } = useQuery({
    queryKey: ['project-contract-link', id, mainClientId],
    queryFn: async () => {
      let q = supabase.from('contracts').select('id, opportunity_id').eq('project_id', id!)
      if (mainClientId) q = q.eq('client_id', mainClientId)
      const { data, error } = await q.order('created_at').limit(1).maybeSingle()
      if (error) throw error
      return data as { id: string; opportunity_id: string | null } | null
    },
    enabled: !!id,
  })
  const { data: boqStatus } = useProjectBoqStatus(id)
  const { data: projectBoqSchedule } = useQuery({
    queryKey: ['project-boq-schedule-link', id],
    queryFn: async () => {
      const [{ data: boq, error: boqError }, { data: schedule, error: scheduleError }] = await Promise.all([
        supabase.from('boqs').select('id').eq('project_id', id!).eq('status', 'approved').limit(1).maybeSingle(),
        supabase.from('schedules').select('id, status').eq('project_id', id!).limit(1).maybeSingle(),
      ])
      if (boqError) throw boqError
      if (scheduleError) throw scheduleError
      let hasBaselinedScheduleWithNoProgress = false
      if (schedule?.status === 'approved') {
        const { data: progressed, error: progressError } = await supabase
          .from('schedule_tasks').select('id').eq('schedule_id', schedule.id).gt('progress_pct', 0).limit(1).maybeSingle()
        if (progressError) throw progressError
        hasBaselinedScheduleWithNoProgress = !progressed
      }
      return { hasApprovedBoq: !!boq, hasSchedule: !!schedule, hasBaselinedScheduleWithNoProgress }
    },
    enabled: !!id,
  })
  const projectHint = useMemo(() => {
    if (!project || projectContract === undefined || projectBoqSchedule === undefined) return null
    return resolveHint({
      entityType: 'project',
      id: project.id,
      clientId: project.client_id,
      stage: project.stage,
      createdAt: project.created_at,
      hasContract: !!projectContract,
      contractHasOpportunity: !!projectContract?.opportunity_id,
      hasApprovedBoq: !!projectBoqSchedule?.hasApprovedBoq,
      hasSchedule: !!projectBoqSchedule?.hasSchedule,
      hasBaselinedScheduleWithNoProgress: !!projectBoqSchedule?.hasBaselinedScheduleWithNoProgress,
    })
  }, [project, projectContract, projectBoqSchedule])

  // ── Project details (contract value, handover date, progress, health) ──
  const [editingDetails, setEditingDetails] = useState(false)
  const [detailsForm, setDetailsForm] = useState<{ contract_value: string; target_handover_date: string; physical_progress: string; health: ProjectHealth | '' }>({
    contract_value: '', target_handover_date: '', physical_progress: '', health: '',
  })
  const [savingDetails, setSavingDetails] = useState(false)
  function openDetailsEditor() {
    if (!project) return
    setDetailsForm({
      contract_value: project.contract_value != null ? String(project.contract_value) : '',
      target_handover_date: project.target_handover_date ?? '',
      physical_progress: project.physical_progress != null ? String(project.physical_progress) : '',
      health: project.health ?? '',
    })
    setEditingDetails(true)
    setMoreOpen(false)
  }
  async function saveDetails() {
    setSavingDetails(true)
    const { error } = await supabase.from('projects').update({
      contract_value: detailsForm.contract_value ? parseFloat(detailsForm.contract_value) : null,
      target_handover_date: detailsForm.target_handover_date || null,
      physical_progress: detailsForm.physical_progress ? parseFloat(detailsForm.physical_progress) : null,
      health: detailsForm.health || null,
    }).eq('id', id!)
    setSavingDetails(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['project-workspace', id] })
    qc.invalidateQueries({ queryKey: ['project-overview'] })
    toast('Project details updated', 'success')
    setEditingDetails(false)
  }

  // ── Stage (optional) ──
  const [pendingStage, setPendingStage] = useState<ProjectStage | ''>('')
  const [confirmLockOpen, setConfirmLockOpen] = useState(false)
  const [savingStage, setSavingStage] = useState(false)
  async function applyStageChange(nextStage: ProjectStage) {
    setSavingStage(true)
    const { error } = await supabase.from('projects').update({ stage: nextStage }).eq('id', id!)
    setSavingStage(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['project-workspace', id] })
    qc.invalidateQueries({ queryKey: ['project-budget-summary', id] })
    qc.invalidateQueries({ queryKey: ['project-budget-groups', id] })
    toast('Project stage updated', 'success')
    setPendingStage('')
    setConfirmLockOpen(false)
  }
  function handleStageSelect(nextStage: ProjectStage) {
    if (!project) return
    const isLockGate = project.stage === 'pre_construction_mobilization' && nextStage === 'procurement_logistics'
    if (isLockGate && !project.budget_baseline_locked_at) {
      setPendingStage(nextStage)
      setConfirmLockOpen(true)
    } else {
      applyStageChange(nextStage)
    }
  }

  if (loadingProject) return <div className="py-16 text-center text-sm text-slate-400">Loading…</div>
  if (projectError) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-medium text-red-500">Couldn't load this project</p>
        <p className="mx-auto mt-1 max-w-md text-xs text-slate-400">{(projectError as { message?: string }).message ?? String(projectError)}</p>
      </div>
    )
  }
  if (!project) return <div className="py-16 text-center text-sm text-slate-400">Project not found.</div>
  // A cost bucket has its own page (503).
  if (project.is_internal) return <Navigate to={`/overhead/${project.id}`} replace />

  const status = overview ? STATUS_META[overview.status] : null
  const handoverIn = daysFromToday(overview?.handover_date ?? project.target_handover_date)
  const delivered = !!project.delivered_at
  const tabs: TabDef<ProjectTab>[] = [
    { id: 'today', label: 'Today', icon: CalendarDays },
    { id: 'plan', label: 'Plan', icon: Boxes },
    { id: 'spending', label: 'Spending', icon: Wallet },
    { id: 'crew', label: 'Crew', icon: Users },
    { id: 'money', label: 'Client & money', icon: Banknote },
    { id: 'scope', label: boqStatus?.needs_boq && boqStatus.boq_status === 'none' ? 'Scope & close-out · no BOQ' : 'Scope & close-out', icon: Layers },
  ]
  const quick = [
    { label: 'Purchase', icon: ShoppingCart, to: `/purchase-requests/new?project_id=${id}` },
    { label: 'Labour', icon: HardHat, to: `/labour/day?project=${id}` },
    { label: 'Transport', icon: Truck, to: `/transportation/new?project_id=${id}` },
    { label: 'Expense', icon: Receipt, to: `/expenses/new?project_id=${id}` },
  ]

  return (
    <div className="space-y-4 pb-20 sm:pb-0">
      {/* Header: name, where it stands, and the four things people log */}
      <div className="space-y-2">
        <Link to="/projects" className="text-sm text-slate-500 hover:text-brand">← Projects</Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">{project.project_name}</h1>
            <div className="flex flex-wrap items-center gap-2 text-sm text-slate-600 dark:text-slate-300">
              {status && <span title={status.hint} className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${status.cls}`}>{status.label}</span>}
              {handoverIn != null && !delivered && handoverIn <= 14 && (
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${handoverIn < 0 ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200' : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'}`}>
                  {handoverIn < 0 ? `Handover ${-handoverIn}d overdue` : handoverIn === 0 ? 'Handover today' : `Handover in ${handoverIn}d`}
                </span>
              )}
              {delivered && <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200">Handed over {formatDate(project.delivered_at).split(' · ')[0]}</span>}
              {project.department && <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700 dark:bg-slate-700 dark:text-slate-200">{deptLabel(deptKey(project.department))}</span>}
              {project.budget_baseline_locked_at && <Pill icon={ShieldCheck}>Budget locked</Pill>}
              <span>{project.clients?.client_name ?? (project.own_work ? 'Our own work' : 'No client')}</span>
              <span aria-hidden="true" className="text-slate-300">•</span>
              <span>{project.staff?.employee_name ? `PM ${project.staff.employee_name}` : 'No PM'}</span>
              {project.locations?.location_name && <><span aria-hidden="true" className="text-slate-300">•</span><span>{project.locations.location_name}</span></>}
            </div>
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
            {quick.map((q, i) => (
              <Link key={q.label} to={q.to}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-semibold ${i === 0
                  ? 'bg-brand text-white hover:bg-brand/90'
                  : 'border border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700'}`}>
                <q.icon className="h-4 w-4" /> {q.label}
              </Link>
            ))}
            <div className="relative col-span-2 sm:col-span-1">
              <button onClick={() => setMoreOpen(v => !v)} aria-expanded={moreOpen} aria-label="More actions"
                className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
                <MoreHorizontal className="h-4 w-4" /><span className="sm:hidden">More</span>
              </button>
              {moreOpen && (
                <div className="absolute right-0 z-20 mt-1 w-56 overflow-hidden rounded-lg border bg-white py-1 text-sm shadow-lg dark:border-slate-600 dark:bg-slate-800">
                  {canManageWorkOrders && <Link to={`/work-orders/new?project_id=${id}`} className="flex items-center gap-2 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-700"><Hammer className="h-4 w-4" /> New work order</Link>}
                  {canManageBudget && <button onClick={openDetailsEditor} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-700"><Pencil className="h-4 w-4" /> Edit value, handover, health</button>}
                  <Link to={`/projects/${id}/edit`} className="flex items-center gap-2 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-700"><Pencil className="h-4 w-4" /> Edit project</Link>
                  <button onClick={() => { setMoreOpen(false); setTab('scope') }} className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-700"><Flag className="h-4 w-4" /> Stage &amp; close-out</button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {overview && <ProjectMoneyStrip o={overview} moneyIn={moneyIn} onSetBudget={canManageBudget ? () => setTab('spending', 'budget') : undefined} />}

      <div className="border-b dark:border-slate-700"><RecordTabs tabs={tabs} active={tab} onChange={t => setTab(t)} /></div>

      <TrainerHintBanner entityType="project" entityId={project.id} hint={projectHint} />

      {editingDetails && (
        <Panel title="Edit project details" icon={Pencil} action={
          <button onClick={() => setEditingDetails(false)} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
        }>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Contract value (ETB)
              <input type="number" step="0.01" className={`${inputCls} mt-1`} value={detailsForm.contract_value} onChange={e => setDetailsForm(f => ({ ...f, contract_value: e.target.value }))} />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Target handover
              <input type="date" className={`${inputCls} mt-1`} value={detailsForm.target_handover_date} onChange={e => setDetailsForm(f => ({ ...f, target_handover_date: e.target.value }))} />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Physical progress (%)
              <input type="number" min={0} max={100} className={`${inputCls} mt-1`} value={detailsForm.physical_progress} onChange={e => setDetailsForm(f => ({ ...f, physical_progress: e.target.value }))} />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">Health
              <select className={`${inputCls} mt-1`} value={detailsForm.health} onChange={e => setDetailsForm(f => ({ ...f, health: e.target.value as ProjectHealth }))}>
                <option value="">— Select —</option>
                {HEALTH_OPTIONS.map(h => <option key={h} value={h}>{h}</option>)}
              </select>
            </label>
          </div>
          <div className="mt-3">
            <button onClick={saveDetails} disabled={savingDetails} className="rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-60">
              {savingDetails ? 'Saving…' : 'Save details'}
            </button>
          </div>
        </Panel>
      )}

      {tab === 'today' && overview && <ProjectTodayTab o={overview} moneyIn={moneyIn} goTo={setTab} />}

      {tab === 'plan' && <ProjectPlanTab projectId={id!} projectName={project.project_name} />}

      {tab === 'spending' && overview && (
        <ProjectSpendingTab o={overview} moneyIn={moneyIn} filter={spendFilter} onFilter={f => setTab('spending', f === 'all' ? undefined : f)}
          budget={<ProjectBudgetSection project={project} canManageBudget={canManageBudget} />} />
      )}

      {tab === 'crew' && (
        <ProjectCrewTab projectId={id!}>
          <ProjectWorkBoard projectId={id!} canManage={canManageWorkOrders} />
          <details className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
            <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-600 dark:text-slate-300">Staff allocated to this project</summary>
            <div className="p-4 pt-0"><LaborAllocationsSection projectId={id!} canManage={canManageLabor} /></div>
          </details>
        </ProjectCrewTab>
      )}

      {tab === 'money' && overview && (
        <ProjectMoneyTab o={overview} moneyIn={moneyIn}>
          <ProjectClientsPanel projectId={id!} projectName={project.project_name} mainClientId={project.client_id ?? null} />
          <PaymentMilestonesSection projectId={id!} projectManagerId={project.project_manager_id ?? null} mainClientId={project.client_id ?? null} />
          <ProjectCpoPanel projectId={id!} />
          <div id="project-variations"><ProjectVariationsPanel projectId={id!} projectName={project.project_name} clientId={project.client_id ?? null} /></div>
        </ProjectMoneyTab>
      )}

      {tab === 'scope' && (
        <div className="space-y-4">
          <div id="section-closing"><ProjectClosingPanel projectId={id!} /></div>
          <div id="section-boq"><BoqSection projectId={id!} projectName={project.project_name} /></div>
          <div id="section-materials" className="space-y-4">
            <MaterialsBalanceSection projectId={id!} />
            <ReturnToStockSection projectId={id!} projectManagerId={project.project_manager_id ?? null} />
          </div>
          <div id="section-stage">
            <Panel title="Stage (optional)" icon={Flag} action={canManageBudget && (
              <select className="rounded-md border px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" value="" disabled={savingStage}
                onChange={e => { if (e.target.value) handleStageSelect(e.target.value as ProjectStage) }} aria-label="Move to stage">
                <option value="">{project.stage ? 'Move to…' : 'Set a stage…'}</option>
                {STAGE_STEPS.filter(s => s.stage !== project.stage).map(s => <option key={s.stage} value={s.stage}>{s.label}</option>)}
              </select>
            )}>
              {project.stage
                ? <StatusSteps current={project.stage} steps={STAGE_STEPS.map(s => ({ key: s.stage, label: s.label }))} />
                : <p className="text-sm text-slate-500 dark:text-slate-400">The seven lifecycle stages and the budget lock are for long fit-outs. Most jobs skip them; the status at the top is worked out from what's recorded.</p>}
            </Panel>
          </div>
        </div>
      )}

      {/* Stage 3 → 4 locks the budget */}
      {confirmLockOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-sm space-y-3 rounded-xl bg-white p-5 shadow-xl dark:bg-slate-800">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100">
              <ShieldCheck className="h-4 w-4 text-amber-500" /> Lock budget?
            </h3>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              This locks the approved budget for {project.project_name}. Afterwards it changes only through a budget change request. Continue?
            </p>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button onClick={() => { setConfirmLockOpen(false); setPendingStage('') }} className="rounded-md px-4 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700">Cancel</button>
              <button onClick={() => pendingStage && applyStageChange(pendingStage)} disabled={savingStage}
                className="rounded-md bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-60">
                {savingStage ? 'Locking…' : 'Lock budget & continue'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
