// The labor Payment Request document.
//
// Replaces two hand-rolled print views that had drifted apart:
// ExpenseDetailPage rendered one for a single labor draft and
// BatchPaymentDetailPage rendered a near-copy for a batch, each as
// inline-styled React inside a `hidden print:block` div. Same document,
// two implementations, and each was missing something the other had —
// the single view had no bank details and dropped overtime entirely; the
// batch view printed blank signature lines even when finance had already
// approved.
//
// This builds both from one template, as an HTML string like every other
// document in the app (purchase order, proforma, contracts), which also
// makes it something you can freeze: the string is what gets stored in
// payment_requests.document_html and replayed later, so an issued PR
// stays the document that was actually authorised.
//
// What it adds over the print views it replaces:
//   · a disbursement schedule — who the bank actually pays, with account
//     numbers, deduplicated across drafts, which is the part finance was
//     previously assembling by hand
//   · the total in words, which Ethiopian banks expect on a voucher
//   · the real approval trail (names and dates) instead of empty rules
//   · overtime, gang composition and per-draft subtotals on both variants
//   · a status watermark, so a superseded or voided copy cannot be
//     mistaken for a live authorisation

import { formatCurrency, formatDateGC } from '@/lib/utils'
import { amountInWords } from '@/lib/amountInWords'
import {
  documentBaseCss, renderLetterhead, renderFooter,
  COMPANY_NAME, BRAND_NAVY, type DocumentGradientKey,
} from '@/lib/documentTheme'

// ── Inputs ───────────────────────────────────────────────────────────────────

export type PrWorkerLine = {
  id: string
  expenseId: string
  staffId: string
  name: string
  /** What the line is for, when the payment isn't labor — a fuel purchase's
   *  "Fuel — IVECO (100 L)" rather than the fuel station's name. Without it
   *  a non-labor breakdown row only repeats the payee the disbursement
   *  schedule already named. Ignored for labor, where the person *is* the
   *  line. */
  description?: string | null
  /** A qualifying line under the payee in the breakdown — payroll uses it to
   *  say what was withheld, since Rate and Amount alone show a gross and a
   *  net with the deduction between them unexplained. */
  subNote?: string | null
  bankAccount: string | null
  /** Which bank holds that account. An account number alone is not a payment
   *  instruction — a CBE bulk transfer cannot carry a Bank of Abyssinia
   *  account, so a run spanning banks has to be split before it reaches the
   *  bank, and the document is where that split has to be visible. */
  bankName?: string | null
  units: number | null
  unitLabel: string
  rate: number | null
  subtotal: number | null
  overtimeHours: number | null
  /** Already inside `subtotal` — shown as a breakdown of it, never added to
   *  it. labor_expense_workers stores subtotal with overtime included (every
   *  row with overtime does, and each expense's amount_etb is the sum of its
   *  subtotals), and this document used to add overtime on top: the
   *  disbursement schedule told the bank to pay each worker's overtime twice. */
  overtimeAmount: number | null
  gangSize: number | null
  gangMemberNames: string | null
  /** Gang work is contracted through a vendor, so the money goes there, not to the lead worker. */
  vendorName: string | null
  vendorBankAccount: string | null
  vendorBankName?: string | null
  /** Withholding and vendor credit that belong to this line. Only a batch
   *  sets them: its payees each carry their own deductions, and a single
   *  document-level WHT figure subtracted from the grand total still leaves
   *  every row of the schedule telling the bank to send that payee's gross.
   *  When any line carries one, the schedule grows Gross / Deducted / Net
   *  columns; when none do, it prints exactly as before. */
  whtAmount?: number | null
  creditApplied?: number | null
}

export type PrDraft = {
  id: string
  code: string | null
  description: string | null
  amount: number | null
  projectName: string | null
  role: string | null
  periodStart: string | null
  periodEnd: string | null
  /** What the work actually was — from labor_requisitions.scope_of_work.
   *  Without it the document showed worker/days/rate with no description
   *  of the task itself. */
  scopeOfWork: string | null
  /** Where it happened, when it can differ from the project's own location. */
  siteLocation: string | null
}

export type PrApproval = { label: string; name: string | null; date: string | null }

export type PrStatus = 'draft' | 'issued' | 'superseded' | 'void'

/** A labeled block of extra fields for expense types this document's
 *  disbursement-schedule/worker-breakdown shape doesn't otherwise carry —
 *  e.g. a transport job's route, a lease's period, a CPO bond's ref. Kept
 *  generic (label + rows) rather than one variant per type so adding a
 *  new expense_type's detail doesn't require touching the renderer. */
export type PrTypeDetail = { label: string; rows: { label: string; value: string }[] }

/** One part of a bill paid in parts (migration 430), as its request prints it. */
export type PrInstallmentPart = {
  no: number
  label: string
  due: string
  amount: number
  wht: number
  state: string
  /** The part's own issued request, when it has one. */
  code: string | null
  current: boolean
}

/** The payment-in-parts history a part's request carries. */
export type PrInstallment = {
  partNo: number
  partCount: number
  label: string
  /** What the parts add up to: the bill less any vendor credit. */
  billTotal: number
  /** Sent or paid in the other parts, before this request. */
  settledBefore: number
  thisAmount: number
  balanceAfter: number
  whtMode: 'last' | 'each'
  parts: PrInstallmentPart[]
}

export type LaborPaymentRequestInput = {
  kind: 'single' | 'batch'
  /** PRQ-… once issued; null while the document is still a preview. */
  documentCode: string | null
  /** The underlying expense_code or batch payment_code. */
  sourceCode: string | null
  issuedOn: string
  issuedByName: string | null
  status: PrStatus
  revision?: number
  drafts: PrDraft[]
  workers: PrWorkerLine[]
  approvals: PrApproval[]
  total: number
  notes?: string | null
  whtRequired?: boolean
  whtMethod?: string | null
  fundingAccount?: string | null
  paymentMethod?: string | null
  typeDetail?: PrTypeDetail | null
  /** Letterhead color — defaults to the labor navy/sky gradient when unset,
   *  so a rent/transport/bond document doesn't read as a labor payslip.
   *  A single color paints a flat band; it also tints the type-detail header. */
  accentColor?: string | null
  /** A named gradient for the letterhead, for document kinds that get their
   *  own identity in DOCUMENT_GRADIENTS rather than borrowing an expense
   *  type's flat accent. Wins over accentColor for the band; accentColor
   *  still tints the type-detail header, so set both. */
  accentGradient?: DocumentGradientKey | null
  /** Whether the breakdown table describes labor (people, days, day rates)
   *  or a non-labor payment (items billed by a vendor). Labor is the
   *  default because that's what this document was built for — but the
   *  other expense types were being printed as "Worker Breakdown — 1
   *  worker" with the vendor cast as the worker and "— pcs" standing in
   *  for a quantity, which is most of what made them read as payslips. */
  breakdownKind?: 'labor' | 'line_items'
  /** Names the kind of payment (Fuel, Purchase Order, …) in the meta strip,
   *  standing in for the labor-only Trade and Workers cells. */
  typeLabel?: string | null
  /** What one row of a labor-shaped breakdown is. Defaults to "worker",
   *  which is right for site labor and wrong for a payroll run — the people
   *  on it are employees, and calling them workers is part of what made a
   *  payroll document read as a site payslip. */
  breakdownNoun?: string | null
  /** Withholding tax deducted from `total` before the money leaves. The
   *  document previously printed only a "WHT required" flag with no figure,
   *  while the disbursement schedule and the grand total both showed the
   *  gross — so a request for a PO with WHT told the bank to send the full
   *  amount and hand the vendor what should have gone to the tax authority. */
  whtAmount?: number | null
  /** Vendor credit already applied to this payable. A credit is money the
   *  vendor is already holding — an overpaid advance, or a discount agreed
   *  after the order was placed — so it settles part of the bill without
   *  any cash moving. `amount_etb` deliberately does not change when one is
   *  applied (the purchase still cost what it cost), which meant the
   *  document told the bank to send the gross while the To Pay queue,
   *  working off cash_to_send, expected the smaller figure. */
  creditApplied?: number | null
  /** Where the credit came from, printed under the schedule so an approver
   *  can see why the disbursement is short of the invoice. */
  creditNote?: string | null
  /** What this document instructs, when a payroll run is split (migration
   *  300). 'bank' is the instruction one bank receives and is the only one
   *  that should ever leave the building; 'unassigned' collects the payees
   *  with no account on file, so the money owed to them stays visible
   *  instead of quietly going missing from the split; 'all' is the run-wide
   *  sheet somebody signs before any of the others are sent, and is the
   *  default because every other document kind is exactly that.
   *
   *  The caller narrows `workers` and `total` to match — this only controls
   *  what the document says about itself. */
  bankScope?: 'all' | 'bank' | 'unassigned'
  /** The bank being instructed, when bankScope is 'bank'. */
  bankLabel?: string | null
  /** Set when this request is one part of a bill paid in parts: `total` and
   *  `whtAmount` are then the part's, the payee is scaled to it, and the
   *  document prints every part with the balance left after this one. */
  installment?: PrInstallment | null
  /** True when the company holds no account at `bankLabel`, so this is an
   *  outward transfer rather than a same-bank one. Worth printing: outward
   *  transfers carry the 290-birr MT103 charge and clear on a different
   *  timetable, and finding that out at the counter is too late. */
  outwardTransfer?: boolean
}

// ── Disbursement schedule ────────────────────────────────────────────────────

export type PrPayeeLine = {
  key: string
  payee: string
  kind: 'worker' | 'vendor'
  bankAccount: string | null
  bankName: string | null
  workerCount: number
  /** Gross owed to this payee. */
  amount: number
  /** Withheld from `amount` and remitted to the tax authority, not the payee. */
  wht: number
  /** Settled from credit the payee already holds — no cash moves for it. */
  credit: number
}

/** Payees that go to one bank, and what that bank is being told to move. */
export type PrBankGroup = { bank: string | null; payees: PrPayeeLine[]; subtotal: number; net: number }

const payeeNet = (p: PrPayeeLine) => p.amount - p.wht - p.credit

const NO_BANK = '\u0000no-bank'

/**
 * Splits the disbursement schedule the way the money actually has to move:
 * one block per bank. A payroll run is the case that forces it — a single
 * run routinely covers accounts at two or three banks, and each bank can only
 * be handed its own block — but it applies to any request whose payees bank
 * in different places.
 *
 * Payees with no bank recorded are collected into a final unnamed group
 * rather than dropped or lumped in with the largest bank, because "we don't
 * know where this person banks" is exactly what the person preparing the
 * transfer needs to see.
 */
export function groupPayeesByBank(payees: PrPayeeLine[]): PrBankGroup[] {
  const byBank = new Map<string, PrBankGroup>()
  for (const p of payees) {
    const key = p.bankName ?? NO_BANK
    const existing = byBank.get(key)
    if (existing) {
      existing.payees.push(p)
      existing.subtotal += p.amount
      existing.net += payeeNet(p)
    } else {
      byBank.set(key, { bank: p.bankName ?? null, payees: [p], subtotal: p.amount, net: payeeNet(p) })
    }
  }
  return Array.from(byBank.values()).sort((a, b) => {
    if ((a.bank === null) !== (b.bank === null)) return a.bank === null ? 1 : -1
    return b.subtotal - a.subtotal
  })
}

/**
 * Collapses worker lines into what the bank is actually told to pay.
 *
 * Two things make this different from the worker table: a gang is paid to
 * its vendor rather than to the lead worker, and one person appearing on
 * three drafts in the same batch is one transfer, not three. Getting that
 * wrong is how a batch ends up over-disbursing, so the grouping lives here
 * with the document rather than being re-derived per call site.
 *
 * Routing is decided by whether the row carries a vendor at all
 * (`rollup_labor_timesheets_to_expense` only ever stamps one on when the
 * requisition's payment_model is 'gang_leader'), not by that row's own
 * gang_size — a gang whose rollup produced one labor_expense_workers row
 * per crew member (each with gang_size left null) still owes its whole
 * headcount to the vendor, not to four individual staff accounts, three of
 * which may have no bank account on file at all.
 */
export function buildPayeeLines(workers: PrWorkerLine[], opts?: { isLabor?: boolean }): PrPayeeLine[] {
  // Headcount only means something when the lines are people. A purchase
  // order's items all share one payee, and counting them would put
  // "2 workers" under a vendor being paid for two boxes of sockets.
  const countsHeads = opts?.isLabor !== false
  type DraftGroup = { key: string; payee: string; kind: 'worker' | 'vendor'; bankAccount: string | null; bankName: string | null; heads: number; amount: number; wht: number; credit: number }

  // First pass: collapse to one row per (payee, draft) — several rows for
  // the same payee within a single draft are different real heads (or an
  // OT line split out), so their headcounts and amounts add here.
  const byDraftPayee = new Map<string, DraftGroup>()
  for (const w of workers) {
    const useVendor = !!w.vendorName
    const kind: 'worker' | 'vendor' = useVendor ? 'vendor' : 'worker'
    const payee = useVendor ? w.vendorName! : w.name
    const bankAccount = useVendor ? w.vendorBankAccount : w.bankAccount
    const bankName = (useVendor ? w.vendorBankName : w.bankName) ?? null
    // A vendor paid into two different accounts is two transfers (588).
    const payeeKey = `${kind}:${useVendor ? `${w.vendorName}|${(bankAccount ?? '').replace(/\D/g, '')}` : w.staffId}`
    const draftKey = `${payeeKey}|${w.expenseId}`

    // Overtime is inside subtotal already (see PrWorkerLine.overtimeAmount).
    const amount = w.subtotal ?? 0
    const wht = Number(w.whtAmount ?? 0)
    const credit = Number(w.creditApplied ?? 0)
    const heads = countsHeads ? Math.max(w.gangSize ?? 1, 1) : 0

    const existing = byDraftPayee.get(draftKey)
    if (existing) {
      existing.amount += amount
      existing.wht += wht
      existing.credit += credit
      existing.heads += heads
      existing.bankAccount = existing.bankAccount ?? bankAccount
      existing.bankName = existing.bankName ?? bankName
    } else {
      byDraftPayee.set(draftKey, { key: payeeKey, payee, kind, bankAccount, bankName, heads, amount, wht, credit })
    }
  }

  // Second pass: collapse across drafts. The amount is genuinely additional
  // money (another period's earnings), so it sums; the headcount is the
  // same crew showing up again, so it takes the largest single-draft
  // figure instead of multiplying by however many drafts got merged —
  // summing here is what turned "Kedir in 2 drafts" into "2 workers".
  const byPayee = new Map<string, PrPayeeLine>()
  for (const g of byDraftPayee.values()) {
    const existing = byPayee.get(g.key)
    if (existing) {
      existing.amount += g.amount
      existing.wht += g.wht
      existing.credit += g.credit
      existing.workerCount = Math.max(existing.workerCount, g.heads)
      existing.bankAccount = existing.bankAccount ?? g.bankAccount
      existing.bankName = existing.bankName ?? g.bankName
    } else {
      byPayee.set(g.key, { key: g.key, payee: g.payee, kind: g.kind, bankAccount: g.bankAccount, bankName: g.bankName, workerCount: g.heads, amount: g.amount, wht: g.wht, credit: g.credit })
    }
  }

  return Array.from(byPayee.values()).sort((a, b) => b.amount - a.amount)
}

/** What the bank is told to pay on this request. A part of a bill paid in
 *  parts pays the payees their share of the part, not the whole bill; its
 *  withholding is the document's own (whtAmount), so none is per payee. */
export function payeesForRequest(input: Pick<LaborPaymentRequestInput, 'workers' | 'breakdownKind' | 'installment'>): PrPayeeLine[] {
  const payees = buildPayeeLines(input.workers, { isLabor: input.breakdownKind !== 'line_items' })
  const part = input.installment
  if (!part) return payees
  const whole = payees.reduce((s, p) => s + p.amount, 0)
  if (whole <= 0) return payees
  let left = part.thisAmount
  return payees.map((p, i) => {
    const amount = i === payees.length - 1 ? left : Math.round(p.amount * part.thisAmount / whole * 100) / 100
    left = Math.round((left - amount) * 100) / 100
    return { ...p, amount, wht: 0, credit: 0 }
  })
}

export function totalHeadcount(workers: PrWorkerLine[]): number {
  return workers.reduce((sum, w) => sum + Math.max(w.gangSize ?? 1, 1), 0)
}

// ── Rendering ────────────────────────────────────────────────────────────────

// Everything interpolated below is operator-entered text — worker names,
// vendor names, free-text notes and descriptions. The older print views
// dropped it straight into markup; here the string is also persisted and
// replayed in an iframe, so an unescaped apostrophe or angle bracket would
// corrupt an archived financial document.
function esc(v: unknown): string {
  if (v == null) return ''
  return String(v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
}

const money = (n: number | null | undefined) => (n == null ? '—' : esc(formatCurrency(n)))

const STATUS_BANNER: Record<PrStatus, { text: string; color: string } | null> = {
  // Kept to one short word: at stamp size a longer phrase runs wider
  // than the page and drags the whole layout out with it.
  draft:      { text: 'DRAFT', color: '#94a3b8' },
  issued:     null,
  superseded: { text: 'SUPERSEDED', color: '#b45309' },
  void:       { text: 'VOID', color: '#b91c1c' },
}

// Stored payment_method values are enum-ish. Printing "batch_wire" on a
// document that goes to a bank is the kind of small thing that makes a
// finance pack look machine-generated, so they get spelled out.
const PAYMENT_METHOD_LABELS: Record<string, string> = {
  batch_wire: 'Bank transfer (batch wire)',
  wire: 'Bank transfer',
  transfer: 'Bank transfer',
  cash: 'Cash',
  cheque: 'Cheque',
  check: 'Cheque',
  cpo: 'CPO',
  vrf: 'Vendor receipt facilitation',
  vendor_credit: 'Vendor credit (no cash movement)',
  mobile_money: 'Mobile money',
}

function paymentMethodLabel(method: string | null | undefined): string {
  if (!method) return ''
  return PAYMENT_METHOD_LABELS[method] ?? method.replace(/_/g, ' ')
}

function renderWorkerRows(workers: PrWorkerLine[], showDraftCol: boolean, draftCodeById: Map<string, string>, isLabor: boolean, projectByExpense?: Map<string, string>): string {
  // Draft? + Who + Qty + Rate + Amount.
  const cols = showDraftCol ? 5 : 4
  if (workers.length === 0) {
    return `<tr><td colspan="${cols}" class="empty">No ${isLabor ? 'worker breakdown' : 'line items'} recorded for this request.</td></tr>`
  }
  return workers.map(w => {
    const isGang = (w.gangSize ?? 1) > 1
    const who = isLabor
      ? (isGang
        ? `<b>Gang of ${esc(w.gangSize)}</b> <span class="muted">via ${esc(w.name)}</span>${
            w.gangMemberNames ? `<div class="sub">${esc(w.gangMemberNames)}</div>` : ''}`
        : esc(w.name))
      : esc(w.description || w.name)
    const project = projectByExpense?.get(w.expenseId)
    const sub = (w.subNote ? `<div class="sub">${esc(w.subNote)}</div>` : '')
      + (project ? `<div class="sub">${esc(project)}</div>` : '')
    // "incl.", not "+": the overtime is part of the amount beside it, and a
    // plus sign invites the reader to add it again.
    const ot = (w.overtimeAmount ?? 0) > 0
      ? `<div class="ot">incl. overtime ${w.overtimeHours ? `${esc(w.overtimeHours)}h · ` : ''}${money(w.overtimeAmount)}</div>`
      : ''
    const lineTotal = w.subtotal ?? 0
    // A null quantity means "not recorded", so it prints as a bare dash.
    // Pairing it with the unit — "— pcs" — reads as a real measurement.
    const qty = w.units == null ? '—' : `${esc(w.units)} ${esc(w.unitLabel)}`
    return `<tr>
  ${showDraftCol ? `<td class="mono nowrap">${esc(draftCodeById.get(w.expenseId) ?? '—')}</td>` : ''}
  <td>${who}${sub}${ot}</td>
  <td class="r nowrap">${qty}</td>
  <td class="r nowrap">${money(w.rate)}</td>
  <td class="r nowrap b">${money(lineTotal)}</td>
</tr>`
  }).join('')
}

export function buildLaborPaymentRequestHtml(input: LaborPaymentRequestInput): string {
  const {
    kind, documentCode, sourceCode, issuedOn, issuedByName, status, revision,
    drafts, workers, approvals, total, notes, whtRequired, whtMethod,
    fundingAccount, paymentMethod, typeDetail, accentColor, accentGradient, breakdownKind, typeLabel,
    breakdownNoun,
    whtAmount, creditApplied, creditNote,
    bankScope, bankLabel, outwardTransfer, installment,
  } = input

  const scope = bankScope ?? 'all'
  const isPerBank = scope === 'bank'
  const isUnassigned = scope === 'unassigned'

  const isBatch = kind === 'batch'
  const isLabor = breakdownKind !== 'line_items'
  const payees = payeesForRequest(input)
  const heads = totalHeadcount(workers)
  const noun = breakdownNoun || 'worker'
  // What actually leaves the account. WHT is withheld from the total and
  // remitted separately; a vendor credit settles part of the bill with money
  // the vendor already holds. Neither one is cash, so it is what remains
  // after both — not the total — that the bank acts on and that the amount
  // in words has to state.
  const wht = Number(whtAmount ?? 0)
  const credit = Number(creditApplied ?? 0)
  const hasWht = Math.abs(wht) > 0.005
  const hasCredit = Math.abs(credit) > 0.005
  const netPayable = total - wht
  const cashToSend = netPayable - credit
  const isReduced = hasWht || hasCredit
  const words = amountInWords(isReduced ? cashToSend : total)
  const banner = STATUS_BANNER[status]
  const draftCodeById = new Map(drafts.map(d => [d.id, d.code ?? d.id.slice(0, 8)]))

  const projects = Array.from(new Set(drafts.map(d => d.projectName).filter(Boolean))) as string[]
  const roles = Array.from(new Set(drafts.map(d => d.role).filter(Boolean))) as string[]
  const starts = drafts.map(d => d.periodStart).filter(Boolean).sort() as string[]
  const ends = drafts.map(d => d.periodEnd).filter(Boolean).sort() as string[]
  const periodStart = starts[0]
  const periodEnd = ends[ends.length - 1]

  // Trade, Period Covered and Workers are labor's own vocabulary, all three
  // sourced from a labor requisition. On a fuel or purchase-order request
  // they have nothing behind them, and printing "—", "—" and "1" is what
  // left those documents looking like a payslip with the fields blanked.
  // Such a request names its payment type instead.
  const metaCells: { label: string; value: string }[] = [
    { label: 'Project', value: projects.length === 1 ? projects[0] : projects.length ? `${projects.length} projects` : '—' },
    ...(isLabor
      ? [{ label: 'Trade', value: roles.join(', ') || '—' }]
      : (typeLabel ? [{ label: 'Type', value: typeLabel }] : [])),
    ...(isLabor || periodStart
      ? [{
          label: 'Period Covered',
          value: periodStart && periodEnd
            ? `${formatDateGC(periodStart)} → ${formatDateGC(periodEnd)}`
            : (periodStart ? formatDateGC(periodStart) : '—'),
        }]
      : []),
    ...(isLabor ? [{ label: 'Workers', value: String(heads) }] : []),
    ...(isBatch ? [{ label: 'Drafts Covered', value: String(drafts.length) }] : []),
  ]

  // What the work was, not just who did it and for how much. Multiple
  // drafts (a batch) can each carry their own scope/site, so both are
  // deduplicated the same way projects/roles are above.
  const scopes = Array.from(new Set(drafts.map(d => d.scopeOfWork).filter(Boolean))) as string[]
  const sites = Array.from(new Set(drafts.map(d => d.siteLocation).filter(Boolean))) as string[]

  // The disbursement schedule is the operative half of the document, so
  // it comes before the evidence that justifies it rather than after.
  //
  // When payees carry their own deductions (a batch across several vendors,
  // each with its own WHT), a single Amount column would tell the bank to
  // send every payee their gross. So the schedule shows Gross / Deducted /
  // Net per payee, and Net is the figure the bank acts on. Documents whose
  // lines carry no deductions — every single-expense and payroll request —
  // keep the one-column layout they have always had.
  const perPayee = payees.some(p => Math.abs(p.wht) > 0.005 || Math.abs(p.credit) > 0.005)
  const schedCols = perPayee ? 5 : 3
  // Says what was taken off, not just how much: WHT goes to the tax
  // authority, a credit is money the payee already holds.
  const deductedCell = (p: PrPayeeLine) => {
    const hasW = Math.abs(p.wht) > 0.005
    const hasC = Math.abs(p.credit) > 0.005
    if (!hasW && !hasC) return '—'
    const what = hasW && hasC ? `WHT ${money(p.wht)} · credit ${money(p.credit)}` : hasW ? 'WHT' : 'vendor credit'
    return `(${money(p.wht + p.credit)})<div class="sub">${what}</div>`
  }
  // One block per bank, because that is how the money has to leave: a bulk
  // transfer at one bank cannot carry another bank's account. Below two banks
  // the sectioning is noise, so a single-bank schedule prints flat.
  const bankGroups = groupPayeesByBank(payees)
  // A flat schedule has no bank header, so an account number would print with
  // no bank at all — the case for every single-payee request and every batch
  // that banks in one place. The bank goes under the number instead. Grouped
  // schedules and per-bank sheets already name it, so they don't repeat it.
  const inlineBank = !isPerBank && bankGroups.length <= 1
  const payeeRow = (p: PrPayeeLine) => `<tr>
  <td>${esc(p.payee)}${p.kind === 'vendor' ? ' <span class="pill">vendor</span>' : ''}${
      p.workerCount > 1 ? `<div class="sub">${p.workerCount} workers</div>` : ''}</td>
  <td class="mono">${esc(p.bankAccount) || '<span class="warn">no account on file</span>'}${
      inlineBank && p.bankName && p.bankAccount ? `<div class="sub" style="font-family:system-ui,-apple-system,'Segoe UI',Arial,sans-serif">${esc(p.bankName)}</div>` : ''}</td>
  ${perPayee
    ? `<td class="r nowrap">${money(p.amount)}</td>
  <td class="r nowrap">${deductedCell(p)}</td>
  <td class="r b nowrap">${money(payeeNet(p))}</td>`
    : `<td class="r b nowrap">${money(p.amount)}</td>`}
</tr>`

  const payeeRows = payees.length
    ? bankGroups.length > 1
      ? bankGroups.map(g => `<tr class="bankhead">
  <td colspan="${schedCols - 1}">${g.bank ? esc(g.bank) : '<span class="warn">No bank recorded</span>'}</td>
  <td class="r">${g.payees.length} payee${g.payees.length === 1 ? '' : 's'}</td>
</tr>${g.payees.map(payeeRow).join('')}<tr class="banksub">
  <td colspan="${schedCols - 1}">${perPayee ? 'Net subtotal' : 'Subtotal'} — ${g.bank ? esc(g.bank) : 'no bank recorded'}</td>
  <td class="r b nowrap">${money(perPayee ? g.net : g.subtotal)}</td>
</tr>`).join('')
      : payees.map(payeeRow).join('')
    : `<tr><td colspan="${schedCols}" class="empty">No payees resolved — the worker breakdown is empty.</td></tr>`

  // A batch of vendor bills or lump-sum jobs has exactly one line per draft,
  // so an Underlying Drafts table would repeat Payment Detail row for row.
  // Its one extra fact — which project — goes onto the detail row instead.
  // Crew batches keep the table: there it adds periods and per-draft totals.
  const oneLinePerDraft = isBatch && !isLabor && workers.length === drafts.length
    && new Set(workers.map(w => w.expenseId)).size === drafts.length
  const projectByExpense = new Map(drafts.filter(d => d.projectName).map(d => [d.id, d.projectName as string]))

  const payeeTotal = payees.reduce((s, p) => s + p.amount, 0)
  const payeeDeducted = payees.reduce((s, p) => s + p.wht + p.credit, 0)
  // A mismatch here means the request total and the sum of what the bank
  // is told to pay disagree. Printing it is far safer than reconciling
  // silently to whichever number happens to be handy.
  const payeeMismatch = payees.length > 0 && Math.abs(payeeTotal - total) > 0.005

  const draftRows = drafts.map(d => `<tr>
  <td class="mono nowrap">${esc(d.code ?? d.id.slice(0, 8))}</td>
  <td>${esc(d.description) || '—'}${d.projectName && projects.length > 1 ? `<div class="sub">${esc(d.projectName)}</div>` : ''}</td>
  <td class="r nowrap">${d.periodStart && d.periodEnd ? `${formatDateGC(d.periodStart)} → ${formatDateGC(d.periodEnd)}` : '—'}</td>
  <td class="r b nowrap">${money(d.amount)}</td>
</tr>`).join('')

  const approvalBlocks = approvals.map(a => `
<div class="sigblock">
  <div class="siglabel">${esc(a.label)}</div>
  <div class="sigrule">${a.name ? `<span class="signame">${esc(a.name)}</span>` : ''}</div>
  <div class="sighint">${a.date ? esc(formatDateGC(a.date)) : 'Name / Signature / Date'}</div>
</div>`).join('')

  // A per-bank document says so in its own title. Four sheets from one
  // payroll run that all read "PAYMENT REQUEST" are how the wrong one ends
  // up at the wrong counter.
  const docTitle = isPerBank
    ? `PAYMENT REQUEST — ${(bankLabel ?? 'BANK').toUpperCase()}`
    : isUnassigned
      ? 'PAYMENT REQUEST — UNASSIGNED PAYEES'
      : isBatch ? 'PAYMENT REQUEST — BATCH' : 'PAYMENT REQUEST'
  const metaLines = [
    formatDateGC(issuedOn),
    sourceCode ? `Source: ${esc(sourceCode)}` : '',
    installment ? `<b>Part ${installment.partNo} of ${installment.partCount}</b>` : '',
    revision && revision > 1 ? `Revision ${revision}` : '',
  ].filter(Boolean)

  // Says what this sheet is for, immediately under the schedule heading.
  // The unassigned one is a warning, not an instruction: there is no bank to
  // hand it to, and its whole job is to stop the money being forgotten
  // because it fell out of the per-bank split.
  const routingNote = isPerBank
    ? `<div class="routing">
  <span class="rk">Instructing</span> ${esc(bankLabel ?? 'this bank')}${
      fundingAccount ? ` · <span class="rk">from</span> ${esc(fundingAccount)}` : ''}
  ${outwardTransfer
      ? `<div class="rwarn">Outward transfer — the company holds no account at ${esc(bankLabel ?? 'this bank')}. Expect the outward transfer charge, and a longer clearing time than a same-bank payment.</div>`
      : ''}
</div>`
    : isUnassigned
      ? `<div class="routing rnobank">
  <span class="rk">Not an instruction to any bank.</span> These payees have no
  account on file, so they are not covered by any of this run's per-bank
  requests. Settle them another way, or record their accounts and re-issue.
</div>`
      : ''

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>${esc(documentCode ?? docTitle)}</title>
<style>
${documentBaseCss}
body{padding:28px 34px;color:#1a1a1a;font-size:10pt;line-height:1.5;background:#fff}
/* overflow:hidden is the guard that stops the rotated stamp widening
   the page — every child here is width-constrained already. */
.wrap{max-width:820px;margin:0 auto;position:relative;overflow:hidden}
h2{font-size:10pt;font-weight:800;text-transform:uppercase;letter-spacing:.09em;color:${BRAND_NAVY};margin:20px 0 7px}
h2 .count{font-weight:600;color:#94a3b8;text-transform:none;letter-spacing:0}
.meta{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px}
.meta div{flex:1 1 130px;background:#f4f6f8;border-radius:5px;padding:8px 11px}
.meta .k{font-size:7.5pt;color:#9aa5b1;text-transform:uppercase;letter-spacing:.09em}
.meta .v{font-weight:700;font-size:9.5pt;margin-top:2px}
table{width:100%;border-collapse:collapse;font-size:9pt}
thead th{background:${BRAND_NAVY};color:#fff;padding:6px 9px;text-align:left;font-size:7.5pt;font-weight:700;text-transform:uppercase;letter-spacing:.07em}
thead th.r{text-align:right}
tbody td{padding:6px 9px;border-bottom:1px solid #e6eaf0;vertical-align:top}
tfoot td{padding:8px 9px;background:#f4f6f8;border-top:2px solid #d6dce6;font-weight:800}
td.r,tfoot td.r{text-align:right}
td.b{font-weight:700}
.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:8.5pt}
.nowrap{white-space:nowrap}
.muted{color:#94a3b8}
.sub{font-size:7.5pt;color:#94a3b8;margin-top:1px}
.ot{font-size:7.5pt;color:#b45309;margin-top:1px}
.empty{color:#94a3b8;font-style:italic;text-align:center;padding:14px}
.warn{color:#b91c1c}
.pill{display:inline-block;padding:0 5px;border-radius:8px;background:#eef2ff;color:#3730a3;font-size:7pt;font-weight:700;vertical-align:1px}
.bankhead td{background:#f1f5f9;font-weight:700;font-size:7.5pt;letter-spacing:.03em;text-transform:uppercase;color:#334155;padding-top:7px}
.banksub td{border-top:1px solid #cbd5e1;background:#f8fafc;font-weight:600;color:#334155}
.routing{background:#f4f6f8;border-left:3px solid ${BRAND_NAVY};border-radius:0 5px 5px 0;padding:7px 11px;margin-bottom:7px;font-size:8.5pt;color:#334155}
.routing .rk{font-size:7.5pt;text-transform:uppercase;letter-spacing:.09em;color:#9aa5b1;font-weight:700}
.routing .rwarn{margin-top:5px;color:#b45309;font-size:8pt}
.routing.rnobank{border-left-color:#b45309;background:#fffbeb;color:#92400e}
.routing.rnobank .rk{color:#b45309}
.grand{display:flex;justify-content:space-between;align-items:center;gap:14px;margin-top:12px;padding:11px 14px;border-radius:6px;background:${BRAND_NAVY};color:#fff}
.grand .w{font-size:8.5pt;color:rgba(255,255,255,.8);font-style:italic;max-width:62%}
.grand .n{font-size:16pt;font-weight:900;letter-spacing:-.5px;white-space:nowrap}
.note{margin-top:10px;background:#f8f9fb;border-radius:5px;padding:9px 12px;font-size:8.5pt;line-height:1.7}
.flag{margin-top:10px;border:1px solid #fbbf24;background:#fffbeb;border-radius:5px;padding:8px 12px;font-size:8.5pt;color:#92400e}
.alert{margin-top:10px;border:1px solid #fca5a5;background:#fef2f2;border-radius:5px;padding:8px 12px;font-size:8.5pt;color:#b91c1c}
.sigs{display:flex;gap:22px;margin-top:26px;padding-top:16px;border-top:2px solid #d6dce6}
.sigblock{flex:1}
.siglabel{font-size:7.5pt;color:#9aa5b1;text-transform:uppercase;letter-spacing:.09em;margin-bottom:2px}
.sigrule{border-bottom:1.5px solid #94a3b8;min-height:30px;display:flex;align-items:flex-end;padding-bottom:2px}
.signame{font-size:9pt;font-style:italic;font-weight:600;color:${BRAND_NAVY}}
.sighint{font-size:7.5pt;color:#c3cbd6;margin-top:3px}
/* The stamp reads across the whole page rather than sitting in a corner
   where a signed copy could still pass for live. It has to sit OVER the
   content: the tables have solid fills, so a stamp underneath them is
   invisible exactly where it matters. Low opacity keeps the figures
   legible through it, pointer-events:none keeps it out of selection,
   and print-color-adjust stops the browser dropping it on the way to
   the printer. */
.parts tr.cur td{background:#eef6ff;font-weight:700}
.parts .st{display:inline-block;padding:0 6px;border-radius:8px;font-size:7pt;font-weight:700;text-transform:uppercase;letter-spacing:.04em;background:#f1f5f9;color:#475569}
.parts .st.paid{background:#dcfce7;color:#166534}.parts .st.sent{background:#e0f2fe;color:#075985}
.partsum{display:flex;flex-wrap:wrap;gap:8px;margin-top:7px}
.partsum div{flex:1 1 120px;border:1px solid #e6eaf0;border-radius:5px;padding:6px 10px}
.partsum .k{font-size:7pt;color:#9aa5b1;text-transform:uppercase;letter-spacing:.09em}
.partsum .v{font-weight:800;font-size:10pt}
.stamp{position:absolute;top:38%;left:50%;transform:translate(-50%,-50%) rotate(-22deg);
  font-size:62pt;font-weight:900;letter-spacing:6px;opacity:.17;pointer-events:none;
  white-space:nowrap;z-index:5;-webkit-print-color-adjust:exact;print-color-adjust:exact}
/* Long batches run to several pages: keep headers on every one and stop
   a table splitting a row or orphaning the signature block. */
@media print{
  body{padding:0}
  thead{display:table-header-group}
  tr{page-break-inside:avoid}
  h2{page-break-after:avoid}
  .sigs,.grand{page-break-inside:avoid}
  @page{size:A4;margin:14mm 12mm}
}
</style>
</head>
<body>
<div class="wrap">
${banner ? `<div class="stamp" style="color:${banner.color}">${esc(banner.text)}</div>` : ''}
${renderLetterhead({
    docTitle,
    docCode: documentCode ?? undefined,
    metaLines,
    gradient: accentGradient ?? (accentColor ? { from: accentColor, to: accentColor } : 'laborPayment'),
    date: issuedOn,
  })}

<div class="meta">
${metaCells.map(c => `  <div><div class="k">${esc(c.label)}</div><div class="v">${esc(c.value)}</div></div>`).join('\n')}
</div>

${(scopes.length > 0 || sites.length > 0) ? `
<div class="note">
  ${scopes.length > 0 ? `<p style="margin:0"><b>Work Done:</b> ${scopes.map(esc).join('; ')}</p>` : ''}
  ${sites.length > 0 ? `<p style="margin:0"><b>Site:</b> ${sites.map(esc).join('; ')}</p>` : ''}
</div>` : ''}

${typeDetail ? `
<div style="margin-bottom:10px;border:1px solid #dde2ea;border-radius:5px;overflow:hidden">
  <div style="background:${esc(accentColor ?? BRAND_NAVY)};color:#fff;padding:7px 12px;font-size:7.5pt;font-weight:700;text-transform:uppercase;letter-spacing:.09em">${esc(typeDetail.label)}</div>
  <div style="padding:9px 12px;font-size:9pt;line-height:1.7">
    ${typeDetail.rows.map(r => `<p style="margin:0"><b>${esc(r.label)}:</b> ${esc(r.value)}</p>`).join('')}
  </div>
</div>` : ''}

${installment ? `
<h2>Payment in Parts <span class="count">— this is part ${installment.partNo} of ${installment.partCount}${installment.label ? ` · ${esc(installment.label)}` : ''}</span></h2>
<table class="parts">
  <thead><tr><th>Part</th><th>Due</th><th class="r">Amount</th><th class="r">WHT</th><th>Status</th></tr></thead>
  <tbody>${installment.parts.map(p => `<tr${p.current ? ' class="cur"' : ''}>
  <td class="nowrap">${p.no}. ${esc(p.label)}${p.current ? ' <span class="pill">this request</span>' : ''}</td>
  <td>${esc(p.due) || '—'}</td>
  <td class="r nowrap">${money(p.amount)}</td>
  <td class="r nowrap">${p.wht > 0.005 ? money(p.wht) : '—'}</td>
  <td><span class="st ${esc(p.state)}">${esc(p.state)}</span>${p.code ? `<div class="sub mono">${esc(p.code)}</div>` : ''}</td>
</tr>`).join('')}</tbody>
</table>
<div class="partsum">
  <div><div class="k">Bill</div><div class="v">${money(installment.billTotal)}</div></div>
  <div><div class="k">Paid or sent before</div><div class="v">${money(installment.settledBefore)}</div></div>
  <div><div class="k">This request</div><div class="v">${money(installment.thisAmount)}</div></div>
  <div><div class="k">Balance after</div><div class="v">${money(installment.balanceAfter)}</div></div>
</div>
<div class="note"><b>Withholding:</b> ${installment.whtMode === 'each'
    ? 'each part carries its share of the withholding, in proportion to its size.'
    : 'all of it is taken from the last part; the earlier parts go out in full.'}</div>` : ''}

<h2>Disbursement Schedule <span class="count">— ${payees.length} payee${payees.length === 1 ? '' : 's'}</span></h2>
${routingNote}
<table>
  <thead><tr><th>Pay To</th><th>Bank Account</th>${perPayee
    ? '<th class="r">Gross</th><th class="r">Deducted</th><th class="r">Net to Pay</th>'
    : '<th class="r">Amount</th>'}</tr></thead>
  <tbody>${payeeRows}</tbody>
  <tfoot>
    ${perPayee
      ? `<tr><td colspan="2" class="r">Total</td><td class="r">${money(payeeTotal)}</td><td class="r">(${money(payeeDeducted)})</td><td class="r">${money(payeeTotal - payeeDeducted)}</td></tr>`
      : `<tr><td colspan="2" class="r">${isReduced ? 'Total' : 'Total to disburse'}</td><td class="r">${money(payeeTotal)}</td></tr>
    ${hasWht ? `<tr><td colspan="2" class="r" style="font-weight:600">Less withholding tax</td><td class="r" style="font-weight:600">(${money(wht)})</td></tr>` : ''}
    ${hasCredit ? `<tr><td colspan="2" class="r" style="font-weight:600">Less vendor credit applied</td><td class="r" style="font-weight:600">(${money(credit)})</td></tr>` : ''}
    ${isReduced ? `<tr><td colspan="2" class="r">Net to disburse</td><td class="r">${money(payeeTotal - wht - credit)}</td></tr>` : ''}`}
  </tfoot>
</table>
${payeeMismatch ? `<div class="alert"><b>Check required.</b> The disbursement schedule totals ${money(payeeTotal)} but the request total is ${money(total)}. Resolve the difference before releasing payment.</div>` : ''}${
  perPayee && Math.abs(payeeDeducted - (wht + credit)) > 0.005 ? `<div class="alert"><b>Check required.</b> The payees' deductions total ${money(payeeDeducted)} but the request deducts ${money(wht + credit)}. Resolve the difference before releasing payment.</div>` : ''}

<h2>${isLabor
    ? `${esc(noun.charAt(0).toUpperCase() + noun.slice(1))} Breakdown <span class="count">— ${heads} ${esc(noun)}${heads === 1 ? '' : 's'}</span>`
    : `Payment Detail${installment ? ' <span class="count">— the whole bill</span>' : workers.length > 1 ? ` <span class="count">— ${workers.length} line items</span>` : ''}`}</h2>
<table>
  <thead><tr>
    ${isBatch ? '<th>Draft</th>' : ''}
    <th>${isLabor ? 'Worker' : 'Description'}</th><th class="r">Qty</th><th class="r">${isLabor ? 'Rate' : 'Unit Price'}</th><th class="r">Amount</th>
  </tr></thead>
  <tbody>${renderWorkerRows(workers, isBatch, draftCodeById, isLabor, oneLinePerDraft && projects.length > 1 ? projectByExpense : undefined)}</tbody>
</table>

${isBatch && drafts.length > 0 && !oneLinePerDraft ? `
<h2>Underlying Drafts <span class="count">— ${drafts.length}</span></h2>
<table>
  <thead><tr><th>Code</th><th>Description</th><th class="r">Period</th><th class="r">Amount</th></tr></thead>
  <tbody>${draftRows}</tbody>
</table>` : ''}

<div class="grand">
  <div class="w">${words ? esc(words) : ''}</div>
  <div class="n">${money(isReduced ? cashToSend : total)}</div>
</div>
${hasWht ? `<div class="note"><b>Withholding tax:</b> total ${money(total)} · less WHT withheld ${money(wht)}${hasCredit ? '' : ` · <b>net to disburse ${money(netPayable)}</b>`}. The withheld amount is remitted to the tax authority, not paid to the payee.</div>` : ''}
${hasCredit ? `<div class="note"><b>Vendor credit applied:</b> ${money(credit)} of this ${hasWht ? `${money(netPayable)} net` : `${money(total)}`} is settled from credit the vendor already holds${creditNote ? ` — ${esc(creditNote)}` : ''} · <b>cash to send ${money(cashToSend)}</b>. Release only the cash figure; the credit balance needs no transfer.</div>` : ''}

${(fundingAccount || paymentMethod) ? `<div class="note"><b>Funding:</b> ${esc(paymentMethodLabel(paymentMethod)) || '—'}${fundingAccount ? ` · ${esc(fundingAccount)}` : ''}</div>` : ''}
${whtRequired && !hasWht ? `<div class="flag"><b>Withholding Tax (WHT) required</b> — ${whtMethod ? esc(whtMethod) : 'deduct before disbursement'}. No WHT amount has been recorded on this request; calculate it before releasing payment.</div>` : ''}
${notes ? `<div class="note"><b>Notes:</b> ${esc(notes)}</div>` : ''}

<div class="sigs">${approvalBlocks}</div>

${renderFooter(documentCode ?? sourceCode ?? undefined, undefined, issuedOn)}
<div style="margin-top:4px;font-size:7.5pt;color:#c3cbd6">
  ${esc(COMPANY_NAME)} · Official payment request document${issuedByName ? ` · Prepared by ${esc(issuedByName)}` : ''} · ${esc(formatDateGC(issuedOn))}
</div>
</div>
</body>
</html>`
}

/**
 * The structured counterpart to the frozen HTML — stored alongside it so
 * the register can report on an issued PR without re-parsing markup or
 * re-reading tables that may since have changed.
 */
export function buildPaymentRequestSnapshot(input: LaborPaymentRequestInput) {
  return {
    kind: input.kind,
    source_code: input.sourceCode,
    issued_on: input.issuedOn,
    total: input.total,
    drafts: input.drafts,
    workers: input.workers,
    approvals: input.approvals,
    funding_account: input.fundingAccount ?? null,
    payment_method: input.paymentMethod ?? null,
    wht_required: input.whtRequired ?? false,
    wht_method: input.whtMethod ?? null,
    notes: input.notes ?? null,
    type_detail: input.typeDetail ?? null,
    // Recorded so the register can tell a labor request from a vendor one
    // without re-deriving it from the worker rows.
    breakdown_kind: input.breakdownKind ?? 'labor',
    type_label: input.typeLabel ?? null,
    wht_amount: input.whtAmount ?? null,
    net_payable: input.total - Number(input.whtAmount ?? 0),
    credit_applied: input.creditApplied ?? null,
    // What the bank was actually told to move, after WHT and any credit.
    cash_to_send: input.total - Number(input.whtAmount ?? 0) - Number(input.creditApplied ?? 0),
    // Which slice of a split payroll run this document is. The columns on
    // payment_requests are the queryable copy; this keeps the frozen
    // snapshot self-describing, so an archived document still says what it
    // covered without joining back to a row that could later be voided.
    bank_scope: input.bankScope ?? 'all',
    bank_label: input.bankLabel ?? null,
    outward_transfer: input.outwardTransfer ?? false,
    installment: input.installment ?? null,
  }
}
