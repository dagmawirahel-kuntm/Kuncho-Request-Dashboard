// place-name: the name of the spot a phone is at, in words (572, 575), so a
// trip point no saved place covers never shows as map numbers.
//
//   POST {lat, lng}  → {label, source}   signed-in callers only
//
// The spot's own name when the map has one (a shop, a building); else the
// nearest landmark — "150 m from Bole Medhanialem, Bole" — since most streets
// in Addis have no name; a road name last. Google's reverse geocoding when
// GOOGLE_MAPS_KEY is set (an edge function secret), else OpenStreetMap;
// landmarks from OpenStreetMap's Overpass service. Every answer is kept in
// geo_area_cache, so a spot is looked up once, ever.
import { createClient } from 'npm:@supabase/supabase-js@2'

const SB_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const GOOGLE_KEY = Deno.env.get('GOOGLE_MAPS_KEY') ?? ''
const db = createClient(SB_URL, SERVICE_KEY, { auth: { persistSession: false } })

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

type Comp = { long_name: string; types: string[] }
type GResult = { address_components: Comp[]; types: string[] }
/** What a lookup knows: a named spot (a shop, a building), the road, and the area. */
type Parts = { spot: string | null; road: string | null; area: string | null }

const clean = (s: string | null | undefined) => (s && !/unnamed road/i.test(s) ? s.trim() || null : null)
const joinParts = (parts: (string | null | undefined)[]) => {
  const seen = new Set<string>()
  const out = parts.filter((p): p is string => !!p && !seen.has(p.toLowerCase()) && !!seen.add(p.toLowerCase()))
  return out.length ? out.join(', ').slice(0, 120) : null
}

async function fromGoogle(lat: number, lng: number): Promise<Parts | null> {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&language=en&key=${GOOGLE_KEY}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`Google answered ${res.status}`)
  const j = await res.json() as { status: string; results?: GResult[]; error_message?: string }
  if (j.status === 'ZERO_RESULTS') return null
  if (j.status !== 'OK') throw new Error(`Google: ${j.status}${j.error_message ? ` — ${j.error_message}` : ''}`)
  const results = (j.results ?? []).filter(r => !r.types.includes('plus_code'))
  const find = (...types: string[]) => {
    for (const r of results) for (const c of r.address_components) if (types.some(t => c.types.includes(t))) return c.long_name
    return null
  }
  return {
    spot: clean(find('point_of_interest', 'establishment', 'premise')),
    road: clean(find('route')),
    area: clean(find('neighborhood') ?? find('sublocality_level_1', 'sublocality') ?? find('administrative_area_level_3') ?? find('locality')),
  }
}

async function fromOsm(lat: number, lng: number): Promise<Parts | null> {
  const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=${lat}&lon=${lng}`,
    { headers: { 'Accept-Language': 'en', 'User-Agent': 'KunchoOS/1.0 (trip place names)' } })
  if (!res.ok) throw new Error(`OpenStreetMap answered ${res.status}`)
  const j = await res.json() as { name?: string; category?: string; addresstype?: string; address?: Record<string, string> }
  const a = j.address ?? {}
  const isRoad = j.category === 'highway' || j.addresstype === 'road'
  return {
    spot: clean(isRoad ? null : (j.name || a.amenity || a.shop || a.building || a.tourism)),
    road: clean(a.road ?? (isRoad ? j.name : null)),
    area: clean(a.neighbourhood || a.quarter || a.suburb || a.city_district || a.town || a.city),
  }
}

// Most streets in Addis have no name, and people give directions by
// landmark — so a spot no named place covers is named by the nearest
// landmark within 400 m (a church, mosque, school, hotel, bank, mall,
// square…): "150 m from Bole Medhanialem". From OpenStreetMap — its Overpass
// servers, else Photon — and, when those can't answer, the nearest of
// Kuncho's own saved places. Free, no key; each source gets a few seconds.
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']
const UA = { 'User-Agent': 'KunchoOS/1.0 (trip place names)' }
type Landmark = { name: string; m: number }
function metres(lat1: number, lng1: number, lat2: number, lng2: number) {
  const r = (d: number) => d * Math.PI / 180
  const dLat = r(lat2 - lat1), dLng = r(lng2 - lng1)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(dLng / 2) ** 2
  return 6371000 * 2 * Math.asin(Math.sqrt(h))
}
function nearest(lat: number, lng: number, list: { name?: string | null; lat: number; lng: number }[]): Landmark | null {
  let best: Landmark | null = null
  for (const x of list) {
    if (!x.name) continue
    const m = metres(lat, lng, x.lat, x.lng)
    if (m <= 400 && (!best || m < best.m)) best = { name: x.name.trim(), m }
  }
  return best
}
async function fromOverpass(lat: number, lng: number): Promise<Landmark | null | undefined> {
  const around = `(around:400,${lat},${lng})`
  const q = `[out:json][timeout:6];(` +
    `nwr${around}["name"]["amenity"~"^(place_of_worship|school|college|university|hospital|clinic|bank|fuel|marketplace|police|townhall|bus_station|cinema|theatre|embassy)$"];` +
    `nwr${around}["name"]["shop"~"^(mall|supermarket|department_store)$"];` +
    `nwr${around}["name"]["tourism"~"^(hotel|museum|attraction)$"];` +
    `nwr${around}["name"]["building"~"^(church|mosque|cathedral|hotel|commercial|retail|office|public)$"];` +
    `nwr${around}["name"]["place"~"^(square|neighbourhood|quarter)$"];` +
    `nwr${around}["name"]["leisure"~"^(park|stadium)$"];` +
    `);out center tags 60;`
  for (const url of OVERPASS) {
    try {
      const res = await fetch(url, { method: 'POST', body: `data=${encodeURIComponent(q)}`, signal: AbortSignal.timeout(6000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...UA } })
      if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) continue
      const j = await res.json() as { elements?: { lat?: number; lon?: number; center?: { lat: number; lon: number }; tags?: Record<string, string> }[] }
      return nearest(lat, lng, (j.elements ?? []).flatMap(el => {
        const p = el.center ?? (el.lat != null && el.lon != null ? { lat: el.lat, lon: el.lon } : null)
        return p ? [{ name: el.tags?.['name:en'] || el.tags?.name, lat: p.lat, lng: p.lon }] : []
      }))
    } catch { /* busy or down: the next server */ }
  }
  return undefined
}
const PHOTON_KEYS = new Set(['amenity', 'shop', 'tourism', 'leisure', 'building', 'place', 'historic', 'office'])
async function fromPhoton(lat: number, lng: number): Promise<Landmark | null | undefined> {
  try {
    const res = await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&limit=15&radius=0.4&lang=en`, { signal: AbortSignal.timeout(5000), headers: UA })
    if (!res.ok) return undefined
    const j = await res.json() as { features?: { geometry?: { coordinates?: [number, number] }; properties?: { name?: string; osm_key?: string } }[] }
    return nearest(lat, lng, (j.features ?? []).flatMap(f => {
      const c = f.geometry?.coordinates
      return c && PHOTON_KEYS.has(f.properties?.osm_key ?? '') ? [{ name: f.properties?.name, lat: c[1], lng: c[0] }] : []
    }))
  } catch { return undefined }
}
async function fromSavedPlaces(lat: number, lng: number): Promise<Landmark | null> {
  const d = 0.004
  const { data } = await db.from('locations').select('location_name, latitude, longitude')
    .gte('latitude', lat - d).lte('latitude', lat + d).gte('longitude', lng - d).lte('longitude', lng + d).neq('is_active', false)
  return nearest(lat, lng, (data ?? []).map(l => ({ name: l.location_name as string, lat: Number(l.latitude), lng: Number(l.longitude) })))
}
/** The landmark, and whether the map could be asked at all (if not, the answer isn't kept, so it's asked again next time). */
async function nearestLandmark(lat: number, lng: number): Promise<{ lm: Landmark | null; sure: boolean }> {
  const osm = await fromOverpass(lat, lng)
  if (osm) return { lm: osm, sure: true }
  const ph = osm === undefined ? await fromPhoton(lat, lng) : null
  if (ph) return { lm: ph, sure: true }
  return { lm: await fromSavedPlaces(lat, lng), sure: osm !== undefined || ph !== undefined }
}
function nearWords(l: { name: string; m: number }) {
  if (l.m < 60) return `At ${l.name}`
  const m = l.m < 200 ? Math.round(l.m / 10) * 10 : Math.round(l.m / 50) * 50
  return `${m} m from ${l.name}`
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405)

  // Signed-in people only (the platform checks the token; this checks it's a person).
  const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: who } = await db.auth.getUser(token)
  if (!who?.user) return json({ error: 'Not signed in' }, 401)

  let lat: number, lng: number
  try {
    const b = await req.json() as { lat?: unknown; lng?: unknown }
    lat = Number(b.lat); lng = Number(b.lng)
  } catch { return json({ error: 'Send {lat, lng}' }, 400) }
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return json({ error: 'Send {lat, lng}' }, 400)

  // About 11 m: the same spot is the same answer.
  const rlat = Math.round(lat * 1e4) / 1e4, rlng = Math.round(lng * 1e4) / 1e4
  const key = `${rlat.toFixed(4)},${rlng.toFixed(4)}`
  const { data: hit } = await db.from('geo_area_cache').select('label, source').eq('key', key).maybeSingle()
  if (hit) return json({ label: hit.label, source: hit.source, cached: true })

  let parts: Parts | null = null, source = 'none', problem: string | null = null
  if (GOOGLE_KEY) {
    try { parts = await fromGoogle(rlat, rlng); source = 'google' } catch (e) { problem = String((e as Error).message ?? e) }
  }
  if (!parts || (!parts.spot && !parts.road && !parts.area)) {
    try { const p = await fromOsm(rlat, rlng); if (p) { parts = p; source = 'openstreetmap' } } catch (e) { problem = problem ?? String((e as Error).message ?? e) }
  }
  // A named spot names itself; otherwise the nearest landmark; a road name last.
  let label: string | null = null, keep = true
  if (parts?.spot) label = joinParts([parts.spot, parts.area])
  else {
    const { lm, sure } = await nearestLandmark(rlat, rlng)
    keep = sure
    if (lm) { label = joinParts([nearWords(lm), parts?.area]); source = source === 'none' ? 'landmark' : `${source}+landmark` }
    else label = joinParts([parts?.road, parts?.area])
  }
  if (label && keep) await db.from('geo_area_cache').upsert({ key, lat: rlat, lng: rlng, label, source })
  return json({ label, source, problem })
})
