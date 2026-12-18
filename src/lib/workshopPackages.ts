import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'

// A project's work plan (606; first called the workshop package, the name its
// tables keep): the pieces being made or built and, for each,
// its stages. Every work order is one stage, given to the lead for that
// trade; QC and delivery are signed on the piece. "Waits for" is a flag,
// never a block.

export type PackageStage = 'fabrication' | 'finishing'
export const STAGE_LABEL: Record<PackageStage, string> = { fabrication: 'Fabrication', finishing: 'Finishing' }

export interface WorkshopPackage {
  id: string
  project_id: string
  title: string
  target_date: string | null
  note: string | null
  created_by_name: string | null
  created_at: string
  projects?: { project_name: string } | null
}

export interface WorkshopPiece {
  id: string
  package_id: string
  name: string
  quantity: number | null
  sort_order: number
  made_before: boolean
  no_finishing: boolean
  qc_signed_at: string | null
  qc_signed_by_name: string | null
  qc_note: string | null
  delivered_at: string | null
  delivered_by_name: string | null
  delivery_trip_id: string | null
}

export interface StageOrder {
  id: string
  code: string | null
  title: string | null
  scope_of_work: string
  status: 'requested' | 'in_progress' | 'completed' | 'cancelled'
  current_progress_pct: number | null
  project_id: string
  work_type: string | null
  assigned_lead_staff_id: string | null
  package_piece_id: string | null
  package_stage: PackageStage | null
  after_work_order_id: string | null
  updated_at: string
}

const WO_COLUMNS = 'id, code, title, scope_of_work, status, current_progress_pct, project_id, work_type, assigned_lead_staff_id, package_piece_id, package_stage, after_work_order_id, updated_at'

export const woName = (w: Pick<StageOrder, 'title' | 'scope_of_work'>) => (w.title || w.scope_of_work || '').trim()
export const pieceLabel = (p: Pick<WorkshopPiece, 'name' | 'quantity'>) => p.quantity ? `${p.name}, ${Number(p.quantity)} pcs` : p.name

/** PMs and operations arrange a work plan (and admin/executive), as can_arrange_workshop_package(). */
export function useCanArrangePackages() {
  const { hasRole, profile } = useAuth()
  return hasRole('admin', 'executive', 'operations_manager', 'project_manager') || !!profile?.is_operations_manager
}

/** Every package with its pieces, and every work order placed on one. */
export function useAllPackages() {
  return useQuery({
    queryKey: ['workshop-packages'],
    queryFn: async () => {
      const [pk, pc, wo] = await Promise.all([
        supabase.from('workshop_packages').select('*, projects(project_name)').order('created_at', { ascending: false }),
        supabase.from('workshop_package_pieces').select('*').order('sort_order'),
        supabase.from('work_orders').select(WO_COLUMNS).not('package_piece_id', 'is', null),
      ])
      if (pk.error) throw pk.error
      if (pc.error) throw pc.error
      if (wo.error) throw wo.error
      return { packages: (pk.data ?? []) as unknown as WorkshopPackage[], pieces: (pc.data ?? []) as WorkshopPiece[], orders: (wo.data ?? []) as StageOrder[] }
    },
  })
}

/** One package, its pieces, and every work order on its project (placed or not). */
export function usePackage(id: string | undefined) {
  return useQuery({
    queryKey: ['workshop-package', id],
    enabled: !!id,
    queryFn: async () => {
      const { data: pkg, error } = await supabase.from('workshop_packages').select('*, projects(project_name)').eq('id', id!).maybeSingle()
      if (error) throw error
      if (!pkg) return null
      const [pc, wo] = await Promise.all([
        supabase.from('workshop_package_pieces').select('*').eq('package_id', id!).order('sort_order'),
        supabase.from('work_orders').select(WO_COLUMNS).eq('project_id', (pkg as WorkshopPackage).project_id).order('created_at'),
      ])
      if (pc.error) throw pc.error
      if (wo.error) throw wo.error
      return { pkg: pkg as unknown as WorkshopPackage, pieces: (pc.data ?? []) as WorkshopPiece[], orders: (wo.data ?? []) as StageOrder[] }
    },
  })
}

/** The work plan of a project, if it has one. */
export function useProjectPackage(projectId: string | null | undefined) {
  return useQuery({
    queryKey: ['workshop-package-of', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await supabase.from('workshop_packages').select('id').eq('project_id', projectId!).maybeSingle()
      if (error) throw error
      return (data as { id: string } | null)?.id ?? null
    },
  })
}

export const PACKAGE_KEYS = ['workshop-packages', 'workshop-package', 'workshop-package-of', 'work-orders', 'work-order']

// ── Where a piece stands ────────────────────────────────────────────

const live = (w: StageOrder) => w.status !== 'cancelled'
const done = (w: StageOrder) => w.status === 'completed'

/** The open order this one waits for, if that order isn't done yet. Only flagged. */
export function waitingOn(w: StageOrder, byId: Map<string, StageOrder>): StageOrder | null {
  if (!w.after_work_order_id || done(w) || w.status === 'cancelled') return null
  const a = byId.get(w.after_work_order_id)
  return a && !done(a) && a.status !== 'cancelled' ? a : null
}

export type PieceState = 'delivered' | 'to_deliver' | 'qc' | 'finishing' | 'fabrication' | 'not_started' | 'empty'
export const PIECE_STATE: Record<PieceState, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'blue' }> = {
  delivered: { label: 'Delivered', tone: 'green' },
  to_deliver: { label: 'QC passed, to deliver', tone: 'blue' },
  qc: { label: 'Ready for QC', tone: 'green' },
  finishing: { label: 'In finishing', tone: 'amber' },
  fabrication: { label: 'In fabrication', tone: 'amber' },
  not_started: { label: 'Not started', tone: 'red' },
  empty: { label: 'No work orders yet', tone: 'slate' },
}

export interface PieceView {
  piece: WorkshopPiece
  fabrication: StageOrder[]
  finishing: StageOrder[]
  state: PieceState
  /** Every stage it needs has its orders done. */
  readyForQc: boolean
}

export function piecesView(pieces: WorkshopPiece[], orders: StageOrder[]): PieceView[] {
  return pieces.map(piece => {
    const mine = orders.filter(w => w.package_piece_id === piece.id && live(w))
    const fabrication = mine.filter(w => w.package_stage === 'fabrication')
    const finishing = mine.filter(w => w.package_stage === 'finishing')
    const fabDone = piece.made_before || (fabrication.length > 0 && fabrication.every(done))
    const finDone = piece.no_finishing || (finishing.length > 0 && finishing.every(done))
    const readyForQc = fabDone && finDone && (fabrication.length + finishing.length > 0 || piece.made_before)
    let state: PieceState
    if (piece.delivered_at) state = 'delivered'
    else if (piece.qc_signed_at) state = 'to_deliver'
    else if (readyForQc) state = 'qc'
    else if (!mine.length) state = 'empty'
    else if (fabDone) state = 'finishing'
    else if (mine.some(w => w.status !== 'requested' || Number(w.current_progress_pct ?? 0) > 0)) state = 'fabrication'
    else state = 'not_started'
    return { piece, fabrication, finishing, state, readyForQc }
  })
}

export interface NextStep { tone: 'green' | 'amber' | 'red' | 'slate'; text: string; sub: string; pieceId?: string; orderId?: string; kind: 'qc' | 'deliver' | 'waiting' | 'straight_to_qc' | 'add_finishing' | 'add_fabrication' | 'not_started' }

// Work that is its own last step: upholstery (a sofa, cushions, curtains),
// where the fabric is the finish. Such a piece usually goes straight to QC.
const SELF_FINISHED = /uphol|sofa|cushion|curtain|mattress|fabric|leather|ኩሽን|ሶፋ/i
export function finishesItself(w: Pick<StageOrder, 'title' | 'scope_of_work'>, leadTrade?: string | null) {
  return SELF_FINISHED.test(`${woName(w)} ${leadTrade ?? ''}`)
}

/** What the page says should happen next, most useful first. */
export function nextSteps(views: PieceView[], byId: Map<string, StageOrder>, leadName: (id: string | null) => string, leadTrade: (id: string | null) => string | null = () => null): NextStep[] {
  const out: NextStep[] = []
  for (const v of views) {
    const name = pieceLabel(v.piece)
    if (v.state === 'qc') out.push({ kind: 'qc', tone: 'green', pieceId: v.piece.id, text: `${name}: every stage is done. QC is next.`, sub: 'Check it and sign it off, then book the delivery' })
    if (v.state === 'to_deliver') out.push({ kind: 'deliver', tone: 'green', pieceId: v.piece.id, text: `${name}: QC passed, waiting to be delivered.`, sub: `Signed off by ${v.piece.qc_signed_by_name ?? 'someone'}` })
    if (v.piece.delivered_at) continue
    for (const w of [...v.fabrication, ...v.finishing]) {
      const a = waitingOn(w, byId)
      if (a) out.push({ kind: 'waiting', tone: 'red', orderId: w.id, text: `${name}: ${leadName(w.assigned_lead_staff_id)} is waiting on ${leadName(a.assigned_lead_staff_id)}.`, sub: `${w.code ?? 'This order'} comes after ${a.code ?? 'another order'}, which ${a.status === 'requested' ? 'has not started' : `is at ${Math.round(Number(a.current_progress_pct ?? 0))}%`}` })
    }
    if (!v.piece.made_before && !v.fabrication.length && !v.piece.qc_signed_at) out.push({ kind: 'add_fabrication', tone: 'amber', pieceId: v.piece.id, text: `${name} has no fabrication work order.`, sub: 'Add one, or mark it made before this system' })
    if (v.fabrication.length && !v.finishing.length && !v.piece.no_finishing && !v.piece.qc_signed_at) {
      if (v.fabrication.every(w => finishesItself(w, leadTrade(w.assigned_lead_staff_id)))) out.push({ kind: 'straight_to_qc', tone: 'amber', pieceId: v.piece.id, text: `${name}: does it go straight to QC?`, sub: 'Upholstery is usually its own last step, with nothing to paint or lacquer after it' })
      else out.push({ kind: 'add_finishing', tone: 'amber', pieceId: v.piece.id, text: `${name} has no finishing stage after it.`, sub: 'Add a finishing work order so the finisher knows it is coming, or send it straight to QC' })
    }
    for (const w of v.fabrication) if (w.status === 'requested' && !Number(w.current_progress_pct ?? 0)) out.push({ kind: 'not_started', tone: 'slate', orderId: w.id, text: `${name}: ${w.code ?? ''} ${woName(w)} has not started.`, sub: `Lead: ${leadName(w.assigned_lead_staff_id)}` })
  }
  const order = { waiting: 0, qc: 1, deliver: 2, straight_to_qc: 3, add_finishing: 3, add_fabrication: 4, not_started: 5 }
  return out.sort((a, b) => order[a.kind] - order[b.kind])
}

export function woTone(w: StageOrder, byId: Map<string, StageOrder>): { tone: 'green' | 'amber' | 'red' | 'slate'; label: string } {
  if (w.status === 'completed') return { tone: 'green', label: 'Done' }
  if (waitingOn(w, byId)) return { tone: 'red', label: `Waiting on ${byId.get(w.after_work_order_id!)?.code ?? 'another order'}` }
  const pct = Math.round(Number(w.current_progress_pct ?? 0))
  if (w.status === 'requested' && !pct) return { tone: 'slate', label: 'Not started' }
  return { tone: 'amber', label: `${pct}%` }
}
