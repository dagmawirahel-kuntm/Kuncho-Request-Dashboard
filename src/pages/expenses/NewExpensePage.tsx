import { useSearchParams } from 'react-router-dom'
import ExpenseFormPage from './ExpenseFormPage'
import ExpenseStartPage from './ExpenseStartPage'

// /expenses/new asks what it is for (618). A link that already says so (a
// purchase order, a bank line, a bond…) opens the form straight away.
const SAYS_WHAT = ['kind', 'pr_id', 'line_id', 'vrf_id', 'bundle_id', 'property_id', 'cpo_bond_id', 'engagement_id', 'bank_line']

export default function NewExpensePage() {
  const [params] = useSearchParams()
  return SAYS_WHAT.some(k => params.get(k)) ? <ExpenseFormPage /> : <ExpenseStartPage />
}
