// What is in the tank, guessed from odometer readings (fill-ups and the
// driver's home check-ins, migration 596) and the litres put in.
//
// Each fill-up is taken to fill the tank (capped at the tank's size, so a
// partial fill still lands right if the tank was low). A gauge reading from
// the driver resets the level to what the gauge says. Between readings the
// level drops by km driven ÷ km per litre. Km per litre is the vehicle's own
// fill-to-fill figure when the fill-ups have odometer readings, otherwise a
// typical figure for its type. If nothing has been read for a while, the
// odometer is carried forward at the vehicle's usual km a day.

import type { Vehicle } from '@/types/database'

export type OdometerPoint = {
  vehicle_id: string
  at: string
  /** fill: a fuel fill-up; left_home / parked_home: the driver's check-ins; gauge: a fuel-gauge reading */
  source: 'fill' | 'left_home' | 'parked_home' | 'gauge'
  odometer_km: number | null
  fuel_liters: number | null
  staff_id: string | null
  note?: string | null
  /** On a left_home check-in: the driver said the km since parking were a work run */
  overnight_work?: boolean | null
}

export const isCheckIn = (p: Pick<OdometerPoint, 'source'>) => p.source === 'left_home' || p.source === 'parked_home'

export type FuelEstimate = {
  tankLiters: number
  litres: number
  percent: number
  kmLeft: number
  kmPerLitre: number
  /** 'measured': from this vehicle's fill-ups; 'typical': a usual figure for its type */
  kmplSource: 'measured' | 'typical'
  kmplSamples: number
  odometerNow: number
  /** True when the odometer was carried forward at the usual km a day */
  projected: boolean
  lastReadingAt: string
  lastFillAt: string
  kmSinceFill: number
  dailyKm: number | null
  /** When it should reach the reserve (15% of the tank); null if the daily km is unknown */
  fillDueAt: Date | null
  fillDueDays: number | null
  low: boolean
}

// Believable km per litre by type: [lowest, highest, typical].
const KMPL_BAND: Record<Vehicle['vehicle_type'], [number, number, number]> = {
  truck: [2, 12, 4],
  pickup: [4, 18, 8],
  van: [4, 18, 8],
  motorbike: [15, 70, 35],
  other: [3, 25, 8],
}
export const RESERVE_SHARE = 0.15
const DAY = 86_400_000

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Odometer readings oldest first, without the ones that go backwards (typos). */
export function cleanReadings(points: OdometerPoint[]) {
  const out: (OdometerPoint & { odometer_km: number })[] = []
  let top = -Infinity
  for (const p of [...points].sort((a, b) => a.at.localeCompare(b.at))) {
    const km = p.odometer_km == null ? null : Number(p.odometer_km)
    if (km == null || Number.isNaN(km)) continue
    if (km < top - 1) continue
    top = Math.max(top, km)
    out.push({ ...p, odometer_km: km })
  }
  return out
}

/** The last reading the app has, for "last reading was …" checks. */
export function lastOdometer(points: OdometerPoint[]) {
  const r = cleanReadings(points)
  return r.length ? r[r.length - 1] : null
}

/** Usual km a day, from readings in the last 30 days (60 or 120 if those have too few). */
export function dailyKm(points: OdometerPoint[], now = new Date()) {
  const r = cleanReadings(points)
  for (const days of [30, 60, 120]) {
    const recent = r.filter(p => now.getTime() - new Date(p.at).getTime() <= days * DAY)
    if (recent.length < 2) continue
    const a = recent[0], b = recent[recent.length - 1]
    const span = (new Date(b.at).getTime() - new Date(a.at).getTime()) / DAY
    if (span >= 2) return Math.max(0, (b.odometer_km - a.odometer_km) / span)
  }
  return null
}

export function kmPerLitre(points: OdometerPoint[], type: Vehicle['vehicle_type']) {
  const [lo, hi, typical] = KMPL_BAND[type] ?? KMPL_BAND.other
  const fills = cleanReadings(points).filter(p => p.source === 'fill')
  const samples: number[] = []
  for (let i = 1; i < fills.length; i++) {
    const litres = Number(fills[i].fuel_liters ?? 0)
    if (litres <= 0) continue
    const k = (fills[i].odometer_km - fills[i - 1].odometer_km) / litres
    if (k >= lo && k <= hi) samples.push(k)
  }
  const last = samples.slice(-8)
  return last.length
    ? { kmpl: median(last), source: 'measured' as const, samples: last.length }
    : { kmpl: typical, source: 'typical' as const, samples: 0 }
}

export function estimateFuel(
  points: OdometerPoint[],
  vehicle: Pick<Vehicle, 'fuel_tank_liters' | 'vehicle_type' | 'energy_type'>,
  now = new Date(),
): FuelEstimate | null {
  const tank = Number(vehicle.fuel_tank_liters ?? 0)
  if (vehicle.energy_type !== 'fuel' || !(tank > 0)) return null
  const sorted = [...points].sort((a, b) => a.at.localeCompare(b.at))
  const isAnchor = (p: OdometerPoint) => (p.source === 'fill' || p.source === 'gauge') && Number(p.fuel_liters ?? 0) > 0
  const firstFill = sorted.findIndex(isAnchor)
  if (firstFill < 0) return null

  const { kmpl, source, samples } = kmPerLitre(points, vehicle.vehicle_type)
  let level = sorted[firstFill].source === 'gauge' ? Math.min(tank, Number(sorted[firstFill].fuel_liters)) : tank
  let lastOdo: number | null = null
  let top = -Infinity
  let lastReadingAt = sorted[firstFill].at
  let lastFillAt = sorted[firstFill].at
  let odoAtFill: number | null = null

  for (let i = firstFill; i < sorted.length; i++) {
    const p = sorted[i]
    const raw = p.odometer_km == null ? null : Number(p.odometer_km)
    const km = raw != null && !Number.isNaN(raw) && raw >= top - 1 ? raw : null
    if (km != null) {
      if (lastOdo != null && km > lastOdo) level = Math.max(0, level - (km - lastOdo) / kmpl)
      lastOdo = km
      top = Math.max(top, km)
      lastReadingAt = p.at
    }
    if (p.source === 'fill') {
      const litres = Number(p.fuel_liters ?? 0)
      if (i !== firstFill && litres > 0) level = Math.min(tank, level + litres)
      lastFillAt = p.at
      odoAtFill = km ?? lastOdo
    } else if (p.source === 'gauge' && p.fuel_liters != null) {
      level = Math.min(tank, Math.max(0, Number(p.fuel_liters)))
    }
  }

  const perDay = dailyKm(points, now)
  let odometerNow = lastOdo ?? 0
  let projected = false
  const sinceHours = (now.getTime() - new Date(lastReadingAt).getTime()) / 3_600_000
  if (lastOdo != null && perDay != null && perDay > 0 && sinceHours > 12) {
    const extra = Math.min(perDay * (sinceHours / 24), level * kmpl)
    level = Math.max(0, level - extra / kmpl)
    odometerNow = Math.round(lastOdo + extra)
    projected = true
  }

  const reserve = tank * RESERVE_SHARE
  let fillDueDays: number | null = null
  if (level <= reserve) fillDueDays = 0
  else if (perDay != null && perDay > 0) fillDueDays = ((level - reserve) * kmpl) / perDay

  return {
    tankLiters: tank,
    litres: level,
    percent: Math.round((level / tank) * 100),
    kmLeft: Math.round(level * kmpl),
    kmPerLitre: kmpl,
    kmplSource: source,
    kmplSamples: samples,
    odometerNow,
    projected,
    lastReadingAt,
    lastFillAt,
    kmSinceFill: odoAtFill != null ? Math.max(0, odometerNow - odoAtFill) : 0,
    dailyKm: perDay,
    fillDueAt: fillDueDays != null ? new Date(now.getTime() + fillDueDays * DAY) : null,
    fillDueDays,
    low: level / tank <= 0.25,
  }
}

/** "today", "tomorrow", "Mon 15 Dec" */
export function dueText(e: Pick<FuelEstimate, 'fillDueAt' | 'fillDueDays'>, now = new Date()) {
  if (e.fillDueDays == null || !e.fillDueAt) return null
  if (e.fillDueDays <= 0) return 'now'
  const d = e.fillDueAt
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
    - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / DAY)
  if (days <= 0) return 'today'
  if (days === 1) return 'tomorrow'
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}

/** Where the vehicle is now, from the latest home check-in. */
export function homeState(points: OdometerPoint[]) {
  const last = points.filter(isCheckIn).sort((a, b) => b.at.localeCompare(a.at))[0]
  return last ? { kind: last.source as 'left_home' | 'parked_home', at: last.at, odometer_km: last.odometer_km, staff_id: last.staff_id } : null
}

/** Kilometres between parking at home and leaving next time, where it moved. */
export function overnightMoves(points: OdometerPoint[], minKm = 3) {
  const homes = points.filter(isCheckIn).sort((a, b) => a.at.localeCompare(b.at))
  const out: { parkedAt: string; leftAt: string; km: number; work: boolean; note: string | null }[] = []
  for (let i = 1; i < homes.length; i++) {
    const a = homes[i - 1], b = homes[i]
    if (a.source === 'parked_home' && b.source === 'left_home' && a.odometer_km != null && b.odometer_km != null) {
      const km = Number(b.odometer_km) - Number(a.odometer_km)
      if (km >= minKm) out.push({ parkedAt: a.at, leftAt: b.at, km, work: !!b.overnight_work, note: b.note ?? null })
    }
  }
  return out
}

/** Overnight moves in the last `days` days. */
export function recentOvernightMoves(points: OdometerPoint[], days = 30, now = new Date()) {
  return overnightMoves(points).filter(m => now.getTime() - new Date(m.leftAt).getTime() < days * DAY)
}

/** A tank level in words, for drivers: no litres to argue over. */
export function roughLevel(percent: number) {
  if (percent >= 88) return { label: 'Full', tank: 'Full tank', quarters: 4 }
  if (percent >= 63) return { label: 'About ¾', tank: 'About ¾ of a tank', quarters: 3 }
  if (percent >= 38) return { label: 'About half', tank: 'About half a tank', quarters: 2 }
  if (percent >= 18) return { label: 'About ¼', tank: 'About ¼ of a tank', quarters: 1 }
  return { label: 'Low', tank: 'Running low', quarters: 0 }
}

/** The gauge positions a driver can pick, as a share of the tank. */
export const GAUGE_CHOICES = [
  { label: 'Full', share: 1 },
  { label: '¾', share: 0.75 },
  { label: '½', share: 0.5 },
  { label: '¼', share: 0.25 },
  { label: 'Nearly empty', share: 0.08 },
] as const
