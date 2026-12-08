import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// A buyer's driver for the day (575). The buyer names the driver at the
// first collection with no fare; later collections that day join him. The
// evening close prices the day the way drivers charge: pickups close
// together are one trip, each further area an agreed extra.

export interface DayStop {
  trip_id: string; name: string | null; bundle_code: string | null; vendor: string | null; project: string | null
  lat: number | null; lng: number | null; place: string | null; amount: number | null; seq: number | null
  expense_id: string | null; at: string
  first_usual: number | null; extra_usual: number | null; basis: string | null
}
export interface DayArea { seq: number; area_name: string; kind: 'first' | 'extra'; amount: number; usual: number | null; flagged: boolean; note: string | null }
export interface DriverDay {
  id: string; code: string; day: string; status: 'open' | 'closed'; total: number | null; closed_at: string | null; batch_payment_id: string | null
  driver: { id: string; name: string; phone: string | null; plate: string | null; payout_method: string | null }
  stops: DayStop[]; areas: DayArea[]
}
export interface DayCandidate {
  driver_id: string; name: string; phone: string | null; plate: string | null; payout_method: string | null
  why: string | null; mine: number; vendor_trips: number; near_m: number | null; usual: number | null
  today_with: string | null; today_mine: boolean
}
export interface Unrecorded { grn_id: string; bundle_id: string; bundle_code: string | null; vendor: string | null; project: string | null; received_at: string }

/** Open days, and today's (closed ones too). */
export function useDriverDays() {
  return useQuery({
    queryKey: ['driver-days'],
    staleTime: 15_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('driver_days_for', { p_day: null })
      if (error) throw error
      return (data ?? []) as DriverDay[]
    },
  })
}

/** Drivers ranked for this pickup: the buyer's own, the vendor's regulars, those based nearby. */
export function useDayCandidates(vendorId: string | null | undefined, enabled = true) {
  return useQuery({
    queryKey: ['driver-day-candidates', vendorId ?? null],
    enabled,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('driver_day_candidates', { p_vendor: vendorId ?? null })
      if (error) throw error
      return (data ?? []) as DayCandidate[]
    },
  })
}

export function useUnrecorded(enabled = true) {
  return useQuery({
    queryKey: ['driver-day-unrecorded'],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('driver_day_unrecorded', { p_day: null })
      if (error) throw error
      return (data ?? []) as Unrecorded[]
    },
  })
}

export function useDriverDaysRefresh() {
  const qc = useQueryClient()
  return () => {
    for (const k of ['driver-days', 'driver-day-unrecorded', 'driver-day-candidates', 'transportation']) qc.invalidateQueries({ queryKey: [k] })
  }
}

export async function addCollectionToDay(day: string, grn: string) {
  const { error } = await supabase.rpc('driver_day_add_collection', { p_day: day, p_grn: grn })
  if (error) throw new Error(error.message)
}
export async function removeTripFromDay(trip: string) {
  const { error } = await supabase.rpc('driver_day_remove_trip', { p_trip: trip })
  if (error) throw new Error(error.message)
}
export interface CloseArea { area_name: string; kind: 'first' | 'extra'; amount: number; note?: string; lat: number | null; lng: number | null; trips: string[] }
export async function closeDay(day: string, areas: CloseArea[], note: string) {
  const { data, error } = await supabase.rpc('driver_day_close', { p_day: day, p_areas: areas, p_note: note.trim() || null })
  if (error) throw new Error(error.message)
  return data as { code: string; total: number; requests: number; batch_payment_id: string | null; flagged: number }
}

const R = 6371000
const rad = (d: number) => d * Math.PI / 180
export function metres(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

/** Pickups within 1.5 km of a group's first stop share it; the rest start their own. Group index per stop. */
export const SAME_AREA_M = 1500
export function groupStops(stops: DayStop[]): number[] {
  const firsts: DayStop[] = []
  return stops.map(s => {
    if (s.lat != null && s.lng != null) {
      const g = firsts.findIndex(f => f.lat != null && f.lng != null && metres({ lat: f.lat, lng: f.lng }, { lat: s.lat!, lng: s.lng! }) <= SAME_AREA_M)
      if (g >= 0) return g
    }
    firsts.push(s)
    return firsts.length - 1
  })
}

export const etb = (n: number | null | undefined) => n == null ? '—' : `${Math.round(Number(n)).toLocaleString('en-US')} ETB`
