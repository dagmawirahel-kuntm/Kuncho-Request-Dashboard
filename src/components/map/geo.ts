// Free map services the map uses, and the default centre.
import { supabase } from '@/lib/supabase'

export const ADDIS: [number, number] = [9.0108, 38.7613]

// ── Free lookups (OpenStreetMap) ─────────────────────────────────────
export interface PlaceHit { name: string; detail: string; lat: number; lng: number }

/** Find a place by name with Nominatim — one search per click, never per keystroke. */
export async function searchPlaces(q: string): Promise<PlaceHit[]> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=et&viewbox=38.60,9.15,38.95,8.80&q=${encodeURIComponent(q)}`
  const res = await fetch(url, { headers: { 'Accept-Language': 'en' } })
  if (!res.ok) throw new Error('Place search is busy — try again in a moment')
  const rows = await res.json() as { display_name: string; name?: string; lat: string; lon: string }[]
  return rows.map(r => ({ name: r.name || r.display_name.split(',')[0], detail: r.display_name, lat: Number(r.lat), lng: Number(r.lon) }))
}

// The area a point is in, in words ("Merkato, Addis Ketema"), so a spot no
// saved place covers never shows as numbers (571). The place-name function
// asks Google (572) — or OpenStreetMap when no Google key is set — and keeps
// every answer, so each spot is looked up once. Straight to OpenStreetMap
// if the function can't be reached.
const areaCache = new Map<string, string | null>()
export async function areaName(lat: number, lng: number): Promise<string | null> {
  const key = `${lat.toFixed(4)},${lng.toFixed(4)}`
  if (areaCache.has(key)) return areaCache.get(key) ?? null
  let label: string | null = null
  try {
    const { data, error } = await supabase.functions.invoke('place-name', { body: { lat, lng } })
    if (error) throw error
    label = (data as { label?: string | null } | null)?.label ?? null
  } catch {
    label = await osmAreaName(lat, lng)
  }
  areaCache.set(key, label)
  return label
}

async function osmAreaName(lat: number, lng: number): Promise<string | null> {
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&addressdetails=1&lat=${lat}&lon=${lng}`,
      { headers: { 'Accept-Language': 'en' } })
    if (!res.ok) return null
    const j = await res.json() as { name?: string; address?: Record<string, string> }
    const a = j.address ?? {}
    const spot = j.name || a.amenity || a.shop || a.building || a.road
    const area = a.neighbourhood || a.quarter || a.suburb || a.city_district || a.town || a.city
    const parts = [spot, area].filter((x, i, all): x is string => !!x && all.indexOf(x) === i)
    return parts.length ? parts.join(', ').slice(0, 120) : null
  } catch {
    return null
  }
}

/** Road distance and time between two points, from the public OSRM router. */
export async function roadRoute(from: [number, number], to: [number, number], withPath = false) {
  const url = `https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=${withPath ? 'full&geometries=geojson' : 'false'}`
  const res = await fetch(url)
  if (!res.ok) throw new Error('Road routing is busy — try again in a moment')
  const j = await res.json() as { routes?: { distance: number; duration: number; geometry?: { coordinates: [number, number][] } }[] }
  const r = j.routes?.[0]
  if (!r) return null
  return { km: Math.round(r.distance / 100) / 10, minutes: Math.round(r.duration / 60), path: r.geometry?.coordinates }
}
