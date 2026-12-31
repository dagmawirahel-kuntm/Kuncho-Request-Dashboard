import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import type { PayState } from '@/lib/maintenance'

export type RatePer = 'day' | 'week' | 'month'
export type PayEvery = '1 week' | '2 weeks' | '1 month' | '3 months' | '6 months' | '1 year'
export type RentVat = 'none' | 'included' | 'added'

export interface RentPeriod {
  id: string; from: string; to: string; amount: number; skipped: string | null
  expense_id: string | null; code: string | null; state: PayState | null; reason: string | null; paid_back_to: string | null
}
export interface RentNext { from: string; to: string; amount: number; ask_on: string }
/** A vehicle we rent (638). */
export interface VehicleRental {
  id: string; vehicle_id: string; vehicle: string
  owner: string; owner_vendor_id: string | null; owner_staff_id: string | null; owner_name: string | null; phone: string | null; account: string | null
  rate: number; per: RatePer; every: PayEvery; when: 'start' | 'end'; vat: RentVat
  starts_on: string; paid_through: string | null; ends_on: string | null; returned_on: string | null; return_note: string | null
  deposit: number | null; deposit_back_on: string | null; agreement_url: string | null; agreement_name: string | null; notes: string | null
  next: RentNext | null; paid_after_return: number | null; periods: RentPeriod[]
}
export interface RentPreview { now: { from: string; to: string; amount: number }[]; next: RentNext | null }

export const PAY_EVERY: { value: PayEvery; label: string }[] = [
  { value: '1 week', label: 'every week' }, { value: '2 weeks', label: 'every 2 weeks' }, { value: '1 month', label: 'every month' },
  { value: '3 months', label: 'every 3 months' }, { value: '6 months', label: 'every 6 months' }, { value: '1 year', label: 'every year' },
]
export const everyFor = (per: RatePer) => PAY_EVERY.filter(e => per !== 'month' || !e.value.includes('week'))

const day = (d: string, year: boolean) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) })
/** 8 Nov to 7 Dec 2026 */
export const span = (from: string, to: string) => (from === to ? day(to, true) : `${day(from, from.slice(0, 4) !== to.slice(0, 4))} to ${day(to, true)}`)

export const rateText = (r: Pick<VehicleRental, 'rate' | 'per' | 'vat'>) =>
  `ETB ${Number(r.rate).toLocaleString('en-US')} a ${r.per}${r.vat === 'added' ? ' plus 15% VAT' : r.vat === 'included' ? ', VAT included' : ''}`
export const payText = (r: Pick<VehicleRental, 'every' | 'when'>) => `Paid ${PAY_EVERY.find(e => e.value === r.every)?.label ?? r.every}, at the ${r.when}`

/** Finance has said yes, so only finance changes it now. */
export const isSettled = (s: PayState | null) => s === 'approved' || s === 'sent' || s === 'paid'

/** Every rental of a vehicle, or of the whole fleet: the open one first. */
export function useVehicleRentals(vehicleId: string | null, enabled = true) {
  return useQuery({
    queryKey: ['vehicle-rentals', vehicleId],
    enabled,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('vehicle_rentals_list', { p_vehicle: vehicleId })
      if (error) throw error
      return (data ?? []) as VehicleRental[]
    },
  })
}
