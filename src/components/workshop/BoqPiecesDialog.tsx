import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { ActionDialog } from '@/components/shared/ActionDialog'

// Pieces from the BOQ (626): the job's BOQ lines become pieces on its work
// plan, so nobody types them again. Each line goes on once; a line in m², m
// or the like keeps its amount in the piece's name.

interface BoqLine { id: string; name: string; unit: string | null; quantity: number | null; display_order: number }

/** The lines of the job's BOQ that the plan can take: its newest approved version, else its newest draft. */
export function useBoqLinesForPlan(projectId: string | null | undefined) {
  return useQuery({
    queryKey: ['boq-lines-for-plan', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data: boqs, error } = await supabase.from('boqs').select('id, status, version_number').eq('project_id', projectId!)
      if (error) throw error
      const list = (boqs ?? []) as { id: string; status: string; version_number: number | null }[]
      const pick = [...list].sort((a, b) => Number(b.status === 'approved') - Number(a.status === 'approved') || (b.version_number ?? 0) - (a.version_number ?? 0))[0]
      if (!pick) return { status: null as string | null, lines: [] as BoqLine[] }
      const { data, error: e2 } = await supabase.from('boq_items').select('id, name, unit, quantity, display_order')
        .eq('boq_id', pick.id).eq('node_type', 'line_item').order('display_order')
      if (e2) throw e2
      return { status: pick.status, lines: ((data ?? []) as BoqLine[]).filter(l => (l.name ?? '').trim()) }
    },
  })
}

const amount = (l: BoqLine) => l.quantity != null && Number(l.quantity) > 0 ? `${Number(l.quantity)} ${l.unit ?? ''}`.trim() : ''

export function BoqPiecesDialog({ packageId, projectId, taken, onClose, onSaved }: {
  packageId: string; projectId: string; taken: Set<string>; onClose: () => void; onSaved: () => void
}) {
  const { toast } = useToast()
  const { data, isLoading } = useBoqLinesForPlan(projectId)
  const free = useMemo(() => (data?.lines ?? []).filter(l => !taken.has(l.id)), [data, taken])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const all = free.length > 0 && free.every(l => picked.has(l.id))
  const toggle = (id: string) => setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  async function save() {
    setBusy(true)
    const { data: n, error } = await supabase.rpc('add_plan_pieces_from_boq', { p_package: packageId, p_items: [...picked] })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(n === 1 ? '1 piece added from the BOQ' : `${n ?? 0} pieces added from the BOQ`, 'success')
    onSaved()
  }

  return (
    <ActionDialog title="Pieces from the BOQ" description={data?.status === 'draft' ? 'From the BOQ draft: it is not approved yet.' : 'Tick the BOQ lines being made or built. Each becomes a piece, then its work orders go on it.'}
      confirmLabel={picked.size ? `Add ${picked.size} piece${picked.size === 1 ? '' : 's'}` : 'Add'} busy={busy} canConfirm={picked.size > 0}
      onConfirm={save} onClose={onClose}>
      {isLoading ? <p className="text-sm text-slate-500">Loading…</p>
        : !data?.lines.length ? <p className="text-sm text-slate-500">This job has no BOQ lines yet.</p>
        : !free.length ? <p className="text-sm text-slate-500">Every BOQ line is already a piece on this plan.</p> : (
          <div className="space-y-1">
            <label className="flex items-center gap-2 border-b pb-1.5 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300">
              <input type="checkbox" checked={all} onChange={() => setPicked(all ? new Set() : new Set(free.map(l => l.id)))} /> All {free.length}
            </label>
            <div className="max-h-80 space-y-1 overflow-y-auto">
              {free.map(l => (
                <label key={l.id} className="flex items-start gap-2 py-0.5 text-sm text-slate-700 dark:text-slate-200">
                  <input type="checkbox" className="mt-1" checked={picked.has(l.id)} onChange={() => toggle(l.id)} />
                  <span className="min-w-0 flex-1">{l.name.trim()}</span>
                  {amount(l) && <span className="shrink-0 text-xs tabular-nums text-slate-500">{amount(l)}</span>}
                </label>
              ))}
            </div>
          </div>
        )}
    </ActionDialog>
  )
}
