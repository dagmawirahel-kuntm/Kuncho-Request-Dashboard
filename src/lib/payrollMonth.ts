// Payroll by month (migration 579): one page per Ethiopian month, with a
// Bank half and a Cash half. Everyone on the monthly payroll is on it; each
// half keeps an ordinary salary run (plus overtime and allowance runs), so
// tax, payslips, bank matching and the ledger work as they always have.
import { companyName, esc } from '@/lib/documentTheme'
import { formatEthiopian } from '@/lib/ethiopianCalendar'
import { formatDateGC } from '@/lib/utils'
import { printHtml } from '@/lib/leavePrint'
import { bankLabel } from '@/lib/bankBrands'

export type Half = 'bank' | 'cash'
export type Placement = 'bank' | 'cash' | 'both' | 'hold'

export interface MonthRun {
  id: string
  record: string | null
  type: string
  main: boolean
  approval_status: string
  payment_status: string | null
  paid_on: string | null
  finance_approved_at: string | null
  people: number
  net: number
}

export interface MonthHalf {
  half: Half
  status: 'open' | 'confirmed'
  bank_id: string | null
  bank_name: string | null
  /** With a bank chosen: anyone without an account there is paid into their
   *  primary account instead of being left blank (584). */
  primary_fallback?: boolean
  confirmed_at: string | null
  confirmed_by_name: string | null
  runs: MonthRun[]
}

export interface MonthLine {
  half: Half
  run_id: string
  record: string | null
  type: string
  base_net: number
  net_amount: number
  advance_recovery: number
  gross_amount: number | null
  paye: number | null
  pension_employee: number | null
  staff_bank_account_id: string | null
  account_number: string | null
  account_holder: string | null
  bank_name: string | null
  bank_id: string | null
  locked: boolean
  paid: boolean
}

export interface MonthPerson {
  staff_id: string
  name: string
  role: string | null
  department: string | null
  salary: number | null
  record_method: Placement | null
  record_cash_part: number | null
  placement: Placement | null
  placement_set: boolean
  cash_part: number | null
  worked_out: number
  due: number
  bank_due: number
  cash_due: number
  advance: number
  days_paid: number
  days_in_period: number
  flags: string[]
  hold_reason: string | null
  unpaid_days: number
  amount_override: number | null
  note: string | null
  updated_by_name: string | null
  accounts: number
  account_banks: { bank_id: string | null; account_id: string }[]
  open_advance: number
  lines: MonthLine[]
}

export interface MonthSheet {
  month: { id: string; ec_year: number; ec_month: number; label: string; start_date: string; end_date: string; created_by_name: string | null }
  halves: MonthHalf[]
  people: MonthPerson[]
  banks: { id: string; name: string; people: number }[]
  can_build: boolean
  role: string | null
}

/** Where a half stands: open, HR confirmed, finance approved, part paid, paid. */
export function halfStage(h: MonthHalf | undefined): { key: 'open' | 'confirmed' | 'approved' | 'part_paid' | 'paid' | 'empty'; label: string } {
  if (!h) return { key: 'empty', label: '—' }
  const runs = h.runs.filter(r => r.people > 0)
  if (runs.length === 0) return { key: 'empty', label: 'Nobody' }
  const unpaid = runs.filter(r => r.payment_status !== 'paid')
  if (unpaid.length === 0) return { key: 'paid', label: 'Paid' }
  // An allowance paid early does not make the month part paid; salary does.
  if (runs.some(r => r.type === 'Regular' && r.payment_status === 'paid')) return { key: 'part_paid', label: 'Part paid' }
  if (h.status === 'confirmed' && unpaid.every(r => r.approval_status === 'finance_approved')) return { key: 'approved', label: 'Finance approved' }
  if (h.status === 'confirmed') return { key: 'confirmed', label: 'HR confirmed' }
  return { key: 'open', label: 'Open' }
}

export const STAGES = ['open', 'confirmed', 'approved', 'paid'] as const
export const STAGE_LABEL: Record<typeof STAGES[number], string> = {
  open: 'Open', confirmed: 'HR confirmed', approved: 'Finance approved', paid: 'Paid',
}

export const PLACEMENT_LABEL: Record<Placement, string> = { bank: 'Bank', cash: 'Cash', both: 'Bank + cash', hold: 'On hold' }

export const sum = (xs: number[]) => xs.reduce((s, x) => s + (Number(x) || 0), 0)

/** What a person's lines on a half come to, salary and the rest. */
export function onHalf(p: MonthPerson, half: Half) {
  const lines = p.lines.filter(l => l.half === half)
  const salary = lines.filter(l => l.type === 'Regular')
  return {
    lines,
    salary: sum(salary.map(l => l.base_net)),
    salary_net: sum(salary.map(l => l.net_amount)),
    /** Every line is already matched to a bank line or paid. */
    settled: lines.length > 0 && lines.every(l => l.locked),
    extras: sum(lines.filter(l => l.type !== 'Regular').map(l => l.base_net)),
    net: sum(lines.map(l => l.net_amount)),
    taken_back: sum(lines.map(l => l.advance_recovery)),
    account: salary.find(l => l.account_number) ?? lines.find(l => l.account_number) ?? null,
  }
}

/** Salary on a half that differs from what is due (a line that is already
 *  matched to a bank line keeps its amount). Positive: still to pay. */
export function shortfall(p: MonthPerson, half: Half) {
  const want = half === 'bank' ? p.bank_due : p.cash_due
  return Math.round((want - onHalf(p, half).salary) * 100) / 100
}

// ─── Printing ────────────────────────────────────────────────────────────────

const money = (n: number) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const both = (d: string) => `${esc(formatDateGC(d))} <span class="ec">(${esc(formatEthiopian(d))})</span>`

type SheetRow = {
  p: MonthPerson; net: number; salary: number; extras: number; taken_back: number
  account: MonthLine | null
}

/** A half's people, from the lines given: what they come to and the account. */
function sheetRows(sheet: MonthSheet, keep: (l: MonthLine) => boolean): SheetRow[] {
  return sheet.people
    .map(p => {
      const lines = p.lines.filter(keep)
      return {
        p, lines,
        salary: sum(lines.filter(l => l.type === 'Regular').map(l => l.base_net)),
        extras: sum(lines.filter(l => l.type !== 'Regular').map(l => l.base_net)),
        net: sum(lines.map(l => l.net_amount)),
        taken_back: sum(lines.map(l => l.advance_recovery)),
        account: lines.find(l => l.type === 'Regular' && l.account_number) ?? lines.find(l => l.account_number) ?? null,
      }
    })
    .filter(r => r.lines.length > 0)
    // people with an account first, by bank; anyone left blank at the end
    .sort((a, b) => (a.account ? 0 : 1) - (b.account ? 0 : 1)
      || (a.account?.bank_name ?? '~').localeCompare(b.account?.bank_name ?? '~') || a.p.name.localeCompare(b.p.name))
}

/** The printed list for a half: everyone on it with their bank details and
 *  what they take home; the cash sheet has a column for each person to sign.
 *  Everyone on the half is listed. Pay already matched to the bank statement
 *  or paid is listed apart, so it is not sent twice. Where a bank is chosen
 *  for the half, anyone with no account there is left blank. */
export function halfSheetHtml(sheet: MonthSheet, half: Half): string {
  const h = sheet.halves.find(x => x.half === half)
  const rows = sheetRows(sheet, l => l.half === half && !l.locked)
  const done = sheetRows(sheet, l => l.half === half && l.locked)
  const total = sum(rows.map(r => r.net))
  const doneTotal = sum(done.map(r => r.net))
  const blank = rows.filter(r => !r.account).length
  // With the option on, people with no account at the chosen bank are paid
  // into their primary account at another bank (584): say so, by bank.
  const elsewhere = h?.bank_id ? rows.filter(r => r.account?.bank_id && r.account.bank_id !== h!.bank_id) : []
  const elsewhereByBank = [...elsewhere.reduce((m, r) => {
    const k = bankLabel(r.account!.bank_name) || 'other bank'
    const v = m.get(k) ?? { n: 0, amt: 0 }
    v.n += 1; v.amt += r.net
    return m.set(k, v)
  }, new Map<string, { n: number; amt: number }>())]
  const cash = half === 'cash'
  const title = cash ? 'Cash payroll sheet' : 'Bank transfer list'
  const cols = cash ? 6 : 5
  const tr = (r: SheetRow, i: number, settled: boolean) => {
    const a = r.account
    const extras = r.extras > 0 ? `<div class="sub">${r.salary > 0 ? `salary ${money(r.salary)} + ` : ''}other ${money(r.extras)}</div>` : ''
    const back = r.taken_back > 0 ? `<div class="sub">less ${money(r.taken_back)} advance</div>` : ''
    return `<tr${settled ? ' class="settled"' : ''}>
      <td class="n">${i + 1}</td>
      <td><b>${esc(r.p.name)}</b><div class="sub">${esc(r.p.role ?? '')}</div></td>
      <td>${a?.bank_name ? esc(bankLabel(a.bank_name)) : ''}</td>
      <td class="mono">${a ? esc(a.account_number ?? '') : ''}${a?.account_holder ? `<div class="sub">held by ${esc(a.account_holder)}</div>` : ''}</td>
      <td class="amt">${money(r.net)}${extras}${back}</td>
      ${cash ? `<td class="sign">${settled ? '<span class="sub">paid</span>' : ''}</td>` : ''}
    </tr>`
  }
  const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`
  const body = rows.map((r, i) => tr(r, i, false)).join('')
  const doneBody = done.map((r, i) => tr(r, i, true)).join('')
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(sheet.month.label)} · ${title}</title>
<style>
  @page { size: A4; margin: 12mm; }
  * { box-sizing: border-box; }
  body { font-family: Arial, "Noto Sans Ethiopic", sans-serif; color: #111; margin: 0; font-size: 11px; }
  header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1B3A5C; padding-bottom: 6px; margin-bottom: 10px; }
  header h1 { font-size: 16px; margin: 2px 0 0; color: #1B3A5C; }
  header .co { font-size: 10px; letter-spacing: .5px; text-transform: uppercase; color: #555; }
  header .ref { text-align: right; font-size: 10px; }
  .ec { color: #666; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #999; padding: 4px 6px; text-align: left; vertical-align: top; }
  th { background: #eef2f6; font-size: 10px; text-transform: uppercase; letter-spacing: .3px; }
  td.n { width: 24px; text-align: right; color: #666; }
  td.amt, th.amt { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  td.mono { font-family: "Courier New", monospace; }
  td.sign { width: 110px; height: 30px; }
  .sub { font-size: 9px; color: #666; font-family: Arial, sans-serif; }
  .none { color: #b45309; }
  tr.tot td { font-weight: bold; background: #f8fafc; }
  .note { font-size: 10px; color: #555; margin: 6px 0 0; }
  .sigs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px; margin-top: 28px; }
  .sigs div { border-top: 1px solid #333; padding-top: 4px; font-size: 10px; }
  tr { page-break-inside: avoid; }
  thead { display: table-header-group; }
  tbody.settled-head td { background: #f1f5f9; font-weight: bold; font-size: 10px; text-transform: uppercase; letter-spacing: .3px; color: #475569; }
  tr.settled td { color: #64748b; }
  .blank { font-size: 10px; color: #92400e; margin: 6px 0 0; }
</style></head><body>
<header>
  <div><div class="co">${esc(companyName())}</div><h1>${title} · ${esc(sheet.month.label)}</h1>
    <div>${both(sheet.month.start_date)} – ${both(sheet.month.end_date)}</div></div>
  <div class="ref">${esc((h?.runs ?? []).filter(r => r.people > 0).map(r => r.record).join(', '))}<br/>
    ${h?.bank_name ? `Paid through ${esc(bankLabel(h.bank_name))}<br/>` : ''}To ${cash ? 'pay' : 'send'}: ${people(rows.length)} · ETB <b>${money(total)}</b><br/>
    ${done.length ? `Already ${cash ? 'paid' : 'transferred'}: ${people(done.length)} · ETB ${money(doneTotal)}<br/>` : ''}
    ${h?.confirmed_by_name ? `HR confirmed by ${esc(h.confirmed_by_name)}` : 'Not yet confirmed by HR'}</div>
</header>
<table>
  <thead><tr><th></th><th>Employee</th><th>Bank</th><th>Account number</th><th class="amt">Take-home (ETB)</th>${cash ? '<th>Signature</th>' : ''}</tr></thead>
  <tbody>${body}</tbody>
  <tbody><tr class="tot"><td></td><td colspan="3">Total to ${cash ? 'pay' : 'send'}</td><td class="amt">${money(total)}</td>${cash ? '<td></td>' : ''}</tr></tbody>
  ${done.length ? `<tbody class="settled-head"><tr><td colspan="${cols}">Already ${cash ? 'paid' : 'transferred'} (matched to the bank statement) — do not ${cash ? 'pay' : 'send'} again</td></tr></tbody>
  <tbody>${doneBody}</tbody>
  <tbody><tr class="tot"><td></td><td colspan="3">Already ${cash ? 'paid' : 'transferred'}</td><td class="amt">${money(doneTotal)}</td>${cash ? '<td></td>' : ''}</tr></tbody>` : ''}
</table>
${elsewhereByBank.length ? `<p class="note">No ${esc(bankLabel(h?.bank_name))} account, so paid into their primary account: ${elsewhereByBank.map(([b, v]) => `${esc(b)} — ${people(v.n)}, ETB ${money(v.amt)}`).join('; ')}.</p>` : ''}
${blank ? `<p class="blank">${people(blank)} left blank: ${h?.bank_name ? `no ${esc(bankLabel(h.bank_name))} account on file` : 'no bank account on file'}.</p>` : ''}
<div class="sigs"><div>Prepared by (HR)</div><div>Approved by (Finance)</div><div>${cash ? 'Paid out by' : 'Sent to bank by'}</div></div>
</body></html>`
  return html
}

export function printHalfSheet(sheet: MonthSheet, half: Half): boolean {
  return printHtml(halfSheetHtml(sheet, half))
}
