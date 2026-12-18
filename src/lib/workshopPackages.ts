import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'

// A project's work plan (606; first called the workshop package, the name its
// tables keep): the pieces being made or built and, for each, its stages:
// Fabrication → Finishing → Delivery → Install → QC (607); a piece built on
// site goes Install → Finishing → QC. Every work order is one stage, given to the
// lead for that trade; delivery and QC are signed on the piece, and a piece
// marks any stage it doesn't need. "Waits for" is a flag, never a block.

export type PackageStage = 'fabrication' | 'finishing' | 'install'
export const STAGE_LABEL: Record<PackageStage, string> = { fabrication: 'Fabrication', finishing: 'Finishing', install: 'Install' }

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
  /** No fabrication work order: made before this system, or built on site. */
  made_before: boolean
  no_finishing: boolean
  /** Built where it stays (site work): nothing to deliver. */
  no_delivery: boolean
  /** Delivered ready to use: nothing to install. */
  no_install: boolean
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

export type PieceState = 'done' | 'qc' | 'install' | 'to_deliver' | 'finishing' | 'fabrication' | 'not_started' | 'empty'
export const PIECE_STATE: Record<PieceState, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'blue' }> = {
  done: { label: 'QC passed', tone: 'green' },
  qc: { label: 'Ready for QC', tone: 'green' },
  install: { label: 'Being installed', tone: 'amber' },
  to_deliver: { label: 'To deliver', tone: 'blue' },
  finishing: { label: 'In finishing', tone: 'amber' },
  fabrication: { label: 'In fabrication', tone: 'amber' },
  not_started: { label: 'Not started', tone: 'red' },
  empty: { label: 'No work orders yet', tone: 'slate' },
}

export interface PieceView {
  piece: WorkshopPiece
  fabrication: StageOrder[]
  finishing: StageOrder[]
  install: StageOrder[]
  state: PieceState
  /** Made: fabrication and finishing done or not needed. */
  made: boolean
  /** Delivered, or nothing to deliver. */
  delivered: boolean
  /** Every stage it needs is done: QC can sign it off. */
  readyForQc: boolean
}

export function piecesView(pieces: WorkshopPiece[], orders: StageOrder[]): PieceView[] {
  return pieces.map(piece => {
    const mine = orders.filter(w => w.package_piece_id === piece.id && live(w))
    const fabrication = mine.filter(w => w.package_stage === 'fabrication')
    const finishing = mine.filter(w => w.package_stage === 'finishing')
    const install = mine.filter(w => w.package_stage === 'install')
    const allDone = (l: StageOrder[], skip: boolean) => skip || (l.length > 0 && l.every(done))
    const fabDone = allDone(fabrication, piece.made_before)
    const made = fabDone && allDone(finishing, piece.no_finishing)
    const delivered = piece.no_delivery || !!piece.delivered_at
    const installed = allDone(install, piece.no_install)
    const hasWork = mine.length > 0 || piece.made_before
    const readyForQc = !piece.qc_signed_at && hasWork && made && delivered && installed
    // Built on site (nothing to deliver): installed first, finished after, as
    // the paint goes on the gypsum. In the workshop it is made, then delivered
    // and installed.
    const onSite = piece.no_delivery
    let state: PieceState
    if (piece.qc_signed_at) state = 'done'
    else if (readyForQc) state = 'qc'
    else if (!hasWork) state = 'empty'
    else if (onSite && fabDone) state = installed ? 'finishing' : 'install'
    else if (made && delivered) state = 'install'
    else if (made) state = 'to_deliver'
    else if (fabDone) state = 'finishing'
    else if (mine.some(w => w.status !== 'requested' || Number(w.current_progress_pct ?? 0) > 0)) state = 'fabrication'
    else state = 'not_started'
    return { piece, fabrication, finishing, install, state, made, delivered, readyForQc }
  })
}

export interface NextStep { tone: 'green' | 'amber' | 'red' | 'slate'; text: string; sub: string; pieceId?: string; orderId?: string; kind: 'qc' | 'deliver' | 'waiting' | 'skip_finishing' | 'add_finishing' | 'add_fabrication' | 'add_install' | 'not_started' }

// Work that is its own last step: upholstery (a sofa, cushions, curtains),
// where the fabric is the finish. Such a piece usually needs no finishing.
const SELF_FINISHED = /uphol|sofa|cushion|curtain|mattress|fabric|leather|ኩሽን|ሶፋ/i
export function finishesItself(w: Pick<StageOrder, 'title' | 'scope_of_work'>, leadTrade?: string | null) {
  return SELF_FINISHED.test(`${woName(w)} ${leadTrade ?? ''}`)
}

/** What the page says should happen next, most useful first. */
export function nextSteps(views: PieceView[], byId: Map<string, StageOrder>, leadName: (id: string | null) => string, leadTrade: (id: string | null) => string | null = () => null): NextStep[] {
  const out: NextStep[] = []
  for (const v of views) {
    const p = v.piece
    const name = pieceLabel(p)
    if (p.qc_signed_at) continue
    if (v.state === 'qc') out.push({ kind: 'qc', tone: 'green', pieceId: p.id, text: `${name}: every stage is done. QC is next.`, sub: 'Check it and sign it off' })
    if (v.state === 'to_deliver') out.push({ kind: 'deliver', tone: 'green', pieceId: p.id, text: `${name}: made, ready to deliver.`, sub: 'Book the trip, or mark it delivered' })
    for (const w of [...v.fabrication, ...v.finishing, ...v.install]) {
      const a = waitingOn(w, byId)
      if (a) out.push({ kind: 'waiting', tone: 'red', orderId: w.id, text: `${name}: ${leadName(w.assigned_lead_staff_id)} is waiting on ${leadName(a.assigned_lead_staff_id)}.`, sub: `${w.code ?? 'This order'} comes after ${a.code ?? 'another order'}, which ${a.status === 'requested' ? 'has not started' : `is at ${Math.round(Number(a.current_progress_pct ?? 0))}%`}` })
    }
    if (!p.made_before && !v.fabrication.length) out.push({ kind: 'add_fabrication', tone: 'amber', pieceId: p.id, text: `${name} has no fabrication work order.`, sub: 'Add one, or mark it not needed (made before this system, or built on site)' })
    if (v.fabrication.length && !v.finishing.length && !p.no_finishing) {
      if (v.fabrication.every(w => finishesItself(w, leadTrade(w.assigned_lead_staff_id)))) out.push({ kind: 'skip_finishing', tone: 'amber', pieceId: p.id, text: `${name}: does it need finishing?`, sub: 'Upholstery is usually its own last step, with nothing to paint or lacquer after it' })
      else out.push({ kind: 'add_finishing', tone: 'amber', pieceId: p.id, text: `${name} has no finishing stage after it.`, sub: 'Add a finishing work order so the finisher knows it is coming, or mark finishing not needed' })
    }
    if (((v.made && v.delivered) || (p.no_delivery && p.made_before)) && !p.no_install && !v.install.length) out.push({ kind: 'add_install', tone: 'amber', pieceId: p.id, text: `${name}: is it installed on site?`, sub: 'Add the install work order, or mark install not needed' })
    for (const w of [...v.fabrication, ...v.install]) if (w.status === 'requested' && !Number(w.current_progress_pct ?? 0) && !waitingOn(w, byId)) out.push({ kind: 'not_started', tone: 'slate', orderId: w.id, text: `${name}: ${w.code ?? ''} ${woName(w)} has not started.`, sub: `Lead: ${leadName(w.assigned_lead_staff_id)}` })
  }
  const order = { waiting: 0, qc: 1, deliver: 2, add_install: 3, skip_finishing: 3, add_finishing: 3, add_fabrication: 4, not_started: 5 }
  return out.sort((a, b) => order[a.kind] - order[b.kind])
}

export function woTone(w: StageOrder, byId: Map<string, StageOrder>): { tone: 'green' | 'amber' | 'red' | 'slate'; label: string } {
  if (w.status === 'completed') return { tone: 'green', label: 'Done' }
  if (waitingOn(w, byId)) return { tone: 'red', label: `Waiting on ${byId.get(w.after_work_order_id!)?.code ?? 'another order'}` }
  const pct = Math.round(Number(w.current_progress_pct ?? 0))
  if (w.status === 'requested' && !pct) return { tone: 'slate', label: 'Not started' }
  return { tone: 'amber', label: `${pct}%` }
}

/**
 * A piece made from a work order that is one piece on its own: its title for
 * the name, and the count when the title says one ("Sofa 2pcs" → Sofa, 2).
 * Site work is built where it stays: no workshop fabrication, nothing to
 * deliver, and the order is its install stage.
 */
export function pieceFromOrder(w: Pick<StageOrder, 'title' | 'scope_of_work' | 'work_type'>): { name: string; quantity: number | null; stage: PackageStage; onSite: boolean } {
  const title = woName(w)
  const m = title.match(/[,(\s-]*(\d+(?:\.\d+)?)\s*(?:pcs|pc|pieces|piece|nos|no\.?|units?|sets?)\b\.?\)?/i)
  const quantity = m ? Number(m[1]) : null
  const name = (m ? title.replace(m[0], ' ') : title).replace(/\s{2,}/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '') || title
  const onSite = w.work_type === 'site'
  return { name: name.slice(0, 120), quantity: quantity && quantity > 0 ? quantity : null, stage: onSite ? 'install' : 'fabrication', onSite }
}
