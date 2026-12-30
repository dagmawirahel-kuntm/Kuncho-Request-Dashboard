import { dealStage, isWon, DEAL_OPEN_STAGES, STAGE_BY_VALUE } from '@/lib/salesJourney'
import { daysSince } from '@/lib/clientHistory'
import { money, shortDate, type ClientTableMode } from '@/lib/clientTable'
import type {
  Client, ClientAttachment, ClientContact, ClientInteraction, ClientRelationshipRow, Sale, SalesEngagementRow, SaleWht,
} from '@/types/database'

/** What one client's page works from. */
export type ClientSale = Sale & { projects?: { project_name: string } | null; wht?: SaleWht | null }
export interface ClientProject {
  id: string
  project_name: string
  active_for_year: boolean
  is_internal: boolean | null
  contract_value: number | null
  start_date: string | null
}
export interface ClientFile {
  rel: ClientRelationshipRow
  client: Client | null
  deals: SalesEngagementRow[]
  projects: ClientProject[]
  sales: ClientSale[]
  contacts: ClientContact[]
  talks: ClientInteraction[]
  attachments: ClientAttachment[]
  /** Next steps written on their open deals. */
  dealSteps: DealStep[]
}
export interface DealStep { id: string; title: string; next_step: string; next_step_due: string | null }

/** One piece of work for the client: its project, its deals and contracts, and their invoices, as one line. */
export interface ClientJob {
  key: string
  name: string
  projectId: string | null
  deals: SalesEngagementRow[]
  invoices: ClientSale[]
  /** A project of theirs that is running, or won work with no project yet. */
  running: boolean
  closed: boolean
  /** Still being quoted, nothing agreed. */
  asked: boolean
  /** Running with no price anywhere. */
  noPrice: boolean
  stage: string
  value: number
  billed: number
  received: number
  said: number
  owed: number
  /** Agreed and not billed; differences under 1% are rounding between quote versions. */
  left: number
  papers: number
}

const words = (s: string, drop: Set<string> = new Set()) =>
  new Set(s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter(w => w && !drop.has(w)))
const within = (a: Set<string>, b: Set<string>) => a.size > 0 && [...a].every(w => b.has(w))
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0)
const amount = (s: ClientSale) => Number(s.amount ?? 0)
const agreed = (d: SalesEngagementRow) => (d.shared_contract ? 0 : Number(d.contract_value ?? d.estimated_value ?? 0))

/** Invoices that count: sent or paid, not archived. */
export const liveSales = (sales: ClientSale[]) => sales.filter(s => !s.is_archived && (s.sales_status === 'Invoiced' || s.sales_status === 'Paid'))
export const isOwed = (s: ClientSale) => s.sales_status === 'Invoiced' && !s.said_paid

interface Draft { key: string; name: string; project: ClientProject | null; elsewhere: boolean; deals: SalesEngagementRow[]; invoices: ClientSale[] }

/** A won deal and a contract, neither tied to a project or to each other: most likely the same work entered twice. */
export function unlinkedPair(deals: SalesEngagementRow[]) {
  const loose = deals.filter(d => !d.project_id && isWon(d.stage))
  const contract = loose.find(d => d.contract_id && !d.opportunity_id)
  const deal = loose.find(d => d.opportunity_id && !d.contract_id)
  return contract && deal ? { contract, deal } : null
}

/**
 * The client's jobs. A deal, its contract and its project are often separate
 * records: they join on the project link, and a deal without one joins the
 * running project whose name it shares ("Tele Kelemat" and "Ethio Telecom |
 * Tele Kelemat"), when only one fits.
 */
export function clientJobs({ rel, deals, projects, sales }: Pick<ClientFile, 'rel' | 'deals' | 'projects' | 'sales'>): ClientJob[] {
  const drafts = new Map<string, Draft>()
  for (const p of projects) drafts.set(p.id, { key: p.id, name: p.project_name.trim(), project: p, elsewhere: false, deals: [], invoices: [] })

  const own = words(rel.client_name)
  const named = projects.filter(p => p.active_for_year && !p.is_internal).map(p => ({ id: p.id, w: words(p.project_name, own) }))
  for (const d of deals) {
    let key = d.project_id
    if (!key) {
      const w = words(d.title, own)
      const fits = named.filter(p => within(p.w, w) || within(w, p.w))
      key = fits.length === 1 ? fits[0].id : `deal:${d.engagement_id}`
    }
    if (!drafts.has(key)) drafts.set(key, { key, name: (d.project_name ?? d.title).trim(), project: null, elsewhere: !!d.project_id, deals: [], invoices: [] })
    drafts.get(key)!.deals.push(d)
  }

  const byContract = new Map<string, Draft>()
  for (const j of drafts.values()) for (const d of j.deals) if (d.contract_id) byContract.set(d.contract_id, j)
  for (const s of liveSales(sales)) {
    let j = (s.contract_id && byContract.get(s.contract_id)) || (s.project_id && drafts.get(s.project_id)) || null
    if (!j && s.project_id) {
      j = { key: s.project_id, name: s.projects?.project_name.trim() ?? 'A project', project: null, elsewhere: true, deals: [], invoices: [] }
      drafts.set(s.project_id, j)
    }
    if (!j) {
      j = drafts.get('loose') ?? { key: 'loose', name: 'Invoices not linked to a job', project: null, elsewhere: true, deals: [], invoices: [] }
      drafts.set('loose', j)
    }
    j.invoices.push(s)
  }

  const pair = unlinkedPair(deals)
  const jobs = [...drafts.values()].map((j): ClientJob => {
    const live = j.deals.filter(d => dealStage(d.stage) !== 'lost')
    const won = live.filter(d => isWon(d.stage))
    const lost = j.deals.length > 0 && live.length === 0 && !j.project
    const closed = lost || (!!j.project && !(j.project.active_for_year && !j.project.is_internal))
    const asked = !closed && won.length === 0 && live.length > 0
    const billed = sum(j.invoices, amount)
    const received = sum(j.invoices.filter(s => s.sales_status === 'Paid'), amount)
    const said = sum(j.invoices.filter(s => s.sales_status === 'Invoiced' && s.said_paid), amount)
    const value = Number(j.project?.contract_value ?? 0) || Math.max(0, ...live.map(agreed)) || billed
    // Entered twice: the contract carries the value, the deal does not add to it.
    const twice = !!pair && !j.project && j.deals.length > 0 && j.deals.every(d => d.opportunity_id && !d.contract_id && isWon(d.stage))
    const gap = asked || lost || twice ? 0 : value - billed
    const running = !closed && !asked && !j.elsewhere
    const noPrice = running && value === 0
    const open = live.map(d => dealStage(d.stage)).sort((a, b) => DEAL_OPEN_STAGES.indexOf(b) - DEAL_OPEN_STAGES.indexOf(a))[0]
    const top = won.find(d => dealStage(d.stage) === 'handed_over') ?? won[0]
    return {
      key: j.key, name: j.name, projectId: j.project?.id ?? null, deals: j.deals, invoices: j.invoices,
      running, closed, asked, noPrice,
      stage: lost ? 'Lost' : closed ? 'Closed' : asked ? STAGE_BY_VALUE[open].label : noPrice ? 'No price yet' : top ? STAGE_BY_VALUE[top.stage].label : j.elsewhere ? '' : 'Running',
      value, billed, received, said, owed: billed - received - said,
      left: gap > value * 0.01 ? gap : 0,
      papers: sum(j.deals, d => Number(d.docs_missing)),
    }
  })
  const rank = (j: ClientJob) => (j.closed ? 3 : j.owed > 0 ? 0 : j.noPrice ? 2 : 1)
  return jobs.sort((a, b) => rank(a) - rank(b) || b.value - a.value || a.name.localeCompare(b.name))
}

/** Work agreed and not lost. The same work entered twice counts once. */
export function agreedWork(jobs: ClientJob[], deals: SalesEngagementRow[]) {
  const pair = unlinkedPair(deals)
  return sum(jobs.filter(j => !j.asked && j.stage !== 'Lost' && !(pair && !j.projectId && j.deals.length > 0 && j.deals.every(d => d.opportunity_id && !d.contract_id))), j => j.value)
}

export function saleTax(s: ClientSale) {
  const kept = Number(s.withheld_by_client ?? 0)
  return { kept, expected: kept || Number(s.wht?.expected_wht ?? 0) }
}

/**
 * Paid invoices whose withholding receipt has not come. A payment that came
 * in full had nothing kept back. A receipt filed without naming its invoice
 * covers the oldest invoice still waiting.
 */
export function taxReceiptsWaiting(sales: ClientSale[], attachments: ClientAttachment[]): ClientSale[] {
  const files = attachments.filter(a => a.category === 'wht_receipt')
  const named = new Set(files.map(a => a.sale_id).filter(Boolean))
  const due = liveSales(sales)
    .filter(s => s.sales_status === 'Paid' && !named.has(s.id) && (saleTax(s).kept > 0 || (s.amount_received == null && !!s.wht?.qualifies)))
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))
  return due.slice(files.filter(a => !a.sale_id).length)
}

/** The parts of the Papers view, for jumping to one. */
export type PapersPart = 'missing' | 'tax' | 'files' | 'details'
export type TodoAct =
  | { do: 'remind'; sale: ClientSale } | { do: 'log' } | { do: 'contact' } | { do: 'papers'; at: PapersPart }
  | { do: 'done'; talk: ClientInteraction } | { do: 'deal-done'; deal: DealStep } | { do: 'go'; to: string; needs?: 'money' }
export interface Todo {
  key: string
  title: string
  /** An amount shown after the title, in its own colour. */
  figure?: { n: number; tone: 'owed' | 'said' | 'plain' }
  detail: string
  button: string
  act: TodoAct
  late?: boolean
}

const several = (names: string[]) => names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '')
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** What this client needs from us, most pressing first for the page it is on. */
export function clientTodos(mode: ClientTableMode, file: ClientFile, jobs: ClientJob[]): Todo[] {
  const { rel, client, deals, sales, contacts, talks, attachments } = file
  const id = rel.client_id
  const out: (Todo & { kind: string })[] = []
  const add = (kind: string, t: Todo) => out.push({ kind, ...t })
  const today = new Date().toISOString().slice(0, 10)

  for (const t of talks.filter(x => x.next_step && !x.next_step_done_at).sort((a, b) => (a.next_step_due ?? '9999').localeCompare(b.next_step_due ?? '9999'))) {
    const who = contacts.find(c => c.id === t.contact_id)?.full_name
    const late = !!t.next_step_due && t.next_step_due < today
    add('step', {
      key: `step:${t.id}`, title: t.next_step!, button: 'Done', act: { do: 'done', talk: t }, late,
      detail: [`Promised on ${shortDate(t.occurred_at)}${who ? ` to ${who}` : ''}`, t.next_step_due && `${late ? 'was due' : 'due'} ${shortDate(t.next_step_due)}`].filter(Boolean).join(', '),
    })
  }

  for (const d of file.dealSteps) {
    const late = !!d.next_step_due && d.next_step_due < today
    add('step', {
      key: `deal:${d.id}`, title: d.next_step, button: 'Done', act: { do: 'deal-done', deal: d }, late,
      detail: [`For ${d.title.trim()}`, d.next_step_due && `${late ? 'was due' : 'due'} ${shortDate(d.next_step_due)}`].filter(Boolean).join(', '),
    })
  }

  const owed = liveSales(sales).filter(isOwed).sort((a, b) => (a.due_date ?? a.date ?? '').localeCompare(b.due_date ?? b.date ?? ''))
  for (const s of owed) {
    add('collect', {
      key: `owe:${s.id}`, title: 'Collect', figure: { n: amount(s), tone: 'owed' },
      detail: `${s.invoice_number ?? 'Invoice'}, ${s.sales_description}. Waiting ${many(daysSince(s.due_date ?? s.date) ?? 0, 'day')}`,
      button: mode === 'sales' ? 'Log a call' : 'Send a reminder', act: mode === 'sales' ? { do: 'log' } : { do: 'remind', sale: s },
    })
  }

  const said = liveSales(sales).filter(s => s.sales_status === 'Invoiced' && s.said_paid)
  if (said.length) {
    const n = sum(said, amount)
    add('said', mode === 'sales'
      ? { key: 'said', title: 'Do not ask again yet:', figure: { n, tone: 'said' }, detail: 'They say it is paid. Ask only for the bank slip, and file it here', button: 'Add the slip', act: { do: 'papers', at: 'files' } }
      : { key: 'said', title: 'Find in the bank:', figure: { n, tone: 'said' }, detail: `They say ${said.map(s => s.invoice_number ?? 'an invoice').join(', ')} is paid, but no bank line matches`, button: 'Look in the bank', act: { do: 'go', to: '/bank-statement-import', needs: 'money' } })
  }

  for (const j of jobs.filter(x => x.asked)) {
    const deal = j.deals.find(d => d.opportunity_id && !isWon(d.stage))
    add('answer', {
      key: `ask:${j.key}`, title: j.stage === 'Quote sent' ? 'Ask about the quote' : 'Answer the enquiry', detail: j.name + (j.value ? `, about ${money(j.value)}` : ''),
      button: j.stage === 'Quote sent' ? 'Open the deal' : 'Make a quote',
      act: { do: 'go', to: j.stage === 'Quote sent' && deal ? `/opportunities/${deal.opportunity_id}/edit` : `/clients/${id}/proforma` },
    })
  }

  const unbilled = jobs.filter(j => !j.closed && j.left > 0)
  if (unbilled.length) {
    add('bill', {
      key: 'bill', title: 'Bill', figure: { n: sum(unbilled, j => j.left), tone: 'plain' },
      detail: unbilled.length > 1 ? `${unbilled.length} jobs not fully billed: ${several(unbilled.map(j => j.name))}` : unbilled[0].billed > 0 ? `The rest of ${unbilled[0].name}` : `${unbilled[0].name}, nothing billed yet`,
      button: 'Ask for payment', act: { do: 'go', to: `/clients/${id}/payment-request`, needs: 'money' },
    })
  }

  const unpriced = jobs.filter(j => j.noPrice)
  if (unpriced.length) {
    add('price', { key: 'price', title: `Agree a price for ${many(unpriced.length, 'running job')}`, detail: several(unpriced.map(j => j.name)), button: 'Make a quote', act: { do: 'go', to: `/clients/${id}/proforma` } })
  }

  const pair = unlinkedPair(deals)
  if (pair) {
    add('link', {
      key: 'link', title: 'Are these the same work?', button: 'Open the contract', act: { do: 'go', to: `/contracts/${pair.contract.contract_id}/edit` },
      detail: `The deal "${pair.deal.title.trim()}" has no contract, and ${pair.contract.contract_no ?? 'a contract'} has no deal. Link them so the work counts once`,
    })
  }

  const tax = taxReceiptsWaiting(sales, attachments)
  if (tax.length) {
    const kept = sum(tax, s => saleTax(s).kept)
    add('tax', {
      key: 'tax', title: `Get ${tax.length === 1 ? 'the withholding receipt' : `${tax.length} withholding receipts`}`,
      detail: kept > 0 ? `They kept back ${money(kept)} for tax` : `For ${several(tax.map(s => s.invoice_number ?? 'an invoice'))}`, button: 'Upload', act: { do: 'papers', at: 'tax' },
    })
  }

  if (Number(rel.docs_missing) > 0) {
    const kinds = [...new Set(deals.flatMap(d => d.checklist.filter(c => c.status === 'missing').map(c => c.label)))]
    add('papers', { key: 'papers', title: `File ${many(Number(rel.docs_missing), 'missing paper')}`, detail: several(kinds), button: 'See the list', act: { do: 'papers', at: 'missing' } })
  }
  if (!contacts.some(c => c.is_active)) {
    add('people', { key: 'people', title: 'Add who we deal with there', detail: 'Nobody is recorded yet', button: 'Add a person', act: { do: 'contact' } })
  }
  const gaps = [!rel.phone_number && 'phone', !rel.tin && 'TIN', !rel.email && 'email'].filter(Boolean) as string[]
  if (client && gaps.length) {
    add('info', { key: 'info', title: `Fill in the ${gaps.join(', ').replace(/, ([^,]*)$/, ' and $1')}`, detail: '', button: 'Fill in', act: { do: 'papers', at: 'details' } })
  }

  const order = mode === 'sales'
    ? ['step', 'answer', 'price', 'collect', 'said', 'people', 'papers', 'link', 'bill', 'tax', 'info']
    : ['step', 'collect', 'said', 'bill', 'tax', 'link', 'price', 'papers', 'answer', 'info', 'people']
  return out.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
}

export interface StatementLine {
  key: string
  date: string
  what: string
  billed: number
  paid: number
  balance: number
  saleId: string
  /** Ours to know, never printed for the client. */
  saidPaid: boolean
}

/** Every invoice and payment in date order, with the balance after each. It ends on what is still unpaid. */
export function clientStatement(sales: ClientSale[]): StatementLine[] {
  const lines = liveSales(sales).flatMap(s => {
    const no = s.invoice_number ?? 'Invoice'
    const day = s.date ?? s.created_at.slice(0, 10)
    const l = [{ n: 0, key: s.id, date: day, what: `${no}, ${s.sales_description}`, billed: amount(s), paid: 0, saleId: s.id, saidPaid: isSaidPaid(s) }]
    if (s.sales_status === 'Paid') {
      const kept = Math.min(Number(s.withheld_by_client ?? 0), amount(s))
      const paidOn = s.payment_date && s.payment_date > day ? s.payment_date : day
      const charge = Math.min(Number(s.receipt_charge ?? 0) + Number(s.receipt_shortfall ?? 0), kept)
      l.push({ n: 1, key: `${s.id}:p`, date: paidOn, what: `Payment for ${no}`, billed: 0, paid: amount(s) - kept, saleId: s.id, saidPaid: false })
      if (kept - charge > 0) l.push({ n: 2, key: `${s.id}:t`, date: paidOn, what: `Tax kept back on ${no}`, billed: 0, paid: kept - charge, saleId: s.id, saidPaid: false })
      if (charge > 0) l.push({ n: 3, key: `${s.id}:c`, date: paidOn, what: `Transfer charge or difference on ${no}`, billed: 0, paid: charge, saleId: s.id, saidPaid: false })
    }
    return l
  })
  let balance = 0
  return lines.sort((a, b) => a.date.localeCompare(b.date) || a.n - b.n)
    .map(({ n: _n, ...l }) => { void _n; balance += l.billed - l.paid; return { ...l, balance } })
}
const isSaidPaid = (s: ClientSale) => s.sales_status === 'Invoiced' && s.said_paid
