import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { History, RotateCw } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { Segmented } from '@/components/shared/Segmented'
import { PACKAGE_KEYS, STORE_OUTCOME, shortDay, todayISO, type PieceOrigin, type WorkshopPackage, type WorkshopPiece } from '@/lib/workshopPackages'

// Where an event piece comes from, and an event that runs again (627).
// Each event is designed: a piece is new, reused as it is, or remodeled from
// an earlier structure to match the accepted design. A repeat event on the
// same project is another run of its plan, with its own dates and its own
// out and back; the runs before it stay on record.

export const ORIGIN_LABEL: Record<PieceOrigin, string> = { new: 'New', reused: 'Reused as it is', remodeled: 'Remodeled' }

interface EarlierPiece { id: string; name: string; package_id: string; workshop_packages: { projects: { project_name: string } | null } | null }
interface StockStructure { id: string; name: string; kind: string | null }

/** Pieces on every plan and the store's piece types, to say where a piece comes from. */
export function useEarlierStructures(enabled = true) {
  return useQuery({
    queryKey: ['earlier-structures'],
    enabled,
    staleTime: 60000,
    queryFn: async () => {
      const [pc, ft] = await Promise.all([
        supabase.from('workshop_package_pieces').select('id, name, package_id, workshop_packages(projects(project_name))').order('created_at', { ascending: false }).limit(500),
        supabase.from('fixture_types').select('id, name, kind').eq('active', true).order('name'),
      ])
      if (pc.error) throw pc.error
      if (ft.error) throw ft.error
      return { pieces: (pc.data ?? []) as unknown as EarlierPiece[], types: (ft.data ?? []) as StockStructure[] }
    },
  })
}

const pieceWhere = (p: EarlierPiece) => `${p.name.trim()} · ${p.workshop_packages?.projects?.project_name?.trim() ?? 'another job'}`

/** One line under a piece's name: "Reused: Stage · Midroc Carrefour Event". */
export function useOriginLine(pieces: Pick<WorkshopPiece, 'origin' | 'from_piece_id' | 'from_fixture_type_id'>[]) {
  const needed = pieces.some(p => p.origin && p.origin !== 'new')
  const { data } = useEarlierStructures(needed)
  return useMemo(() => {
    const byPiece = new Map((data?.pieces ?? []).map(p => [p.id, pieceWhere(p)]))
    const byType = new Map((data?.types ?? []).map(t => [t.id, `${t.name.trim()} · in stock`]))
    return (p: Pick<WorkshopPiece, 'origin' | 'from_piece_id' | 'from_fixture_type_id'>) => {
      if (!p.origin || p.origin === 'new') return null
      const from = (p.from_piece_id && byPiece.get(p.from_piece_id)) || (p.from_fixture_type_id && byType.get(p.from_fixture_type_id)) || null
      return p.origin === 'reused' ? `Reused${from ? `: ${from}` : ' as it is'}` : `Remodeled${from ? ` from ${from}` : ''}`
    }
  }, [data])
}

/** Where it comes from, inside the piece dialog. "piece:<id>" or "type:<id>". */
export function OriginFields({ pieceId, origin, from, onOrigin, onFrom }: {
  pieceId: string | null; origin: PieceOrigin; from: string | null; onOrigin: (o: PieceOrigin) => void; onFrom: (v: string | null) => void
}) {
  const { data } = useEarlierStructures(origin !== 'new')
  const options = useMemo(() => [
    ...(data?.pieces ?? []).filter(p => p.id !== pieceId).map(p => ({ id: `piece:${p.id}`, label: pieceWhere(p) })),
    ...(data?.types ?? []).map(t => ({ id: `type:${t.id}`, label: `${t.name.trim()} · in stock` })),
  ], [data, pieceId])
  return (
    <div className="space-y-2">
      <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400">Where it comes from</span>
      <Segmented value={origin} onChange={onOrigin} ariaLabel="Where it comes from" size="sm"
        options={(['new', 'reused', 'remodeled'] as PieceOrigin[]).map(o => ({ value: o, label: ORIGIN_LABEL[o] }))} />
      {origin !== 'new' && (
        <>
          <SearchableSelect value={from} onChange={onFrom} options={options} placeholder="The earlier piece or structure (optional)" />
          <p className="text-xs text-slate-500">{origin === 'reused' ? 'Nothing to make or finish: it goes out as it is.' : 'Its changes are a work order on this piece, as any stage is.'}</p>
        </>
      )}
    </div>
  )
}

export const splitFrom = (v: string | null) => ({
  piece: v?.startsWith('piece:') ? v.slice(6) : null,
  type: v?.startsWith('type:') ? v.slice(5) : null,
})
export const joinFrom = (p: Pick<WorkshopPiece, 'from_piece_id' | 'from_fixture_type_id'> | null) =>
  p?.from_piece_id ? `piece:${p.from_piece_id}` : p?.from_fixture_type_id ? `type:${p.from_fixture_type_id}` : null

/** A piece that stayed in the store this run: it came back before the run started. */
export const notInRun = (pkg: Pick<WorkshopPackage, 'run_no' | 'run_started_at'>, p: Pick<WorkshopPiece, 'returned_at' | 'delivered_at'>) =>
  (pkg.run_no ?? 1) > 1 && !!pkg.run_started_at && !!p.returned_at && p.returned_at < pkg.run_started_at

interface RunRow {
  id: string; run_no: number; event_start: string | null; event_end: string | null; closed_by_name: string | null
  work_plan_run_pieces: { piece_id: string; quantity: number | null; returned_qty: number | null; returned_at: string | null; store_outcome: string | null }[]
}

export function useEarlierRuns(packageId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['work-plan-runs', packageId],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.from('work_plan_runs')
        .select('id, run_no, event_start, event_end, closed_by_name, work_plan_run_pieces(piece_id, quantity, returned_qty, returned_at, store_outcome)')
        .eq('package_id', packageId).order('run_no')
      if (error) throw error
      return (data ?? []) as unknown as RunRow[]
    },
  })
}

const days = (a: string | null, b: string | null) => a ? (b && b !== a ? `${shortDay(a)} to ${shortDay(b)}` : shortDay(a)) : 'no dates'

/** The event's runs: the one on now, the ones before it, and starting the next. */
export function EventRuns({ pkg, pieces, canArrange }: { pkg: WorkshopPackage; pieces: WorkshopPiece[]; canArrange: boolean }) {
  const runNo = pkg.run_no ?? 1
  const { data: runs = [] } = useEarlierRuns(pkg.id, runNo > 1)
  const [starting, setStarting] = useState(false)
  const name = new Map(pieces.map(p => [p.id, p.name]))
  return (
    <div className="border-b px-4 py-3 text-sm dark:border-slate-700">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200"><RotateCw className="h-4 w-4 text-slate-400" /> Run {runNo} on this project</span>
        <span className="text-xs text-slate-500">{runNo > 1 ? `${runNo - 1} earlier run${runNo > 2 ? 's' : ''} below` : 'If the client runs the event again, start the next run here'}</span>
        {canArrange && <button onClick={() => setStarting(true)} className="ml-auto rounded-md border px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">Start run {runNo + 1}</button>}
      </div>
      {runs.length > 0 && (
        <details className="mt-2">
          <summary className="flex cursor-pointer items-center gap-1 text-xs font-semibold text-slate-600 dark:text-slate-300"><History className="h-3.5 w-3.5" /> Earlier runs</summary>
          <ul className="mt-1 space-y-1.5">
            {runs.map(r => (
              <li key={r.id} className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
                <span className="font-semibold text-slate-700 dark:text-slate-200">Run {r.run_no}: {days(r.event_start, r.event_end)}</span>
                <span className="block">{r.work_plan_run_pieces.filter(x => x.returned_at || x.store_outcome).map(x => {
                  const back = x.quantity != null && x.returned_qty != null && Number(x.returned_qty) !== Number(x.quantity) ? ` ${Number(x.returned_qty)} of ${Number(x.quantity)} back` : ' back'
                  const store = x.store_outcome && x.store_outcome !== 'mixed' ? `, ${STORE_OUTCOME[x.store_outcome as keyof typeof STORE_OUTCOME]?.done.toLowerCase() ?? x.store_outcome}` : x.store_outcome ? ', checked' : ''
                  return `${name.get(x.piece_id) ?? 'A piece'}:${back}${store}`
                }).join(' · ') || 'Nothing recorded back'}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {starting && <StartRunDialog pkg={pkg} pieces={pieces} onClose={() => setStarting(false)} />}
    </div>
  )
}

function StartRunDialog({ pkg, pieces, onClose }: { pkg: WorkshopPackage; pieces: WorkshopPiece[]; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [start, setStart] = useState(todayISO())
  const [end, setEnd] = useState(todayISO())
  const [dismantle, setDismantle] = useState('')
  // Back in the store and fit to use go again by default; what was disposed or stays with the client doesn't.
  const [picked, setPicked] = useState<Set<string>>(() => new Set(pieces.filter(p => !p.no_dismantle && p.store_outcome !== 'dispose').map(p => p.id)))
  const [busy, setBusy] = useState(false)
  const toggle = (id: string) => setPicked(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const input = 'w-full rounded border px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
  const label = 'mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400'

  async function save() {
    setBusy(true)
    const { data: n, error } = await supabase.rpc('start_work_plan_run', { p_package: pkg.id, p_start: start, p_end: end, p_dismantle: dismantle || null, p_pieces: [...picked] })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    for (const k of [...PACKAGE_KEYS, 'work-plan-runs']) qc.invalidateQueries({ queryKey: [k] })
    toast(`Run ${n as number} started`, 'success')
    onClose()
  }

  return (
    <ActionDialog title={`Start run ${(pkg.run_no ?? 1) + 1}`}
      description="The client runs the event again on this project. This run is filed with what went out and came back, and the pieces you pick go round again: out, at the event, dismantled, back and checked."
      confirmLabel={`Start run ${(pkg.run_no ?? 1) + 1}`} busy={busy} canConfirm={!!start && !!end && end >= start && picked.size > 0} onConfirm={save} onClose={onClose}>
      <div className="grid grid-cols-3 gap-2">
        <div><span className={label}>Starts</span><input type="date" className={input} value={start} onChange={e => setStart(e.target.value)} /></div>
        <div><span className={label}>Ends</span><input type="date" className={input} value={end} onChange={e => setEnd(e.target.value)} /></div>
        <div><span className={label}>Comes down</span><input type="date" className={input} value={dismantle} onChange={e => setDismantle(e.target.value)} /></div>
      </div>
      <div>
        <span className={label}>Pieces that go again</span>
        <div className="max-h-64 space-y-1 overflow-y-auto">
          {pieces.map(p => (
            <label key={p.id} className="flex items-start gap-2 py-0.5 text-sm text-slate-700 dark:text-slate-200">
              <input type="checkbox" className="mt-1" checked={picked.has(p.id)} onChange={() => toggle(p.id)} />
              <span className="min-w-0 flex-1">{p.name}{p.quantity ? `, ${Number(p.quantity)} pcs` : ''}</span>
              {p.store_outcome === 'dispose' && <span className="text-xs text-slate-500">disposed</span>}
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-slate-500">A piece that needs changing for the new design gets a work order on it, as any stage does.</p>
      </div>
    </ActionDialog>
  )
}
