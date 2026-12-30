import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { OPEN_STAGES } from '@/lib/salesJourney'
import type { ClientProject, ClientSale, DealStep } from '@/lib/clientPage'
import type { Client, ClientAttachment, ClientContact, ClientInteraction, ClientRelationshipRow, SaleWht, SalesEngagementRow } from '@/types/database'

const KEYS = ['client-relationship', 'client', 'client-sales', 'client-deals', 'client-projects', 'client-contacts', 'client-interactions', 'client-attachments', 'client-deal-steps']

/** Refresh everything one client's page shows, and the lists that count the same things. */
export function useRefreshClient(id: string) {
  const qc = useQueryClient()
  return () => {
    for (const k of KEYS) qc.invalidateQueries({ queryKey: [k, id] })
    for (const k of ['client-relationships', 'hub-followups', 'hub-deals', 'sales-engagements', 'sales-receipts-outstanding']) qc.invalidateQueries({ queryKey: [k] })
  }
}

/** Everything one client's page reads. The row comes first, so the page opens before the rest arrives. */
export function useClientFile(id: string) {
  // Invoices and deals change on other pages, so coming back always reads them again.
  const fresh = { refetchOnMount: 'always' as const, enabled: !!id }
  const rel = useQuery({
    queryKey: ['client-relationship', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_client_relationships').select('*').eq('client_id', id).maybeSingle()
      if (error) throw error
      return data as ClientRelationshipRow | null
    },
  })
  const client = useQuery({
    queryKey: ['client', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('*').eq('id', id).single()
      if (error) throw error
      return data as Client
    },
  })
  const sales = useQuery({
    queryKey: ['client-sales', id], ...fresh,
    queryFn: async () => {
      const [s, w] = await Promise.all([
        supabase.from('sales').select('*, projects:project_id ( project_name )').eq('client_id', id).order('date', { ascending: false, nullsFirst: false }),
        supabase.from('v_sale_wht').select('*').eq('client_id', id),
      ])
      if (s.error) throw s.error
      if (w.error) throw w.error
      const bySale = new Map((w.data as SaleWht[]).map(x => [x.sale_id, x]))
      return (s.data as ClientSale[]).map(x => ({ ...x, wht: bySale.get(x.id) ?? null }))
    },
  })
  const deals = useQuery({
    queryKey: ['client-deals', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_sales_engagements').select('*').eq('client_id', id).order('created_at', { ascending: false })
      if (error) throw error
      return data as SalesEngagementRow[]
    },
  })
  const projects = useQuery({
    queryKey: ['client-projects', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('projects')
        .select('id, project_name, active_for_year, is_internal, contract_value, start_date')
        .eq('client_id', id).order('start_date', { ascending: false, nullsFirst: false })
      if (error) throw error
      return (data ?? []) as ClientProject[]
    },
  })
  const contacts = useQuery({
    queryKey: ['client-contacts', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('client_contacts').select('*').eq('client_id', id)
        .order('is_primary', { ascending: false }).order('full_name')
      if (error) throw error
      return data as ClientContact[]
    },
  })
  const talks = useQuery({
    queryKey: ['client-interactions', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('client_interactions').select('*').eq('client_id', id).order('occurred_at', { ascending: false })
      if (error) throw error
      return data as ClientInteraction[]
    },
  })
  const attachments = useQuery({
    queryKey: ['client-attachments', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('client_attachments').select('*').eq('client_id', id).order('created_at', { ascending: false })
      if (error) throw error
      return data as ClientAttachment[]
    },
  })
  const steps = useQuery({
    queryKey: ['client-deal-steps', id], ...fresh,
    queryFn: async () => {
      const { data, error } = await supabase.from('opportunities').select('id, title, next_step, next_step_due')
        .eq('client_id', id).not('next_step', 'is', null).in('stage', OPEN_STAGES).order('next_step_due', { nullsFirst: false })
      if (error) throw error
      return data as DealStep[]
    },
  })
  const rest = [steps, sales, deals, projects, contacts, talks, attachments]
  return {
    rel: rel.data ?? null,
    client: client.data ?? null,
    sales: sales.data ?? [], deals: deals.data ?? [], projects: projects.data ?? [],
    contacts: contacts.data ?? [], talks: talks.data ?? [], attachments: attachments.data ?? [], dealSteps: steps.data ?? [],
    isLoading: rel.isLoading,
    /** The to-do list and the totals need all of it: half a list would read as "nothing to do". */
    isFilling: rest.some(q => q.isLoading),
    error: rel.error ?? rest.find(q => q.error)?.error ?? null,
  }
}
