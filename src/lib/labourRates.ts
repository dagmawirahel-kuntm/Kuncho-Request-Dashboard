import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// Standard rates by trade and raises (545). A trade's standard is paid on every
// project; a worker gets more only through a raise admin or operations approved.

export type TradeRate = { trade_tag: string; day_rate: number | null; rate_set_at: string | null; rate_set_by_name: string | null }
export type Raise = {
  id: string; staff_id: string; rate: number; reason: string | null; status: 'pending' | 'approved' | 'rejected' | 'ended'
  requested_by_name: string | null; requested_at: string; decided_by_name: string | null; decided_at: string | null; decision_note: string | null
  staff?: { employee_name: string; trade_tag: string | null; day_rate: number | null } | null
}
export type SetRateResult = { status: 'set' | 'standard' | 'approved' | 'requested'; rate: number; standard?: number }

export function useTradeRates() {
  return useQuery({
    queryKey: ['labour-trade-rates'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('tier2_trade_roster').select('trade_tag, day_rate, rate_set_at, rate_set_by_name').order('sort_order')
      if (error) throw error
      return (data ?? []) as TradeRate[]
    },
  })
}

/** Raises still in play: asked for, or approved. */
export function useOpenRaises(enabled = true) {
  return useQuery({
    queryKey: ['labour-rate-raises'],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.from('worker_rate_raises')
        .select('*, staff:staff_id(employee_name, trade_tag, day_rate)').in('status', ['pending', 'approved']).order('requested_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as Raise[]
    },
  })
}

/** Ask for (or, for admin and operations, set) a worker's day rate. */
export async function setWorkerRate(staffId: string, rate: number, reason?: string | null): Promise<SetRateResult> {
  const { data, error } = await supabase.rpc('worker_set_day_rate', { p_staff: staffId, p_rate: rate, p_reason: reason ?? null })
  if (error) throw error
  return data as SetRateResult
}

// A worker's other rates, by trade (631): a labourer who some days works as a
// plasterer. Each day on the sheet says which one it is paid as.
export type OtherRate = { staff_id: string; trade_tag: string; day_rate: number }
export type OtherRates = Map<string, OtherRate[]>

export function useOtherRates() {
  const { data } = useQuery({
    queryKey: ['worker-other-rates'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('worker_other_rates').select('staff_id, trade_tag, day_rate').order('trade_tag')
      if (error) throw error
      return (data ?? []) as OtherRate[]
    },
  })
  return useMemo(() => {
    const m: OtherRates = new Map()
    for (const r of data ?? []) m.set(r.staff_id, [...(m.get(r.staff_id) ?? []), { ...r, day_rate: Number(r.day_rate) }])
    return m
  }, [data])
}

/** Admin, HR and operations put another rate on file for a worker. */
export async function setOtherRate(staffId: string, trade: string, rate: number) {
  const { error } = await supabase.rpc('worker_set_other_rate', { p_staff: staffId, p_trade: trade, p_rate: rate })
  if (error) throw error
}

/** What a day is paid at: the rate of the trade it's paid as, or the worker's own. */
export function rateForDay(others: OtherRates, staffId: string, own: number | null, paidAs: string | null | undefined, savedRate?: number | null) {
  if (!paidAs) return own
  return others.get(staffId)?.find(o => o.trade_tag === paidAs)?.day_rate ?? (savedRate ? Number(savedRate) : own)
}

export function rateMessage(name: string, r: SetRateResult) {
  const n = Number(r.rate).toLocaleString()
  if (r.status === 'requested') return `Raise to ${n} a day asked for ${name} — admin or operations approve it. Until then they're paid the standard ${Number(r.standard).toLocaleString()}.`
  if (r.status === 'approved') return `${name}: ${n} a day (raise approved)`
  if (r.status === 'standard') return `${name} is back on the standard ${n} a day`
  return `${name}: ${n} a day`
}

export const RATE_QUERY_KEYS = ['worker-other-rates', 'labour-rate-raises', 'labour-trade-rates', 'labour-pm-workers', 'labour-casual-workers', 'labour-day', 'labour-pay-weeks', 'worker-register']
