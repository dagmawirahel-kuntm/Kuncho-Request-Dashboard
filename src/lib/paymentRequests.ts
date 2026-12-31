import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { fetchAllRows } from '@/lib/fetchAllRows'
import type { ExpenseQuestion } from '@/lib/approvals'
import type { ApprovalQueueRow } from '@/lib/expenseQuality'
import type { ExpenseType } from '@/types/database'

// Payment Requests: where each request to pay something has got to, in four
// steps (raised, approved, sent, paid), and what it waits for. The states are
// the expense's own approval_status and payment_state; nothing is stored here.

export interface PaymentRequest {
  id: string
  expense_code: string | null
  item_service_description: string | null
  amount_etb: number | null
  date: string | null
  created_at: string
  expense_type: ExpenseType | null
  project_id: string | null
  is_overhead: boolean | null
  /** Typed or copied name; the only place a CPO says its project (635). */
  project_name: string | null
  vendors_name: string | null
  purchaser_user_id: string | null
  approval_status: string
  rejection_reason: string | null
  finance_approved_at: string | null
  payment_state: string | null
  payment_state_changed_at: string | null
  paid_date: string | null
  payment_method: string | null
  projects: { project_name: string | null } | null
  vendors: { vendor_name: string | null } | null
  bundle: { bundle_code: string | null; procurement_officer_id: string | null } | null
}

const COLS = 'id, expense_code, item_service_description, amount_etb, date, created_at, expense_type, project_id, is_overhead, project_name, '
  + 'vendors_name, purchaser_user_id, approval_status, rejection_reason, finance_approved_at, payment_state, payment_state_changed_at, '
  + 'paid_date, payment_method, projects(project_name), vendors(vendor_name), '
// expenses and sourcing_bundles point at each other, so the key is named.
const BUNDLE = 'bundle:sourcing_bundles!expenses_sourcing_bundle_id_fkey'

type Page = Parameters<typeof fetchAllRows<PaymentRequest>>[0]

/**
 * The requests this person raised, bills of their own purchase orders
 * included (those carry the procurement officer on the order, not on the
 * bill), or everyone's. Row security decides what "everyone's" can hold.
 */
export function usePaymentRequests(scope: 'mine' | 'all', me: string | null) {
  return useQuery({
    queryKey: ['expenses', 'payment-requests', scope, me],
    enabled: !!me,
    queryFn: async () => {
      const read = (own: 'raised' | 'ordered' | null) => fetchAllRows<PaymentRequest>(((from: number, to: number) => {
        let q = supabase.from('expenses')
          .select(`${COLS}${BUNDLE}${own === 'ordered' ? '!inner' : ''}(bundle_code, procurement_officer_id)`)
          .eq('is_archived', false)
        if (own === 'raised') q = q.eq('purchaser_user_id', me!)
        if (own === 'ordered') q = q.eq('bundle.procurement_officer_id', me!)
        return q.order('id').range(from, to)
      }) as unknown as Page)
      const lists = scope === 'all' ? [await read(null)] : await Promise.all([read('raised'), read('ordered')])
      const byId = new Map(lists.flat().map(r => [r.id, r]))
      return [...byId.values()].filter(r => r.payment_state !== 'void').sort((a, b) => b.created_at.localeCompare(a.created_at))
    },
  })
}

/** Questions finance asked, the latest on each expense. */
export function useLatestQuestions() {
  return useQuery({
    queryKey: ['approval-context', 'latest-questions'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_expense_questions').select('*').order('asked_at', { ascending: false }).limit(500)
      if (error) throw error
      const m = new Map<string, ExpenseQuestion>()
      for (const q of (data ?? []) as ExpenseQuestion[]) if (!m.has(q.expense_id)) m.set(q.expense_id, q)
      return m
    },
  })
}

/** What finance asks when a bill has no project: picking one answers it. */
export const WHICH_PROJECT = 'Which project is this for? Pick it on Payment Requests and it can be approved.'

export const STEPS = ['Raised', 'Approved', 'Sent', 'Paid'] as const

/** The last step done: 0 raised, 1 approved, 2 sent, 3 paid. */
export function stepOf(r: PaymentRequest): 0 | 1 | 2 | 3 {
  if (r.payment_state === 'paid' || r.payment_state === 'advance') return 3
  if (r.payment_state === 'sent') return 2
  return r.approval_status === 'finance_approved' ? 1 : 0
}
export const isRejected = (r: PaymentRequest) => r.approval_status === 'rejected'
export const isPending = (r: PaymentRequest) => !isRejected(r) && stepOf(r) === 0

/** When each step was reached; null when it was not, or was not recorded. */
export function stepDates(r: PaymentRequest): (string | null)[] {
  const at = stepOf(r)
  return [
    r.created_at,
    at >= 1 ? r.finance_approved_at : null,
    at === 2 ? r.payment_state_changed_at : null,
    at === 3 ? (r.paid_date ?? r.payment_state_changed_at) : null,
  ]
}

/** Calendar days, as the approval queue counts them, so both pages agree. */
export function daysSince(ts: string | null, now: number) {
  if (!ts) return null
  const midnight = (t: string | number) => new Date(t).setHours(0, 0, 0, 0)
  const d = Math.round((midnight(now) - midnight(ts)) / 86_400_000)
  return Number.isFinite(d) ? Math.max(0, d) : null
}

/** How long it has waited at the step it is on. */
export const waitedDays = (r: PaymentRequest, now: number) =>
  stepOf(r) === 3 || isRejected(r) ? null : daysSince(stepDates(r)[stepOf(r)], now)

/** "18 Dec", with the year only when it is not this one. */
export function shortDay(ts: string | null, now: number) {
  if (!ts) return ''
  const d = new Date(ts)
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) })
}

export type Need = 'project' | 'answer' | null

/** What only the requester can clear. Issues come from the approval queue. */
export function needOf(r: PaymentRequest, issues: ApprovalQueueRow['issues'] | undefined, q: ExpenseQuestion | undefined): Need {
  if (!isPending(r)) return null
  if (issues?.includes('no_project')) return 'project'
  return q && !q.answered_at ? 'answer' : null
}

/** One line on what it waits for. */
export function waitsFor(r: PaymentRequest, now: number, x: {
  need: Need
  mine: boolean
  issues?: ApprovalQueueRow['issues']
  question?: ExpenseQuestion
  ownerName?: string | null
  requester?: string | null
}): string {
  if (isRejected(r)) return r.rejection_reason ? `Not approved: ${r.rejection_reason}` : 'Not approved. No reason was written.'
  const at = stepOf(r)
  const nothing = x.mine ? ' Nothing needed from you.' : ''
  if (at === 3) {
    const on = shortDay(stepDates(r)[3], now)
    return r.payment_state === 'advance' ? `Paid ahead${on ? ` on ${on}` : ''}. It closes when the goods are received.` : `Paid${on ? ` on ${on}` : ''}.`
  }
  if (at === 2) {
    const on = shortDay(r.payment_state_changed_at, now)
    const how = r.payment_method === 'cash' ? 'in cash ' : r.payment_method === 'transfer' || r.payment_method === 'batch_wire' ? 'by bank transfer ' : ''
    return `Sent ${how}${on ? `on ${on}` : ''}. It turns to Paid when ${how.includes('bank') ? 'the bank confirms it' : 'finance confirms it'}.`
  }
  if (at === 1 && r.expense_type === 'cpo_bond') return `Approved. The letter to the bank is ready to print.`
  if (at === 1) return `Approved. Waiting for finance to send the money.${nothing}`
  if (x.need === 'project') {
    return x.mine ? 'Finance can’t approve this until it has a project. Which one is it for?' : `No project yet, so it can’t be approved. ${x.requester ?? 'Whoever raised it'} can pick it, or pick it here.`
  }
  if (x.need === 'answer') return x.mine ? `${x.question?.asked_by_name ?? 'Finance'} asks: “${x.question?.question}”` : `Waiting for ${x.requester ?? 'the requester'} to answer: “${x.question?.question}”`
  if (x.issues?.includes('no_job')) return `Waiting for the project manager to say which job it was for. Finance can approve it after that.`
  if (x.ownerName && r.approval_status === 'pending') return `Waiting for ${x.ownerName}, who owns this budget, to approve it first.${nothing}`
  if (x.question?.answered_at) return x.mine ? 'Your answer is with finance. Waiting for them to approve.' : 'Answered. Waiting for finance to approve.'
  if (x.issues?.includes('no_ledger')) return `Waiting for finance to pick the ledger and approve.${nothing}`
  return `Waiting for finance to approve.${nothing}`
}
