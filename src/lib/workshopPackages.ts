import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'

// A project's work plan (606; first called the workshop package, the name its
// tables keep): the pieces being made or built and, for each, its stages:
// Fabrication → Finishing → Delivery → Install → QC (607); a piece built on
// site goes Install → Finishing → QC. Every work order is one stage, given to the
// lead for that trade; delivery and QC are signed on the piece, and a piece
// marks any stage it doesn't need. "Waits for" is a flag, never a block.
// An event plan (615) goes on after QC: Live → Dismantle → Bring back → Back
// in store, where each piece is checked: reuse, repair or dispose.

/** The stages that make or build a piece. */
export type BuildStage = 'fabrication' | 'finishing' | 'install'
/** An event's stages: taking it down, and repairing what came back damaged. */
export type EventStage = 'dismantle' | 'repair'
export type PackageStage = BuildStage | EventStage
export const STAGE_LABEL: Record<PackageStage, string> = { fabrication: 'Fabrication', finishing: 'Finishing', install: 'Install', dismantle: 'Dismantle', repair: 'Repair' }

export type StoreOutcome = 'reuse' | 'repair' | 'dispose'
/** Why part of a piece stayed behind (616). */
export type LeftReason = 'left_at_venue' | 'given_to_client' | 'broken_thrown'
export const LEFT_REASON: Record<LeftReason, string> = { left_at_venue: 'left at the venue', given_to_client: 'given to the client', broken_thrown: 'broken, thrown away there' }
export const STORE_OUTCOME: Record<StoreOutcome, { label: string; done: string; tone: 'green' | 'amber' | 'slate' }> = {
  reuse: { label: 'Reuse', done: 'Kept in store', tone: 'green' },
  repair: { label: 'Repair', done: 'To repair', tone: 'amber' },
  dispose: { label: 'Dispose', done: 'Disposed', tone: 'slate' },
}

export interface WorkshopPackage {
  id: string
  project_id: string
  title: string
  target_date: string | null
  note: string | null
  created_by_name: string | null
  created_at: string
  /** An event (615): it lives for its days, then is dismantled and brought back. */
  is_event: boolean
  event_start: string | null
  event_end: string | null
  /** The day it comes down; the event's last day when not given. */
  dismantle_date: string | null
  /** The site work order that takes the whole event down. */
  dismantle_work_order_id: string | null
  /** An event that runs again on the same project (627): which run is on now, and since when. */
  run_no?: number
  run_started_at?: string | null
  projects?: { project_name: string } | null
}

/** How many came back: counted on bring back, else the piece's count (null when it has none). */
export const backCount = (p: Pick<WorkshopPiece, 'returned_qty' | 'quantity'>) => p.returned_qty != null ? Number(p.returned_qty) : p.quantity != null ? Number(p.quantity) : null
/** Marked back, but none of it came back: nothing for the store to check. */
export const nothingBack = (p: Pick<WorkshopPiece, 'returned_at' | 'returned_qty'>) => !!p.returned_at && p.returned_qty != null && Number(p.returned_qty) === 0

export type EventPlan = Pick<WorkshopPackage, 'is_event' | 'event_start' | 'event_end' | 'dismantle_date' | 'dismantle_work_order_id'>
export const dismantleDay = (p: Pick<EventPlan, 'dismantle_date' | 'event_end'>) => p.dismantle_date ?? p.event_end

/** Today, as YYYY-MM-DD in local time. */
export function todayISO() {
  const d = new Date()
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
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
  /** An event piece that stays: the client keeps it, or it is given away. */
  no_dismantle: boolean
  returned_at: string | null
  returned_by_name: string | null
  return_trip_id: string | null
  /** One outcome, or 'mixed' when the count back is split (616). */
  store_outcome: StoreOutcome | 'mixed' | null
  store_note: string | null
  /** By count (616): how many came back, how many stayed and why. */
  returned_qty: number | null
  left_qty: number | null
  left_reason: LeftReason | null
  left_note: string | null
  store_reuse_qty: number | null
  store_repair_qty: number | null
  store_dispose_qty: number | null
  store_checked_at: string | null
  store_checked_by_name: string | null
  /** A fixture on the job's kit list (626): sent out and counted back on the store sheet, not by hand here. */
  project_fixture_id?: string | null
  /** The BOQ line it was made from (626). */
  boq_item_id?: string | null
  /** Where it comes from (627): made new, reused as it is, or remodeled from an earlier structure. */
  origin?: PieceOrigin
  from_piece_id?: string | null
  from_fixture_type_id?: string | null
}

export type PieceOrigin = 'new' | 'reused' | 'remodeled'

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
  /** When the lead aims to finish this stage. */
  target_completion_date: string | null
  /** The day the work began (629). */
  started_on: string | null
  updated_at: string
}

const WO_COLUMNS = 'id, code, title, scope_of_work, status, current_progress_pct, project_id, work_type, assigned_lead_staff_id, package_piece_id, package_stage, after_work_order_id, target_completion_date, started_on, updated_at'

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
        supabase.from('workshop_packages').select('*, projects(project_name, costing_closed_at)').order('created_at', { ascending: false }),
        supabase.from('workshop_package_pieces').select('*').order('sort_order'),
        // On a piece, or the order that dismantles a whole event.
        supabase.from('work_orders').select(WO_COLUMNS).or('package_piece_id.not.is.null,package_stage.eq.dismantle'),
      ])
      if (pk.error) throw pk.error
      if (pc.error) throw pc.error
      if (wo.error) throw wo.error
      // Plans of closed projects leave the list, with their pieces and orders.
      const all = (pk.data ?? []) as unknown as (WorkshopPackage & { projects: { costing_closed_at: string | null } | null })[]
      const closed = all.filter(p => p.projects?.costing_closed_at)
      const gone = new Set(closed.map(p => p.id)), goneJobs = new Set(closed.map(p => p.project_id))
      return {
        packages: all.filter(p => !gone.has(p.id)) as WorkshopPackage[],
        pieces: ((pc.data ?? []) as WorkshopPiece[]).filter(p => !gone.has(p.package_id)),
        orders: ((wo.data ?? []) as StageOrder[]).filter(w => !goneJobs.has(w.project_id)),
      }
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
      const { data, error } = await supabase.from('workshop_packages').select('id, dismantle_work_order_id').eq('project_id', projectId!).maybeSingle()
      if (error) throw error
      return (data as { id: string; dismantle_work_order_id: string | null } | null) ?? null
    },
  })
}

/** Bring event pieces back, and check them in the store: as can_return_workshop_piece(). */
export function useCanReturnPieces() {
  const { hasRole } = useAuth()
  return useCanArrangePackages() || hasRole('logistics_officer', 'stock_manager')
}

/** A piece that comes from the job's kit: its out and back are the store sheet's (626). */
export const fromKit = (p: Pick<WorkshopPiece, 'project_fixture_id'>) => !!p.project_fixture_id

export const PACKAGE_KEYS = ['workshop-packages', 'workshop-package', 'workshop-package-of', 'work-orders', 'work-order', 'workshop-plan-trips']

// ── Events (615) ────────────────────────────────────────────────────

export const shortDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
/** "20–22 Dec", "20 Dec", or nothing. */
export function eventDays(p: Pick<WorkshopPackage, 'event_start' | 'event_end'>) {
  if (!p.event_start) return p.event_end ? `until ${shortDay(p.event_end)}` : ''
  if (!p.event_end || p.event_end === p.event_start) return shortDay(p.event_start)
  const [a, b] = [shortDay(p.event_start), shortDay(p.event_end)]
  return a.split(' ')[1] === b.split(' ')[1] ? `${a.split(' ')[0]}–${b}` : `${a} – ${b}`
}

// ── Trips booked from a plan (617) ─────────────────────────────────
// The trip form ties a new trip to its pieces (?pieces=&leg=); when the trip
// is done they are delivered, or back at the workshop; cancelled, free again.

export type TripLeg = 'delivery' | 'return'
export function planTripHref(o: { planId: string; projectId: string; name: string; leg: TripLeg; pieces: string[]; workOrderId?: string | null }) {
  const q = new URLSearchParams({ project_id: o.projectId, name: o.name, leg: o.leg, pieces: o.pieces.join(','), plan: o.planId })
  if (o.workOrderId) q.set('work_order', o.workOrderId)
  return `/transportation/new?${q.toString()}`
}
/** A trip from the event back to the workshop, for the work order that takes it down, so it shows under that job's requests. */
export const returnTripHref = (pkg: Pick<WorkshopPackage, 'id' | 'project_id'>, project: string, workOrderId: string | null | undefined, pieces: string[]) =>
  planTripHref({ planId: pkg.id, projectId: pkg.project_id, name: `Return from the event: ${project}`, leg: 'return', pieces, workOrderId })
export const deliveryTripHref = (pkg: Pick<WorkshopPackage, 'id' | 'project_id'>, piece: Pick<WorkshopPiece, 'id' | 'name'>) =>
  planTripHref({ planId: pkg.id, projectId: pkg.project_id, name: `Delivery: ${piece.name}`, leg: 'delivery', pieces: [piece.id] })

export interface PieceTrip { id: string; request_name: string | null; job_status: string | null; requested_date: string | null }
export const TRIP_STATUS: Record<string, { label: string; tone: 'green' | 'amber' | 'blue' | 'slate' | 'red' }> = {
  requested: { label: 'Waiting for logistics', tone: 'amber' },
  assigned: { label: 'Driver assigned', tone: 'blue' },
  in_progress: { label: 'On the way', tone: 'blue' },
  completed: { label: 'Done', tone: 'green' },
  cancelled: { label: 'Cancelled', tone: 'red' },
}
export const tripStatus = (t: PieceTrip | undefined) => TRIP_STATUS[t?.job_status ?? 'requested'] ?? TRIP_STATUS.requested

/** The trips the pieces of a plan are on, by id. */
export function usePieceTrips(pieces: Pick<WorkshopPiece, 'delivery_trip_id' | 'return_trip_id'>[]) {
  const ids = [...new Set(pieces.flatMap(p => [p.delivery_trip_id, p.return_trip_id]).filter(Boolean) as string[])].sort()
  return useQuery({
    queryKey: ['workshop-plan-trips', ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from('transportation_requests').select('id, request_name, job_status, requested_date').in('id', ids)
      if (error) throw error
      return new Map(((data ?? []) as PieceTrip[]).map(t => [t.id, t]))
    },
  })
}
export const dismantleOrderHref = (pkg: Pick<WorkshopPackage, 'id' | 'project_id' | 'dismantle_date' | 'event_end'>, project: string) =>
  `/work-orders/new?project_id=${pkg.project_id}&title=${encodeURIComponent(`Dismantle: ${project}`)}${dismantleDay(pkg) ? `&target=${dismantleDay(pkg)}` : ''}&plan_dismantle=${pkg.id}`

// ── Where a piece stands ────────────────────────────────────────────

const live = (w: StageOrder) => w.status !== 'cancelled'
const done = (w: StageOrder) => w.status === 'completed'

/** The open order this one waits for, if that order isn't done yet. Only flagged. */
export function waitingOn(w: StageOrder, byId: Map<string, StageOrder>): StageOrder | null {
  if (!w.after_work_order_id || done(w) || w.status === 'cancelled') return null
  const a = byId.get(w.after_work_order_id)
  return a && !done(a) && a.status !== 'cancelled' ? a : null
}

export type EventState = 'live' | 'dismantle' | 'to_return' | 'to_check' | 'stored'
export type PieceState = 'done' | 'qc' | 'install' | 'to_deliver' | 'finishing' | 'fabrication' | 'not_started' | 'empty' | EventState
export const PIECE_STATE: Record<PieceState, { label: string; tone: 'green' | 'amber' | 'red' | 'slate' | 'blue' }> = {
  stored: { label: 'Back in store', tone: 'green' },
  to_check: { label: 'To check in store', tone: 'amber' },
  to_return: { label: 'To bring back', tone: 'blue' },
  dismantle: { label: 'To dismantle', tone: 'amber' },
  live: { label: 'At the event', tone: 'blue' },
  done: { label: 'QC passed', tone: 'green' },
  qc: { label: 'Ready for QC', tone: 'green' },
  install: { label: 'Being installed', tone: 'amber' },
  to_deliver: { label: 'To deliver', tone: 'blue' },
  finishing: { label: 'In finishing', tone: 'amber' },
  fabrication: { label: 'In fabrication', tone: 'amber' },
  not_started: { label: 'Not started', tone: 'red' },
  empty: { label: 'No work orders yet', tone: 'slate' },
}
/** Nothing more to do on it: QC passed (and, at an event, it stays), or checked back in the store. */
export const isFinished = (v: Pick<PieceView, 'state' | 'piece'>, plan?: EventPlan | null) =>
  v.state === 'stored' || (v.state === 'done' && (!plan?.is_event || v.piece.no_dismantle))
export const EVENT_STATES: EventState[] = ['live', 'dismantle', 'to_return', 'to_check', 'stored']

export interface PieceView {
  piece: WorkshopPiece
  fabrication: StageOrder[]
  finishing: StageOrder[]
  install: StageOrder[]
  /** Its own dismantle orders, else the one that takes the whole event down. */
  dismantle: StageOrder[]
  repair: StageOrder[]
  /** Every dismantle order on it is done. */
  dismantled: boolean
  state: PieceState
  /** Made: fabrication and finishing done or not needed. */
  made: boolean
  /** Delivered, or nothing to deliver. */
  delivered: boolean
  /** Every stage it needs is done: QC can sign it off. */
  readyForQc: boolean
}

export function piecesView(pieces: WorkshopPiece[], orders: StageOrder[], plan?: EventPlan | null, today = todayISO()): PieceView[] {
  const whole = plan?.is_event && plan.dismantle_work_order_id ? orders.find(w => w.id === plan.dismantle_work_order_id && live(w)) : undefined
  return pieces.map(piece => {
    const mine = orders.filter(w => w.package_piece_id === piece.id && live(w))
    const fabrication = mine.filter(w => w.package_stage === 'fabrication')
    const finishing = mine.filter(w => w.package_stage === 'finishing')
    const install = mine.filter(w => w.package_stage === 'install')
    const own = mine.filter(w => w.package_stage === 'dismantle')
    const dismantle = own.length ? own : whole ? [whole] : []
    const repair = mine.filter(w => w.package_stage === 'repair')
    const dismantled = dismantle.length > 0 && dismantle.every(done)
    const allDone = (l: StageOrder[], skip: boolean) => skip || (l.length > 0 && l.every(done))
    const fabDone = allDone(fabrication, piece.made_before)
    const made = fabDone && allDone(finishing, piece.no_finishing)
    const delivered = piece.no_delivery || !!piece.delivered_at
    const installed = allDone(install, piece.no_install)
    const hasWork = fabrication.length + finishing.length + install.length > 0 || piece.made_before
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
    // At an event, a piece is live once QC passed or the event has opened,
    // whatever was left; then it comes down, comes back and is checked.
    if (plan?.is_event && !piece.no_dismantle && (piece.qc_signed_at || (plan.event_start && today >= plan.event_start))) {
      const day = dismantleDay(plan)
      const started = dismantle.some(w => w.status !== 'requested' || Number(w.current_progress_pct ?? 0) > 0)
      if (piece.store_outcome || nothingBack(piece)) state = 'stored'
      else if (piece.returned_at) state = 'to_check'
      else if (dismantled) state = 'to_return'
      else if (started || (day && today >= day)) state = 'dismantle'
      else state = 'live'
    }
    return { piece, fabrication, finishing, install, dismantle, repair, dismantled, state, made, delivered, readyForQc }
  })
}

export interface NextStep { tone: 'green' | 'amber' | 'red' | 'slate'; text: string; sub: string; pieceId?: string; orderId?: string; kind: 'late' | 'risk' | 'dates' | 'qc' | 'deliver' | 'waiting' | 'skip_finishing' | 'add_finishing' | 'add_fabrication' | 'add_install' | 'not_started' | 'event_dates' | 'add_dismantle' | 'return' | 'store_check' }

const pcs = (n: number) => n === 1 ? '1 piece' : `${n} pieces`

// Work that is its own last step: upholstery (a sofa, cushions, curtains),
// where the fabric is the finish. Such a piece usually needs no finishing.
const SELF_FINISHED = /uphol|sofa|cushion|curtain|mattress|fabric|leather|ኩሽን|ሶፋ/i
export function finishesItself(w: Pick<StageOrder, 'title' | 'scope_of_work'>, leadTrade?: string | null) {
  return SELF_FINISHED.test(`${woName(w)} ${leadTrade ?? ''}`)
}

/** What the page says should happen next, most useful first. */
export function nextSteps(views: PieceView[], byId: Map<string, StageOrder>, leadName: (id: string | null) => string, leadTrade: (id: string | null) => string | null = () => null,
  plan?: EventPlan | null, today = todayISO()): NextStep[] {
  const out: NextStep[] = []
  if (plan?.is_event) {
    const comingDown = views.filter(v => !v.piece.no_dismantle && !v.piece.returned_at && !v.piece.store_outcome)
    const d = dismantleDay(plan)
    if (!plan.event_start || !d) out.push({ kind: 'event_dates', tone: 'amber', text: 'When is the event?', sub: 'Set its days and the dismantle day, so the crew is booked and the PM is reminded' })
    if (comingDown.some(v => !v.dismantle.length)) {
      const soon = !!d && d <= addDays(today, 1)
      out.push({ kind: 'add_dismantle', tone: soon ? 'red' : 'amber', text: d ? `Who dismantles on ${shortDay(d)}?` : 'Who dismantles it?', sub: 'No dismantle work order yet. Raise it with its lead and crew, so their days and overtime count' })
    }
    const back = views.filter(v => v.state === 'to_return')
    if (back.length) out.push({ kind: 'return', tone: 'green', text: `${pcs(back.length)} dismantled, to bring back.`, sub: 'Book the return trip, then mark them back at the workshop' })
    const check = views.filter(v => v.state === 'to_check')
    if (check.length) out.push({ kind: 'store_check', tone: 'amber', text: `${pcs(check.length)} back, to check in the store.`, sub: 'For each: reuse, repair or dispose' })
  }
  for (const v of views) {
    const p = v.piece
    const name = pieceLabel(p)
    if (p.qc_signed_at || EVENT_STATES.includes(v.state as EventState)) continue
    if (v.state === 'qc') out.push({ kind: 'qc', tone: 'green', pieceId: p.id, text: `${name}: every stage is done. QC is next.`, sub: 'Check it and sign it off' })
    if (v.state === 'to_deliver') out.push({ kind: 'deliver', tone: 'green', pieceId: p.id, text: `${name}: made, ready to deliver.`, sub: 'Book the trip, or mark it delivered' })
    for (const w of [...v.fabrication, ...v.finishing, ...v.install]) {
      const a = waitingOn(w, byId)
      if (a) out.push({ kind: 'waiting', tone: 'red', orderId: w.id, text: `${name}: ${leadName(w.assigned_lead_staff_id)} is waiting on ${leadName(a.assigned_lead_staff_id)}.`, sub: `${w.code ?? 'This order'} comes after ${a.code ?? 'another order'}, which ${a.status === 'requested' ? 'has not started' : !Number(a.current_progress_pct ?? 0) ? 'has started' : `is at ${Math.round(Number(a.current_progress_pct ?? 0))}%`}` })
    }
    if (!p.made_before && !v.fabrication.length) out.push({ kind: 'add_fabrication', tone: 'amber', pieceId: p.id, text: `${name} has no fabrication work order.`, sub: 'Add one, or mark it not needed (made before this system, or built on site)' })
    if (v.fabrication.length && !v.finishing.length && !p.no_finishing) {
      if (v.fabrication.every(w => finishesItself(w, leadTrade(w.assigned_lead_staff_id)))) out.push({ kind: 'skip_finishing', tone: 'amber', pieceId: p.id, text: `${name}: does it need finishing?`, sub: 'Upholstery is usually its own last step, with nothing to paint or lacquer after it' })
      else out.push({ kind: 'add_finishing', tone: 'amber', pieceId: p.id, text: `${name} has no finishing stage after it.`, sub: 'Add a finishing work order so the finisher knows it is coming, or mark finishing not needed' })
    }
    if (((v.made && v.delivered) || (p.no_delivery && p.made_before)) && !p.no_install && !v.install.length) out.push({ kind: 'add_install', tone: 'amber', pieceId: p.id, text: `${name}: is it installed on site?`, sub: 'Add the install work order, or mark install not needed' })
    for (const w of [...v.fabrication, ...v.install]) if (w.status === 'requested' && !Number(w.current_progress_pct ?? 0) && !waitingOn(w, byId)) out.push({ kind: 'not_started', tone: 'slate', orderId: w.id, text: `${name}: ${w.code ?? ''} ${woName(w)} has not started.`, sub: `Lead: ${leadName(w.assigned_lead_staff_id)}` })
  }
  const order: Record<NextStep['kind'], number> = { late: 0, risk: 0, dates: 1, waiting: 0, add_dismantle: 0, qc: 1, return: 1, store_check: 1, deliver: 2, event_dates: 2, add_install: 3, skip_finishing: 3, add_finishing: 3, add_fabrication: 4, not_started: 5 }
  return out.sort((a, b) => order[a.kind] - order[b.kind])
}

export function addDays(iso: string, n: number) {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Going, with nothing to measure yet: "Started 29 Dec", or "Started" when the day wasn't recorded. */
export const startedLabel = (w: Pick<StageOrder, 'started_on'>) => w.started_on ? `Started ${shortDay(w.started_on)}` : 'Started'
/** Nobody has said the work began. */
export const notStarted = (w: Pick<StageOrder, 'status' | 'current_progress_pct'>) => w.status === 'requested' && !Number(w.current_progress_pct ?? 0)

export function woTone(w: StageOrder, byId: Map<string, StageOrder>): { tone: 'green' | 'amber' | 'red' | 'slate'; label: string } {
  if (w.status === 'completed') return { tone: 'green', label: 'Done' }
  if (waitingOn(w, byId)) return { tone: 'red', label: `Waiting on ${byId.get(w.after_work_order_id!)?.code ?? 'another order'}` }
  const pct = Math.round(Number(w.current_progress_pct ?? 0))
  if (w.status === 'requested' && !pct) return { tone: 'slate', label: 'Not started' }
  return { tone: 'amber', label: pct ? `${pct}%` : startedLabel(w) }
}

/**
 * A piece made from a work order that is one piece on its own: its title for
 * the name, and the count when the title says one ("Sofa 2pcs" → Sofa, 2).
 * Site work is built where it stays: no workshop fabrication, nothing to
 * deliver, and the order is its install stage.
 */
export function pieceFromOrder(w: Pick<StageOrder, 'title' | 'scope_of_work' | 'work_type'>): { name: string; quantity: number | null; stage: BuildStage; onSite: boolean } {
  const title = woName(w)
  const m = title.match(/[,(\s-]*(\d+(?:\.\d+)?)\s*(?:pcs|pc|pieces|piece|nos|no\.?|units?|sets?)\b\.?\)?/i)
  const quantity = m ? Number(m[1]) : null
  const name = (m ? title.replace(m[0], ' ') : title).replace(/\s{2,}/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '') || title
  const onSite = w.work_type === 'site'
  return { name: name.slice(0, 120), quantity: quantity && quantity > 0 ? quantity : null, stage: onSite ? 'install' : 'fabrication', onSite }
}

// ── A plan at a glance (the Work plans page's project cards) ─────────

/** A stage is at risk when it is due within this many days … */
export const RISK_DAYS = 3
/** … and less than this much of it is done. */
export const RISK_PCT = 50

export type OrderHealth = 'done' | 'late' | 'risk' | 'ok'
/** Done, past its date, close to its date with little done, or fine. */
export function orderHealth(w: Pick<StageOrder, 'status' | 'target_completion_date' | 'current_progress_pct'>, today = todayISO()): OrderHealth {
  // At 100% the work is done; the PM still closes the order.
  if (w.status === 'completed' || Number(w.current_progress_pct ?? 0) >= 100) return 'done'
  const due = w.target_completion_date
  if (!due || w.status === 'cancelled') return 'ok'
  if (due < today) return 'late'
  if (due <= addDays(today, RISK_DAYS) && Number(w.current_progress_pct ?? 0) < RISK_PCT) return 'risk'
  return 'ok'
}
/** Whole days from a to b (YYYY-MM-DD). */
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5)
export const orderPct = (w: Pick<StageOrder, 'status' | 'current_progress_pct'>) => w.status === 'completed' ? 100 : Math.max(0, Math.min(100, Math.round(Number(w.current_progress_pct ?? 0))))

/** A later stage due before an earlier one on the same piece. */
export interface DateClash { piece: WorkshopPiece; first: StageOrder; then: StageOrder }

export type PlanHealth = 'late' | 'risk' | 'on_track' | 'empty' | 'finished'
export interface PlanSummary {
  pkg: WorkshopPackage
  name: string
  /** Workshop, Site work, Workshop and site, Event, or Plan started. */
  kind: string
  health: PlanHealth
  label: string
  /** Average progress of its stages, done ones counting 100. */
  pct: number
  orders: StageOrder[]
  open: StageOrder[]
  late: StageOrder[]
  risk: StageOrder[]
  clashes: DateClash[]
  leadIds: string[]
}
const stages = (n: number) => n === 1 ? '1 stage' : `${n} stages`

export function planSummary(pkg: WorkshopPackage, views: PieceView[], today = todayISO()): PlanSummary {
  const byId = new Map<string, StageOrder>()
  for (const v of views) for (const w of [...v.fabrication, ...v.finishing, ...v.install, ...v.dismantle, ...v.repair]) byId.set(w.id, w)
  const orders = [...byId.values()]
  const open = orders.filter(w => w.status !== 'completed')
  const late = open.filter(w => orderHealth(w, today) === 'late')
  const risk = open.filter(w => orderHealth(w, today) === 'risk')
  const clashes: DateClash[] = []
  for (const v of views) {
    const steps = v.piece.no_delivery ? [v.install, v.finishing] : [v.fabrication, v.finishing, v.install]
    for (let i = 0; i + 1 < steps.length; i++) {
      const first = steps[i].filter(w => w.target_completion_date).sort((a, b) => b.target_completion_date!.localeCompare(a.target_completion_date!))[0]
      const then = steps[i + 1].filter(w => w.target_completion_date && w.status !== 'completed').sort((a, b) => a.target_completion_date!.localeCompare(b.target_completion_date!))[0]
      if (first && then && then.target_completion_date! < first.target_completion_date!) clashes.push({ piece: v.piece, first, then })
    }
  }
  const site = orders.some(w => w.work_type === 'site'), shop = orders.some(w => w.work_type !== 'site')
  const kind = pkg.is_event ? 'Event' : site && shop ? 'Workshop and site' : site ? 'Site work' : shop ? 'Workshop' : 'Plan started'
  const finished = views.length > 0 && views.every(v => isFinished(v, pkg))
  const health: PlanHealth = !views.length ? 'empty' : finished ? 'finished' : late.length ? 'late' : risk.length ? 'risk' : 'on_track'
  const label = health === 'late' ? `${stages(late.length)} late` : health === 'risk' ? `${stages(risk.length)} at risk` : health === 'finished' ? 'Finished'
    : health === 'empty' ? 'Nothing on it yet' : open.length ? 'On track' : 'Being finished'
  const pct = finished ? 100 : orders.length ? Math.round(orders.reduce((s, w) => s + orderPct(w), 0) / orders.length) : 0
  const leadIds = [...new Set(orders.map(w => w.assigned_lead_staff_id).filter((x): x is string => !!x))]
  return { pkg, name: pkg.projects?.project_name?.trim() || pkg.title, kind, health, label, pct, orders, open, late, risk, clashes, leadIds }
}
const HEALTH_RANK: Record<PlanHealth, number> = { late: 0, risk: 1, on_track: 2, empty: 3, finished: 4 }
/** Late plans first, then at risk, on track, empty and finished; newest first within each. */
export const byPlanHealth = (a: PlanSummary, b: PlanSummary) => HEALTH_RANK[a.health] - HEALTH_RANK[b.health] || b.pkg.created_at.localeCompare(a.pkg.created_at)

/** A colour for each project, the same on every view: given out in the order the plans were started. */
export const PLAN_COLORS = ['#2563eb', '#ea580c', '#0d9488', '#7c3aed', '#db2777', '#0891b2', '#65a30d', '#c026d3']
export function planColors(packages: Pick<WorkshopPackage, 'id' | 'created_at'>[]) {
  const ordered = [...packages].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
  return new Map(ordered.map((p, i) => [p.id, PLAN_COLORS[i % PLAN_COLORS.length]]))
}

/** The status pill for a plan's health. */
export const HEALTH_PILL: Record<PlanHealth, string> = {
  late: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300',
  risk: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  on_track: 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  empty: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
  finished: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
}

const dayCount = (n: number) => `${n} day${n === 1 ? '' : 's'}`

/** A stage's due line: "2 days late · due 19 Dec", "Due 23 Dec · at risk", "Due 7 Jan", "No date set" or "Done". */
export function orderDue(w: Pick<StageOrder, 'status' | 'target_completion_date' | 'current_progress_pct'>, today = todayISO()): { health: OrderHealth; text: string } {
  const health = orderHealth(w, today)
  const due = w.target_completion_date
  const text = health === 'done' ? 'Done'
    : health === 'late' ? `${dayCount(daysBetween(due!, today))} late · due ${shortDay(due!)}`
    : health === 'risk' ? `Due ${shortDay(due!)} · at risk`
    : due ? `Due ${shortDay(due)}` : 'No date set'
  return { health, text }
}

/** The plan's own due date, counted down; null when it has none. */
export function planDue(pkg: Pick<WorkshopPackage, 'target_date'>, finished: boolean, today = todayISO()): { text: string; tone: 'red' | 'amber' | 'slate' | 'green' } | null {
  if (!pkg.target_date) return null
  const day = shortDay(pkg.target_date)
  if (finished) return { text: `Due ${day} · finished`, tone: 'green' }
  const n = daysBetween(today, pkg.target_date)
  if (n < 0) return { text: `Was due ${day} · ${dayCount(-n)} over`, tone: 'red' }
  if (n === 0) return { text: `Due today, ${day}`, tone: 'amber' }
  return { text: `Due ${day} · ${dayCount(n)} left`, tone: n <= RISK_DAYS ? 'amber' : 'slate' }
}

/** Late and at-risk stages, then dates out of order: what is slipping on a plan, worst first. */
export function timingSteps(s: PlanSummary, views: PieceView[], leadName: (id: string | null) => string, today = todayISO()): NextStep[] {
  const pieceOf = new Map(views.flatMap(v => [...v.fabrication, ...v.finishing, ...v.install, ...v.dismantle, ...v.repair].map(w => [w.id, v.piece.name] as const)))
  const stage = (w: StageOrder) => (w.package_stage ? STAGE_LABEL[w.package_stage] : 'Work').toLowerCase()
  const where = (w: StageOrder) => `${pieceOf.get(w.id) ?? 'The whole event'} ${stage(w)}`
  const pct = (w: StageOrder) => w.status === 'requested' && !orderPct(w) ? ' and not started' : `, at ${orderPct(w)}%`
  return [
    ...s.late.map((w): NextStep => ({ kind: 'late', tone: 'red', orderId: w.id,
      text: `${where(w)} is ${dayCount(daysBetween(w.target_completion_date!, today))} late${pct(w)}`,
      sub: `${w.code ?? 'Its order'} · ${leadName(w.assigned_lead_staff_id)} · was due ${shortDay(w.target_completion_date!)}` })),
    ...s.risk.map((w): NextStep => {
      const n = daysBetween(today, w.target_completion_date!)
      return { kind: 'risk', tone: 'amber', orderId: w.id, text: `${where(w)} is ${orderPct(w)}% done, due ${n === 0 ? 'today' : `in ${dayCount(n)}`}`,
        sub: `${w.code ?? 'Its order'} · ${leadName(w.assigned_lead_staff_id)}` }
    }),
    ...s.clashes.map((c): NextStep => ({ kind: 'dates', tone: 'amber', orderId: c.then.id, pieceId: c.piece.id,
      text: `${c.piece.name}: ${stage(c.then)} is due before its ${stage(c.first)}`,
      sub: `${STAGE_LABEL[c.then.package_stage!]} ${shortDay(c.then.target_completion_date!)}, ${stage(c.first)} ${shortDay(c.first.target_completion_date!)}: one date is wrong` })),
  ]
}

/** What each lead has open on every plan, for "Leads this week". */
export interface LeadLoad { id: string; open: StageOrder[]; late: number; risk: number; waiting: number; done: number }
export function leadLoads(leadIds: string[], all: StageOrder[], byId: Map<string, StageOrder>, today = todayISO()): LeadLoad[] {
  return leadIds.map(id => {
    const mine = all.filter(w => w.assigned_lead_staff_id === id && w.status !== 'cancelled')
    const open = mine.filter(w => w.status !== 'completed')
    return { id, open, late: open.filter(w => orderHealth(w, today) === 'late').length, risk: open.filter(w => orderHealth(w, today) === 'risk').length,
      waiting: open.filter(w => waitingOn(w, byId)).length, done: mine.length - open.length }
  }).sort((a, b) => b.late - a.late || b.risk - a.risk || b.open.length - a.open.length)
}

/** Finished work: closed, or at 100% and waiting for the PM to close it. */
export const workDone = (w: Pick<StageOrder, 'status' | 'current_progress_pct'>) => w.status === 'completed' || Number(w.current_progress_pct ?? 0) >= 100

/**
 * On a piece, the stage before this one (its orders) and what comes after it.
 * Workshop pieces go fabrication, finishing, delivery, install, QC; on site
 * (nothing to deliver) the paint goes on after the install.
 */
export function stageNeighbours(v: PieceView, w: StageOrder): { before: StageOrder[]; beforeStage: PackageStage | null; next: string | null } {
  const p = v.piece
  if (w.package_stage === 'dismantle') return { before: [], beforeStage: null, next: 'bring back' }
  if (w.package_stage === 'repair') return { before: [], beforeStage: null, next: 'back in the store' }
  type Step = { key: string; stage: PackageStage | null; orders: StageOrder[]; skip: boolean }
  const fab: Step = { key: 'fabrication', stage: 'fabrication', orders: v.fabrication, skip: p.made_before && !v.fabrication.length }
  const fin: Step = { key: 'finishing', stage: 'finishing', orders: v.finishing, skip: p.no_finishing && !v.finishing.length }
  const ins: Step = { key: 'install', stage: 'install', orders: v.install, skip: p.no_install && !v.install.length }
  const del: Step = { key: 'delivery', stage: null, orders: [], skip: p.no_delivery }
  const qc: Step = { key: 'QC', stage: null, orders: [], skip: false }
  const flow = p.no_delivery ? [fab, ins, fin, qc] : [fab, fin, del, ins, qc]
  const i = flow.findIndex(x => x.stage === w.package_stage)
  if (i < 0) return { before: [], beforeStage: null, next: null }
  const before = [...flow.slice(0, i)].reverse().find(x => x.stage && x.orders.length)
  const next = flow.slice(i + 1).find(x => !x.skip)
  return { before: before?.orders ?? [], beforeStage: before?.stage ?? null, next: next?.key ?? null }
}

const weekDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

/** A lead's due line, with the weekday: "Due Wed 23 Dec · 2 days left", "3 days late · was due Sat 19 Dec". */
export function dueLine(w: Pick<StageOrder, 'status' | 'target_completion_date' | 'current_progress_pct'>, today = todayISO()): string {
  const due = w.target_completion_date
  if (workDone(w)) return 'Done'
  if (!due) return 'No due date set'
  const n = daysBetween(today, due)
  if (n < 0) return `${dayCount(-n)} late · was due ${weekDay(due)}`
  if (n === 0) return `Due today, ${weekDay(due)}`
  return `Due ${weekDay(due)} · ${dayCount(n)} left`
}
