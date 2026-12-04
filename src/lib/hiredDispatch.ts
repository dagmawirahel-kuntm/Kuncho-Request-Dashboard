// Hired trucks booked like a ride app (565). Dispatch sets the fare from the
// estimator and offers the trip to a few ranked drivers by link; the first to
// accept gets it. The driver's trip link records each step and closes with the
// requester's four-digit handover code.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { HIRED_CLASS_LABEL } from '@/lib/transport'

export interface Quote {
  class: string | null
  km: number | null
  estimate: number | null
  low: number | null
  high: number | null
  confidence: string | null
  jobs: number | null
  quoted: number | null
  options: { option: string; estimate: number | null }[] | null
}

export interface Candidate {
  driver_id: string
  name: string
  phone: string | null
  plate: string | null
  vehicle_class: string | null
  payout_method: string | null
  trips: number
  last_trip: string | null
  price_ratio: number | null
  driver_estimate: number | null
  rating: number | null
  ratings: number
  offers: number
  accepted: number
  declined: number
  busy: boolean
  already_offered: boolean
  base_name: string | null      // where he waits for work (566)
  base_km: number | null        // from there to the pickup, straight line
  vendor_trips: number          // trips with this job's vendor
  vendor_regular: boolean
  score: number
  tier: 'A' | 'B' | 'C'
}

export interface Offer {
  id: string
  job_id: string
  driver_id: string
  token: string
  round: number
  fare: number
  counter_fare: number | null
  status: 'offered' | 'accepted' | 'declined' | 'countered' | 'lost' | 'refused'
  sent_at: string
  expires_at: string
  seen_at: string | null
  responded_at: string | null
  transport_drivers: { full_name: string; phone: string | null; plate_number: string | null } | null
}

/** Up to this much over the offered fare is accepted at once; more waits for dispatch. */
export const COUNTER_AUTO = 1.2
/** Minutes a round of offers has before dispatch is nudged to offer it to the next drivers. */
export const ROUND_MINUTES = 10

export const classLabel = (c: string | null | undefined) => (c ? HIRED_CLASS_LABEL[c] ?? c : 'Any size')

export function useDispatchQuote(jobId: string | null, cls: string | null) {
  return useQuery({
    queryKey: ['dispatch-quote', jobId, cls],
    enabled: !!jobId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('dispatch_quote', { p_job: jobId!, p_class: cls })
      if (error) throw error
      return data as Quote
    },
  })
}

export function useCandidates(jobId: string | null, cls: string | null) {
  return useQuery({
    queryKey: ['dispatch-candidates', jobId, cls],
    enabled: !!jobId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('dispatch_candidates', { p_job: jobId!, p_class: cls })
      if (error) throw error
      return (data ?? []) as Candidate[]
    },
  })
}

/** Offers still waiting on a driver or on dispatch, and this job's history. */
export function useOffers(jobId?: string) {
  return useQuery({
    queryKey: ['transport-offers', jobId ?? 'open'],
    refetchInterval: 20_000,
    queryFn: async () => {
      let q = supabase.from('transport_offers').select('*, transport_drivers(full_name, phone, plate_number)').order('sent_at', { ascending: false })
      q = jobId ? q.eq('job_id', jobId) : q.in('status', ['offered', 'countered'])
      const { data, error } = await q
      if (error) throw error
      return (data ?? []) as Offer[]
    },
  })
}

export function useOffersRefresh() {
  const qc = useQueryClient()
  return () => {
    for (const k of ['transport-offers', 'dispatch-candidates', 'dispatch-quote', 'dispatch-board', 'transport-request', 'transportation-requests']) qc.invalidateQueries({ queryKey: [k] })
  }
}

export const offerUrl = (token: string) => `${window.location.origin}/offer/${token}`

/** The words that go with an offer link, in English and Amharic. */
export function offerMessage(name: string | null, route: string, fare: number, token: string) {
  return [
    `${name ? `${name}, ` : ''}a trip for you / ስራ አለ: ${route}`,
    `${fare.toLocaleString('en-US')} ETB. First to accept takes it / ቀድሞ የተቀበለ ይወስዳል.`,
    offerUrl(token),
  ].join('\n')
}

export const OFFER_STATUS: Record<Offer['status'], { label: string; tone: string }> = {
  offered: { label: 'waiting', tone: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300' },
  accepted: { label: 'took it', tone: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  declined: { label: 'said no', tone: 'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-300' },
  countered: { label: 'asks more', tone: 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  lost: { label: 'too late', tone: 'bg-slate-50 text-slate-400 dark:bg-slate-800 dark:text-slate-500' },
  refused: { label: 'price refused', tone: 'bg-slate-50 text-slate-400 dark:bg-slate-800 dark:text-slate-500' },
}

/** How a driver's past prices sit against the going rate. */
export function priceWord(ratio: number | null) {
  if (ratio == null) return null
  if (ratio <= 0.9) return { label: 'cheaper', tone: 'text-emerald-600 dark:text-emerald-400' }
  if (ratio <= 1.1) return { label: 'usual price', tone: 'text-slate-500' }
  return { label: 'dearer', tone: 'text-amber-600 dark:text-amber-400' }
}

export interface Stand { id: string; name: string; area: string | null; kind: 'stand' | 'market' }

/** Truck stands and market areas a driver can wait at (566). */
export function useStands() {
  return useQuery({
    queryKey: ['transport-stands'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('transport_stand_options')
      if (error) throw error
      return (data ?? []) as Stand[]
    },
  })
}

export interface StandCoverage { stand_id: string | null; stand: string; area: string | null; kind: string | null; pickups: number; avg_fare: number | null; drivers: number; drivers_with_phone: number }

/** Hired pickups around each stand against the drivers based there. */
export function useStandCoverage(days = 90) {
  return useQuery({
    queryKey: ['transport-stand-coverage', days],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('transport_stand_coverage', { p_days: days })
      if (error) throw error
      return (data ?? []) as StandCoverage[]
    },
  })
}

export const birr = (n: number | null | undefined) => (n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }))
