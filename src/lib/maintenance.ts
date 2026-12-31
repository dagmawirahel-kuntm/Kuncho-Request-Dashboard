import { useQuery, type QueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import type { DeliveryPhoto } from '@/types/database'

// Maintenance (617): looking after our own places and machines, by trade.
// Anyone reports a fault; it goes to the trade's person (the electrician for
// electrical). Planned checks repeat; a line that fails becomes a job.
// Costs (hours × day cost, materials) only for the roles that see job costs.

export type Trade = 'electrical' | 'mechanical' | 'plumbing' | 'carpentry' | 'building' | 'other'
export const TRADES: { value: Trade; label: string; emoji: string; hint: string }[] = [
  { value: 'electrical', label: 'Electrical', emoji: '💡', hint: 'Power, wiring, lights, boards, motors' },
  { value: 'mechanical', label: 'Mechanical', emoji: '⚙️', hint: 'Machines, compressor, belts, bearings' },
  { value: 'plumbing', label: 'Plumbing', emoji: '🚰', hint: 'Water, drains, toilets' },
  { value: 'carpentry', label: 'Carpentry', emoji: '🪚', hint: 'Doors, benches, shelves' },
  { value: 'building', label: 'Building', emoji: '🧱', hint: 'Roof, walls, floor, windows' },
  { value: 'other', label: 'Other', emoji: '🔧', hint: 'Anything else' },
]
export const tradeOf = (t: string) => TRADES.find(x => x.value === t) ?? TRADES[TRADES.length - 1]

export type JobStatus = 'reported' | 'in_progress' | 'on_hold' | 'done' | 'cancelled'
export const JOB_STATUS: Record<JobStatus, { label: string; tone: 'slate' | 'blue' | 'amber' | 'green' | 'red' }> = {
  reported: { label: 'Reported', tone: 'slate' },
  in_progress: { label: 'Being fixed', tone: 'blue' },
  on_hold: { label: 'Waiting', tone: 'amber' },
  done: { label: 'Fixed', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'slate' },
}
export type Priority = 'urgent' | 'high' | 'normal' | 'low'
export const PRIORITY: Record<Priority, { label: string; tone: 'red' | 'amber' | 'slate' }> = {
  urgent: { label: 'Urgent', tone: 'red' },
  high: { label: 'High', tone: 'amber' },
  normal: { label: 'Normal', tone: 'slate' },
  low: { label: 'Low', tone: 'slate' },
}
export const maintCard = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
export const isOpen = (s: string) => s !== 'done' && s !== 'cancelled'

export interface MaintJob {
  id: string; code: string; kind: 'fault' | 'check' | 'improvement'; trade: Trade; title: string; details: string | null
  property_id: string | null; place_name: string | null; location_note: string | null
  machine_id: string | null; machine_code: string | null; machine_name: string | null
  stops_work: boolean; priority: Priority; status: JobStatus
  assigned_staff_id: string | null; assigned_name: string | null
  reported_by: string | null; reported_by_staff_id: string | null; reported_by_name: string | null; reported_at: string
  due_date: string | null; started_at: string | null; done_at: string | null
  down_from: string | null; back_up_at: string | null; hold_reason: string | null; fix_note: string | null; cancel_reason: string | null
  photos: DeliveryPhoto[]; after_photos: DeliveryPhoto[]; check_run_id: string | null
  cost_project_id: string | null; cost_bucket: string | null
  is_down: boolean; down_hours: number | null; hours: number; material_lines: number; priority_rank: number; overdue: boolean
  created_at: string; updated_at: string
}
export interface MaintCheck {
  id: string; title: string; trade: Trade; property_id: string | null; place_name: string | null
  machine_id: string | null; machine_code: string | null; machine_name: string | null
  items: string[]; every_n: number; every_unit: 'day' | 'week' | 'month'
  assigned_staff_id: string | null; assigned_name: string | null; next_due: string; active: boolean; days_to_due: number
  last_run_date: string | null; last_done_by: string | null; last_failed: number | null
}
export interface MaintMachine {
  id: string; code: string; name: string; trade: Trade; property_id: string | null; place_name: string | null; location_note: string | null
  make: string | null; model: string | null; serial_number: string | null; fixed_asset_id: string | null
  status: 'in_use' | 'stored' | 'retired'; notes: string | null; photos: DeliveryPhoto[]
  is_down: boolean; open_jobs: number; faults_12m: number; down_hours_12m: number; last_fault_at: string | null; next_check: string | null
  // 620: one machine list, hand tools included.
  kind: string | null; is_tool: boolean; spec: string | null; condition: MachineCondition | null; purchase_date: string | null; to_check: string | null
  holder_staff_id: string | null; holder_name: string | null; held_since: string | null; held_due: string | null
  held_project_id: string | null; held_project_name: string | null
  // 637: at a repair garage now.
  garage_trip_id: string | null; garage_name: string | null; garage_since: string | null; garage_due: string | null
}
export type MachineCondition = 'new' | 'good' | 'fair' | 'poor'
export const CONDITION: Record<MachineCondition, { label: string; hint: string }> = {
  new: { label: 'New', hint: 'Just bought' },
  good: { label: 'Good', hint: 'Works as it should' },
  fair: { label: 'Used', hint: 'Works, but worn' },
  poor: { label: 'Poor', hint: 'Barely usable' },
}
/** "INGCO AG110028 · 1100 w" */
export const machineLine = (m: Pick<MaintMachine, 'make' | 'model' | 'spec'>) =>
  [[m.make, m.model].filter(Boolean).join(' '), m.spec].filter(Boolean).join(' · ')
export interface MaintTime { id: string; job_id: string; staff_id: string; work_date: string; hours: number; note: string | null }
export interface MaintMaterial { id: string; source: 'store' | 'bought' | 'request'; description: string; quantity: number | null; unit: string | null; amount: number | null; created_at: string }
export interface MaintCost { job_id: string; labour: number; materials: number; total: number; hours: number; unpriced_hours: number }
export interface MaintMonthCost { month: string; place_name: string; trade: Trade; jobs: number; faults: number; labour: number | null; materials: number | null; total: number | null; down_hours: number }

export const everyLabel = (n: number, unit: string) => n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`

/** How long ago / how long, in words ("3 h", "2 days"). */
export function hoursWord(h: number | null | undefined) {
  if (h == null) return ''
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`
  if (h < 48) return `${Math.round(h)} h`
  return `${Math.round(h / 24)} days`
}

export function useMaintJobs() {
  return useQuery({
    queryKey: ['maint-jobs'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_maint_jobs').select('*').order('reported_at', { ascending: false }).limit(1000)
      if (error) throw error
      return (data ?? []) as MaintJob[]
    },
  })
}
export function useMaintJob(id: string | undefined) {
  return useQuery({
    queryKey: ['maint-job', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_maint_jobs').select('*').eq('id', id!).maybeSingle()
      if (error) throw error
      return data as MaintJob | null
    },
    enabled: !!id,
  })
}
export function useMaintChecks() {
  return useQuery({
    queryKey: ['maint-checks'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_maint_checks').select('*').order('next_due')
      if (error) throw error
      return (data ?? []) as MaintCheck[]
    },
  })
}
export function useMaintMachines() {
  return useQuery({
    queryKey: ['maint-machines'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_maint_machines').select('*').order('code')
      if (error) throw error
      return (data ?? []) as MaintMachine[]
    },
  })
}
export function useMaintPlaces() {
  return useQuery({
    queryKey: ['maint-places'],
    staleTime: 300000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_maint_places').select('id, name, property_type, purpose').order('name')
      if (error) throw error
      return (data ?? []) as { id: string; name: string; property_type: string | null; purpose: string | null }[]
    },
  })
}
export function useMaintBuckets() {
  return useQuery({
    queryKey: ['maint-buckets'],
    staleTime: 300000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_maint_buckets').select('id, project_name').order('project_name')
      if (error) throw error
      return (data ?? []) as { id: string; project_name: string }[]
    },
  })
}
export function useTradePeople() {
  return useQuery({
    queryKey: ['maint-trade-people'],
    queryFn: async () => {
      const { data, error } = await supabase.from('maint_trade_people').select('trade, staff_id, sort_order').order('sort_order')
      if (error) throw error
      return (data ?? []) as { trade: Trade; staff_id: string; sort_order: number }[]
    },
  })
}
export function useIsMaintManager() {
  return useQuery({
    queryKey: ['maint-is-manager'],
    staleTime: 300000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_is_manager')
      if (error) throw error
      return !!data
    },
  })
}
/** Keeps the machine list and gives tools out: managers, the store, the technician. */
export function useKeepsMachines() {
  return useQuery({
    queryKey: ['maint-keeps-machines'],
    staleTime: 300000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_keeps_machines')
      if (error) throw error
      return !!data
    },
  })
}
export interface ToolLoan {
  id: string; machine_id: string; staff_id: string; given_at: string; due_date: string | null; note: string | null
  returned_at: string | null; condition_in: MachineCondition | null; return_note: string | null
}
export function useToolLoans(machineId: string | undefined) {
  return useQuery({
    queryKey: ['maint-tool-loans', machineId],
    queryFn: async () => {
      const { data, error } = await supabase.from('maint_tool_loans')
        .select('id, machine_id, staff_id, given_at, due_date, note, returned_at, condition_in, return_note')
        .eq('machine_id', machineId!).order('given_at', { ascending: false }).limit(20)
      if (error) throw error
      return (data ?? []) as ToolLoan[]
    },
    enabled: !!machineId,
  })
}
/** Where it was bought and for how much; empty for anyone who doesn't see job costs. */
export function useMachinePurchase(machineId: string | undefined) {
  return useQuery({
    queryKey: ['maint-machine-purchase', machineId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_machine_purchase', { p_machine: machineId! })
      if (error) throw error
      return ((data ?? [])[0] ?? null) as { bundle_code: string; supplier: string | null; unit_price: number | null; received_on: string | null; expense_id: string | null; expense_code: string | null } | null
    },
    enabled: !!machineId,
  })
}
export interface AssetToRegister {
  machine_id: string; code: string; name: string; make: string | null; model: string | null; serial_number: string | null; condition: MachineCondition | null
  is_tool: boolean; bundle_code: string; supplier: string | null; vendor_id: string | null; expense_id: string | null; unit_price: number; received_on: string | null
}
/** Machines bought at or above the capitalisation threshold and not in the asset register (admin and finance only). */
export function useAssetsToRegister(enabled = true) {
  return useQuery({
    queryKey: ['maint-assets-to-register'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_assets_to_register')
      if (error) throw error
      return (data ?? []) as AssetToRegister[]
    },
    enabled,
  })
}
export function useMaintTime(jobId: string | undefined) {
  return useQuery({
    queryKey: ['maint-time', jobId],
    queryFn: async () => {
      const { data, error } = await supabase.from('maint_job_time').select('id, job_id, staff_id, work_date, hours, note').eq('job_id', jobId!).order('work_date', { ascending: false })
      if (error) throw error
      return (data ?? []) as MaintTime[]
    },
    enabled: !!jobId,
  })
}
export function useMaintMaterials(jobId: string | undefined) {
  return useQuery({
    queryKey: ['maint-materials', jobId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_job_material_lines', { p_job: jobId! })
      if (error) throw error
      return (data ?? []) as MaintMaterial[]
    },
    enabled: !!jobId,
  })
}
export type RequestLineState = 'waiting' | 'moving' | 'done' | 'cancelled'
export interface MaintRequest {
  id: string; code: string; by_name: string | null; created_at: string; needed_by: string | null; state: RequestLineState; state_label: string
  amount: number | null; amount_is_estimate: boolean
  items: { name: string; quantity: number | null; unit: string | null; state: RequestLineState; label: string; due: string | null }[]
}
/** Purchase requests made for a job (622). */
export function useMaintJobRequests(jobId: string | undefined) {
  return useQuery({
    queryKey: ['maint-job-requests', jobId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_job_requests', { p_job: jobId! })
      if (error) throw error
      return (data ?? []) as MaintRequest[]
    },
    enabled: !!jobId,
  })
}
/** Costs per job; empty for anyone who doesn't see job costs. */
export function useMaintCosts(enabled = true) {
  return useQuery({
    queryKey: ['maint-costs'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_job_costs')
      if (error) throw error
      return new Map(((data ?? []) as MaintCost[]).map(c => [c.job_id, c]))
    },
    enabled,
  })
}
export function useMaintCostByMonth(months: number, enabled = true) {
  return useQuery({
    queryKey: ['maint-cost-by-month', months],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_cost_by_month', { p_months: months })
      if (error) throw error
      return (data ?? []) as MaintMonthCost[]
    },
    enabled,
  })
}
export function useMaintCheckRuns(checkId: string | undefined) {
  return useQuery({
    queryKey: ['maint-check-runs', checkId],
    queryFn: async () => {
      const { data, error } = await supabase.from('maint_check_runs').select('id, run_date, done_by_staff_id, results, note').eq('check_id', checkId!).order('run_date', { ascending: false }).limit(12)
      if (error) throw error
      return (data ?? []) as { id: string; run_date: string; done_by_staff_id: string | null; results: { item: string; ok: boolean; note?: string }[]; note: string | null }[]
    },
    enabled: !!checkId,
  })
}

// ── Paying for a repair without purchasing (637) ─────────────────────
export type PayState = 'waiting' | 'approved' | 'sent' | 'paid' | 'rejected'
export const PAY_STATE: Record<PayState, { label: string; tone: 'slate' | 'blue' | 'amber' | 'green' | 'red' }> = {
  waiting: { label: 'Waiting for finance', tone: 'amber' },
  approved: { label: 'Approved', tone: 'blue' },
  sent: { label: 'Money sent', tone: 'blue' },
  paid: { label: 'Paid', tone: 'green' },
  rejected: { label: 'Not approved', tone: 'red' },
}
export const birr = (n: number) => `ETB ${Math.round(n).toLocaleString('en-US')}`
/** Who is paid: one of our vendors, or a typed name. */
export interface Shop { vendor_id: string | null; name: string }
export const hasShop = (s: Shop) => !!s.vendor_id || !!s.name.trim()
export interface JobPayment {
  id: string; kind: 'service' | 'part'; what: string; expense_id: string; code: string | null; amount: number | null
  payee: string | null; by_name: string | null; created_at: string; state: PayState; reason: string | null; can_withdraw: boolean
}
export interface GarageItem {
  id: string; machine_id: string; code: string; name: string; job_id: string; job_code: string; work: string
  /** The garage said its price. The price itself is hidden from those who don't see costs. */
  priced: boolean; price: number | null; back_on: string | null; fixed: boolean | null; back_note: string | null; condition: MachineCondition | null
  expense_id: string | null; expense_code: string | null; pay_state: PayState | null; reason: string | null; paid_back: boolean
}
export interface GarageTrip {
  id: string; code: string; garage: string; phone: string | null; sent_on: string; due_back: string | null; note: string | null; sent_by: string | null
  items: GarageItem[]
}
export const itemsOut = (t: GarageTrip) => t.items.filter(i => !i.back_on)
/** Finance has not approved the bill it is on, so its price can still change. */
export const priceOpen = (i: GarageItem) => i.pay_state === null || i.pay_state === 'waiting' || i.pay_state === 'rejected'

export function useGarageTrips() {
  return useQuery({
    queryKey: ['maint-garage'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_garage_list')
      if (error) throw error
      return (data ?? []) as GarageTrip[]
    },
  })
}
export function useJobPayments(jobId: string | undefined) {
  return useQuery({
    queryKey: ['maint-job-payments', jobId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_job_payments', { p_job: jobId! })
      if (error) throw error
      return (data ?? []) as JobPayment[]
    },
    enabled: !!jobId,
  })
}
/** The most one repair can take in direct payments; finance sets it. */
export function useDirectLimit() {
  return useQuery({
    queryKey: ['maint-settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('maint_settings').select('direct_limit_etb, updated_at, updated_by_name').maybeSingle()
      if (error) throw error
      return data as { direct_limit_etb: number; updated_at: string; updated_by_name: string | null } | null
    },
  })
}
/** Everyone we buy from, the repair shops first. */
export function useRepairShops() {
  return useQuery({
    queryKey: ['maint-repair-shops'],
    staleTime: 300000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vendors').select('id, vendor_name, category, phone_contact').eq('active', true).order('vendor_name')
      if (error) throw error
      const rows = (data ?? []) as { id: string; vendor_name: string; category: string | null; phone_contact: string | null }[]
      const repairs = (v: { category: string | null }) => v.category === 'Repairs & Maintenance'
      return [...rows.filter(repairs), ...rows.filter(v => !repairs(v))]
    },
  })
}

export function refreshMaint(qc: QueryClient, jobId?: string) {
  for (const k of ['maint-jobs', 'maint-checks', 'maint-machines', 'maint-costs', 'maint-cost-by-month', 'maint-tool-loans', 'my-tools', 'maint-loose-requests', 'maint-garage', 'maint-job-payments', 'expenses']) qc.invalidateQueries({ queryKey: [k] })
  if (jobId) for (const k of ['maint-job', 'maint-time', 'maint-materials', 'maint-job-requests']) qc.invalidateQueries({ queryKey: [k, jobId] })
}
