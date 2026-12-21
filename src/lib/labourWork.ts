// Kinds of tier 2 work (612) and the labour on a work order.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

export type WorkBasis = 'per_volume' | 'fixed_price' | 'per_day'

export interface WorkType {
  id: string
  name: string
  unit: string | null
  basis: WorkBasis
  name_am: string | null
}

export interface WorkTypePrice {
  requisition_id: string
  project_name: string | null
  created_on: string
  basis: WorkBasis
  unit: string | null
  price: number
}

export interface WorkOrderLabourRow {
  requisition_id: string
  work: string
  work_type: string | null
  basis: WorkBasis
  unit: string | null
  who: string | null
  open: boolean
  measured: number | null
  percent_done: number | null
  days: number | null
  last_recorded: string | null
  weeks: number
  /** Money: null for people who don't see job costs. */
  paid: number | null
  recorded_not_paid: number | null
  per_unit: number | null
}

export function useWorkTypes() {
  return useQuery({
    queryKey: ['labour-work-types'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('labour_work_types')
        .select('id, name, unit, basis, name_am').eq('active', true).order('sort_order').order('name')
      if (error) throw error
      return (data ?? []) as WorkType[]
    },
  })
}

/** What a kind of work was last paid, newest first. */
export function useWorkTypePrices(typeId: string | null) {
  return useQuery({
    queryKey: ['labour-work-type-prices', typeId],
    enabled: !!typeId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_work_type_prices', { p_type: typeId, p_limit: 4 })
      if (error) throw error
      return ((data ?? []) as WorkTypePrice[]).map(p => ({ ...p, price: Number(p.price) }))
    },
  })
}

export function useWorkOrderLabour(woId: string | null | undefined) {
  return useQuery({
    queryKey: ['work-order-labour', woId],
    enabled: !!woId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('work_order_labour', { p_wo: woId })
      if (error) throw error
      const n = (v: unknown) => (v == null ? null : Number(v))
      return ((data ?? []) as WorkOrderLabourRow[]).map(r => ({
        ...r, measured: n(r.measured), percent_done: n(r.percent_done), days: n(r.days),
        paid: n(r.paid), recorded_not_paid: n(r.recorded_not_paid), per_unit: n(r.per_unit),
      }))
    },
  })
}

const num = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })

/** "550 m", "60% done", "10.5 days": how far a labour request on a job got. */
export function measuredLabel(r: Pick<WorkOrderLabourRow, 'basis' | 'measured' | 'percent_done' | 'days' | 'unit'>) {
  if (r.basis === 'per_volume') return r.measured ? `${num(r.measured)} ${r.unit ?? 'units'}` : 'Nothing measured yet'
  if (r.basis === 'fixed_price') return r.percent_done != null ? `${num(r.percent_done)}% done` : 'Not started'
  return r.days ? `${num(r.days)} day${r.days === 1 ? '' : 's'}` : 'No days yet'
}

export const priceLabel = (p: Pick<WorkTypePrice, 'basis' | 'unit' | 'price'>) =>
  p.basis === 'per_volume' ? `${num(p.price)}/${p.unit ?? 'unit'}` : p.basis === 'fixed_price' ? `${num(p.price)} for the job` : `${num(p.price)} a day`
