// Batches paid in parts (migration 581): what is paid, sent and left.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'

export interface BatchProgress {
  batch_payment_id: string
  total_cash: number
  paid_cash: number
  sent_cash: number
  in_parts: boolean
}

export function useBatchProgress(batchId: string | undefined) {
  return useQuery({
    queryKey: ['batch-payment-progress', batchId],
    enabled: !!batchId,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_batch_payment_progress').select('*').eq('batch_payment_id', batchId!).maybeSingle()
      if (error) throw error
      return data as BatchProgress | null
    },
  })
}

