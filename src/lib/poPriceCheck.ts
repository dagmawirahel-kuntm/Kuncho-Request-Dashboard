import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// A purchase order line against the best price paid for the same item in the
// last 180 days (v_vendor_price_compare: items bought from two suppliers or
// more). Only compared when the units match, so a pack and a piece are never
// set against each other.

export type PriceCompareRow = {
  stock_item_id: string; variant_id: string | null; unit: string | null
  vendors: number; buys: number
  best_price: number | null; best_vendor_id: string | null; best_vendor_name: string | null; best_at: string | null
}

export function usePriceCompare(enabled = true) {
  return useQuery({
    queryKey: ['vendor-price-compare'],
    enabled,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_vendor_price_compare')
        .select('stock_item_id, variant_id, unit, vendors, buys, best_price, best_vendor_id, best_vendor_name, best_at')
      if (error) throw error
      const m = new Map<string, PriceCompareRow>()
      for (const r of (data ?? []) as PriceCompareRow[]) m.set(`${r.stock_item_id}|${r.variant_id ?? ''}`, r)
      return m
    },
  })
}

/** How much above the best price a line has to be before it is flagged. */
export const DEAR_PERCENT = 3

export type PriceVerdict =
  | { kind: 'best'; buys: number }
  | { kind: 'dear'; pct: number; extra: number; best: number; vendor: string; at: string | null }
  | { kind: 'near'; pct: number; best: number; vendor: string }

const norm = (u: string | null | undefined) => (u ?? '').trim().toLowerCase().replace(/\.$/, '')

/** The verdict for one line, or null when there is nothing fair to compare it with. */
export function priceVerdict(
  line: { stock_item_id: string | null | undefined; variant_id?: string | null; unit?: string | null; price: number | null | undefined; qty: number | null | undefined },
  vendorId: string | null | undefined,
  rows: Map<string, PriceCompareRow> | undefined,
): PriceVerdict | null {
  if (!rows || !line.stock_item_id || !line.price || line.price <= 0) return null
  const r = rows.get(`${line.stock_item_id}|${line.variant_id ?? ''}`) ?? rows.get(`${line.stock_item_id}|`)
  if (!r || !r.best_price || r.best_price <= 0) return null
  if (r.unit && line.unit && norm(r.unit) !== norm(line.unit)) return null
  const best = Number(r.best_price), price = Number(line.price)
  const pct = Math.round(((price - best) / best) * 100)
  if (price <= best * 1.005) return { kind: 'best', buys: r.buys }
  if (r.best_vendor_id && r.best_vendor_id === vendorId) return { kind: 'near', pct, best, vendor: r.best_vendor_name ?? 'this supplier' }
  if (price > best * (1 + DEAR_PERCENT / 100)) {
    return { kind: 'dear', pct, extra: Math.round((price - best) * Number(line.qty ?? 0)), best, vendor: r.best_vendor_name ?? 'another supplier', at: r.best_at }
  }
  return { kind: 'near', pct, best, vendor: r.best_vendor_name ?? 'another supplier' }
}
