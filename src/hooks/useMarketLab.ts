import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

// Market lab (migration 599): notes on the index, the exchange rate, items
// marked imported or local, the monthly price survey, the vendor scorecard,
// buy-now-or-wait signals and the price change on each project.

// ── Notes on the index ─────────────────────────────────────────────────────
export interface IndexNote { id: string; month: string; category: string; body: string; created_by: string | null; created_by_name: string | null; created_at: string }

export function useIndexNotes() {
  return useQuery({
    queryKey: ['market-index-notes'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('market_index_notes').select('*').order('month').order('created_at')
      if (error) throw error
      return (data ?? []) as IndexNote[]
    },
  })
}

export function useAddIndexNote() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { month: string; body: string; category?: string }) => {
      const { error } = await supabase.from('market_index_notes').insert({ month: p.month, body: p.body.trim(), category: p.category ?? 'all' })
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['market-index-notes'] }),
  })
}

export function useDeleteIndexNote() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('market_index_notes').delete().eq('id', id)
      if (error) throw error
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['market-index-notes'] }),
  })
}

// ── Exchange rate and imported / local ─────────────────────────────────────
export interface FxRate { month: string; usd_etb: number; note: string | null }

export function useFxRates() {
  return useQuery({
    queryKey: ['market-fx-rates'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('market_fx_rates').select('month, usd_etb, note').order('month')
      if (error) throw error
      return ((data ?? []) as FxRate[]).map(r => ({ ...r, usd_etb: Number(r.usd_etb) }))
    },
  })
}

export function useSaveFxRate() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (p: { month: string; usd_etb: number; note?: string }) => {
      const { error } = await supabase.from('market_fx_rates').upsert({ month: p.month, usd_etb: p.usd_etb, note: p.note ?? null })
      if (error) throw error
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['market-fx-rates'] })
      qc.invalidateQueries({ queryKey: ['market-buy-signals'] })
    },
  })
}

export type SupplyOrigin = 'imported' | 'local'
export interface OriginIndexRow { origin: SupplyOrigin | 'not_set'; month: string; index_value: number; items: number }

export function useOriginIndex(months = 12) {
  return useQuery({
    queryKey: ['market-origin-index', months],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('market_origin_index', { p_months: months })
      if (error) throw error
      return ((data ?? []) as OriginIndexRow[]).map(r => ({ ...r, index_value: Number(r.index_value) }))
    },
  })
}

// ── Buy now or wait ────────────────────────────────────────────────────────
export type BuySignal = 'stock_up' | 'as_needed' | 'wait' | 'not_enough'
export interface BuySignalRow {
  stock_item_id: string; item_name: string; origin: SupplyOrigin | null; signal: BuySignal
  change_pct: number | null; history_days: number; prices: number; reason: string
  /** When the item will have the 270 days of history a signal needs (estimate). */
  ready_on: string
}

/** History a signal needs, in days (market_buy_signals). */
export const SIGNAL_HISTORY_DAYS = 270

export function useBuySignals() {
  return useQuery({
    queryKey: ['market-buy-signals'],
    staleTime: 600_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('market_buy_signals')
      if (error) throw error
      const now = Date.now()
      return ((data ?? []) as Omit<BuySignalRow, 'ready_on'>[]).map(r => ({
        ...r,
        change_pct: r.change_pct == null ? null : Number(r.change_pct),
        ready_on: new Date(now + Math.max(0, SIGNAL_HISTORY_DAYS - r.history_days) * 864e5).toISOString().slice(0, 10),
      }))
    },
  })
}

// ── Vendor scorecard ───────────────────────────────────────────────────────
export interface VendorScoreRow {
  vendor_id: string; vendor_name: string; quotes: number; buys: number; items: number; last_at: string
  /** Their prices against each item's usual price; −6 = 6% below. */
  vs_market_pct: number | null; compared: number
  /** What we paid them against their own quote for the same item in the 60 days before. */
  paid_vs_quoted_pct: number | null; quote_pairs: number
  spend_365d: number
}

export function useVendorScorecard() {
  return useQuery({
    queryKey: ['market-vendor-scorecard'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_vendor_scorecard').select('*')
      if (error) throw error
      return ((data ?? []) as VendorScoreRow[]).map(r => ({
        ...r,
        vs_market_pct: r.vs_market_pct == null ? null : Number(r.vs_market_pct),
        paid_vs_quoted_pct: r.paid_vs_quoted_pct == null ? null : Number(r.paid_vs_quoted_pct),
        spend_365d: Number(r.spend_365d),
      }))
    },
  })
}

// ── Monthly price survey ───────────────────────────────────────────────────
export interface Survey { id: string; month: string; closes_on: string }
export interface SurveyItemRow {
  survey_id: string; month: string; closes_on: string; stock_item_id: string; item_name: string; item_code: string | null; unit: string
  assigned_to_staff_id: string | null; quotes: number; vendors: number
  lowest: number | null; lowest_vendor_id: string | null; last_quote_at: string | null
  last_paid: number | null; last_paid_at: string | null
}

export function useSurveys() {
  return useQuery({
    queryKey: ['market-surveys'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('market_surveys').select('id, month, closes_on').order('month', { ascending: false })
      if (error) throw error
      return (data ?? []) as Survey[]
    },
  })
}

export function useOpenSurvey() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('market_survey_ensure', {})
      if (error) throw error
      return data as string
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['market-surveys'] }),
  })
}

export function useSurveyItems(surveyId: string | undefined) {
  return useQuery({
    enabled: !!surveyId,
    queryKey: ['market-survey-items', surveyId],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_market_survey_items').select('*').eq('survey_id', surveyId!).order('item_name')
      if (error) throw error
      return ((data ?? []) as SurveyItemRow[]).map(r => ({
        ...r,
        lowest: r.lowest == null ? null : Number(r.lowest),
        last_paid: r.last_paid == null ? null : Number(r.last_paid),
      }))
    },
  })
}

export interface SurveyQuote { id: string; stock_item_id: string; unit_price: number; source_vendor_id: string | null; source_reference: string | null; sourced_at: string; variant_id: string | null }

/** Every quote logged for a survey (a few hundred at most). */
export function useSurveyQuotes(surveyId: string | undefined) {
  return useQuery({
    enabled: !!surveyId,
    queryKey: ['market-survey-quotes', surveyId],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('market_prices')
        .select('id, stock_item_id, unit_price, source_vendor_id, source_reference, sourced_at, variant_id')
        .eq('survey_id', surveyId!).eq('excluded_from_trends', false).order('unit_price')
      if (error) throw error
      return ((data ?? []) as SurveyQuote[]).map(r => ({ ...r, unit_price: Number(r.unit_price) }))
    },
  })
}

export function useLogSurveyPrice() {
  return useMutation({
    mutationFn: async (p: { surveyId: string; stockItemId: string; price: number; vendorId: string; variantId?: string | null; reference?: string }) => {
      const { data, error } = await supabase.rpc('log_survey_price', {
        p_survey_id: p.surveyId, p_stock_item_id: p.stockItemId, p_unit_price: p.price,
        p_vendor_id: p.vendorId, p_variant_id: p.variantId ?? null, p_reference: p.reference?.trim() || null,
      })
      if (error) throw error
      return data as string
    },
  })
}

/** Refresh everything a batch of survey prices touches — once, after the batch. */
export function useInvalidateSurveyData() {
  const qc = useQueryClient()
  return () => {
    for (const k of ['market-survey-items', 'market-survey-quotes', 'market-survey-vendor-summary', 'market-survey-vendor-fit', 'market-latest-prices', 'market-vendor-items',
      'market-check-requests', 'market-check-requests-open-item-ids', 'market-vendor-scorecard', 'item-variants', 'price-review-queue']) {
      qc.invalidateQueries({ queryKey: [k] })
    }
  }
}

/** How well a shop matches a survey item: sold it before, its trade sells it, similar shops sell it, or nothing suggests it. */
export type SurveyFit = 'sold' | 'trade' | 'similar' | 'none'
export interface SurveyVendorSummary { vendor_id: string; vendor_name: string; category: string | null; sold: number; likely: number; quoted: number }
export interface SurveyVendorFitRow {
  vendor_id: string; stock_item_id: string; fit: SurveyFit
  /** The trade for 'trade', the number of similar shops for 'similar'. */
  reason: string | null
  last_price: number | null; last_unit: string | null; last_at: string | null; times: number | null
}

/** Every active vendor with how many still-needed survey items they have sold before or likely carry. */
export function useSurveyVendorSummary(surveyId: string | undefined) {
  return useQuery({
    enabled: !!surveyId,
    queryKey: ['market-survey-vendor-summary', surveyId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('market_survey_vendor_summary', { p_survey_id: surveyId! })
      if (error) throw error
      return (data ?? []) as SurveyVendorSummary[]
    },
  })
}

/** For one vendor, each survey item and why they might (or might not) carry it. */
export function useSurveyVendorFit(vendorId: string | null) {
  return useQuery({
    enabled: !!vendorId,
    queryKey: ['market-survey-vendor-fit', vendorId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('market_survey_vendor_fit', { p_vendor_id: vendorId! })
      if (error) throw error
      return ((data ?? []) as SurveyVendorFitRow[]).map(r => ({ ...r, last_price: r.last_price == null ? null : Number(r.last_price) }))
    },
  })
}

export function useSurveyBasket() {
  const qc = useQueryClient()
  const done = () => { qc.invalidateQueries({ queryKey: ['market-survey-items'] }) }
  const add = useMutation({
    mutationFn: async (stockItemId: string) => {
      const { error } = await supabase.from('market_survey_basket').insert({ stock_item_id: stockItemId })
      if (error) throw error
    },
    onSuccess: done,
  })
  const remove = useMutation({
    mutationFn: async (stockItemId: string) => {
      const { error } = await supabase.from('market_survey_basket').delete().eq('stock_item_id', stockItemId)
      if (error) throw error
    },
    onSuccess: done,
  })
  const assign = useMutation({
    mutationFn: async (p: { stockItemId: string; staffId: string | null }) => {
      const { error } = await supabase.from('market_survey_basket').update({ assigned_to_staff_id: p.staffId }).eq('stock_item_id', p.stockItemId)
      if (error) throw error
    },
    onSuccess: done,
  })
  return { add, remove, assign }
}

// ── Price change on each project ───────────────────────────────────────────
export interface ProjectDriftRow {
  project_id: string; project_name: string; start_date: string | null; is_open: boolean; base_from: string
  items: number; buys: number; spend: number; extra: number; extra_pct: number | null; last_bought_at: string
}
export interface ProjectDriftItemRow {
  project_id: string; stock_item_id: string; item_name: string; unit: string; vkey: string; base_from: string
  base_pb: number; buys: number; spend: number; extra: number; last_bought_at: string
}

export function useProjectDrift() {
  return useQuery({
    queryKey: ['market-project-drift'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_project_price_drift').select('*')
      if (error) throw error
      return ((data ?? []) as ProjectDriftRow[]).map(r => ({
        ...r, spend: Number(r.spend), extra: Number(r.extra), extra_pct: r.extra_pct == null ? null : Number(r.extra_pct),
      }))
    },
  })
}

export function useProjectDriftItems(projectId: string | null) {
  return useQuery({
    enabled: !!projectId,
    queryKey: ['market-project-drift-items', projectId],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_project_price_drift_items').select('*').eq('project_id', projectId!)
      if (error) throw error
      return ((data ?? []) as ProjectDriftItemRow[]).map(r => ({ ...r, spend: Number(r.spend), extra: Number(r.extra), base_pb: Number(r.base_pb) }))
    },
  })
}
