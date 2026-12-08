import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { areaName } from '@/components/map/geo'

// Our own vehicles' trips start and end where the vehicle really is (563):
// the phone's location is required, and it snaps to the nearest saved place.

export type TripPurpose = 'site' | 'purchase' | 'office' | 'staff' | 'fuel' | 'garage'
export const TRIP_PURPOSES: { id: TripPurpose; label: string; hint: string }[] = [
  { id: 'site', label: 'To or from a site', hint: 'Materials, tools or people for a project' },
  { id: 'purchase', label: 'Buying / collecting', hint: 'Picking up from a vendor or the market' },
  { id: 'office', label: 'Office errand', hint: 'Documents, bank, office business' },
  { id: 'staff', label: 'Carrying staff', hint: 'Taking people to or from work' },
  { id: 'fuel', label: 'Fuel', hint: 'To the fuel station' },
  { id: 'garage', label: 'Garage / repair', hint: 'Service, repair or inspection' },
]
export const PURPOSE_LABEL: Record<string, string> = Object.fromEntries(TRIP_PURPOSES.map(p => [p.id, p.label]))

/** A saved place is "here" within this many metres (the server uses the same). */
export const HERE_M = 300

export type GeoFix =
  | { state: 'locating' }
  | { state: 'ok'; lat: number; lng: number; accuracy: number }
  | { state: 'denied' | 'unavailable' | 'error'; message: string }

/** The phone's position, asked for once on open, again on retry(). */
export function useGeoFix() {
  const can = typeof navigator !== 'undefined' && 'geolocation' in navigator
  const [fix, setFix] = useState<GeoFix>(() => can ? { state: 'locating' } : { state: 'unavailable', message: 'This phone or browser can’t share its location.' })
  const alive = useRef(true)
  const request = useCallback(() => {
    navigator.geolocation.getCurrentPosition(
      p => { if (alive.current) setFix({ state: 'ok', lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }) },
      e => {
        if (!alive.current) return
        if (e.code === e.PERMISSION_DENIED) setFix({ state: 'denied', message: 'Location is off for Kuncho. Allow it in the browser’s site settings, then try again.' })
        else if (e.code === e.TIMEOUT) setFix({ state: 'error', message: 'Couldn’t get a fix in time. Step outside or near a window and try again.' })
        else setFix({ state: 'error', message: 'Couldn’t read the location. Try again.' })
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
    )
  }, [])
  useEffect(() => {
    alive.current = true
    if (can) request()
    return () => { alive.current = false }
  }, [can, request])
  const retry = useCallback(() => { if (!can) return; setFix({ state: 'locating' }); request() }, [can, request])
  return { fix, retry }
}

export type PlaceAt = { place_id: string; place_name: string; project_id: string | null; distance_m: number }

/** The nearest saved place to a fix (however far — "here" is within HERE_M). */
export function usePlaceAt(fix: GeoFix) {
  const lat = fix.state === 'ok' ? Math.round(fix.lat * 1e5) / 1e5 : null
  const lng = fix.state === 'ok' ? Math.round(fix.lng * 1e5) / 1e5 : null
  return useQuery({
    queryKey: ['fleet-place-at', lat, lng],
    enabled: lat != null && lng != null,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fleet_place_at', { p_lat: lat, p_lng: lng })
      if (error) throw error
      return ((data ?? [])[0] ?? null) as PlaceAt | null
    },
  })
}

/** What a spot could be (571): the job's vendor, site or planned place, then saved places nearby. */
export type PlaceChoice = {
  kind: 'job_vendor' | 'job_site' | 'job_place' | 'nearby'
  ref_id: string; location_id: string | null; label: string; detail: string | null
  distance_m: number | null; fits: boolean
}

export function usePlaceChoices(job: string | null, fix: GeoFix) {
  const lat = fix.state === 'ok' ? Math.round(fix.lat * 1e5) / 1e5 : null
  const lng = fix.state === 'ok' ? Math.round(fix.lng * 1e5) / 1e5 : null
  return useQuery({
    queryKey: ['fleet-place-choices', job, lat, lng],
    enabled: lat != null && lng != null,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fleet_place_choices', { p_job: job, p_lat: lat, p_lng: lng })
      if (error) throw error
      return (data ?? []) as PlaceChoice[]
    },
  })
}

/** The area's name for a fix, from OpenStreetMap; null while unknown or offline. */
export function useAreaName(fix: GeoFix) {
  const lat = fix.state === 'ok' ? Math.round(fix.lat * 1e4) / 1e4 : null
  const lng = fix.state === 'ok' ? Math.round(fix.lng * 1e4) / 1e4 : null
  return useQuery({
    queryKey: ['area-name', lat, lng],
    enabled: lat != null && lng != null,
    staleTime: Infinity,
    retry: false,
    queryFn: () => areaName(lat!, lng!),
  })
}

/** The saved place for a job's vendor or site, made if it has none yet. */
export async function placeFor(c: PlaceChoice): Promise<string> {
  if (c.location_id) return c.location_id
  const { data, error } = await supabase.rpc('fleet_place_for', { p_kind: c.kind, p_id: c.ref_id })
  if (error) throw new Error(error.message)
  return data as string
}

/** Keep the area's name on a trip point no place names (best effort). */
export async function setTripArea(job: string, kind: 'start' | 'end', area: string | null | undefined) {
  if (!area) return
  await supabase.rpc('fleet_trip_set_area', { p_job: job, p_kind: kind, p_area: area })
}

export const distanceLabel = (m: number) => m < 1000 ? `${m} m` : `${(m / 1000).toFixed(1)} km`

export async function startTrip(p: {
  vehicle: string | null; fix: Extract<GeoFix, { state: 'ok' }>; purpose: TripPurpose | null; project: string | null
  odometer: number | null; note: string; place: string | null; placeName: string; job?: string | null
  /** Battery % for an electric vehicle (573). */
  charge?: number | null
}) {
  const { data, error } = await supabase.rpc('fleet_trip_start', {
    p_vehicle: p.vehicle, p_lat: p.fix.lat, p_lng: p.fix.lng, p_accuracy: p.fix.accuracy, p_purpose: p.purpose,
    p_project: p.project, p_odometer: p.odometer, p_note: p.note.trim() || null,
    p_place: p.place, p_place_name: p.placeName.trim() || null, p_job: p.job ?? null, p_charge: p.charge ?? null,
  })
  if (error) throw new Error(error.message)
  return data as { request_id: string; place: string | null; vehicle: string }
}

export async function endTrip(p: {
  job: string; fix: Extract<GeoFix, { state: 'ok' }>; odometer: number | null; note: string; place: string | null; placeName: string
  charge?: number | null
}) {
  const { data, error } = await supabase.rpc('fleet_trip_end', {
    p_job: p.job, p_lat: p.fix.lat, p_lng: p.fix.lng, p_accuracy: p.fix.accuracy, p_odometer: p.odometer,
    p_note: p.note.trim() || null, p_place: p.place, p_place_name: p.placeName.trim() || null, p_project: null, p_charge: p.charge ?? null,
  })
  if (error) throw new Error(error.message)
  return data as { request_id: string; place: string | null; km: number | null; line_km: number | null; minutes: number | null; charge_used: number | null }
}

export async function discardTrip(job: string) {
  const { error } = await supabase.rpc('fleet_trip_discard', { p_job: job })
  if (error) throw new Error(error.message)
}

/** The start point of each trip, for "on a trip since". */
export function useTripStarts(ids: string[]) {
  return useQuery({
    queryKey: ['fleet-trip-starts', [...ids].sort().join(',')],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from('transport_trip_points').select('request_id, at, odometer_km, place_id, charge_percent').eq('kind', 'start').in('request_id', ids)
      if (error) throw error
      return new Map((data ?? []).map(r => [r.request_id as string, r as { request_id: string; at: string; odometer_km: number | null; place_id: string | null; charge_percent: number | null }]))
    },
  })
}

// ── The vehicle log (logistics) ──────────────────────────────────────────
export type LogTrip = {
  request_id: string; vehicle_id: string; vehicle: string; driver: string | null; name: string | null
  purpose: string | null; job_type: string | null; status: string; via: 'driver' | 'requested'; project_name: string | null
  started_at: string | null; ended_at: string | null
  start_place: string | null; start_lat: number | null; start_lng: number | null; start_odometer: number | null
  end_place: string | null; end_lat: number | null; end_lng: number | null; end_odometer: number | null
  km: number | null; line_km: number | null; located: boolean
  /** 573: electric vehicles carry the battery % at each end. */
  energy_type: 'fuel' | 'electric' | null; start_charge: number | null; end_charge: number | null
}
export type VehicleCheck = {
  vehicle_id: string; vehicle: string; driver: string | null; status: string
  odo_first: number | null; odo_last: number | null; odo_km: number | null
  trips: number; trips_located: number; trips_by_driver: number; open_trips: number
  recorded_km: number; unrecorded_km: number | null; fuel_litres: number | null; fuel_etb: number | null
  last_seen_at: string | null; last_seen_place: string | null
  // 573: an electric vehicle's battery over the period. Used = every drop
  // between one reading and the next; on trips = drops from start to end.
  energy_type: 'fuel' | 'electric' | null; charge_readings: number
  battery_used_pct: number | null; battery_trips_pct: number; unrecorded_battery_pct: number | null
  km_per_charge: number | null; last_charge: number | null; last_charge_at: string | null
}

/** Quick picks for a battery shown as bars rather than a number. */
export const CHARGE_PICKS = [
  { pct: 100, label: 'Full' }, { pct: 75, label: '¾' }, { pct: 50, label: '½' }, { pct: 25, label: '¼' }, { pct: 10, label: 'Low' },
]

export function useVehicleLog(from: string, to: string) {
  return useQuery({
    queryKey: ['fleet-vehicle-log', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fleet_vehicle_log', { p_from: from, p_to: to })
      if (error) throw error
      return (data ?? []) as LogTrip[]
    },
  })
}

export function useVehicleChecks(from: string, to: string, enabled = true) {
  return useQuery({
    queryKey: ['fleet-reconcile', from, to],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fleet_reconcile', { p_from: from, p_to: to })
      if (error) throw error
      return (data ?? []) as VehicleCheck[]
    },
  })
}

export const mapLink = (lat: number | null, lng: number | null) => lat != null && lng != null ? `https://www.google.com/maps?q=${lat},${lng}` : null

// ── 575: where each vehicle was last seen, and battery ends taken from the next reading ──
export type LastSeen = {
  vehicle_id: string; vehicle: string; driver: string | null; status: string; energy_type: 'fuel' | 'electric' | null
  at: string | null; lat: number | null; lng: number | null; place: string | null; on_trip: boolean; trip_name: string | null
}
export function useLastSeen(enabled = true) {
  return useQuery({
    queryKey: ['fleet-last-seen'],
    enabled,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fleet_last_seen')
      if (error) throw error
      return (data ?? []) as LastSeen[]
    },
  })
}
/** Trips whose end battery was missing and comes from the vehicle's next reading (no charge in between). */
export function useEstimatedBatteryEnds(from: string, to: string) {
  return useQuery({
    queryKey: ['fleet-battery-estimated', from, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fleet_battery_ends_estimated', { p_from: from, p_to: to })
      if (error) throw error
      return new Set(((data ?? []) as { request_id: string }[]).map(r => r.request_id))
    },
  })
}
