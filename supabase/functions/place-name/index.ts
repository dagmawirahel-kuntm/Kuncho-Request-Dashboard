// place-name: the name of the spot a phone is at, in words (572), so a trip
// point no saved place covers never shows as map numbers.
//
//   POST {lat, lng}  → {label, source}   signed-in callers only
//
// Google's reverse geocoding when GOOGLE_MAPS_KEY is set (an edge function
// secret, kept out of the browser), else OpenStreetMap. Every answer is kept
// in geo_area_cache, so a spot is looked up once, ever — Kuncho stays far
// inside Google's free monthly allowance.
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

const joinParts = (parts: (string | null | undefined)[]) => {
  const seen = new Set<string>()
  const out = parts.filter((p): p is string => !!p && !/unnamed road/i.test(p) && !seen.has(p.toLowerCase()) && !!seen.add(p.toLowerCase()))
  return out.length ? out.join(', ').slice(0, 120) : null
}

async function fromGoogle(lat: number, lng: number): Promise<string | null> {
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
  const spot = find('point_of_interest', 'establishment', 'premise') ?? find('route')
  const area = find('neighborhood') ?? find('sublocality_level_1', 'sublocality') ?? find('administrative_area_level_3') ?? find('locality')
  return joinParts([spot, area])
}

async function fromOsm(lat: number, lng: number): Promise<string | null> {
  const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=17&addressdetails=1&lat=${lat}&lon=${lng}`,
    { headers: { 'Accept-Language': 'en', 'User-Agent': 'KunchoOS/1.0 (trip place names)' } })
  if (!res.ok) throw new Error(`OpenStreetMap answered ${res.status}`)
  const j = await res.json() as { name?: string; address?: Record<string, string> }
  const a = j.address ?? {}
  return joinParts([j.name || a.amenity || a.shop || a.building || a.road,
    a.neighbourhood || a.quarter || a.suburb || a.city_district || a.town || a.city])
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

  let label: string | null = null, source = 'none', problem: string | null = null
  if (GOOGLE_KEY) {
    try { label = await fromGoogle(rlat, rlng); source = 'google' } catch (e) { problem = String((e as Error).message ?? e) }
  }
  if (!label) {
    try { const l = await fromOsm(rlat, rlng); if (l) { label = l; source = 'openstreetmap' } } catch (e) { problem = problem ?? String((e as Error).message ?? e) }
  }
  if (label) await db.from('geo_area_cache').upsert({ key, lat: rlat, lng: rlng, label, source })
  return json({ label, source, problem })
})
