import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// The redesigned Projects list and project page (594) read one row per
// project from v_project_overview: what it's worth, spent, paid, billed and
// received, what's waiting, and a status worked out from what's recorded.

export type ProjectStatus = 'quoting' | 'starting' | 'running' | 'wrapping_up' | 'quiet' | 'closed'

export interface ProjectOverview {
  project_id: string
  project_name: string
  department: string | null
  client_id: string | null
  client_name: string | null
  project_manager_id: string | null
  pm_name: string | null
  location_name: string | null
  is_internal: boolean | null
  own_work: boolean | null
  active_for_year: boolean | null
  costing_closed_at: string | null
  delivered_at: string | null
  created_at: string
  target_handover_date: string | null
  budget_baseline_locked_at: string | null
  handover_date: string | null
  contract_signed_on: string | null
  contract_value: number | null
  proforma_total: number | null
  proforma_number: string | null
  spent: number
  paid: number
  to_approve_n: number
  to_approve_amount: number
  to_pay_n: number
  to_pay_amount: number
  pr_pending_n: number
  labour_open_n: number
  invoiced: number
  received: number
  unpaid_invoices_n: number
  requested_open: number
  requested_open_n: number
  vo_open_n: number
  vo_open_total: number
  budget_total: number | null
  last_activity_at: string | null
  value: number | null
  value_source: 'contract' | 'proforma' | 'invoiced' | null
  billed: number
  status: ProjectStatus
}

export const STATUS_META: Record<ProjectStatus, { label: string; cls: string; hint: string }> = {
  quoting: { label: 'Quoting', cls: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200', hint: 'A proforma, nothing spent or agreed yet' },
  starting: { label: 'Starting', cls: 'bg-blue-50 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200', hint: 'Agreed or billed, nothing spent yet' },
  running: { label: 'Running', cls: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200', hint: 'Something recorded in the last 30 days' },
  wrapping_up: { label: 'Wrapping up', cls: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200', hint: 'Handover passed, or 90% of the value invoiced' },
  quiet: { label: 'Quiet', cls: 'bg-slate-100 text-slate-500 dark:bg-slate-700/60 dark:text-slate-400', hint: 'Nothing recorded for 30 days' },
  closed: { label: 'Closed', cls: 'bg-slate-100 text-slate-500 dark:bg-slate-700/60 dark:text-slate-400', hint: 'Costing closed' },
}

/** Invoices and payment requests are finance's (RLS): only these roles see billed and received. */
export const MONEY_IN_ROLES = ['admin', 'finance', 'executive'] as const

// Department was typed freehand for years — "Arch", "ARCH", "ARCH " are one.
export const deptKey = (d: string | null) => (d ?? '').trim().toLowerCase()
export const deptLabel = (k: string) => (k ? k.split(/\s+/).map(w => w[0].toUpperCase() + w.slice(1)).join(' ') : 'No department')

const NUMS: (keyof ProjectOverview)[] = ['contract_value', 'proforma_total', 'spent', 'paid', 'to_approve_n', 'to_approve_amount', 'to_pay_n', 'to_pay_amount',
  'pr_pending_n', 'labour_open_n', 'invoiced', 'received', 'unpaid_invoices_n', 'requested_open', 'requested_open_n', 'vo_open_n', 'vo_open_total',
  'budget_total', 'value', 'billed']
const toOverview = (r: Record<string, unknown>) => {
  const o = { ...r } as Record<string, unknown>
  for (const k of NUMS) if (o[k] != null) o[k] = Number(o[k])
  return o as unknown as ProjectOverview
}

export function useProjectOverviews() {
  return useQuery({
    queryKey: ['project-overview', 'all'],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_project_overview').select('*').order('project_name')
      if (error) throw error
      return (data ?? []).map(toOverview)
    },
  })
}

export function useProjectOverview(id: string | undefined) {
  return useQuery({
    queryKey: ['project-overview', id],
    staleTime: 30_000,
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_project_overview').select('*').eq('project_id', id!).maybeSingle()
      if (error) throw error
      return data ? toOverview(data) : null
    },
  })
}

export interface ProjectToday {
  to_approve: { n: number; amount: number; oldest: string | null; examples: string[] }
  to_pay: { n: number; amount: number; oldest: string | null; examples: string[] }
  orders_pending: { n: number; first: string | null; last: string | null }
  labour_open: { n: number; first: string | null }
  vos: { id: string; code: string; title: string; total: number; status: string }[]
  requests: { id: string; client_id: string; number: string; kind: string; amount: number; date: string }[]
  invoices: { id: string; number: string | null; amount: number; received: number; due: string | null }[]
  budget_variations: number
}

export function useProjectToday(id: string | undefined) {
  return useQuery({
    queryKey: ['project-today', id],
    staleTime: 30_000,
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('project_today', { p_project: id! })
      if (error) throw error
      return data as ProjectToday
    },
  })
}

export interface WeekRow { day: string; kind: string; ref_id: string; title: string; amount: number | null; state: string | null }

export function useProjectWeek(id: string | undefined, days = 7) {
  return useQuery({
    queryKey: ['project-week', id, days],
    enabled: !!id,
    queryFn: async () => {
      const from = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
      const { data, error } = await supabase.rpc('project_week', { p_project: id!, p_from: from })
      if (error) throw error
      return ((data ?? []) as WeekRow[]).map(r => ({ ...r, amount: r.amount == null ? null : Number(r.amount) }))
    },
  })
}

export interface ProjectDocs {
  contracts: { id: string; contract_no: string | null; status: string; contract_value: number | null; signed_date: string | null; client_id: string | null }[]
  proformas: { id: string; proforma_number: string; status: string; total: number | null; date: string | null }[]
}

/** The project's live contracts and proformas, for the Today rail and the money chain. */
export function useProjectDocs(id: string | undefined) {
  return useQuery({
    queryKey: ['project-docs', id],
    enabled: !!id,
    queryFn: async () => {
      const [c, p] = await Promise.all([
        supabase.from('contracts').select('id, contract_no, status, contract_value, signed_date, client_id').eq('project_id', id!).neq('status', 'terminated').order('signed_date', { ascending: true, nullsFirst: false }),
        supabase.from('proformas').select('id, proforma_number, status, total, date').eq('project_id', id!).not('status', 'in', '(superseded,declined)').order('date', { ascending: false }).limit(3),
      ])
      if (c.error) throw c.error
      if (p.error) throw p.error
      return {
        contracts: (c.data ?? []).map(x => ({ ...x, contract_value: x.contract_value == null ? null : Number(x.contract_value) })),
        proformas: (p.data ?? []).map(x => ({ ...x, total: x.total == null ? null : Number(x.total) })),
      } as ProjectDocs
    },
  })
}

/** Where a row of the week list opens. */
export function weekLink(r: WeekRow): string | null {
  switch (r.kind) {
    case 'expense': return `/expenses/${r.ref_id}`
    case 'purchase_request': return `/purchase-requests/${r.ref_id}`
    case 'trip': return `/transportation/${r.ref_id}/edit`
    case 'payment_request': return '?tab=money'
    case 'invoice': return `/invoices/${r.ref_id}`
    case 'contract': return `/contracts/${r.ref_id}/edit`
    case 'variation': return `/variations/${r.ref_id}`
    default: return null
  }
}

/** Days from today to a date: negative is past. */
export function daysFromToday(date: string | null): number | null {
  if (!date) return null
  const d = new Date(`${date.slice(0, 10)}T00:00:00`)
  const t = new Date(); t.setHours(0, 0, 0, 0)
  return Math.round((d.getTime() - t.getTime()) / 86400000)
}

/** Whole birr with thousands separators, the way the pages show money. */
export const birr = (n: number | null | undefined) =>
  n == null ? '—' : `${n < 0 ? '−' : ''}${Math.abs(Math.round(n)).toLocaleString('en-US')}`

/** Something about a project worth flagging on the list, worst first. */
export function projectFlag(p: ProjectOverview): { text: string; tone: 'red' | 'amber' } | null {
  if (p.status === 'closed' || p.is_internal) return null
  const days = daysFromToday(p.handover_date)
  if (days != null && days < 0 && p.status !== 'quiet') return { text: `Handover ${-days} day${days === -1 ? '' : 's'} overdue`, tone: 'red' }
  if (p.spent > 0 && p.value == null && p.billed === 0) return { text: `${compact(p.spent)} spent, no contract, request or invoice`, tone: 'red' }
  if (p.budget_total && p.spent > p.budget_total) return { text: `Over budget by ${compact(p.spent - p.budget_total)}`, tone: 'red' }
  if (p.value && p.spent >= 0.9 * p.value) return { text: `Spent is ${Math.round((p.spent / p.value) * 100)}% of the value`, tone: 'amber' }
  if (days === 0) return { text: 'Handover due today', tone: 'amber' }
  if (!p.client_id && !p.own_work && p.status !== 'quiet') return { text: 'No client set', tone: 'amber' }
  if (!p.project_manager_id && p.status !== 'quiet') return { text: 'No project manager', tone: 'amber' }
  return null
}

export const compact = (n: number) =>
  Math.abs(n) >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : Math.abs(n) >= 1e3 ? `${Math.round(n / 1e3)}K` : String(Math.round(n))
