import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { TRADES, useTradePeople, type Trade } from '@/lib/maintenance'
import { Sheet } from './MaintParts'
import { ArrowUp, X } from 'lucide-react'

/** Who does each trade. The first person gets new faults; the others see them too and can pick them up. */
export function TradePeopleSheet({ onClose }: { onClose: () => void }) {
  const { data: people = [] } = useTradePeople()
  const { data: directory = [] } = useStaffDirectory()
  return (
    <Sheet title="Who does each trade" sub="New faults go to the first person on the list. Everyone listed sees the trade's jobs and can take one." onClose={onClose} wide>
      <div className="space-y-3">
        {TRADES.map(t => (
          <TradeRow key={t.value} trade={t.value} label={`${t.emoji} ${t.label}`} hint={t.hint}
            ids={people.filter(p => p.trade === t.value).sort((a, b) => a.sort_order - b.sort_order).map(p => p.staff_id)}
            directory={directory} />
        ))}
      </div>
    </Sheet>
  )
}

function TradeRow({ trade, label, hint, ids, directory }: {
  trade: Trade; label: string; hint: string; ids: string[]
  directory: { id: string; employee_name: string | null; role: string | null }[]
}) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const name = (id: string) => directory.find(d => d.id === id)?.employee_name ?? '—'
  async function save(next: string[]) {
    setBusy(true)
    const { error } = await supabase.rpc('maint_set_trade_people', { p_trade: trade, p_staff: next })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['maint-trade-people'] })
  }
  const options = directory.filter(d => !ids.includes(d.id)).map(d => ({ id: d.id, label: d.employee_name ?? '—', sub: d.role ?? '' }))
  return (
    <div className="rounded-lg border p-3 dark:border-slate-700">
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{label}</p>
      <p className="mb-2 text-xs text-slate-500">{hint}</p>
      {ids.length > 0 && (
        <ol className="mb-2 space-y-1">
          {ids.map((id, i) => (
            <li key={id} className="flex items-center gap-2 text-sm">
              <span className="w-4 text-xs text-slate-400">{i + 1}</span>
              <span className="flex-1 text-slate-700 dark:text-slate-200">{name(id)}{i === 0 && <span className="ml-1.5 text-[11px] text-brand">gets new faults</span>}</span>
              {i > 0 && <button disabled={busy} onClick={() => save([id, ...ids.filter(x => x !== id)])} aria-label={`Make ${name(id)} first`} title="Make first" className="rounded p-1 text-slate-400 hover:text-brand"><ArrowUp className="h-3.5 w-3.5" /></button>}
              <button disabled={busy} onClick={() => save(ids.filter(x => x !== id))} aria-label={`Remove ${name(id)}`} className="rounded p-1 text-slate-400 hover:text-red-500"><X className="h-3.5 w-3.5" /></button>
            </li>
          ))}
        </ol>
      )}
      <SearchableSelect options={options} value={null} onChange={id => id && save([...ids, id])} placeholder="Add a person…" />
    </div>
  )
}
