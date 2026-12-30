import { daysSince } from '@/lib/clientHistory'
import type { ClientRelationshipRow } from '@/types/database'

/** Which page the clients table is on: Sales asks about work, Money about payment. */
export type ClientTableMode = 'sales' | 'money'

export const money = (n: number) => Math.round(Number(n)).toLocaleString('en-US')
export const waitingDays = (r: ClientRelationshipRow) => (Number(r.outstanding) > 0 ? daysSince(r.oldest_unpaid) ?? 0 : 0)
/** "3 Dec", with the year only when it is not this one. */
function shortDate(iso: string) {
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
  sort: r => Number(r.outstanding), text: r => (Number(r.outstanding) > 0 ? money(r.outstanding) : null),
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

export type ClientGroupKey = 'owes' | 'deal' | 'job' | 'paid' | 'rest'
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

/** In order of what needs doing first; a client sits in the first group that fits. */
export const CLIENT_GROUPS: GroupDef[] = [
  { key: 'owes', label: 'Owes us', hint: 'Biggest amount first', first: 6, has: r => Number(r.outstanding) > 0, order: (a, b) => Number(b.outstanding) - Number(a.outstanding) || waitingDays(b) - waitingDays(a) || byName(a, b) },
  { key: 'deal', label: 'Open deal', hint: 'Waiting for our answer or theirs', first: 6, has: r => r.open_deals > 0, order: (a, b) => Number(b.pipeline_value) - Number(a.pipeline_value) || byName(a, b) },
  { key: 'job', label: 'Job running', hint: 'Nothing owed right now', first: 4, has: r => r.projects_open > 0, order: (a, b) => b.projects_open - a.projects_open || byName(a, b) },
  { key: 'paid', label: 'Paid up', hint: 'Worth a call for the next job', first: 4, has: r => Number(r.received) > 0, order: (a, b) => Number(b.received) - Number(a.received) || byName(a, b) },
  { key: 'rest', label: 'Nothing billed yet', hint: 'On the list, no money yet', first: 4, has: () => true, order: byName },
]

export function groupClients(rows: ClientRelationshipRow[]): Record<ClientGroupKey, ClientRelationshipRow[]> {
  const out: Record<ClientGroupKey, ClientRelationshipRow[]> = { owes: [], deal: [], job: [], paid: [], rest: [] }
  for (const r of rows) out[CLIENT_GROUPS.find(g => g.has(r))!.key].push(r)
  for (const g of CLIENT_GROUPS) out[g.key].sort(g.order)
  return out
}

/** Business types to choose from. "Business" was the import's stand-in for "not known". */
export const CLIENT_TYPES = ['Government', 'Private Company', 'Bank', 'Financial services', 'NGO / Non-Profit', 'Sole Proprietor', 'Partnership', 'Other']
export const hasRealType = (t: string | null) => !!t && t !== 'Business'

export type FillField = 'phone_number' | 'tin' | 'email' | 'business_type'
/** What is wrong with a typed value, or null when it can be saved. */
export function fillProblem(field: FillField, value: string): string | null {
  if (!value) return null
  if (field === 'tin' && !/^\d{10}$/.test(value)) return 'A TIN has 10 digits'
  if (field === 'phone_number' && value.replace(/\D/g, '').length < 9) return 'That number is too short'
  if (field === 'email' && !/^\S+@\S+\.\S+$/.test(value)) return 'That is not a full email address'
  return null
}
