// Rides on Ride Plus (619): asked for and approved here, let through there,
// then the fare. The monthly bill is matched ride by ride.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { Tone } from '@/components/record/Record'

export type RideStatus = 'explain' | 'asked' | 'approved' | 'refused' | 'let_through' | 'riding' | 'arrived' | 'done' | 'cancelled'

export interface Ride {
  id: string; code: string
  rider_user_id: string | null; rider_name: string; rider_phone: string | null
  from_name: string | null; to_name: string | null; to_lat: number | null; to_lng: number | null
  project_id: string | null; office_errand: boolean; why: string | null; needed_at: string
  usual_low: number | null; usual_high: number | null
  status: RideStatus; unasked: boolean
  asked_at: string | null; decided_at: string | null; decided_by_name: string | null; decision_note: string | null
  requested_there_at: string | null; let_through_at: string | null; let_through_by_name: string | null
  got_in_at: string | null; in_place: string | null; in_lat: number | null; got_out_at: string | null; out_place: string | null; out_lat: number | null; off_m: number | null
  fare: number | null; paid_by: 'company' | 'cash' | null; receipt_url: string | null; fare_note: string | null; expense_id: string | null
  cancel_reason: string | null; created_at: string
  projects?: { project_name: string } | null
}
const SELECT = '*, projects:project_id(project_name)'

export const RIDE_STATUS: Record<RideStatus, { label: string; tone: Tone }> = {
  explain: { label: 'Say what it was for', tone: 'red' },
  asked: { label: 'Waiting for approval', tone: 'amber' },
  approved: { label: 'Approved', tone: 'blue' },
  refused: { label: 'Refused', tone: 'red' },
  let_through: { label: 'On its way', tone: 'blue' },
  riding: { label: 'On the road', tone: 'violet' },
  arrived: { label: 'Fare missing', tone: 'amber' },
  done: { label: 'Done', tone: 'green' },
  cancelled: { label: 'Not taken', tone: 'slate' },
}
/** These hold the next ride back until they are filled in. */
export const OWED: RideStatus[] = ['explain', 'let_through', 'riding', 'arrived']
export const OPEN: RideStatus[] = ['explain', 'asked', 'approved', 'let_through', 'riding', 'arrived']

export const chargedTo = (r: Pick<Ride, 'office_errand' | 'projects'>) => r.projects?.project_name?.trim() ?? (r.office_errand ? 'Office errand' : 'No project yet')
export const route = (r: Pick<Ride, 'from_name' | 'to_name'>) => `${r.from_name ?? 'Not said'} → ${r.to_name ?? 'Not said'}`
export const clock = (ts: string | null | undefined) => (ts ? new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Addis_Ababa' }) : '')
export const dayClock = (ts: string | null | undefined) => (ts ? new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Addis_Ababa' }) : '')
export const etb = (n: number | null | undefined) => (n == null ? '' : `ETB ${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`)
export const usualFare = (r: Pick<Ride, 'usual_low' | 'usual_high'>) =>
  r.usual_low == null || r.usual_high == null ? null : Number(r.usual_low) === Number(r.usual_high) ? etb(r.usual_low) : `${etb(r.usual_low)} to ${Number(r.usual_high).toLocaleString('en-US')}`

export function useMyRides() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ['rides', 'mine', user?.id],
    enabled: !!user,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('rides').select(SELECT).eq('rider_user_id', user!.id).order('created_at', { ascending: false }).limit(60)
      if (error) throw error
      return (data ?? []) as unknown as Ride[]
    },
  })
}
export function useRide(id: string | undefined) {
  return useQuery({
    queryKey: ['rides', 'one', id],
    enabled: !!id,
    refetchInterval: 20_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('rides').select(SELECT).eq('id', id!).maybeSingle()
      if (error) throw error
      return data as unknown as Ride | null
    },
  })
}
/** Everything still open, for the desk, plus the last week's closed ones. */
export function useDeskRides(enabled: boolean) {
  return useQuery({
    queryKey: ['rides', 'desk'],
    enabled,
    refetchInterval: 20_000,
    queryFn: async () => {
      const week = new Date(Date.now() - 7 * 86_400_000).toISOString()
      const { data, error } = await supabase.from('rides').select(SELECT).or(`status.in.(${OPEN.join(',')}),updated_at.gte.${week}`).order('created_at', { ascending: true }).limit(300)
      if (error) throw error
      return (data ?? []) as unknown as Ride[]
    },
  })
}

export function useRideRules() {
  const { hasRole } = useAuth()
  const { data, isLoading } = useQuery({
    queryKey: ['ride-settings'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data: d, error } = await supabase.from('ride_settings').select('desk_roles').maybeSingle()
      if (error) throw error
      return d as { desk_roles: string[] } | null
    },
  })
  const logistics = !!data?.desk_roles?.includes('logistics_officer')
  const desk = hasRole('admin') || (logistics && hasRole('logistics_officer'))
  return { desk, logistics, bills: desk || hasRole('finance', 'executive'), canBill: desk || hasRole('finance'), isLoading }
}

export interface RideHints {
  low: number | null; high: number | null; rides: number; km: number | null
  ours: { id: string; name: string; status: string; vehicle: string | null; driver: string | null; going_to: string | null }[]
}

/** The phone's place, read once when a button is tapped. Null when it can't be read. */
export function whereNow(): Promise<{ lat: number; lng: number } | null> {
  return new Promise(resolve => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) { resolve(null); return }
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 20_000 })
  })
}

// ── The monthly bill ─────────────────────────────────────────────────
export type LineState = 'matched' | 'explain' | 'explained' | 'left_out'
export interface RideBill { id: string; label: string; month: string | null; status: 'open' | 'sent'; billed_total: number | null; file_url: string | null; file_name: string | null; created_at: string; created_by_name: string | null; sent_at: string | null }
export interface RideLine {
  id: string; bill_id: string; line_no: number; ref: string | null; rider_name: string | null; phone: string | null; ride_at: string | null; has_time: boolean
  from_text: string | null; to_text: string | null; fare: number; ride_id: string | null; state: LineState; reason: 'not_asked' | 'fare' | 'place' | 'billed_before' | null
  rider_user_id: string | null; project_id: string | null; office_errand: boolean; note: string | null; asked_at: string | null; answered_by_name: string | null; expense_id: string | null
  rides?: { code: string; fare: number | null; to_name: string | null; out_place: string | null } | null
  projects?: { project_name: string } | null
}
export const LINE_SELECT = '*, rides:ride_id(code, fare, to_name, out_place), projects:project_id(project_name)'

export function lineProblem(l: RideLine): string {
  if (l.reason === 'fare') return `Billed ${etb(l.fare)}, they wrote ${etb(l.rides?.fare)}`
  if (l.reason === 'place') return `Ended somewhere other than ${l.rides?.to_name ?? 'the place approved'}`
  if (l.reason === 'billed_before') return 'Already on this or an earlier bill'
  return 'Never asked for here'
}

/** Rides on a bill that wait for me to say what they were. */
export function useMyRideLines() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ['ride-lines', 'mine', user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase.from('ride_bill_lines').select(LINE_SELECT).eq('rider_user_id', user!.id).eq('state', 'explain').not('asked_at', 'is', null).order('ride_at')
      if (error) throw error
      return ((data ?? []) as unknown as RideLine[]).map(l => ({ ...l, fare: Number(l.fare) }))
    },
  })
}
