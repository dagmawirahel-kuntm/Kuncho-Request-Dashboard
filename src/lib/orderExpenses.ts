// The expenses that bought a purchase request's lines directly, without a
// purchase order (636). The line's own status follows them in the database.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

export type OrderExpense = {
  order_item_id: string
  quantity: number | null
  expense_id: string
  expense_code: string | null
  approval_status: string
  payment_state: string | null
  spent_on: string | null
  /** Amount and payee only for someone who can open the expense. */
  amount: number | null
  payee: string | null
  can_open: boolean
}

export function useOrderExpenses(orderId: string) {
  return useQuery({
    queryKey: ['order-expenses', orderId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('order_expenses_of', { p_order: orderId })
      if (error) throw error
      return (data ?? []) as OrderExpense[]
    },
  })
}

/** How far the expense has got, in the words the request uses. */
export function expenseStage(e: Pick<OrderExpense, 'approval_status' | 'payment_state'>): { label: string; tone: 'red' | 'amber' | 'green' | 'blue' } {
  if (e.approval_status === 'rejected') return { label: 'Rejected', tone: 'red' }
  if (e.payment_state === 'paid') return { label: 'Paid', tone: 'green' }
  if (e.payment_state === 'advance') return { label: 'Part paid', tone: 'blue' }
  if (e.payment_state === 'sent') return { label: 'Payment sent', tone: 'blue' }
  if (e.payment_state === 'approved_to_pay' || e.approval_status === 'finance_approved') return { label: 'Approved, to be paid', tone: 'blue' }
  return { label: 'Waiting for approval', tone: 'amber' }
}
