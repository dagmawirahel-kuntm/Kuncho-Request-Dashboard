import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import type { OdometerPoint } from '@/lib/fuelEstimate'

/** Fill-ups and home check-ins with their odometer readings (migration 596), oldest first. */
export function useOdometerPoints(vehicleIds: string[]) {
  const ids = [...new Set(vehicleIds)].sort()
  return useQuery({
    queryKey: ['odometer-points', ids.join(',')],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('vehicle_odometer_points', { p_vehicle_ids: ids })
      if (error) throw error
      return ((data ?? []) as OdometerPoint[]).map(p => ({
        ...p,
        odometer_km: p.odometer_km == null ? null : Number(p.odometer_km),
        fuel_liters: p.fuel_liters == null ? null : Number(p.fuel_liters),
      }))
    },
    enabled: ids.length > 0,
    retry: false,
  })
}
