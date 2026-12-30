import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { computeClientTiers, type ClientTier } from './ClientsPage'

/** Gold, silver or bronze: where the client stands among all clients, by what they paid and how many sales they have. */
export function useClientTier(id: string, wanted: boolean): ClientTier {
  const { data: sales } = useQuery({
    queryKey: ['client-sales-stats'],
    enabled: wanted,
    queryFn: async () => {
      const { data, error } = await supabase.from('sales').select('client_id, amount, sales_status').not('client_id', 'is', null)
      if (error) throw error
      return data as { client_id: string; amount: number | null; sales_status: string | null }[]
    },
  })
  return useMemo(() => {
    if (!wanted || !sales) return null
    const m: Record<string, { count: number; paidRevenue: number }> = {}
    for (const s of sales) {
      const c = (m[s.client_id] ??= { count: 0, paidRevenue: 0 })
      c.count++
      if (s.sales_status === 'Paid') c.paidRevenue += Number(s.amount ?? 0)
    }
    return computeClientTiers(m, Object.keys(m))[id] ?? null
  }, [sales, id, wanted])
}
