import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { useVendors } from '@/hooks/useLookups'
import type { TransportDriver } from '@/types/database'

/**
 * Whose regular a driver is (566). Kuncho works it out from his trips
 * (3+ with a vendor, or most of his work); logistics can add a vendor or take
 * one off. A regular gets a boost when that vendor's goods need a truck.
 */
export function DriverRegulars({ driver }: { driver: TransportDriver }) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: vendors = [] } = useVendors()
  const [busy, setBusy] = useState(false)
  const regulars = driver.regulars ?? []
  const taken = new Set(regulars.map(r => r.vendor_id))
  const options = (vendors as { id: string; vendor_name: string }[]).filter(v => !taken.has(v.id)).map(v => ({ id: v.id, label: v.vendor_name }))

  async function set(vendor: string, regular: boolean | null) {
    setBusy(true)
    const { error } = await supabase.rpc('dispatch_set_driver_regular', { p_driver: driver.id, p_vendor: vendor, p_regular: regular })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['transport-drivers'] })
  }

  return (
    <div>
      <p className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-400">Regular driver for</p>
      <div className="flex flex-wrap items-center gap-1.5">
        {regulars.length === 0 && <span className="text-xs text-slate-400">No vendor yet</span>}
        {regulars.map(r => (
          <span key={r.vendor_id} className="inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 py-0.5 pl-2.5 pr-1 text-xs text-sky-800 dark:border-sky-800/50 dark:bg-sky-900/20 dark:text-sky-300">
            {r.name ?? 'Vendor'}
            <span className="text-sky-600/70 dark:text-sky-400/70">{r.trips ? `${r.trips} trip${r.trips === 1 ? '' : 's'}` : 'added'}{r.source === 'history' ? ' · from his trips' : ''}</span>
            <button type="button" disabled={busy} onClick={() => set(r.vendor_id, false)} title="Not a regular for this vendor"
              className="rounded-full p-0.5 hover:bg-sky-100 dark:hover:bg-sky-800/40"><X className="h-3 w-3" /></button>
          </span>
        ))}
        <div className="min-w-[14rem] flex-1">
          <SearchableSelect value={null} onChange={v => { if (v) set(v, true) }} options={options} placeholder="Add a vendor he regularly carries for…" />
        </div>
      </div>
      <p className="mt-1 text-[11px] text-slate-400">Kuncho adds a vendor after 3 trips with them. Regulars are ranked higher for that vendor’s pickups — a boost, not a lock.</p>
    </div>
  )
}
