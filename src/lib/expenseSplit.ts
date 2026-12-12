import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// Mixed ("Multiple") expenses broken down into their own categories (598).
// v_expense_category_split has one row per expense per category: a mixed
// purchase order shared out by its lines, finance's own split where there is
// one, and every other expense as it is. Reports by category read this.

export interface SplitRow {
  expense_id: string
  expense_code: string | null
  date: string | null
  project_id: string | null
  is_overhead: boolean | null
  category_id: string | null
  category_name: string | null
  amount: number
  /** po_lines: from its PO lines · by_hand: finance's split · mixed: still one lump · expense: an ordinary expense */
  source: 'po_lines' | 'by_hand' | 'mixed' | 'expense'
  was_mixed: boolean
}

/** What a row is called in a report: a category, or why it has none. */
export const splitLabel = (r: Pick<SplitRow, 'category_name' | 'source'>) =>
  r.category_name ?? (r.source === 'po_lines' ? 'Not sorted yet' : 'Uncategorized')

export function useCategorySplit(filter: { projectId?: string; from?: string } = {}) {
  return useQuery({
    queryKey: ['expense-category-split', filter.projectId ?? 'all', filter.from ?? ''],
    queryFn: async () => {
      let q = supabase.from('v_expense_category_split').select('*')
      if (filter.projectId) q = q.eq('project_id', filter.projectId)
      if (filter.from) q = q.gte('date', filter.from)
      const { data, error } = await q
      if (error) throw error
      return ((data ?? []) as SplitRow[]).map(r => ({ ...r, amount: Number(r.amount) }))
    },
  })
}

/** Category totals, biggest first. */
export function totalsByCategory(rows: SplitRow[]) {
  const m = new Map<string, number>()
  for (const r of rows) m.set(splitLabel(r), (m.get(splitLabel(r)) ?? 0) + r.amount)
  return [...m.entries()].map(([name, amount]) => ({ name, amount })).sort((a, b) => b.amount - a.amount)
}

export interface ExpenseInside {
  lines: { item: string | null; quantity: number | null; unit: string | null; unit_price: number | null; total: number; category_id: string | null; category: string | null; decided_by: 'item' | 'receipt' | 'request' | null }[]
  by_hand: { category_id: string; category: string | null; amount: number; note: string | null }[]
  split: { category_id: string | null; category: string | null; amount: number; source: SplitRow['source'] }[]
}

export function useExpenseInside(expenseId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['expense-inside', expenseId],
    enabled: !!expenseId && enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('expense_category_lines', { p_expense: expenseId! })
      if (error) throw error
      const d = data as ExpenseInside
      return {
        lines: d.lines.map(l => ({ ...l, total: Number(l.total), quantity: l.quantity == null ? null : Number(l.quantity), unit_price: l.unit_price == null ? null : Number(l.unit_price) })),
        by_hand: d.by_hand.map(b => ({ ...b, amount: Number(b.amount) })),
        split: d.split.map(s => ({ ...s, amount: Number(s.amount) })),
      } as ExpenseInside
    },
  })
}

export const DECIDED_BY: Record<string, string> = { item: "the item's ledger", receipt: 'the goods received note', request: "the request's sub-category" }
