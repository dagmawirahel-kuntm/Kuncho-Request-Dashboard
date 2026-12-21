import { useQuery, type QueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// Requests for a job (610): purchase, labour and transport requests that name
// a work order, and the PM's weekly tidy-up of the ones that don't.

export type RequestKind = 'purchase' | 'labour' | 'transport'
export type RequestState = 'waiting' | 'moving' | 'done' | 'cancelled'

export interface JobRequest {
  kind: RequestKind
  id: string
  code: string | null
  what: string | null
  detail: string | null
  state: RequestState
  state_label: string
  due: string | null
  amount: number | null
  amount_is_estimate: boolean
  created_at: string
}

export interface TidyJob { id: string; code: string | null; title: string; work_type: string }
export interface TidyRequest {
  kind: RequestKind
  id: string
  code: string | null
  what: string | null
  project_id: string
  project_name: string
  created_at: string
  jobs: TidyJob[]
  /** Labour only (612): still open, and an earlier open request it looks like a copy of. */
  open?: boolean | null
  copy_of?: string | null
}
export interface StaleJob {
  id: string
  code: string | null
  title: string
  project_name: string
  status: string
  progress: number | null
  last_update: string
  open_requests: number
}
export interface TidyUp { requests: TidyRequest[]; stale: StaleJob[]; linked_week: number; all_week: number }

export const KIND_LABEL: Record<RequestKind, string> = { purchase: 'Purchase', labour: 'Labour', transport: 'Transport' }

export const requestHref = (kind: RequestKind, id: string) =>
  kind === 'purchase' ? `/purchase-requests/${id}` : kind === 'labour' ? `/labour/${id}` : `/transportation/${id}/edit`

export function useWorkOrderRequests(workOrderId: string | undefined) {
  return useQuery({
    queryKey: ['work-order-requests', workOrderId],
    enabled: !!workOrderId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('work_order_requests', { p_wo: workOrderId })
      if (error) throw error
      return (data ?? []) as JobRequest[]
    },
  })
}

export function useJobTidyUp() {
  return useQuery({
    queryKey: ['job-tidy-up'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('job_tidy_up')
      if (error) throw error
      return data as TidyUp
    },
  })
}

export function refreshRequests(qc: QueryClient, workOrderId?: string | null) {
  qc.invalidateQueries({ queryKey: ['job-tidy-up'] })
  qc.invalidateQueries({ queryKey: ['work-order-requests'] })
  if (workOrderId) {
    for (const k of ['job-orders', 'job-materials', 'work-order-cost', 'work-order-people']) qc.invalidateQueries({ queryKey: [k, workOrderId] })
  }
}

// Which of the project's open jobs a request most likely belongs to: the
// one sharing the most words with it; the newest when nothing matches.
const STOP = new Set(['the', 'and', 'for', 'of', 'to', 'a', 'an', 'with', 'on', 'in', 'pcs', 'work', 'works', 'job', 'x'])
const words = (s: string | null | undefined) =>
  new Set((s ?? '').toLowerCase().split(/[^a-z0-9\u1200-\u137f]+/).filter(w => w.length > 2 && !STOP.has(w))
    .map(w => w.replace(/(ing|er|es|s)$/, '')))

export function suggestJob(what: string | null, jobs: TidyJob[]): { job: TidyJob | null; sure: boolean } {
  if (!jobs.length) return { job: null, sure: false }
  if (jobs.length === 1) return { job: jobs[0], sure: true }
  const mine = words(what)
  let best: TidyJob | null = null, score = 0
  for (const j of jobs) {
    const theirs = words(j.title)
    let s = 0
    for (const w of mine) if (theirs.has(w)) s++
    if (s > score) { score = s; best = j }
  }
  return best ? { job: best, sure: true } : { job: null, sure: false }
}

/** "21 Dec": short enough for a status pill. */
export const shortDate = (iso: string | null | undefined) =>
  iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : ''

export function jobLabel(j: { code: string | null; title: string }) {
  return `${j.code ? `${j.code} · ` : ''}${j.title}`
}
