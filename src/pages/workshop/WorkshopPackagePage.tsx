import { useMemo, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, CheckCircle2, Hammer, Pencil, Plus, Truck, Users, ListChecks, Clock, PartyPopper } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { formatDate } from '@/lib/utils'
import { Pill, Panel, Stat } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { Segmented } from '@/components/shared/Segmented'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  EVENT_STATES, PACKAGE_KEYS, PIECE_STATE, STAGE_LABEL, deliveryTripHref, dismantleOrderHref, eventDays, isFinished, returnTripHref, nextSteps, usePieceTrips, pieceFromOrder, pieceLabel, piecesView, usePackage, useCanArrangePackages, useCanReturnPieces, waitingOn, woName, woTone,
  type BuildStage, type EventState, type PackageStage, type PieceTrip, type PieceView, type StageOrder, type WorkshopPiece,
} from '@/lib/workshopPackages'
import { DismantleDialog, EventDialog, EventSection } from './EventStages'
import { TripLine } from '@/components/workshop/TripLine'

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const input = 'w-full rounded border px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
const label = 'mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400'
const TONE_CELL = {
  green: 'border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20',
  amber: 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20',
  red: 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20',
  slate: 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800',
} as const
const DOT = { green: 'bg-emerald-600', amber: 'bg-amber-500', red: 'bg-red-600', slate: 'bg-slate-400' } as const

const NO_ORDERS: StageOrder[] = []
const NO_PIECES: WorkshopPiece[] = []
const NO_TRIPS = new Map<string, PieceTrip>()

type Placing = { wo: StageOrder | null; pieceId: string | null; stage: PackageStage }

/**
 * A project's work plan (606): one row per piece, one column per
 * stage. Each work order is one stage of a piece, given to the lead for its
 * trade; QC and delivery are signed on the piece. PMs and operations arrange
 * it; everyone can read it.
 */
export default function WorkshopPackagePage() {
  const { id } = useParams()
  const qc = useQueryClient()
  const { toast } = useToast()
  const canArrange = useCanArrangePackages()
  const canReturn = useCanReturnPieces()
  const { data, isLoading, error } = usePackage(id)
  const { data: staff = [] } = useStaffDirectory()
  const staffName = useMemo(() => new Map((staff as { id: string; employee_name: string }[]).map(s => [s.id, s.employee_name])), [staff])
  const leadName = (sid: string | null) => (sid && staffName.get(sid)) || 'no lead'
  const tradeOf = useMemo(() => new Map((staff as { id: string; trade_tag?: string | null }[]).map(s => [s.id, s.trade_tag ?? null])), [staff])
  const leadTrade = (sid: string | null) => (sid && tradeOf.get(sid)) || null

  const [placing, setPlacing] = useState<Placing | null>(null)
  const [editing, setEditing] = useState<WorkshopPiece | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [eventEdit, setEventEdit] = useState(false)
  const [pickDismantle, setPickDismantle] = useState(false)

  const orders = data?.orders ?? NO_ORDERS
  const plan = data?.pkg ?? null
  const byId = useMemo(() => new Map(orders.map(w => [w.id, w])), [orders])
  const views = useMemo(() => piecesView(data?.pieces ?? NO_PIECES, orders, plan), [data?.pieces, orders, plan])
  const { data: trips = NO_TRIPS } = usePieceTrips(data?.pieces ?? NO_PIECES)
  const steps = useMemo(() => nextSteps(views, byId, leadName, leadTrade, plan), [views, byId, staffName, tradeOf, plan]) // eslint-disable-line react-hooks/exhaustive-deps
  // Not on a piece: the order that dismantles the whole event is placed on the plan itself.
  const unplaced = orders.filter(w => !w.package_piece_id && w.status !== 'cancelled' && w.id !== plan?.dismantle_work_order_id)
  const placed = orders.filter(w => (w.package_piece_id || w.id === plan?.dismantle_work_order_id) && w.status !== 'cancelled')
  const leads = useMemo(() => {
    const m = new Map<string, { key: string; name: string; done: number; open: number; waiting: number }>()
    for (const w of placed) {
      const k = w.assigned_lead_staff_id ?? 'none'
      // Until the staff list has loaded, a lead's name isn't known yet: say so, not "no lead".
      const name = w.assigned_lead_staff_id && !staffName.size ? '…' : leadName(w.assigned_lead_staff_id)
      const r = m.get(k) ?? { key: k, name, done: 0, open: 0, waiting: 0 }
      if (w.status === 'completed') r.done++
      else if (waitingOn(w, byId)) r.waiting++
      else r.open++
      m.set(k, r)
    }
    return [...m.values()].sort((a, b) => b.waiting - a.waiting || b.open - a.open)
  }, [placed, byId, staffName]) // eslint-disable-line react-hooks/exhaustive-deps

  if (isLoading) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  if (error) return <p className="p-6 text-sm text-red-600">{(error as Error).message}</p>
  if (!data) return <p className="p-6 text-sm text-slate-500">This work plan was not found.</p>
  const { pkg } = data
  const project = pkg.projects?.project_name?.trim() ?? 'Project'

  const refresh = () => { for (const k of PACKAGE_KEYS) qc.invalidateQueries({ queryKey: [k] }) }
  async function run(fn: () => PromiseLike<{ error: { message: string } | null }>, ok: string) {
    setBusy(true)
    const { error } = await fn()
    setBusy(false)
    if (error) { toast(error.message, 'error'); return false }
    toast(ok, 'success'); refresh(); return true
  }
  const signQc = (p: WorkshopPiece, undo = false) => run(() => supabase.rpc('sign_workshop_piece_qc', { p_piece: p.id, p_note: null, p_undo: undo }), undo ? 'QC sign-off taken back' : `${p.name}: QC signed off`)
  // A piece that doesn't need a stage: no fabrication (made before, or built on site), no finishing
  // (upholstery), nothing to deliver (built on site), nothing to install.
  const skip = (p: WorkshopPiece, stage: SkipStage, on: boolean) => run(() => supabase.rpc('save_workshop_piece', {
    p_package: p.package_id, p_id: p.id, p_name: p.name, p_quantity: p.quantity,
    p_made_before: stage === 'fabrication' ? on : p.made_before, p_no_finishing: stage === 'finishing' ? on : p.no_finishing,
    p_no_delivery: stage === 'delivery' ? on : p.no_delivery, p_no_install: stage === 'install' ? on : p.no_install,
  }), on ? `${p.name}: no ${stage === 'install' ? 'install' : stage} needed` : `${p.name}: needs ${stage === 'install' ? 'an install' : `a ${stage}`} stage`)
  // An existing work order that is one piece on its own: a piece named after it, with the
  // order on it (fabrication; site work is built on site and the order is its install).
  async function makePiece(w: StageOrder): Promise<boolean> {
    const f = pieceFromOrder(w)
    const made = await supabase.rpc('save_workshop_piece', {
      p_package: pkg.id, p_id: null, p_name: f.name, p_quantity: f.quantity,
      p_made_before: f.onSite, p_no_finishing: false, p_no_delivery: f.onSite, p_no_install: false,
    })
    if (made.error) { toast(made.error.message, 'error'); return false }
    const placed = await supabase.rpc('place_work_order', { p_wo: w.id, p_piece: made.data as string, p_stage: f.stage, p_after: null })
    if (placed.error) { toast(`${f.name} was added, but ${w.code ?? 'the order'} was not put on it: ${placed.error.message}`, 'error'); return false }
    return true
  }
  async function makePieces(list: StageOrder[]) {
    setBusy(true)
    let ok = 0
    for (const w of list) { if (await makePiece(w)) ok++; else break }
    setBusy(false)
    refresh()
    if (ok) toast(ok === 1 ? `${pieceFromOrder(list[0]).name} is now a piece` : `${ok} work orders are now pieces`, 'success')
  }
  const delivered = (p: WorkshopPiece, undo = false) => run(() => supabase.rpc('mark_workshop_piece_delivered', { p_piece: p.id, p_trip: null, p_undo: undo }), undo ? 'Marked not delivered' : `${p.name}: delivered`)
  const setWhole = (w: StageOrder) => run(() => supabase.rpc('set_work_plan_dismantle_order', { p_package: pkg.id, p_wo: w.id }), `${w.code ?? 'It'} dismantles the whole event`)
  const toReturn = views.filter(v => v.state === 'to_return')

  const counts = {
    qc: views.filter(v => v.state === 'qc').length,
    working: views.filter(v => ['fabrication', 'finishing', 'to_deliver', 'install', 'live', 'dismantle', 'to_return', 'to_check'].includes(v.state)).length,
    waiting: placed.filter(w => waitingOn(w, byId)).length,
    done: views.filter(v => isFinished(v, pkg)).length,
  }

  // Once the event is on, what comes after it is the work: it goes first.
  const eventFirst = views.some(v => EVENT_STATES.includes(v.state as EventState))
  const eventSection = (
    <EventSection pkg={pkg} project={project} views={views} byId={byId} trips={trips} leadName={leadName} canArrange={canArrange} canReturn={canReturn} busy={busy} run={run}
      onPlace={(pieceId, wo, stage) => setPlacing({ wo, pieceId, stage })} onPickDismantle={() => setPickDismantle(true)} />
  )

  return (
    <div className="space-y-4">
      <Link to="/work-plans" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Work plans</Link>

      <section className={`${card} flex flex-wrap items-end gap-4 p-5`}>
        <div className="min-w-0 flex-[999_1_420px]">
          <p className="text-xs text-slate-500">{views.length} pieces · {placed.length} work orders · {leads.length} leads{pkg.target_date ? ` · due ${formatDate(pkg.target_date)}` : ''}</p>
          <h1 className="mt-1 text-2xl font-bold text-slate-800 dark:text-slate-100">{project}: work plan</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Each work order is one stage of a piece, given to the lead for that trade. A piece moves right as each stage is done.{pkg.is_event ? ' After the event it is dismantled, brought back and checked in the store.' : ''}</p>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            {pkg.is_event && <Pill tone="blue" icon={PartyPopper}>Event{eventDays(pkg) ? ` · ${eventDays(pkg)}` : ''}</Pill>}
            {canArrange && <button onClick={() => setEventEdit(true)} className="font-semibold text-slate-500 hover:text-brand hover:underline">{pkg.is_event ? 'Event days' : 'Is it an event? (dismantled after)'}</button>}
          </p>
        </div>
        <div className="grid flex-[1_1_460px] grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="For QC" value={counts.qc} tone={counts.qc ? 'green' : undefined} />
          <Stat label="In progress" value={counts.working} />
          <Stat label="Waiting" value={counts.waiting} tone={counts.waiting ? 'red' : undefined} />
          <Stat label={pkg.is_event ? 'Finished' : 'QC passed'} value={counts.done} title={pkg.is_event ? 'Back in the store, or it stays with the client' : undefined} />
        </div>
      </section>

      {pkg.is_event && eventFirst && eventSection}

      <section className={`${card} overflow-hidden`}>
        <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">{pkg.is_event ? 'Making it: each piece, stage by stage' : 'Each piece, stage by stage'}</h2>
          {canArrange && <button onClick={() => setEditing('new')} className="ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"><Plus className="h-3.5 w-3.5" /> Add a piece</button>}
        </header>
        {views.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">No pieces yet.{canArrange ? (unplaced.length ? ' Make the work orders below pieces in one tap, or add the pieces being made or built (barstools, a sofa, the gypsum ceiling) and put each work order on its piece.' : ' Add the pieces being made or built (barstools, a sofa, the gypsum ceiling), then put each work order on its piece.') : ''}</p>
        ) : (
          <div className="overflow-x-auto">
            <div className="space-y-2 p-4 md:min-w-[1040px]">
              <div className="hidden grid-cols-[170px_repeat(5,minmax(0,1fr))] gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:grid">
                <span>Piece</span><span>1 · Fabrication</span><span>2 · Finishing</span><span>3 · Delivery</span><span>4 · Install</span><span>5 · QC</span>
              </div>
              {views.map(v => (
                <PieceRow key={v.piece.id} v={v} byId={byId} leadName={leadName} canArrange={canArrange} busy={busy} pkg={pkg} trips={trips}
                  onEdit={() => setEditing(v.piece)} onPlace={(wo, stage) => setPlacing({ wo, pieceId: v.piece.id, stage })} onSkip={(stage, on) => skip(v.piece, stage, on)}
                  onQc={undo => signQc(v.piece, undo)} onDelivered={undo => delivered(v.piece, undo)} />
              ))}
            </div>
          </div>
        )}
      </section>

      {pkg.is_event && !eventFirst && eventSection}

      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-[999_1_520px] space-y-4">
          <Panel title="What should happen next" icon={ListChecks} count={steps.length || null}>
            {steps.length === 0 ? <p className="text-sm text-slate-500">Nothing waiting on anyone.</p> : (
              <ol className="divide-y dark:divide-slate-700">
                {steps.map((s, i) => {
                  const v = s.pieceId ? views.find(x => x.piece.id === s.pieceId) : null
                  const w = s.orderId ? byId.get(s.orderId) : null
                  let act: ReactNode = null
                  if (s.kind === 'qc' && v && canArrange) act = <button disabled={busy} onClick={() => signQc(v.piece)} className="text-sm font-semibold text-emerald-700 hover:underline">Sign off QC</button>
                  else if (s.kind === 'deliver' && v) act = <span className="flex flex-wrap items-center gap-3">{v.piece.delivery_trip_id ? <TripLine id={v.piece.delivery_trip_id} trip={trips.get(v.piece.delivery_trip_id)} /> : <Link to={deliveryTripHref(pkg, v.piece)} className="text-sm font-semibold text-blue-700 hover:underline">Book the trip</Link>}{canArrange && <button disabled={busy} onClick={() => delivered(v.piece)} className="text-sm text-slate-500 hover:underline">Mark delivered</button>}</span>
                  else if (s.kind === 'skip_finishing' && v && canArrange) act = <span className="flex gap-3"><button disabled={busy} onClick={() => skip(v.piece, 'finishing', true)} className="text-sm font-semibold text-emerald-700 hover:underline">No finishing</button><button onClick={() => setPlacing({ wo: null, pieceId: v.piece.id, stage: 'finishing' })} className="text-sm text-slate-500 hover:underline">Add finishing</button></span>
                  else if ((s.kind === 'add_finishing' || s.kind === 'add_fabrication' || s.kind === 'add_install') && v && canArrange) {
                    const stage: PackageStage = s.kind === 'add_finishing' ? 'finishing' : s.kind === 'add_install' ? 'install' : 'fabrication'
                    act = <span className="flex gap-3"><button onClick={() => setPlacing({ wo: null, pieceId: v.piece.id, stage })} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Add work order</button><button disabled={busy} onClick={() => skip(v.piece, stage, true)} className="text-sm text-slate-500 hover:underline">Not needed</button></span>
                  }
                  else if (s.kind === 'event_dates' && canArrange) act = <button onClick={() => setEventEdit(true)} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Set the days</button>
                  else if (s.kind === 'add_dismantle' && canArrange) act = <span className="flex gap-3"><Link to={dismantleOrderHref(pkg, project)} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Raise it</Link><button onClick={() => setPickDismantle(true)} className="text-sm text-slate-500 hover:underline">Pick one</button></span>
                  else if (s.kind === 'return') act = <span className="flex flex-wrap items-center gap-3">{toReturn.some(v => !v.piece.return_trip_id) ? <Link to={returnTripHref(pkg, project, pkg.dismantle_work_order_id, toReturn.filter(v => !v.piece.return_trip_id).map(v => v.piece.id))} className="text-sm font-semibold text-blue-700 hover:underline">Book the trip</Link> : <a href="#after-event" className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Trip booked</a>}{canReturn && <button disabled={busy} onClick={() => run(() => supabase.rpc('mark_workshop_pieces_returned', { p_pieces: toReturn.map(v => v.piece.id), p_trip: null, p_undo: false }), 'Marked back at the workshop')} className="text-sm text-slate-500 hover:underline">Mark all back</button>}</span>
                  else if (s.kind === 'store_check') act = <a href="#after-event" className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Check them</a>
                  else if (w) act = <Link to={`/work-orders/${w.id}`} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Open {w.code ?? 'it'}</Link>
                  return (
                    <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[s.tone]}`} />
                      <span className="min-w-0 flex-[999_1_280px] text-sm text-slate-700 dark:text-slate-200">{s.text}<span className="block text-xs text-slate-500">{s.sub}</span></span>
                      {act}
                    </li>
                  )
                })}
              </ol>
            )}
          </Panel>

          {unplaced.length > 0 && (
            <Panel title="Work orders on this project not on a piece yet" icon={Hammer} count={unplaced.length}
              action={canArrange && unplaced.length > 1 ? <button disabled={busy} onClick={() => makePieces(unplaced)} className="text-xs font-semibold text-blue-700 hover:underline disabled:opacity-50">Make each a piece</button> : undefined}>
              <p className="mb-1 text-xs text-slate-500">A work order that is one thing on its own can become a piece in one tap. If it is a stage of a piece already here, put it on that piece instead.</p>
              <ul className="divide-y dark:divide-slate-700">
                {unplaced.map(w => (
                  <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <Link to={`/work-orders/${w.id}`} className="min-w-0 flex-[999_1_260px] text-sm text-slate-700 hover:text-brand dark:text-slate-200">
                      <span className="mr-1.5 font-mono text-xs text-slate-400">{w.code}</span>{woName(w)}
                      <span className="block text-xs text-slate-500">{leadName(w.assigned_lead_staff_id)} · {woTone(w, byId).label}{w.work_type === 'site' ? ' · site work' : ''}</span>
                    </Link>
                    {canArrange && <span className="flex flex-wrap gap-2">
                      {pkg.is_event && !pkg.dismantle_work_order_id && <button disabled={busy} onClick={() => setWhole(w)} title="The job order that takes the whole event down" className="rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">It dismantles the event</button>}
                      <button disabled={busy} onClick={() => makePieces([w])} title={`Adds the piece “${pieceLabel(pieceFromOrder(w))}” with ${w.code ?? 'this order'} as its ${STAGE_LABEL[pieceFromOrder(w).stage].toLowerCase()}`}
                        className="rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">Make it a piece</button>
                      {views.length > 0 && <button onClick={() => setPlacing({ wo: w, pieceId: views[0].piece.id, stage: w.work_type === 'site' ? 'install' : 'fabrication' })} className="rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">Put on a piece</button>}
                    </span>}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>

        <div className="min-w-0 flex-[1_1_300px]">
          <Panel title="Leads on this plan" icon={Users} count={leads.length || null}>
            {leads.length === 0 ? <p className="text-sm text-slate-500">No work orders placed yet.</p> : (
              <ul className="divide-y dark:divide-slate-700">
                {leads.map(l => (
                  <li key={l.key} className="flex items-center justify-between gap-3 py-2 text-sm">
                    <span className="font-medium text-slate-700 dark:text-slate-200">{l.name}</span>
                    <span className="text-right text-xs text-slate-500">
                      {[l.done && `${l.done} done`, l.open && `${l.open} open`].filter(Boolean).join(' · ')}
                      {l.waiting > 0 && <span className="ml-1 font-semibold text-red-600">{l.waiting} waiting</span>}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>

      {eventEdit && <EventDialog pkg={pkg} onClose={() => setEventEdit(false)} onSaved={() => { setEventEdit(false); refresh() }} />}
      {pickDismantle && <DismantleDialog pkg={pkg} orders={orders} leadName={leadName} onClose={() => setPickDismantle(false)} onSaved={() => { setPickDismantle(false); refresh() }} />}
      {placing && <PlaceDialog placing={placing} pieces={data.pieces} orders={orders} unplaced={unplaced} projectId={pkg.project_id} leadName={leadName} isEvent={pkg.is_event}
        onClose={() => setPlacing(null)} onSaved={() => { setPlacing(null); refresh() }} />}
      {editing && <PieceDialog piece={editing === 'new' ? null : editing} packageId={pkg.id} hasOrders={editing !== 'new' && orders.some(w => w.package_piece_id === editing.id)}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />}
    </div>
  )
}

type SkipStage = BuildStage | 'delivery'
const SKIP_TEXT: Record<SkipStage, string> = { fabrication: 'Not needed: made before, or built on site', finishing: 'No finishing needed', delivery: 'Nothing to deliver: built on site', install: 'Nothing to install' }

function PieceRow({ v, byId, leadName, canArrange, busy, pkg, trips, onEdit, onPlace, onSkip, onQc, onDelivered }: {
  v: PieceView; byId: Map<string, StageOrder>; leadName: (id: string | null) => string; canArrange: boolean; busy: boolean
  pkg: { id: string; project_id: string }; trips: Map<string, PieceTrip>
  onEdit: () => void; onPlace: (wo: StageOrder | null, stage: BuildStage) => void; onSkip: (stage: SkipStage, on: boolean) => void; onQc: (undo: boolean) => void; onDelivered: (undo: boolean) => void
}) {
  const p = v.piece
  const st = PIECE_STATE[v.state]
  const muted = (t: string) => <div className="flex min-h-16 items-center rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-400 dark:border-slate-700 dark:bg-slate-900/40">{t}</div>
  const skipped = (stage: SkipStage) => (
    <div className="flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900/40">
      <span className="flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300"><ArrowRight className="h-3.5 w-3.5 shrink-0" />{SKIP_TEXT[stage]}</span>
      {canArrange && !p.qc_signed_at && <button disabled={busy} onClick={() => onSkip(stage, false)} className="self-start text-slate-500 hover:underline">Undo</button>}
    </div>
  )
  const notNeeded = (stage: SkipStage) => <button disabled={busy} onClick={() => onSkip(stage, true)} className="font-semibold text-slate-500 hover:underline">Not needed</button>
  const stageCell = (stage: BuildStage, list: StageOrder[], skip: boolean) => (
    <div className="flex flex-col gap-1.5">
      {list.map(w => {
        const t = woTone(w, byId)
        return (
          <div key={w.id} className={`rounded-lg border px-3 py-2 ${TONE_CELL[t.tone]}`}>
            <div className="flex items-start gap-2">
              <Link to={`/work-orders/${w.id}`} className="min-w-0 flex-1 hover:underline">
                <span className="block font-mono text-[11px] text-slate-500">{w.code}</span>
                <span className="block text-[13px] font-semibold leading-snug text-slate-800 dark:text-slate-100">{woName(w)}</span>
              </Link>
              {canArrange && <button onClick={() => onPlace(w, stage)} aria-label={`Move ${w.code ?? 'work order'}`} className="rounded p-1 text-slate-400 hover:bg-white/60 hover:text-slate-600"><Pencil className="h-3.5 w-3.5" /></button>}
            </div>
            <span className="block text-xs text-slate-600 dark:text-slate-300">{leadName(w.assigned_lead_staff_id)}</span>
            <span className="mt-1 inline-block"><Pill tone={t.tone}>{t.label}</Pill></span>
          </div>
        )
      })}
      {list.length === 0 && (skip ? skipped(stage) : (
        <div className="flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-500 dark:border-slate-600">
          No {STAGE_LABEL[stage].toLowerCase()} work order{stage === 'finishing' && p.no_delivery ? ' (on site, it comes after the install)' : ''}
          {canArrange && !p.qc_signed_at && <span className="flex flex-wrap gap-x-3">
            <button onClick={() => onPlace(null, stage)} className="font-semibold text-slate-700 hover:underline dark:text-slate-200">+ Add one</button>
            {notNeeded(stage)}
          </span>}
        </div>
      ))}
    </div>
  )
  const delivery = p.no_delivery ? skipped('delivery') : p.delivered_at ? (
    <div className={`rounded-lg border px-3 py-2 ${TONE_CELL.green}`}>
      <span className="flex items-center gap-1 text-[13px] font-semibold text-emerald-800 dark:text-emerald-300"><Truck className="h-3.5 w-3.5" /> Delivered</span>
      <span className="block text-xs text-slate-600 dark:text-slate-300">{formatDate(p.delivered_at)}{p.delivered_by_name ? ` · ${p.delivered_by_name}` : ''}</span>
      {p.delivery_trip_id && <span className="mt-1 block"><TripLine id={p.delivery_trip_id} trip={trips.get(p.delivery_trip_id)} /></span>}
      {canArrange && !p.qc_signed_at && <button disabled={busy} onClick={() => onDelivered(true)} className="mt-1 text-xs text-slate-500 hover:underline">Not delivered</button>}
    </div>
  ) : v.made ? (
    <div className="flex flex-col gap-1 rounded-lg border border-dashed border-blue-300 px-3 py-2 text-xs dark:border-blue-800">
      <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">Ready to deliver</span>
      {p.delivery_trip_id ? <TripLine id={p.delivery_trip_id} trip={trips.get(p.delivery_trip_id)} />
        : <Link to={deliveryTripHref(pkg, p)} className="font-semibold text-blue-700 hover:underline">Book the trip</Link>}
      {canArrange && <span className="flex flex-wrap gap-x-3"><button disabled={busy} onClick={() => onDelivered(false)} className="font-semibold text-slate-700 hover:underline dark:text-slate-200">Mark delivered</button>{notNeeded('delivery')}</span>}
    </div>
  ) : (
    <div className="flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-400 dark:border-slate-700 dark:bg-slate-900/40">
      After it is made
      {canArrange && <span className="flex">{notNeeded('delivery')}</span>}
    </div>
  )
  return (
    <div className="grid grid-cols-1 items-stretch gap-2 border-t pt-2 md:grid-cols-[170px_repeat(5,minmax(0,1fr))] dark:border-slate-700">
      <div className="flex flex-col justify-center gap-1">
        <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{pieceLabel(p)}</span>
        <span><Pill tone={st.tone}>{st.label}</Pill></span>
        {canArrange && <button onClick={onEdit} className="self-start text-xs text-slate-500 hover:text-brand hover:underline">Edit piece</button>}
      </div>
      <Cell n="1 · Fabrication">{stageCell('fabrication', v.fabrication, p.made_before)}</Cell>
      <Cell n="2 · Finishing">{stageCell('finishing', v.finishing, p.no_finishing)}</Cell>
      <Cell n="3 · Delivery">{delivery}</Cell>
      <Cell n="4 · Install">{stageCell('install', v.install, p.no_install)}</Cell>
      <Cell n="5 · QC">{p.qc_signed_at ? (
        <div className={`rounded-lg border px-3 py-2 ${TONE_CELL.green}`}>
          <span className="flex items-center gap-1 text-[13px] font-semibold text-emerald-800 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" /> QC passed</span>
          <span className="block text-xs text-slate-600 dark:text-slate-300">{p.qc_signed_by_name} · {formatDate(p.qc_signed_at)}</span>
          {canArrange && <button disabled={busy} onClick={() => onQc(true)} className="mt-1 text-xs text-slate-500 hover:underline">Take back</button>}
        </div>
      ) : v.readyForQc ? (
        <div className={`rounded-lg border px-3 py-2 ${TONE_CELL.green}`}>
          <span className="block text-[13px] font-semibold text-slate-800 dark:text-slate-100">Ready for QC</span>
          <span className="block text-xs text-slate-600 dark:text-slate-300">Every stage is done</span>
          {canArrange && <button disabled={busy} onClick={() => onQc(false)} className="mt-1 rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">Sign off QC</button>}
        </div>
      ) : muted('The last check, once every stage is done')}</Cell>
    </div>
  )
}

/** A stage cell; on a phone it says which stage it is, as the column heads are hidden. */
function Cell({ n, children }: { n: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1"><span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:hidden">{n}</span>{children}</div>
}

function PlaceDialog({ placing, pieces, orders, unplaced, projectId, leadName, isEvent, onClose, onSaved }: {
  placing: Placing; pieces: WorkshopPiece[]; orders: StageOrder[]; unplaced: StageOrder[]; projectId: string; leadName: (id: string | null) => string; isEvent: boolean
  onClose: () => void; onSaved: () => void
}) {
  const { toast } = useToast()
  const [woId, setWoId] = useState<string | null>(placing.wo?.id ?? null)
  const [pieceId, setPieceId] = useState<string | null>(placing.pieceId)
  const [stage, setStage] = useState<PackageStage>(placing.wo?.package_stage ?? placing.stage)
  const [after, setAfter] = useState<string | null>(placing.wo?.after_work_order_id ?? null)
  const [busy, setBusy] = useState(false)
  const opt = (w: StageOrder) => ({ id: w.id, label: `${w.code ?? ''} ${woName(w)}`.trim(), sub: leadName(w.assigned_lead_staff_id) })
  const choices = placing.wo ? [opt(placing.wo)] : unplaced.map(opt)
  const afterChoices = orders.filter(w => w.id !== woId && w.status !== 'cancelled').map(opt)
  // A stage usually comes after the one before it on the same piece: offer it.
  // On site the paint goes on after the install, so finishing follows install there.
  const onSite = !!pieces.find(p => p.id === pieceId)?.no_delivery
  const before: PackageStage[] = onSite
    ? (stage === 'finishing' ? ['install'] : [])
    : stage === 'install' ? ['finishing', 'fabrication'] : stage === 'finishing' ? ['fabrication'] : []
  const suggested = pieceId ? before.map(b => orders.find(w => w.package_piece_id === pieceId && w.package_stage === b && w.id !== woId && w.status !== 'cancelled')).find(Boolean) : undefined

  async function save(remove = false) {
    if (!woId) return
    setBusy(true)
    const { error } = await supabase.rpc('place_work_order', { p_wo: woId, p_piece: remove ? null : pieceId, p_stage: remove ? null : stage, p_after: remove ? null : after })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(remove ? 'Taken off the piece' : 'Placed', 'success'); onSaved()
  }
  // Fabrication, finishing and repair are raised as workshop work orders, which land on the piece; install and dismantle are site work orders.
  const site = stage === 'install' || stage === 'dismantle'
  const newHref = site ? `/work-orders/new?project_id=${projectId}` : `/workshop/job/new?project=${projectId}${pieceId ? `&piece=${pieceId}` : ''}&stage=${stage}`
  return (
    <ActionDialog title={placing.wo ? `Move ${placing.wo.code ?? 'work order'}` : 'Add a work order to this piece'} confirmLabel="Save" busy={busy} canConfirm={!!woId && !!pieceId}
      onConfirm={() => save(false)} onClose={onClose}>
      <div>
        <span className={label}>Work order</span>
        {choices.length ? <SearchableSelect value={woId} onChange={setWoId} options={choices} placeholder="Pick a work order on this project" />
          : <p className="text-sm text-slate-500">Every work order on this project is already on a piece.</p>}
        {!placing.wo && <Link to={newHref} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"><Plus className="h-3 w-3" /> Or raise a new {site ? 'site' : 'workshop'} work order for it</Link>}
      </div>
      <div>
        <span className={label}>Piece</span>
        <select className={input} value={pieceId ?? ''} onChange={e => setPieceId(e.target.value || null)}>
          {pieces.map(p => <option key={p.id} value={p.id}>{pieceLabel(p)}</option>)}
        </select>
      </div>
      <div>
        <span className={label}>Stage</span>
        <Segmented value={stage} onChange={setStage} options={[{ value: 'fabrication', label: 'Fabrication' }, { value: 'finishing', label: 'Finishing' }, { value: 'install', label: 'Install' },
          ...(isEvent ? [{ value: 'dismantle' as const, label: 'Dismantle' }, { value: 'repair' as const, label: 'Repair' }] : [])]} ariaLabel="Stage" />
      </div>
      <div>
        <span className={label}>Comes after (only flagged, never blocks)</span>
        <SearchableSelect value={after} onChange={setAfter} options={afterChoices} placeholder="Nothing: it can start any time" />
        {suggested && after !== suggested.id && <button onClick={() => setAfter(suggested.id)} className="mt-1 text-xs font-semibold text-blue-700 hover:underline">After {suggested.code} {woName(suggested)}?</button>}
      </div>
      {placing.wo?.package_piece_id && <button disabled={busy} onClick={() => save(true)} className="text-xs font-semibold text-red-600 hover:underline">Take it off the plan</button>}
    </ActionDialog>
  )
}

function PieceDialog({ piece, packageId, hasOrders, onClose, onSaved }: { piece: WorkshopPiece | null; packageId: string; hasOrders: boolean; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast()
  const [name, setName] = useState(piece?.name ?? '')
  const [qty, setQty] = useState(piece?.quantity ? String(piece.quantity) : '')
  const [madeBefore, setMadeBefore] = useState(piece?.made_before ?? false)
  const [noFinishing, setNoFinishing] = useState(piece?.no_finishing ?? false)
  const [noDelivery, setNoDelivery] = useState(piece?.no_delivery ?? false)
  const [noInstall, setNoInstall] = useState(piece?.no_install ?? false)
  const [busy, setBusy] = useState(false)
  // Built on site: nothing is fabricated in the workshop or delivered.
  const onSite = madeBefore && noDelivery
  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('save_workshop_piece', {
      p_package: packageId, p_id: piece?.id ?? null, p_name: name.trim(), p_quantity: qty ? Number(qty) : null,
      p_made_before: madeBefore, p_no_finishing: noFinishing, p_no_delivery: noDelivery, p_no_install: noInstall,
    })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    onSaved()
  }
  async function remove() {
    if (!piece) return
    setBusy(true)
    const { error } = await supabase.rpc('remove_workshop_piece', { p_id: piece.id })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Piece removed', 'success'); onSaved()
  }
  const check = (checked: boolean, set: (b: boolean) => void, text: string) => (
    <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200"><input type="checkbox" className="mt-0.5" checked={checked} onChange={e => set(e.target.checked)} /> {text}</label>
  )
  return (
    <ActionDialog title={piece ? `Edit ${piece.name}` : 'Add a piece'} description="A piece is one thing being made or built: the barstools, a sofa, the gypsum ceiling."
      confirmLabel="Save" busy={busy} canConfirm={!!name.trim() && (!qty || Number(qty) > 0)} onConfirm={save} onClose={onClose}>
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <div><span className={label}>Piece</span><input className={input} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Barstools" /></div>
        <div><span className={label}>How many</span><input className={input} inputMode="numeric" value={qty} onChange={e => setQty(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="—" /></div>
      </div>
      <button type="button" onClick={() => { const on = !onSite; setMadeBefore(on); setNoDelivery(on) }}
        className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${onSite ? 'border-brand bg-brand/5 font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
        Built on site <span className="block text-xs font-normal text-slate-500">No workshop fabrication and nothing to deliver: its work is the install</span>
      </button>
      <p className={label}>Stages this piece doesn't need</p>
      {check(madeBefore, setMadeBefore, 'Fabrication: made before this system, or built on site')}
      {check(noFinishing, setNoFinishing, 'Finishing: e.g. upholstery, where the fabric is the finish')}
      {check(noDelivery, setNoDelivery, 'Delivery: built where it stays')}
      {check(noInstall, setNoInstall, 'Install: delivered ready to use')}
      {piece && <button disabled={busy} onClick={remove} className="text-xs font-semibold text-red-600 hover:underline">Remove this piece{hasOrders ? ' (its work orders stay on the project)' : ''}</button>}
      <p className="flex items-center gap-1 text-xs text-slate-400"><Clock className="h-3 w-3" /> Delivery and QC are signed on the piece. QC is the last check.</p>
    </ActionDialog>
  )
}
