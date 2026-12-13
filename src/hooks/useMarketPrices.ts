import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

export type Freshness = 'fresh' | 'aging' | 'stale' | 'outdated'
export type Volatility = 'volatile' | 'moderate' | 'stable'

export interface LatestPriceRow {
  stock_item_id: string
  item_name: string
  amharic_name: string | null
  item_code: string
  unit: string
  sub_category_id: string | null
  volatility: Volatility
  latest_any_price: number | null
  latest_any_sourced_at: string | null
  latest_any_source: string | null
  latest_any_vendor_id: string | null
  latest_verified_price: number | null
  latest_verified_sourced_at: string | null
  display_price: number | null
  display_price_source: string | null
  display_price_sourced_at: string | null
  days_since_display_price: number | null
  freshness: Freshness
  price_trend_90d_pct: number | null
  // Migration 367
  main_category: string | null
  sub_category_name: string | null
  display_price_id: string | null
  display_vendor_name: string | null
  previous_price: number | null
  previous_sourced_at: string | null
  change_vs_previous_pct: number | null
  prices_180d: number
  buys_180d: number
  min_180d: number | null
  max_180d: number | null
  avg_180d: number | null
  vendors_180d: number
  last_bought_at: string | null
  // Migration 372: like-for-like. The change and range above only compare
  // prices of the latest price's own variant, and leave flagged ones out.
  latest_variant_id: string | null
  latest_variant_label: string | null
  latest_price_per_base: number | null
  base_unit: string | null
  latest_is_outlier: boolean
  variant_count: number
  untagged_prices_180d: number
  // Migration 598
  /** Where the volatility came from: set on the item or category, read from price history, or the default. */
  volatility_source: VolatilitySource
  /** The latest price is >50% off the one before and nobody has checked it yet. */
  latest_is_jump: boolean
}

export type VolatilitySource = 'item' | 'category' | 'history' | 'category_history' | 'default'

export type PriceSource = 'purchase' | 'po_entry' | 'verified_quote' | 'check_request_response'

/** How each kind of price reads to a person. */
export const SOURCE_LABEL: Record<string, string> = {
  purchase: 'Purchase order',
  po_entry: 'Request estimate',
  verified_quote: 'Verified quote',
  check_request_response: 'Price check',
}
export const sourceLabel = (s: string | null | undefined) => (s ? SOURCE_LABEL[s] ?? s.replace(/_/g, ' ') : '—')

// Latest price + freshness view — the primary UI surface for Market Trends
// and the order-form price suggestion. Everything computed on read (spec §31).
export function useLatestPrices() {
  return useQuery({
    queryKey: ['market-latest-prices'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_stock_item_latest_price').select('*')
      if (error) throw error
      return (data ?? []) as LatestPriceRow[]
    },
  })
}

export function useLatestPrice(stockItemId: string | undefined) {
  return useQuery({
    enabled: !!stockItemId,
    queryKey: ['market-latest-price', stockItemId],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('v_stock_item_latest_price')
        .select('*')
        .eq('stock_item_id', stockItemId!)
        .maybeSingle()
      if (error) throw error
      return (data ?? null) as LatestPriceRow | null
    },
  })
}

export interface HistoryRow {
  id: string
  unit_price: number
  currency: string
  unit: string
  source: PriceSource
  vendor_id: string | null
  vendor_name: string | null
  source_reference: string | null
  sourced_at: string
  sourced_by_staff_id: string | null
  sourced_by_name: string | null
  notes: string | null
  /** The purchase order the price came from (367). */
  bundle_id: string | null
  /** Priced in a different unit from the stock item, so left out of its latest price. */
  other_unit: boolean
}

/** Every price of something bought or quoted without a stock item. */
export function useFreeTextHistory(anchorKey: string | undefined) {
  return useQuery({
    enabled: !!anchorKey,
    queryKey: ['market-free-text-history', anchorKey],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('market_price_history_free_text', { p_anchor_key: anchorKey! })
      if (error) throw error
      return (data ?? []) as HistoryRow[]
    },
  })
}

export interface FreeTextPriceRow {
  latest_id: string
  anchor_key: string
  name: string
  is_sub_category_survey: boolean
  sub_category_id: string | null
  sub_category_name: string | null
  brand: string | null
  specification: string | null
  unit: string
  latest_price: number
  currency: string
  sourced_at: string
  source: string
  vendor_id: string | null
  vendor_name: string | null
  source_reference: string | null
  prices: number
  buys: number
  min_price: number
  max_price: number
  avg_price: number
  vendors: number
  first_at: string
  previous_price: number | null
  change_vs_previous_pct: number | null
  days_old: number
  freshness: Freshness
}

/** Prices with no stock item: bought under a typed name, or a category survey (367). */
export function useFreeTextPrices() {
  return useQuery({
    queryKey: ['market-free-text-prices'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_market_free_text_prices').select('*').order('sourced_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as FreeTextPriceRow[]
    },
  })
}

export interface MarketSearchRow {
  kind: 'stock' | 'free'
  stock_item_id: string | null
  anchor_key: string | null
  price_id: string | null
  name: string
  detail: string | null
  unit: string
  latest_price: number
  sourced_at: string
  source: string
  vendor_name: string | null
  source_reference: string | null
  freshness: Freshness
  days_old: number
  prices: number
  min_price: number | null
  max_price: number | null
  change_pct: number | null
  score: number
}

/** One search over every price we know, stock items and typed names alike. */
export function useMarketSearch(q: string, limit = 12) {
  const term = q.trim()
  return useQuery({
    enabled: term.length >= 2,
    queryKey: ['market-search', term.toLowerCase(), limit],
    staleTime: 60_000,
    placeholderData: prev => prev,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('market_price_search', { p_q: term, p_limit: limit })
      if (error) throw error
      return (data ?? []) as MarketSearchRow[]
    },
  })
}

export function usePriceHistory(stockItemId: string | undefined, fromDate?: string, toDate?: string) {
  return useQuery({
    enabled: !!stockItemId,
    queryKey: ['market-price-history', stockItemId, fromDate, toDate],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('v_market_price_history', {
        p_stock_item_id: stockItemId!, p_from_date: fromDate ?? null, p_to_date: toDate ?? null,
      })
      if (error) throw error
      return (data ?? []) as HistoryRow[]
    },
  })
}

export interface VendorHistoryRow {
  stock_item_id: string
  vendor_id: string
  vendor_name: string | null
  quotes_count: number
  average_price: number
  last_sourced_at: string
  latest_price: number
}

export function useVendorHistory(stockItemId: string | undefined) {
  return useQuery({
    enabled: !!stockItemId,
    queryKey: ['market-vendor-history', stockItemId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('v_stock_item_vendor_history')
        .select('*')
        .eq('stock_item_id', stockItemId!)
        .order('last_sourced_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as VendorHistoryRow[]
    },
  })
}

export function useFreshnessConfig() {
  return useQuery({
    queryKey: ['market-freshness-config'],
    staleTime: 600_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('market_price_freshness_config').select('*')
      if (error) throw error
      return (data ?? []) as { volatility: Volatility; fresh_days_max: number; aging_days_max: number; stale_days_max: number }[]
    },
  })
}

export function useLogVerifiedPrice() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: {
      stock_item_id?: string | null; unit_price: number; vendor_id?: string | null;
      notes?: string; source_reference?: string;
      sub_category_id?: string | null; item_description?: string | null; unit?: string | null;
      brand?: string | null; specification?: string | null;
    }) => {
      const { data, error } = await supabase.rpc('log_verified_market_price', {
        p_stock_item_id: p.stock_item_id ?? null,
        p_unit_price: p.unit_price,
        p_vendor_id: p.vendor_id ?? null,
        p_notes: p.notes ?? null,
        p_source_reference: p.source_reference ?? null,
        p_sub_category_id: p.sub_category_id ?? null,
        p_item_description: p.item_description ?? null,
        p_unit: p.unit ?? null,
        p_brand: p.brand ?? null,
        p_specification: p.specification ?? null,
      })
      if (error) throw error
      return data as string
    },
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: ['market-latest-prices'] })
      qc.invalidateQueries({ queryKey: ['market-vendor-items'] })
      qc.invalidateQueries({ queryKey: ['market-free-text-prices'] })
      qc.invalidateQueries({ queryKey: ['market-search'] })
      if (vars.stock_item_id) {
        qc.invalidateQueries({ queryKey: ['market-latest-price', vars.stock_item_id] })
        qc.invalidateQueries({ queryKey: ['market-price-history', vars.stock_item_id] })
        qc.invalidateQueries({ queryKey: ['market-vendor-history', vars.stock_item_id] })
      }
      qc.invalidateQueries({ queryKey: ['sub-category-latest-price'] })
      // A new quote closes any open price check on the item (598).
      qc.invalidateQueries({ queryKey: ['market-check-requests'] })
      qc.invalidateQueries({ queryKey: ['market-check-requests-open-item-ids'] })
    },
  })
}

export interface SubCategoryPriceRow {
  id: string
  sub_category_id: string
  sub_category_name: string
  item_description: string | null
  brand: string | null
  specification: string | null
  unit_price: number
  currency: string
  unit: string
  source: string
  vendor_name: string | null
  source_reference: string | null
  sourced_at: string
  sourced_by_name: string | null
  notes: string | null
  days_since_sourced: number
}

export interface BrandRow {
  id: string
  stock_item_id: string | null
  sub_category_id: string | null
  brand_name: string
  specification: string | null
  notes: string | null
  active: boolean
  created_at: string
}

// Brands for a specific stock_item OR sub_category. Item-scoped brands are
// added onto category-scoped brands so a datalist shows both.
export function useItemBrands(anchor: { stock_item_id?: string | null; sub_category_id?: string | null }) {
  return useQuery({
    enabled: !!(anchor.stock_item_id || anchor.sub_category_id),
    queryKey: ['item-brands', anchor.stock_item_id ?? null, anchor.sub_category_id ?? null],
    staleTime: 60_000,
    queryFn: async () => {
      const filters: string[] = []
      if (anchor.stock_item_id)   filters.push(`stock_item_id.eq.${anchor.stock_item_id}`)
      if (anchor.sub_category_id) filters.push(`sub_category_id.eq.${anchor.sub_category_id}`)
      const { data, error } = await supabase.from('item_brands').select('*').eq('active', true).or(filters.join(','))
      if (error) throw error
      return (data ?? []) as BrandRow[]
    },
  })
}

export function useAllBrands() {
  return useQuery({
    queryKey: ['item-brands-all'],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('item_brands')
        .select('*, stock_items(item_name, item_code), sub_categories(item_name)')
        .order('brand_name')
      if (error) throw error
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (data ?? []) as any[]
    },
  })
}

export function useSubCategoryLatestPrices() {
  return useQuery({
    queryKey: ['sub-category-latest-price'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_sub_category_latest_price').select('*').order('sourced_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as SubCategoryPriceRow[]
    },
  })
}

export interface CheckRequestRow {
  id: string
  stock_item_id: string
  requested_by_staff_id: string
  project_id: string | null
  order_item_id: string | null
  reason: string | null
  needed_by: string | null
  status: 'open' | 'fulfilled' | 'cancelled'
  fulfilled_by_market_price_id: string | null
  fulfilled_at: string | null
  cancelled_reason: string | null
  cancelled_at: string | null
  created_at: string
  /** 598: who in procurement is answering it. */
  assigned_to_staff_id: string | null
  /** 598: answered by hand, or closed by a newer purchase or quote. */
  fulfilled_via: 'answer' | 'purchase' | 'quote' | null
}

export function useCheckRequests(scope: 'all_open' | 'mine' | 'all') {
  return useQuery({
    queryKey: ['market-check-requests', scope],
    staleTime: 30_000,
    queryFn: async () => {
      let q = supabase
        .from('market_price_check_requests')
        .select('*, stock_items(item_name, unit, item_code), sub_categories(item_name), requester:staff!market_price_check_requests_requested_by_staff_id_fkey(employee_name), projects(project_name)')
      if (scope === 'all_open') q = q.eq('status', 'open')
      const { data, error } = await q.order('needed_by', { ascending: true, nullsFirst: false }).order('created_at')
      if (error) throw error
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (data ?? []) as any[]
    },
  })
}

export function useRequestPriceCheck() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: {
      stock_item_id?: string | null; project_id?: string | null;
      reason?: string; needed_by?: string; order_item_id?: string;
      sub_category_id?: string | null; item_description?: string | null;
      brand?: string | null; specification?: string | null;
    }) => {
      const { data, error } = await supabase.rpc('request_market_price_check', {
        p_stock_item_id: p.stock_item_id ?? null,
        p_project_id: p.project_id ?? null,
        p_reason: p.reason ?? null,
        p_needed_by: p.needed_by ?? null,
        p_order_item_id: p.order_item_id ?? null,
        p_sub_category_id: p.sub_category_id ?? null,
        p_item_description: p.item_description ?? null,
        p_brand: p.brand ?? null,
        p_specification: p.specification ?? null,
      })
      if (error) throw error
      return data as string
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['market-check-requests'] }) },
  })
}

export function useFulfillPriceCheck() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { request_id: string; unit_price: number; vendor_id?: string | null; notes?: string; brand?: string | null; specification?: string | null }) => {
      const { data, error } = await supabase.rpc('fulfill_market_price_check', {
        p_request_id: p.request_id, p_unit_price: p.unit_price,
        p_vendor_id: p.vendor_id ?? null, p_notes: p.notes ?? null,
        p_brand: p.brand ?? null, p_specification: p.specification ?? null,
      })
      if (error) throw error
      return data as string
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['market-check-requests'] })
      qc.invalidateQueries({ queryKey: ['market-latest-prices'] })
      qc.invalidateQueries({ queryKey: ['market-latest-price'] })
      qc.invalidateQueries({ queryKey: ['market-free-text-prices'] })
      qc.invalidateQueries({ queryKey: ['market-search'] })
      qc.invalidateQueries({ queryKey: ['sub-category-latest-price'] })
    },
  })
}

export function useCancelPriceCheck() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { request_id: string; reason?: string }) => {
      const { error } = await supabase.rpc('cancel_market_price_check', {
        p_request_id: p.request_id, p_reason: p.reason ?? null,
      })
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['market-check-requests'] }) },
  })
}

// Frontend helper — freshness → tailwind class
export const FRESHNESS_CLASS: Record<Freshness, string> = {
  fresh:    'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300',
  aging:    'bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300',
  stale:    'bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300',
  outdated: 'bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-300',
}

export const FRESHNESS_LABEL: Record<Freshness, string> = {
  fresh: 'Fresh', aging: 'Aging', stale: 'Stale', outdated: 'Outdated',
}

// ── Migration 598 ────────────────────────────────────────────────────────────

export interface VendorCompareRow {
  stock_item_id: string
  item_name: string
  item_code: string | null
  main_category: string | null
  sub_category_name: string | null
  variant_id: string | null
  variant_label: string | null
  unit: string | null
  vendors: number
  buys: number
  spend_180d: number
  /** What each buy cost over the cheapest other vendor's price within 45 days of it. */
  overpaid_180d: number
  buys_over: number
  last_price: number
  last_vendor_id: string | null
  last_vendor_name: string | null
  last_at: string
  best_price: number
  best_vendor_id: string | null
  best_vendor_name: string | null
  best_at: string
  gap_pct: number | null
}

/** Items bought from two or more vendors in 6 months, side by side. */
export function useVendorCompare() {
  return useQuery({
    queryKey: ['market-vendor-compare'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_vendor_price_compare').select('*').order('overpaid_180d', { ascending: false })
      if (error) throw error
      return (data ?? []).map(r => ({ ...r, spend_180d: Number(r.spend_180d), overpaid_180d: Number(r.overpaid_180d), last_price: Number(r.last_price), best_price: Number(r.best_price), gap_pct: r.gap_pct == null ? null : Number(r.gap_pct) })) as VendorCompareRow[]
    },
  })
}

export interface ItemSpendRow {
  stock_item_id: string
  spend_180d: number
  qty_180d: number
  lines_180d: number
  spend_rank: number
  share_pct: number
  /** Among the items that make up 80% of spend, or bought 3+ times in 6 months. */
  is_key: boolean
}

/** What was really spent per item in 6 months: bought quantity × price. */
export function useItemSpend() {
  return useQuery({
    queryKey: ['market-item-spend'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_stock_item_spend').select('*')
      if (error) throw error
      return (data ?? []).map(r => ({ ...r, spend_180d: Number(r.spend_180d), qty_180d: Number(r.qty_180d), share_pct: Number(r.share_pct) })) as ItemSpendRow[]
    },
  })
}

export interface OrderLineCheckRow {
  order_item_id: string
  order_id: string
  request_code: string | null
  order_name: string | null
  item_name: string | null
  unit: string | null
  requested_qty: number | null
  bought_qty: number
  unit_price: number
  bought_amount: number
  requested_amount: number | null
  bundle_code: string | null
  bought_at: string
  /** more: asked for 5× or more than was bought; less: bought 5× or more; missing: no quantity asked. */
  reason: 'more' | 'less' | 'missing'
}

/** Bought lines whose requested quantity is far from what was bought. */
export function useOrderLineChecks(enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['market-order-line-checks'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_order_line_checks').select('*').order('bought_at', { ascending: false })
      if (error) throw error
      return (data ?? []).map(r => ({ ...r, requested_qty: r.requested_qty == null ? null : Number(r.requested_qty), bought_qty: Number(r.bought_qty), unit_price: Number(r.unit_price), bought_amount: Number(r.bought_amount), requested_amount: r.requested_amount == null ? null : Number(r.requested_amount) })) as OrderLineCheckRow[]
    },
  })
}

/** Set an order line's requested quantity (or keep it, with null) and take it off the check list. */
export function useCheckOrderLine() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { order_item_id: string; quantity: number | null }) => {
      const { error } = await supabase.rpc('check_order_line_quantity', { p_order_item_id: p.order_item_id, p_quantity: p.quantity })
      if (error) throw error
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['market-order-line-checks'] }) },
  })
}

export interface CategoryIndexRow {
  /** main_category, 'not_categorised', or 'all'. */
  category: string
  month: string
  /** What was paid against each item's usual price: 100 = usual. */
  index_value: number
  items: number
}

export function useCategoryIndex(months = 12) {
  return useQuery({
    queryKey: ['market-category-index', months],
    staleTime: 600_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('market_category_index', { p_months: months })
      if (error) throw error
      return ((data ?? []) as CategoryIndexRow[]).map(r => ({ ...r, index_value: Number(r.index_value) }))
    },
  })
}

export interface TypicalQtyRow { stock_item_id: string; median_qty: number; max_qty: number; lines: number }

/** What each item is usually requested in (needs three past lines). */
export function useTypicalQty(stockItemIds: (string | null | undefined)[]) {
  const ids = [...new Set(stockItemIds.filter(Boolean) as string[])].sort()
  return useQuery({
    enabled: ids.length > 0,
    queryKey: ['stock-item-typical-qty', ids],
    staleTime: 600_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('stock_item_typical_qty', { p_ids: ids })
      if (error) throw error
      return new Map(((data ?? []) as TypicalQtyRow[]).map(r => [r.stock_item_id, { ...r, median_qty: Number(r.median_qty), max_qty: Number(r.max_qty) }]))
    },
  })
}

export interface ItemVolatilityRow { stock_item_id: string; sub_category_id: string | null; cv: number; prices: number; volatility: Volatility }

/** Volatility read from each item's price history (items with enough prices). */
export function useHistoryVolatility() {
  return useQuery({
    queryKey: ['market-history-volatility'],
    staleTime: 600_000,
    queryFn: async () => {
      const [items, subs] = await Promise.all([
        supabase.from('v_item_price_volatility').select('*'),
        supabase.from('v_sub_category_price_volatility').select('*'),
      ])
      if (items.error) throw items.error
      if (subs.error) throw subs.error
      return {
        items: new Map(((items.data ?? []) as ItemVolatilityRow[]).map(r => [r.stock_item_id, { ...r, cv: Number(r.cv) }])),
        subs: new Map(((subs.data ?? []) as { sub_category_id: string; cv: number; items: number; volatility: Volatility }[]).map(r => [r.sub_category_id, { ...r, cv: Number(r.cv) }])),
      }
    },
  })
}

export const VOLATILITY_SOURCE_LABEL: Record<VolatilitySource, string> = {
  item: 'set for this item',
  category: 'set for its category',
  history: 'from its price history',
  category_history: "from its category's price history",
  default: 'default — not enough prices yet',
}

export interface JumpRow {
  price_id: string
  stock_item_id: string
  item_name: string
  unit: string
  unit_price: number
  previous_price: number | null
  jump_pct: number | null
  vendor_name: string | null
  sourced_at: string
}

/** The prices that are probably slips, gathered from the review queue. */
export function usePriceJumps() {
  return useQuery({
    queryKey: ['price-review-queue', 'jump'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_price_review_queue')
        .select('price_id, stock_item_id, item_name, unit, unit_price, previous_price, jump_pct, vendor_name, sourced_at')
        .eq('reason', 'jump').order('sourced_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as JumpRow[]
    },
  })
}

export interface VendorItemRow { stock_item_id: string; unit_price: number; unit: string | null; sourced_at: string; source: string; variant_id: string | null; times: number }

/** Items a vendor has priced before (bought or quoted), newest price first per item — for logging a vendor's quotes in one go. */
export function useVendorItems(vendorId: string | null) {
  return useQuery({
    enabled: !!vendorId,
    queryKey: ['market-vendor-items', vendorId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('market_prices')
        .select('stock_item_id, unit_price, unit, sourced_at, source, variant_id')
        .eq('source_vendor_id', vendorId!)
        .not('stock_item_id', 'is', null)
        .eq('excluded_from_trends', false)
        .order('sourced_at', { ascending: false })
        .limit(1000)
      if (error) throw error
      const m = new Map<string, VendorItemRow>()
      for (const r of (data ?? []) as Omit<VendorItemRow, 'times'>[]) {
        const had = m.get(r.stock_item_id)
        if (had) had.times++
        else m.set(r.stock_item_id, { ...r, unit_price: Number(r.unit_price), times: 1 })
      }
      return [...m.values()]
    },
  })
}
