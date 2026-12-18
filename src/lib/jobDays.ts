import { useQuery, type QueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// A day on a site job (605): who was there, how much of each part got done,
// and what held it up. Our own staff put on a job's day are on that site for
// the day too, so the sign-in sheet and the salary split follow.

export interface JobDayOption {
  staff_id: string
  employee_name: string
  /** Salaried staff (not a casual worker). */
  own: boolean
  on_crew: boolean
  /** On the PM's labour day sheet for this project that day. */
  on_labour_day: boolean
  /** Saved on this job's day already. */
  am: boolean | null
  pm: boolean | null
  /** On another site or job that day. */
  elsewhere: string | null
}

export interface JobDayPerson { staff_id: string; am: boolean; pm: boolean; own: boolean }
export interface JobDayPart { work_order_item_id: string; quantity: number }
export interface JobDay {
  id: string
  work_order_id: string
  work_date: string
  note: string | null
  held_up: string | null
  photo: string | null
  recorded_by_name: string | null
  updated_at: string
  job_day_people: JobDayPerson[]
  job_day_parts: JobDayPart[]
}

export interface JobDayResult {
  saved: number
  own: number
  casual: number
  skipped: { staff_id: string; why: string }[]
  progress: number | null
}

export interface JobMaterialLine {
  source: 'bought' | 'store'
  ref_id: string
  ref: string | null
  work_date: string | null
  item_name: string | null
  quantity: number
  unit: string | null
  amount: number
}

export interface JobPartCost {
  work_order_id: string
  code: string | null
  title: string
  project_name: string
  status: string
  item_id: string
  description: string
  unit: string | null
  quantity: number | null
  done_quantity: number
  labour_cost: number
  cost_per_unit: number | null
  /** Median rate of subcontract lines for similar work in the same unit. */
  sub_rate: number | null
  sub_lines: number
  sub_example: string | null
}

/** How far back a lead can record a day; operations can go further. */
export const JOB_DAY_BACK = 7

export const HELD_UP_KINDS: { key: string; label: string }[] = [
  { key: 'materials', label: 'Materials' },
  { key: 'labour', label: 'Not enough people' },
  { key: 'equipment', label: 'Tools / equipment' },
  { key: 'client', label: 'Client' },
  { key: 'design', label: 'Drawings / design' },
  { key: 'access', label: 'No access' },
  { key: 'safety', label: 'Safety' },
  { key: 'other', label: 'Other' },
]

export function useJobDayOptions(workOrderId: string, date: string) {
  return useQuery({
    queryKey: ['job-day-options', workOrderId, date],
    enabled: !!workOrderId && !!date,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('job_day_options', { p_wo: workOrderId, p_date: date })
      if (error) throw error
      return (data ?? []) as JobDayOption[]
    },
  })
}

export function useJobDays(workOrderId: string | undefined) {
  return useQuery({
    queryKey: ['job-days', workOrderId],
    enabled: !!workOrderId,
    queryFn: async () => {
      const { data, error } = await supabase.from('job_days')
        .select('id, work_order_id, work_date, note, held_up, photo, recorded_by_name, updated_at, job_day_people(staff_id, am, pm, own), job_day_parts(work_order_item_id, quantity)')
        .eq('work_order_id', workOrderId!)
        .order('work_date', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as JobDay[]
    },
  })
}

export function useJobMaterials(workOrderId: string | undefined) {
  return useQuery({
    queryKey: ['job-materials', workOrderId],
    enabled: !!workOrderId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('work_order_material_lines', { p_wo: workOrderId })
      if (error) throw error
      return (data ?? []) as JobMaterialLine[]
    },
  })
}

/** Labour cost of each part (one job, or every job when no id). Empty for those who don't see costs. */
export function useJobPartCosts(workOrderId: string | null) {
  return useQuery({
    queryKey: ['job-part-costs', workOrderId ?? 'all'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('job_part_costs', { p_wo: workOrderId })
      if (error) throw error
      return (data ?? []) as JobPartCost[]
    },
  })
}

export function refreshJob(qc: QueryClient, id: string) {
  for (const k of ['job-days', 'job-day-options', 'job-materials', 'job-part-costs', 'work-order-items', 'work-order-detail', 'wo-updates',
    'work-order-cost', 'work-order-labour', 'work-order-people', 'work-order-blockers', 'work-order-board']) {
    qc.invalidateQueries({ queryKey: [k, id] })
  }
  qc.invalidateQueries({ queryKey: ['work-orders'] })
  qc.invalidateQueries({ queryKey: ['work-order-board'] })
  qc.invalidateQueries({ queryKey: ['my-work-order-ids'] })
}

/** "2 people · 1½ days" style labels. */
export const dayShare = (am: boolean, pm: boolean) => (am && pm ? 'all day' : am ? 'morning' : 'afternoon')
export const fmtDays = (n: number) => {
  const whole = Math.floor(n)
  const half = n - whole >= 0.5
  return `${whole === 0 && half ? '' : whole}${half ? '½' : ''} day${n === 1 ? '' : 's'}`
}
