import type { Staff, StaffPayMethod } from '@/types/database'

// What an employee's record needs before payroll can pay them and declare
// them, and what else HR keeps on file. The same rules as the database's
// v_staff_payroll_readiness (578), which payroll's run builder uses, so
// "ready" means the same everywhere.

export const PAY_METHOD_LABEL: Record<StaffPayMethod, string> = { bank: 'Bank', cash: 'Cash', both: 'Bank + cash' }

export const isEmployee = (s: Pick<Staff, 'employment_type'>) => s.employment_type !== 'tier_2_casual'

type ReadinessFields = Pick<Staff, 'employment_type' | 'monthly_salary' | 'day_rate' | 'starting_date' | 'tin' | 'pension_no' | 'pension_exempt'
  | 'pay_method' | 'cash_part_etb' | 'phone_number' | 'national_id' | 'department_id' | 'reports_to_id' | 'management_level' | 'job_description_id'>

export type Gap = { key: string; label: string }

/** Their primary (or only active) account: none, waiting for finance/admin to confirm, or confirmed (577). */
export type BankState = 'none' | 'unconfirmed' | 'confirmed'

export function bankStates(rows: { staff_id: string; account_number: string; is_active: boolean | null; is_primary?: boolean | null; confirmed_at?: string | null }[]) {
  const best = new Map<string, { primary: boolean; confirmed: boolean }>()
  for (const r of rows) {
    if (r.is_active === false || !r.account_number?.trim()) continue
    const cur = best.get(r.staff_id)
    const cand = { primary: !!r.is_primary, confirmed: !!r.confirmed_at }
    if (!cur || (cand.primary && !cur.primary)) best.set(r.staff_id, cand)
  }
  return (id: string): BankState => { const b = best.get(id); return !b ? 'none' : b.confirmed ? 'confirmed' : 'unconfirmed' }
}

/** What payroll needs: without these the person can't be paid or declared correctly. */
export function payrollGaps(s: Partial<ReadinessFields>, bank: BankState): Gap[] {
  const gaps: Gap[] = []
  const pay = Number(s.monthly_salary) > 0 ? Number(s.monthly_salary) : 0
  if (!(pay > 0 || Number(s.day_rate) > 0)) gaps.push({ key: 'salary', label: 'Agreed net salary' })
  if (!s.employment_type) gaps.push({ key: 'employment', label: 'Employment type' })
  if (!s.starting_date) gaps.push({ key: 'start', label: 'Start date' })
  if (!s.pay_method) gaps.push({ key: 'paid_by', label: 'Paid by (bank or cash)' })
  if ((s.pay_method === 'bank' || s.pay_method === 'both') && bank === 'none') gaps.push({ key: 'bank', label: 'Bank account' })
  if ((s.pay_method === 'bank' || s.pay_method === 'both') && bank === 'unconfirmed') gaps.push({ key: 'bank_confirm', label: 'Bank account confirmed by finance' })
  if (s.pay_method === 'both' && !(Number(s.cash_part_etb) > 0 && (!pay || Number(s.cash_part_etb) < pay))) gaps.push({ key: 'cash_part', label: 'Cash part of the salary' })
  if (!s.tin?.trim()) gaps.push({ key: 'tin', label: 'TIN' })
  if (!s.pension_exempt && !s.pension_no?.trim()) gaps.push({ key: 'pension', label: 'Pension number' })
  return gaps
}

/** Kept on file, but payroll runs without them. */
export function fileGaps(s: Partial<ReadinessFields>): Gap[] {
  const gaps: Gap[] = []
  if (!s.phone_number?.trim()) gaps.push({ key: 'phone', label: 'Phone' })
  if (!s.national_id?.trim()) gaps.push({ key: 'national_id', label: 'National ID' })
  if (!s.department_id) gaps.push({ key: 'department', label: 'Department' })
  if (!s.reports_to_id && s.management_level !== 'upper') gaps.push({ key: 'manager', label: 'Reports to' })
  if (!s.job_description_id) gaps.push({ key: 'jd', label: 'Job description' })
  return gaps
}

/** The filters the list offers, in the order HR is likely to work through them. */
export const GAP_FILTERS: Gap[] = [
  { key: 'tin', label: 'No TIN' }, { key: 'pension', label: 'No pension no.' }, { key: 'start', label: 'No start date' },
  { key: 'employment', label: 'No employment type' }, { key: 'paid_by', label: 'Paid by not set' }, { key: 'bank', label: 'No bank account' }, { key: 'bank_confirm', label: 'Bank not confirmed' },
  { key: 'phone', label: 'No phone' }, { key: 'national_id', label: 'No national ID' }, { key: 'department', label: 'No department' },
]

export type Concern = { kind: 'shared_account' | 'same_name'; text: string; staffIds: string[] }

/** Records that look wrong: employees sharing a bank account, two active records with one name. */
export function concerns(staff: Staff[], accounts: { staff_id: string; account_number: string }[]): Concern[] {
  const out: Concern[] = []
  const byId = new Map(staff.map(s => [s.id, s]))
  const byAccount = new Map<string, Set<string>>()
  for (const a of accounts) {
    const n = a.account_number.replace(/\s/g, '')
    if (!n || !byId.has(a.staff_id)) continue
    const set = byAccount.get(n) ?? new Set<string>(); set.add(a.staff_id); byAccount.set(n, set)
  }
  for (const [n, ids] of byAccount) {
    if (ids.size < 2) continue
    const names = [...ids].map(i => byId.get(i)!.employee_name)
    out.push({ kind: 'shared_account', text: `${names.join(' and ')} have the same bank account (•••• ${n.slice(-4)}). If it's a typing mistake, one salary goes to the wrong person.`, staffIds: [...ids] })
  }
  const byName = new Map<string, Staff[]>()
  for (const s of staff) {
    const k = s.employee_name.trim().toLowerCase().replace(/\s+/g, ' ')
    byName.set(k, [...(byName.get(k) ?? []), s])
  }
  for (const list of byName.values()) {
    if (list.length < 2) continue
    out.push({ kind: 'same_name', text: `${list.length} active records are named “${list[0].employee_name}”. Same person twice, or two people who need telling apart?`, staffIds: list.map(s => s.id) })
  }
  return out
}
