import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import type { Tone } from '@/components/record/Record'
import { addDays, isoDay } from '@/lib/labour'

// The labour pay desk (552): the same pay seen by site and week, by person,
// by what's wrong, by stage, by job, by cash batch, and by day.

export const mondayOf = (iso: string) => { const d = new Date(`${iso}T12:00:00`); return addDays(iso, -((d.getDay() + 6) % 7)) }
export const thisMonday = () => mondayOf(isoDay(new Date()))
export const shortDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
export const weekLabel = (w: string) => `${shortDay(w)} – ${shortDay(addDays(w, 6))}`
export const daysSince = (iso: string | null | undefined) =>
  iso ? Math.max(0, Math.floor((Date.now() - new Date(`${iso.slice(0, 10)}T12:00:00`).getTime()) / 86_400_000)) : null
/** Whole birr, grouped: "18,763". The ETB is on the column heading. */
export const birr = (n: number | null | undefined) => n == null ? '—' : Math.round(Number(n)).toLocaleString('en-US')
export const birr2 = (n: number | null | undefined) =>
  n == null ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const qty = (n: number | null | undefined) => n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })

// ── Site × week (labour_pay_weeks, 540) ─────────────────────────────────────
export type WeekStage = 'days' | 'prepare' | 'send' | 'finance' | 'paid' | 'nothing'
export type WeekRow = {
  pm_staff_id: string | null; pm_name: string | null; week_of: string
  days_open: number; days_review: number; days_locked: number
  amount: number; to_prepare: number
  projects: { project_id: string; name: string; amount: number }[]
  requests: { id: string; code: string; status: string; total: number }[]
  run_from: string | null; run_to: string | null
  stage: WeekStage
  project_id: string; project_name: string
}
export const WEEK_STAGE: Record<WeekStage, { label: string; short: string; tone: Tone; cell: string }> = {
  days: { label: 'Days not locked', short: 'Days open', tone: 'amber', cell: 'bg-amber-50 ring-amber-200 dark:bg-amber-500/10 dark:ring-amber-500/30' },
  prepare: { label: 'Ready to prepare', short: 'Prepare', tone: 'blue', cell: 'bg-sky-50 ring-sky-200 dark:bg-sky-500/10 dark:ring-sky-500/30' },
  send: { label: 'Waiting for the PM to send', short: 'To send', tone: 'violet', cell: 'bg-violet-50 ring-violet-200 dark:bg-violet-500/10 dark:ring-violet-500/30' },
  finance: { label: 'With finance', short: 'Finance', tone: 'brand', cell: 'bg-indigo-50 ring-indigo-200 dark:bg-indigo-500/10 dark:ring-indigo-500/30' },
  paid: { label: 'Paid', short: 'Paid', tone: 'green', cell: 'bg-emerald-50 ring-emerald-200 dark:bg-emerald-500/10 dark:ring-emerald-500/30' },
  nothing: { label: 'Nothing to pay', short: '—', tone: 'slate', cell: 'bg-slate-50 ring-slate-200 dark:bg-slate-700/30 dark:ring-slate-600' },
}

export function useWeekBoard(from: string) {
  return useQuery({
    queryKey: ['labour-pay-weeks', from, null],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_pay_weeks', { p_from: from, p_project: null })
      if (error) throw error
      return (data ?? []) as WeekRow[]
    },
  })
}

// ── People (labour_desk_workers) ────────────────────────────────────────────
export type WorkerLine = {
  staff_id: string; name: string; verified: boolean; held: boolean; bank: string | null; account_number: string | null
  source: 'bill' | 'unbilled'; expense_id: string | null; expense_code: string | null
  project_id: string; project_name: string; kind: 'day' | 'piece' | 'fixed'
  units: number | null; unit_label: string | null; rate: number | null; gross: number
  ot_hours: number | null; ot_amount: number | null; advance: number | null
  period_start: string | null; period_end: string | null
  status: 'pending' | 'approved_to_pay' | 'sent' | 'paid' | 'advance' | 'day_open' | 'day_review' | 'day_locked' | string
  request_id: string | null; request_code: string | null; request_status: string | null
  batch_id: string | null; batch_code: string | null; prq_code: string | null; prq_status: string | null
}
export const LINE_STATUS: Record<string, { label: string; tone: Tone; rank: number }> = {
  day_open: { label: 'Day open', tone: 'amber', rank: 0 },
  day_review: { label: 'With the PM', tone: 'amber', rank: 1 },
  day_locked: { label: 'Locked, not billed', tone: 'blue', rank: 2 },
  pending: { label: 'Waiting for finance', tone: 'violet', rank: 3 },
  approved_to_pay: { label: 'Approved', tone: 'brand', rank: 4 },
  sent: { label: 'With the cashier', tone: 'blue', rank: 5 },
  advance: { label: 'Advance', tone: 'blue', rank: 5 },
  paid: { label: 'Paid', tone: 'green', rank: 6 },
}

export type WorkerSummary = {
  staff_id: string; name: string; verified: boolean; held: boolean; bank: string | null; account_number: string | null
  sites: string[]; days: number; ot_hours: number; ot_amount: number; piece: number; gross: number; advance: number; net: number
  unbilled: number; paid: number; status: string; lines: WorkerLine[]
}

export function summariseWorkers(lines: WorkerLine[]): WorkerSummary[] {
  const by = new Map<string, WorkerSummary>()
  for (const l of lines) {
    let w = by.get(l.staff_id)
    if (!w) {
      w = { staff_id: l.staff_id, name: l.name, verified: l.verified, held: l.held, bank: l.bank, account_number: l.account_number,
        sites: [], days: 0, ot_hours: 0, ot_amount: 0, piece: 0, gross: 0, advance: 0, net: 0, unbilled: 0, paid: 0, status: 'paid', lines: [] }
      by.set(l.staff_id, w)
    }
    w.lines.push(l)
    if (!w.sites.includes(l.project_name)) w.sites.push(l.project_name)
    const g = Number(l.gross ?? 0)
    if (l.kind === 'day') w.days += Number(l.units ?? 0); else w.piece += g
    w.ot_hours += Number(l.ot_hours ?? 0); w.ot_amount += Number(l.ot_amount ?? 0)
    w.gross += g; w.advance += Number(l.advance ?? 0)
    if (l.source === 'unbilled') w.unbilled += g
    if (l.status === 'paid') w.paid += g - Number(l.advance ?? 0)
    if ((LINE_STATUS[l.status]?.rank ?? 9) < (LINE_STATUS[w.status]?.rank ?? 9)) w.status = l.status
  }
  for (const w of by.values()) w.net = w.gross - w.advance
  return [...by.values()]
}

export function useDeskWorkers(from: string, to: string) {
  return useQuery({
    queryKey: ['labour-desk-workers', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_desk_workers', { p_from: from, p_to: to })
      if (error) throw error
      return (data ?? []) as WorkerLine[]
    },
  })
}

// ── Needs attention (labour_desk_attention) ─────────────────────────────────
export type Severity = 'high' | 'medium' | 'low'
export type AttentionItem = {
  kind: string; severity: Severity; title: string; detail: string
  project_id: string | null; project_name: string | null; amount: number | null
  ref_type: 'request' | 'batch' | 'expense' | 'day' | 'job' | 'staff'; ref_id: string | null; ref_code: string | null; since: string | null
}
export const KIND_LABEL: Record<string, string> = {
  duplicate_request: 'One site and week, several requests',
  prq_void: 'Payment request to reissue',
  prq_mismatch: 'Payment request ≠ batch',
  crew_changed: 'Paying someone off the crew',
  overtime_unpriced: 'Overtime with no amount',
  not_requested: 'Confirmed, not on a request',
  day_waiting: 'Day sheets waiting',
  request_waiting: 'Requests waiting for finance',
  approved_not_sent: 'Approved, not batched',
  with_cashier: 'With the cashier, not marked paid',
  held: 'Held for HR',
  over_estimate: 'Past the estimate',
}
export const SEVERITY: Record<Severity, { label: string; tone: Tone; dot: string; hint: string }> = {
  high: { label: 'Fix before paying', tone: 'red', dot: 'bg-red-500', hint: 'Money would go out wrong' },
  medium: { label: 'Stuck', tone: 'amber', dot: 'bg-amber-500', hint: 'Pay is waiting on someone' },
  low: { label: 'Keep an eye on', tone: 'slate', dot: 'bg-slate-400', hint: 'Follow up when you can' },
}
export function attentionLink(a: AttentionItem): string | null {
  if (!a.ref_id) return null
  switch (a.ref_type) {
    case 'request': return `/labour/requests/${a.ref_id}`
    case 'batch': return `/batch-payments/${a.ref_id}`
    case 'expense': return `/expenses/${a.ref_id}`
    case 'job': return `/labour/${a.ref_id}`
    case 'staff': return `/staff/${a.ref_id}`
    case 'day': return a.since && a.project_id ? `/labour/day?date=${a.since}&project=${a.project_id}` : '/labour/days'
  }
}

export function useAttention() {
  return useQuery({
    queryKey: ['labour-desk-attention'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_desk_attention')
      if (error) throw error
      return (data ?? []) as AttentionItem[]
    },
  })
}

// ── Jobs (labour_desk_jobs) ─────────────────────────────────────────────────
export type Job = {
  requisition_id: string; project_id: string; project_name: string; role: string | null
  basis: 'per_volume' | 'fixed_price'; unit: string | null
  unit_rate: number | null; fixed_price: number | null; est_volume: number | null; est_total: number | null
  measured: number | null; measured_amount: number | null; unbilled_amount: number | null; billed: number; paid: number
  first_day: string | null; last_day: string | null; closed: boolean
  crew: { staff_id: string; name: string; active: boolean; from: string | null; to: string | null }[]
  payees: { staff_id: string; name: string; amount: number; paid: boolean }[]
}
/** How far the measured work is along its estimate, 0–1+ (null when there is no estimate). */
export const jobProgress = (j: Job) =>
  j.basis === 'fixed_price' ? (j.measured != null ? Number(j.measured) / 100 : null)
    : j.est_volume ? Number(j.measured ?? 0) / Number(j.est_volume) : null
/** Someone not on the crew any more is being paid on an unpaid bill. */
export const crewMismatch = (j: Job) => {
  const active = new Set(j.crew.filter(c => c.active).map(c => c.staff_id))
  return active.size > 0 && j.payees.some(p => !p.paid && !active.has(p.staff_id))
}

export function useJobs() {
  return useQuery({
    queryKey: ['labour-desk-jobs'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_desk_jobs')
      if (error) throw error
      return (data ?? []) as Job[]
    },
  })
}

// ── Cash batches (labour_desk_cash) ─────────────────────────────────────────
export type CashBatch = {
  batch_id: string; code: string | null; created_at: string; paid_date: string | null
  state: 'approved' | 'sent' | 'paid'; method: string | null; assignee: string | null
  total: number; bills: number; sites: string[]
  prq_id: string | null; prq_code: string | null; prq_status: string | null; prq_total: number | null; prq_revision: number | null
  payees: { name: string; bank: string | null; account: string | null; amount: number }[]
}
export const CASH_STATE: Record<CashBatch['state'], { label: string; tone: Tone }> = {
  approved: { label: 'Approved', tone: 'brand' },
  sent: { label: 'With the cashier', tone: 'blue' },
  paid: { label: 'Paid', tone: 'green' },
}
/** What is wrong with a batch's paperwork, if anything. */
export function cashProblem(b: CashBatch): string | null {
  if (b.state === 'paid') return null
  if (!b.prq_code) return 'No payment request issued'
  if (b.prq_status !== 'issued') return `${b.prq_code} is ${b.prq_status} — issue a new one`
  if (b.prq_total != null && Math.abs(Number(b.prq_total) - Number(b.total)) > 0.5) return `${b.prq_code} says ${birr2(b.prq_total)}, the batch holds ${birr2(b.total)}`
  return null
}

export function useCash(from: string) {
  return useQuery({
    queryKey: ['labour-desk-cash', from],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_desk_cash', { p_from: from })
      if (error) throw error
      return (data ?? []) as CashBatch[]
    },
  })
}

// ── A site's week (labour_desk_attendance) ──────────────────────────────────
export type AttendanceCell = { date: string; days: number; night?: boolean; ot_hours: number | null; ot_amount: number | null; amount: number; bucket: string | null }
export type Attendance = {
  week_of: string
  days: { date: string; status: 'open' | 'submitted' | 'locked' | null; day_id: string | null }[]
  workers: { staff_id: string; name: string; rate: number | null; days: number; ot_hours: number | null; ot_amount: number | null
    amount: number; in_run: boolean; cells: AttendanceCell[] }[]
  pieces: { date: string; role: string | null; basis: string; unit: string | null; quantity: number | null; percent: number | null
    billed: boolean; amount: number; crew: string | null }[]
}
export const DAY_STATUS: Record<string, { label: string; tone: Tone }> = {
  open: { label: 'Open', tone: 'amber' },
  submitted: { label: 'With PM', tone: 'violet' },
  locked: { label: 'Locked', tone: 'green' },
}

export function useAttendance(project: string | null, week: string) {
  return useQuery({
    queryKey: ['labour-desk-attendance', project, week],
    enabled: !!project,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_desk_attendance', { p_project: project, p_week: week })
      if (error) throw error
      return data as Attendance
    },
  })
}

// ── Pipeline (labour_pay_pipeline, 516) ─────────────────────────────────────
export const PIPELINE_STAGES: { key: string; label: string; hint: string; tone: Tone; to: string }[] = [
  { key: 'open', label: 'Recorded', hint: 'Day sheets still open', tone: 'amber', to: '/labour/days' },
  { key: 'review', label: 'With the PM', hint: 'Sent for approval', tone: 'amber', to: '/labour/days' },
  { key: 'locked', label: 'Locked', hint: 'Not on a pay sheet yet', tone: 'blue', to: '/labour/pay?tab=pipeline' },
  { key: 'to_send', label: 'To send', hint: 'Confirmed, not sent to finance', tone: 'violet', to: '/labour/pay?tab=requests&view=mine' },
  { key: 'with_finance', label: 'With finance', hint: 'Waiting for approval', tone: 'violet', to: '/labour/pay?tab=requests' },
  { key: 'approved', label: 'Approved', hint: 'Not with the cashier yet', tone: 'brand', to: '/finance/labor-expense-drafts' },
  { key: 'sent', label: 'With the cashier', hint: 'Sent, not marked paid', tone: 'blue', to: '/labour/pay?tab=cash' },
  { key: 'held', label: 'Held', hint: 'Waiting for HR to verify', tone: 'red', to: '/labour/pay?tab=attention' },
  { key: 'paid', label: 'Paid', hint: 'Done', tone: 'green', to: '/finance/labor-expense-drafts' },
]
