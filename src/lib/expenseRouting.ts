// What an expense is for, asked first (618). Labour, transport and personal
// money each have their own form; the plain form is for the rest.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

export type SpendKind = 'work' | 'moving' | 'materials' | 'service' | 'personal' | 'fees' | 'cpo' | 'other'

/** Same words as expense_reads_like() in the database, which has the last say. */
const WORK = [
  /\b(labou?rs?|laybor|labou?rers?|masonry|mason|welding|welder|chisel+ing|daily work(er|ers)?|day work(er|ers)?|helpers?)\b/,
  /\b(electric|electrical|electrician|paint|painting|painter|carpentry|carpenter|plumbing|plumber|sanitary|gypsum|ceramic|tile|data|metal|steel|wood|plaster|finishing|scaffolding) (works?|labou?r)\b/,
  /^(electric|electrical|electrician|painter|painting|carpenter|plumber|mason|welder|plastering)$/,
]
const MOVING = /\b(transport|transportation|isuzu|taxi|rides?|flights?|air ?ticket|tickets?|trips?|lada|truck hire|pick ?up truck)\b/
const PERSONAL = /\b(personal (purpose|payment|withdraw|use|expense)|withdraw(al|als|s)?)/

export function readsLike(text: string | null | undefined, categoryName?: string | null): 'labour' | 'transport' | 'personal' | null {
  const c = (categoryName ?? '').trim()
  if (c === 'Labor') return 'labour'
  if (c === 'Transportation' || c === 'Office Transportation') return 'transport'
  if (c === 'Personal withdraws') return 'personal'
  const t = (text ?? '').toLowerCase()
  if (PERSONAL.test(t)) return 'personal'
  if (WORK[0].test(t) || WORK[1].test(t) || WORK[2].test(t.trim())) return 'labour'
  if (MOVING.test(t) && !['Fuel', 'Refund', 'Government Expense'].includes(c)) return 'transport'
  return null
}

/** Where typed words point on the first page. Softer: it only suggests. */
export function guessKind(text: string): SpendKind | null {
  const t = text.toLowerCase().trim()
  if (t.length < 3) return null
  if (/\b(cpo|guarantee|retention|bid (bond|security)|performance bond)\b/.test(t)) return 'cpo'
  const hard = readsLike(t)
  if (hard === 'labour') return 'work'
  if (hard === 'transport') return 'moving'
  if (hard === 'personal') return 'personal'
  if (/\b(tax|vat|pension|insurance|bank (fee|charge)|refund|licen[cs]e|penalty|fine)\b/.test(t)) return 'fees'
  if (/\b(printing|print|sticking|repair|maintenance|rental|rent|service|servicing|cutting|cnc|installation|design)\b/.test(t)) return 'service'
  if (/\b(veneer|viner|steel|paint|pvc|mdf|cement|glue|screws?|board|cable|wire|sticker|banner|fabric|leather|nails?|glass|foam|ceramic|gypsum|silicon|bags?|pcs|kg|litre)\b/.test(t)) return 'materials'
  if (/\b(worker|worked|days?)\b/.test(t)) return 'work'
  return null
}

/** What was typed so far, carried to whichever form it belongs on. */
export interface ExpenseDraft {
  what?: string
  amount?: number | null
  date?: string | null
  project_id?: string | null
  vendor_id?: string | null
  staff_id?: string | null
  payee_name?: string | null
  notes?: string | null
  receipt_url?: string | null
  receipt_name?: string | null
}

export const KIND_PATH: Record<SpendKind, string> = {
  work: '/expenses/new/work',
  moving: '/expenses/new/moving',
  personal: '/expenses/new/personal',
  materials: '/expenses/new?kind=materials',
  service: '/expenses/new?kind=service',
  fees: '/expenses/new?kind=fees',
  cpo: '/expenses/new/cpo',
  other: '/expenses/new?kind=other',
}

/** Opening the first page also starts the check on the plain form (618). */
export function useExpenseFormRules() {
  return useQuery({
    queryKey: ['expense-form-rules'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('expense_form_opened')
      if (error) throw error
      return data as { can_keep_plain: boolean; can_make_job: boolean; sees_owner: boolean }
    },
  })
}

// ── Paying for work ──────────────────────────────────────────────────
export interface JobPart { id: string; description: string; unit: string | null; quantity: number | null; done: number; paid: number }
export interface PayJob { id: string; code: string; title: string; status: string; crew: string | null; confirmed_etb: number | null; items: JobPart[] }
export interface PayJobs { internal: boolean; can_make: boolean; manager: string | null; manager_id: string | null; jobs: PayJob[] }

export function useWorkPayJobs(projectId: string | null) {
  return useQuery({
    queryKey: ['work-pay-jobs', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('work_pay_jobs', { p_project: projectId })
      if (error) throw error
      const d = data as PayJobs
      const n = (v: unknown) => (v == null ? null : Number(v))
      return { ...d, jobs: (d.jobs ?? []).map(j => ({ ...j, confirmed_etb: n(j.confirmed_etb),
        items: j.items.map(i => ({ ...i, quantity: n(i.quantity), done: Number(i.done), paid: Number(i.paid) })) })) } as PayJobs
    },
  })
}

export interface PayHints {
  others: { id: string; code: string; date: string; amount: number; what: string; project: string | null; payment_state: string }[]
  days_on_sheet: number
}
export function useWorkPayHints(a: { project: string | null; staff: string | null; vendor: string | null; name: string; from?: string | null; to?: string | null }) {
  const ready = !!a.project && !!(a.staff || a.vendor || a.name.trim().length > 2)
  return useQuery({
    queryKey: ['work-pay-hints', a],
    enabled: ready,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('work_pay_hints', {
        p_project: a.project, p_staff: a.staff, p_vendor: a.vendor, p_name: a.name.trim() || null, p_from: a.from || null, p_to: a.to || null,
      })
      if (error) throw error
      return data as PayHints
    },
  })
}

/** Jobs whose words are closest to the work, first. */
export function closestJobs(jobs: PayJob[], work: string): PayJob[] {
  const words = work.toLowerCase().split(/[^a-z\u1200-\u137f]+/).filter(w => w.length > 2 && !['work', 'works', 'the', 'for', 'and'].includes(w))
  if (!words.length) return jobs
  const score = (j: PayJob) => {
    const t = `${j.title} ${j.items.map(i => i.description).join(' ')}`.toLowerCase()
    return words.reduce((s, w) => s + (t.includes(w.slice(0, 5)) ? 1 : 0), 0)
  }
  return jobs.map((j, i) => ({ j, i, s: score(j) })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.j)
}

export interface NewJobPart { description: string; quantity: number | null; unit: string }
export interface JobAnswer {
  jobId: string | null
  itemId: string | null
  making: boolean
  title: string
  parts: NewJobPart[]
  /** The part of the new job this payment is for. */
  paying: number
  lead: string | null
  itemTotal: number | null
  raiseTo: number | null
  raiseReason: string
}
export const NO_JOB: JobAnswer = { jobId: null, itemId: null, making: false, title: '', parts: [], paying: 0, lead: null, itemTotal: null, raiseTo: null, raiseReason: '' }

export const qtyText = (n: number | null | undefined) => (n == null ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }))

/** What still stops the job part of the payment, in words. */
export function jobProblem(a: JobAnswer, d: PayJobs | undefined, quantity: number | null, counted: boolean): string | null {
  if (!d || d.internal && !a.jobId && !a.making) return null
  if (a.making) {
    if (!a.title.trim()) return 'Name the job'
    const p = a.parts[a.paying]
    if (counted && !(p && p.description.trim() && p.quantity)) return 'Say how much is in the part being paid'
    if (counted && p?.quantity && quantity && quantity > p.quantity) return `“${p.description}” has ${qtyText(p.quantity)}, less than what is being paid for`
    return null
  }
  if (!a.jobId) return d.can_make ? 'Pick the work order, or make one' : null
  const job = d.jobs.find(j => j.id === a.jobId)
  if (!job) return null
  if (counted && job.items.length && !a.itemId) return 'Pick the part of the job'
  const item = job.items.find(i => i.id === a.itemId)
  if (item && quantity) {
    if (item.quantity == null) return d.can_make && !(a.itemTotal && a.itemTotal >= item.paid + quantity) ? `Say how much of “${item.description}” there is in all` : null
    if (item.paid + quantity > item.quantity) {
      if (!d.can_make) return `Only ${qtyText(Math.max(item.quantity - item.paid, 0))} ${item.unit ?? ''} is left on “${item.description}”`
      if (!a.raiseTo || a.raiseTo < item.paid + quantity) return `Raise “${item.description}” to at least ${qtyText(item.paid + quantity)}`
      if (!a.raiseReason.trim()) return 'Say why there is more of it'
    }
  }
  return null
}

export function jobPayload(a: JobAnswer) {
  if (a.making) {
    return { new_job: { title: a.title.trim(), lead_staff_id: a.lead,
      parts: a.parts.filter(p => p.description.trim()).map(p => ({ ...p, description: p.description.trim(), paying: a.parts[a.paying] === p })) } }
  }
  return { work_order_id: a.jobId, item_id: a.itemId, item_total: a.itemTotal, raise_to: a.raiseTo, raise_reason: a.raiseReason.trim() || null }
}

export interface ExpenseWork {
  expense_id: string; work_order_id: string | null; work_order_item_id: string | null; basis: 'per_day' | 'per_volume' | 'fixed_price' | null
  work: string | null; quantity: number | null; unit: string | null; days: number | null; people: number | null; from_date: string | null; to_date: string | null
  rate: number | null; worker_name: string | null; worker_staff_id: string | null; mark_done: boolean; finish_job: boolean; job_updated_at: string | null
  raised_from: number | null; raised_reason: string | null; job_made: boolean; moved: boolean; asked_pm_at: string | null
  work_orders: { code: string; title: string | null; status: string } | null
  work_order_items: { description: string; unit: string | null; quantity: number | null } | null
}
export function useExpenseWork(expenseId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: ['expense-work', expenseId],
    enabled: !!expenseId && enabled,
    queryFn: async () => {
      const { data, error } = await supabase.from('expense_work')
        .select('*, work_orders(code, title, status), work_order_items(description, unit, quantity)').eq('expense_id', expenseId!).maybeSingle()
      if (error) throw error
      return data as ExpenseWork | null
    },
  })
}

/** "120 m² at 300", "2 people, 3 days at 1,200", "one price". */
export function workTerms(w: Pick<ExpenseWork, 'basis' | 'quantity' | 'unit' | 'days' | 'people' | 'rate'>) {
  const at = w.rate ? ` at ${qtyText(w.rate)}` : ''
  if (w.basis === 'per_day') return `${(w.people ?? 1) > 1 ? `${w.people} people, ` : ''}${qtyText(w.days)} day${w.days === 1 ? '' : 's'}${at}`
  if (w.quantity) return `${qtyText(w.quantity)} ${w.unit ?? ''}${at}`
  return w.basis === 'fixed_price' ? 'One price for the job' : null
}

export interface MisfiledRow {
  id: string; code: string; date: string; what: string | null; kind: 'labour' | 'transport' | 'personal'; payee: string | null
  project_id: string | null; project: string | null; internal: boolean; amount: number; approval: string; payment: string | null
  has_receipt: boolean; can_ask: boolean; worker: string | null; twin: string | null; unclear: boolean
}

/** Who is paid: a worker or staff member, a vendor, or a typed name. */
export interface Payee { staff_id: string | null; vendor_id: string | null; name: string }
export const NOBODY: Payee = { staff_id: null, vendor_id: null, name: '' }
export const hasPayee = (p: Payee) => !!(p.staff_id || p.vendor_id || p.name.trim())
export const payeePayload = (p: Payee) => ({ staff_id: p.staff_id, vendor_id: p.vendor_id, payee_name: p.staff_id || p.vendor_id ? null : p.name.trim() || null })
