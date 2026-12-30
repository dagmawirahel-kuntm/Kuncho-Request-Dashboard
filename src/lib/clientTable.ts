import { daysSince } from '@/lib/clientHistory'
import type { ClientRelationshipRow } from '@/types/database'

/** Which page the clients table is on: Sales asks about work, Money about payment. */
export type ClientTableMode = 'sales' | 'money'

// Checked for colour-blind separation and contrast on both surfaces.
export const BAR = {
  received: 'bg-[#0b7350] dark:bg-[#18845e]',
  owed: 'bg-[#e0701c] dark:bg-[#e67c35]',
  said: 'bg-[#4a6fe3] dark:bg-[#7c93ea]',
}

export const money = (n: number) => Math.round(Number(n)).toLocaleString('en-US')
/** What they still owe, leaving out what they say is paid. */
export const owedNow = (r: ClientRelationshipRow) => Number(r.outstanding) - Number(r.said_paid)
export const waitingDays = (r: ClientRelationshipRow) => (owedNow(r) > 0 ? daysSince(r.oldest_owed) ?? 0 : 0)
/** "3 Dec", with the year only when it is not this one. */
export function shortDate(iso: string) {
  const d = new Date(iso)
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' })
}
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export interface ClientColumn {
  key: string
  label: string
  /** For sorting: bigger first on the first click. */
  sort: (r: ClientRelationshipRow) => number
  /** null shows a dash. */
  text: (r: ClientRelationshipRow) => string | null
  owed?: boolean
}

const OWES: ClientColumn = {
  key: 'owes', label: 'Owes us', owed: true,
  sort: owedNow, text: r => (owedNow(r) > 0 ? money(owedNow(r)) : null),
}

export const CLIENT_COLUMNS: Record<ClientTableMode, ClientColumn[]> = {
  sales: [
    { key: 'jobs', label: 'Open jobs', sort: r => r.projects_open, text: r => (r.projects_open ? String(r.projects_open) : null) },
    { key: 'deals', label: 'Open deals', sort: r => r.open_deals, text: r => (r.open_deals ? String(r.open_deals) : null) },
    { key: 'papers', label: 'Papers missing', sort: r => Number(r.docs_missing), text: r => (Number(r.docs_missing) ? String(r.docs_missing) : null) },
    {
      key: 'spoke', label: 'Last spoke',
      sort: r => (r.last_interaction_at ? new Date(r.last_interaction_at).getTime() : 0),
      text: r => { const d = daysSince(r.last_interaction_at); return d == null ? null : d === 0 ? 'Today' : d === 1 ? 'Yesterday' : `${d} days ago` },
    },
    OWES,
  ],
  money: [
    { key: 'billed', label: 'Billed', sort: r => Number(r.invoiced), text: r => (Number(r.invoiced) ? money(r.invoiced) : null) },
    { key: 'received', label: 'Received', sort: r => Number(r.received), text: r => (Number(r.received) ? money(r.received) : null) },
    { key: 'last', label: 'Last payment', sort: r => (r.last_payment_at ? new Date(r.last_payment_at).getTime() : 0), text: r => (r.last_payment_at ? shortDate(r.last_payment_at) : null) },
    { key: 'waiting', label: 'Waiting', sort: waitingDays, text: r => (waitingDays(r) ? plural(waitingDays(r), 'day') : null) },
    OWES,
  ],
}

/** Where a client opens: their history from Sales, their file from Money. */
export const clientPath = (id: string, mode: ClientTableMode) => (mode === 'sales' ? `/sales-journey/clients/${id}` : `/clients/${id}`)

/** What the client is to us: the departments on their jobs, else the event they took a package for, else their type. */
export function clientAbout(r: ClientRelationshipRow): string {
  if (r.lead_departments) return r.lead_departments
  if (r.package_events) return `${r.package_events} package`
  return r.business_type && r.business_type !== 'Business' ? r.business_type : r.phone_number ?? ''
}

/** The line under the name on a phone, where only the owed column fits. */
export function clientSummary(r: ClientRelationshipRow, mode: ClientTableMode): string {
  const bits = mode === 'sales'
    ? [r.projects_open > 0 && plural(r.projects_open, 'open job'), r.open_deals > 0 && plural(r.open_deals, 'open deal')]
    : [waitingDays(r) > 0 ? `Waiting ${plural(waitingDays(r), 'day')}` : Number(r.received) > 0 && `Paid ${money(r.received)}`]
  return bits.filter(Boolean).join(', ') || clientAbout(r)
}

export type ClientGroupKey = 'owes' | 'check' | 'deal' | 'job' | 'paid' | 'rest'
interface GroupDef {
  key: ClientGroupKey
  label: string
  hint: string
  /** Rows shown before "Show all". */
  first: number
  has: (r: ClientRelationshipRow) => boolean
  order: (a: ClientRelationshipRow, b: ClientRelationshipRow) => number
}
const byName = (a: ClientRelationshipRow, b: ClientRelationshipRow) => a.client_name.localeCompare(b.client_name)

/** The client as the "said paid" group shows them: only the amount to look for in the bank. */
const asSaidPaid = (r: ClientRelationshipRow): ClientRelationshipRow => ({ ...r, outstanding: r.said_paid, said_paid: 0, oldest_owed: r.oldest_said_paid })
const mostOwed = (a: ClientRelationshipRow, b: ClientRelationshipRow) => owedNow(b) - owedNow(a) || waitingDays(b) - waitingDays(a) || byName(a, b)

/** In order of what needs doing first; a client sits in the first group that fits. */
export const CLIENT_GROUPS: GroupDef[] = [
  { key: 'owes', label: 'Owes us', hint: 'Biggest amount first', first: 6, has: r => owedNow(r) > 0, order: mostOwed },
  { key: 'check', label: 'Said paid, check the bank', hint: 'Find the money before asking them again', first: 4, has: r => Number(r.said_paid) > 0, order: mostOwed },
  { key: 'deal', label: 'Open deal', hint: 'Waiting for our answer or theirs', first: 6, has: r => r.open_deals > 0, order: (a, b) => Number(b.pipeline_value) - Number(a.pipeline_value) || byName(a, b) },
  { key: 'job', label: 'Job running', hint: 'Nothing owed right now', first: 4, has: r => r.projects_open > 0, order: (a, b) => b.projects_open - a.projects_open || byName(a, b) },
  { key: 'paid', label: 'Paid up', hint: 'Worth a call for the next job', first: 4, has: r => Number(r.received) > 0, order: (a, b) => Number(b.received) - Number(a.received) || byName(a, b) },
  { key: 'rest', label: 'Nothing billed yet', hint: 'On the list, no money yet', first: 4, has: () => true, order: byName },
]

export function groupClients(rows: ClientRelationshipRow[]): Record<ClientGroupKey, ClientRelationshipRow[]> {
  const out: Record<ClientGroupKey, ClientRelationshipRow[]> = { owes: [], check: [], deal: [], job: [], paid: [], rest: [] }
  for (const r of rows) {
    const key = CLIENT_GROUPS.find(g => g.has(r))!.key
    out[key].push(key === 'check' ? asSaidPaid(r) : r)
    // One invoice owed and another said paid: in both, each with its own amount.
    if (key === 'owes' && Number(r.said_paid) > 0) out.check.push(asSaidPaid(r))
  }
  for (const g of CLIENT_GROUPS) out[g.key].sort(g.order)
  return out
}

/** Business types to choose from. "Business" was the import's stand-in for "not known". */
export const CLIENT_TYPES = ['Government', 'Private Company', 'Bank', 'Financial services', 'NGO / Non-Profit', 'Sole Proprietor', 'Partnership', 'Other']
export const hasRealType = (t: string | null) => !!t && t !== 'Business'

export interface MoneyBars {
  /** Clients with a bar of their own. */
  bars: ClientRelationshipRow[]
  /** Many small clients of one event's package, drawn as one block of squares. */
  blocks: { event: string; clients: ClientRelationshipRow[] }[]
  notBilled: number
}
/** A package's clients share a block when their bars would be slivers and there are at least this many. */
const BLOCK_MIN = 5
const SLIVER = 0.03

export function moneyBars(rows: ClientRelationshipRow[], by: 'billed' | 'owes', biggest: number, blocksToo: boolean): MoneyBars {
  const billed = rows.filter(r => Number(r.invoiced) > 0)
  const events = new Map<string, ClientRelationshipRow[]>()
  if (blocksToo) {
    for (const r of billed) {
      if (r.package_events && !r.lead_departments && Number(r.invoiced) <= biggest * SLIVER) events.set(r.package_events, [...(events.get(r.package_events) ?? []), r])
    }
  }
  const owedFirst = (a: ClientRelationshipRow, b: ClientRelationshipRow) => owedNow(b) - owedNow(a) || Number(b.said_paid) - Number(a.said_paid) || Number(b.invoiced) - Number(a.invoiced) || byName(a, b)
  const billedFirst = (a: ClientRelationshipRow, b: ClientRelationshipRow) => Number(b.invoiced) - Number(a.invoiced) || byName(a, b)
  const blocks = [...events].filter(([, c]) => c.length >= BLOCK_MIN).map(([event, clients]) => ({ event, clients: clients.sort(owedFirst) }))
  const inBlock = new Set(blocks.flatMap(b => b.clients.map(c => c.client_id)))
  return { bars: billed.filter(r => !inBlock.has(r.client_id)).sort(by === 'owes' ? owedFirst : billedFirst), blocks, notBilled: rows.length - billed.length }
}

export type FillField = 'phone_number' | 'tin' | 'email' | 'business_type'
/** What is wrong with a typed value, or null when it can be saved. */
export function fillProblem(field: FillField, value: string): string | null {
  if (!value) return null
  if (field === 'tin' && !/^\d{10}$/.test(value)) return 'A TIN has 10 digits'
  if (field === 'phone_number' && value.replace(/\D/g, '').length < 9) return 'That number is too short'
  if (field === 'email' && !/^\S+@\S+\.\S+$/.test(value)) return 'That is not a full email address'
  return null
}
