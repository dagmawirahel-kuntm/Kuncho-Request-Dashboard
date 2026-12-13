/**
 * Catches quantities that are probably typed wrong on an order line — the
 * mistakes behind the order lines Market Trends flags ("asked for vs bought").
 *
 *  - The name carries a size like "60x120" and the quantity is that product
 *    (60 × 120 = 7200): it is the size, not how many.
 *  - The quantity is far above what this item is usually ordered in.
 *  - The quantity is huge for any line.
 */

export interface TypicalQty { median_qty: number; max_qty: number; lines: number }

export type QuantityWarning =
  | { kind: 'size'; size: string; product: number }
  | { kind: 'typical'; median: number; times: number }
  | { kind: 'huge' }

const SIZE_RE = /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)(?:\s*[x×*]\s*(\d+(?:\.\d+)?))?/gi

/** Above this many times the usual order, a line is worth a second look. */
export const TYPICAL_FACTOR = 20
export const HUGE_QTY = 100_000

/** Units where size × size really is the quantity (an area or a volume). */
const AREA_UNIT_RE = /^(m2|m²|sqm|sq\.?\s?m|m3|m³|cbm|ft2|sqft|karé|kare)$/i

export function quantityWarning(name: string, quantity: number, typical?: TypicalQty | null, unit?: string | null): QuantityWarning | null {
  if (!Number.isFinite(quantity) || quantity <= 0) return null

  const areaUnit = AREA_UNIT_RE.test((unit ?? '').trim())
  for (const m of areaUnit ? [] : name.matchAll(SIZE_RE)) {
    const parts = [m[1], m[2], m[3]].filter(Boolean).map(Number)
    if (parts.length < 2 || parts.some(p => !(p > 0))) continue
    const pairs = parts.length === 3 ? [parts[0] * parts[1], parts[1] * parts[2], parts[0] * parts[2], parts[0] * parts[1] * parts[2]] : [parts[0] * parts[1]]
    const product = pairs.find(p => p >= 4 && Math.abs(p - quantity) / p < 0.01)
    if (product != null) return { kind: 'size', size: m[0].replace(/\s+/g, ''), product }
  }

  if (typical && typical.lines >= 3 && typical.median_qty > 0) {
    const times = quantity / typical.median_qty
    if (times > TYPICAL_FACTOR && quantity > typical.max_qty) return { kind: 'typical', median: typical.median_qty, times }
  }

  if (quantity >= HUGE_QTY) return { kind: 'huge' }
  return null
}
