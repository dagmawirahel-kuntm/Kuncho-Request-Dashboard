import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, CalendarClock, CheckCircle2, Hammer, Pencil, Plus, Truck, Users, ListChecks, Clock, PartyPopper } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { formatDate } from '@/lib/utils'
import { Pill, Panel, Stat } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { Segmented } from '@/components/shared/Segmented'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  PACKAGE_KEYS, PIECE_STATE, STAGE_LABEL, deliveryTripHref, fromKit, dismantleOrderHref, eventDays, isFinished, notStarted, leadLoads, returnTripHref, nextSteps, orderDue, orderPct, planColors, planDue, planSummary, timingSteps, todayISO,
  usePieceTrips, pieceFromOrder, pieceLabel, piecesView, useAllPackages, usePackage, useCanArrangePackages, useCanReturnPieces, waitingOn, woName, woTone,
  type BuildStage, type PackageStage, type PieceOrigin, type PieceTrip, type WorkshopPackage, type PieceView, type StageOrder, type WorkshopPiece,
} from '@/lib/workshopPackages'
import { DismantleDialog, EventCells, EventDialog, EventStrip } from './EventStages'
import { TripLine } from '@/components/workshop/TripLine'
import { StartOrderButton } from '@/components/work-orders/StartOrder'
import { BoqPiecesDialog } from '@/components/workshop/BoqPiecesDialog'
import { EventRuns, OriginFields, joinFrom, notInRun, splitFrom, useOriginLine } from '@/components/workshop/PieceOrigin'
import { useQuery, useQueryClient } from '@tanstack/react-query'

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
const PILL = {
  green: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300', amber: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
  red: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300', slate: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200',
} as const
const DUE_INK = { done: 'text-emerald-700 dark:text-emerald-300', late: 'font-semibold text-red-700 dark:text-red-300', risk: 'font-semibold text-amber-800 dark:text-amber-300', ok: 'text-slate-500' } as const

const NO_ORDERS: StageOrder[] = []
const NO_PIECES: WorkshopPiece[] = []
const NO_TRIPS = new Map<string, PieceTrip>()

type Placing = { wo: StageOrder | null; pieceId: string | null; stage: PackageStage }

/**
 * A project's work plan (606): one row per piece, one column per
 * stage. Each work order is one stage of a piece, given to the lead for its
 * trade; QC and delivery are signed on the piece. PMs and operations arrange
 * it; everyone can read it. Each stage shows its lead, how far it is and
 * when it is due; late and at-risk stages, and dates out of order, come
 * first in what should happen next. The plan can carry its own due date.
 */
export default function WorkshopPackagePage() {
  const { id } = useParams()
  return <WorkPlanView id={id} />
}

/** The work plan itself: its own page, or the Plan tab of the job's page (embedded). */
export function WorkPlanView({ id, embedded = false }: { id: string | undefined; embedded?: boolean }) {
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
  const [dueEdit, setDueEdit] = useState(false)
  const [fromBoq, setFromBoq] = useState(false)
  // Every plan: this project's colour (as on the Work plans cards) and each lead's load across all plans.
  const { data: all } = useAllPackages()
  const today = todayISO()

  const orders = data?.orders ?? NO_ORDERS
  const plan = data?.pkg ?? null
  const byId = useMemo(() => new Map(orders.map(w => [w.id, w])), [orders])
  const views = useMemo(() => piecesView(data?.pieces ?? NO_PIECES, orders, plan), [data?.pieces, orders, plan])
  const { data: trips = NO_TRIPS } = usePieceTrips(data?.pieces ?? NO_PIECES)
  const steps = useMemo(() => nextSteps(views, byId, leadName, leadTrade, plan), [views, byId, staffName, tradeOf, plan]) // eslint-disable-line react-hooks/exhaustive-deps
  // Not on a piece: the order that dismantles the whole event is placed on the plan itself.
  const unplaced = orders.filter(w => !w.package_piece_id && w.status !== 'cancelled' && w.id !== plan?.dismantle_work_order_id)
  const placed = orders.filter(w => (w.package_piece_id || w.id === plan?.dismantle_work_order_id) && w.status !== 'cancelled')
  const summary = useMemo(() => plan ? planSummary(plan, views, today) : null, [plan, views, today])
  const color = useMemo(() => planColors(all?.packages ?? []).get(id ?? '') ?? '#64748b', [all, id])
  const clashPieces = new Set(summary?.clashes.map(c => c.piece.id))
  // Late and at-risk stages and dates out of order first, then the rest (once per order).
  const timing = summary ? timingSteps(summary, views, leadName, today) : []
  const allSteps = [...timing, ...steps.filter(s => !s.orderId || !timing.some(t => t.orderId === s.orderId))]

  // Leads this week: each lead on this plan, with their open stages on every plan.
  const leads = useMemo(() => {
    const allOrders = all?.orders ?? orders
    const ids = [...new Set(placed.map(w => w.assigned_lead_staff_id).filter((x): x is string => !!x))]
    const pieceAll = new Map((all?.pieces ?? data?.pieces ?? []).map(p => [p.id, p]))
    const pkgAll = new Map((all?.packages ?? []).map(p => [p.id, p]))
    const mineHere = new Set(placed.map(w => w.id))
    const where = (w: StageOrder) => {
      const piece = w.package_piece_id ? pieceAll.get(w.package_piece_id) : null
      const what = `${piece?.name ?? 'the whole event'} ${(w.package_stage ? STAGE_LABEL[w.package_stage] : 'work').toLowerCase()}`
      const other = !mineHere.has(w.id) && piece ? pkgAll.get(piece.package_id)?.projects?.project_name?.trim() : null
      const due = orderDue(w, today)
      return `${other ? `${other}: ` : ''}${what}${due.health === 'late' ? ' (late)' : due.health === 'risk' ? ' (at risk)' : ''}`
    }
    return leadLoads(ids, allOrders, new Map(allOrders.map(w => [w.id, w])), today).map(l => ({
      ...l,
      // Until the staff list has loaded, a lead's name isn't known yet: say so, not "no lead".
      name: staffName.size ? leadName(l.id) : '…',
      where: [...l.open].sort((a, b) => Number(!mineHere.has(a.id)) - Number(!mineHere.has(b.id))).map(where),
    }))
  }, [placed, all, orders, data?.pieces, staffName, today]) // eslint-disable-line react-hooks/exhaustive-deps

  // Leads who can't sign in yet: the job owner records their progress for them (626).
  const leadIds = useMemo(() => leads.map(l => l.id).sort(), [leads])
  const { data: signsIn } = useQuery({
    queryKey: ['staff-who-sign-in', leadIds],
    enabled: leadIds.length > 0,
    queryFn: async () => {
      const { data: rows, error: e } = await supabase.rpc('staff_who_sign_in', { p_staff: leadIds })
      if (e) throw e
      return new Set(((rows ?? []) as unknown[]).map(r => typeof r === 'string' ? r : Object.values(r as Record<string, string>)[0]))
    },
    staleTime: 300000,
  })

  const originLine = useOriginLine(data?.pieces ?? NO_PIECES)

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
  // Kit pieces come back on the store sheet (626), not by hand.
  const toReturn = views.filter(v => v.state === 'to_return' && !fromKit(v.piece))

  const counts = {
    late: summary?.late.length ?? 0,
    risk: summary?.risk.length ?? 0,
    qc: views.filter(v => v.state === 'qc').length,
    working: views.filter(v => ['fabrication', 'finishing', 'to_deliver', 'install', 'live', 'dismantle', 'to_return', 'to_check'].includes(v.state)).length,
    waiting: placed.filter(w => waitingOn(w, byId)).length,
    done: views.filter(v => isFinished(v, pkg)).length,
  }

  // An event plan runs each piece 1 to 9 in one row: making it, then the
  // event, dismantle, bring back and the store. The row scrolls to where the
  // earliest unfinished piece is.
  const isEvent = !!pkg.is_event
  const firstCol = views.length ? Math.min(...views.filter(v => !isFinished(v, pkg)).map(v => STATE_COL[v.state] ?? 1), 9) : 1

  const finished = summary?.health === 'finished'
  const due = planDue(pkg, finished, today)
  const pct = summary?.pct ?? 0

  return (
    <div className="space-y-4">
      {!embedded && <Link to="/work-plans" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Work plans</Link>}

      <section style={{ '--pc': color } as CSSProperties} className={`${card} overflow-hidden`}>
        <div aria-hidden="true" className="h-1.5 bg-[var(--pc)]" />
        <div className="flex flex-wrap items-end gap-4 p-5">
          <div className="min-w-0 flex-[999_1_420px]">
            <p className="text-xs text-slate-500">{[[views.length, 'piece'], [placed.length, 'work order'], [leads.length, 'lead']].map(([n, w]) => `${n} ${w}${n === 1 ? '' : 's'}`).join(' · ')}</p>
            <h1 className="mt-1 text-2xl font-bold text-slate-800 dark:text-slate-100">{project}: work plan</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Each work order is one stage of a piece, given to the lead for that trade. A piece moves right as each stage is done.{pkg.is_event ? ' After the event it is dismantled, brought back and checked in the store.' : ''}</p>
            <p className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
              {due ? <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[13px] font-semibold ${PILL[due.tone]}`}><CalendarClock className="h-3.5 w-3.5" />{due.text}</span>
                : <span className="text-[13px] text-slate-500">No due date</span>}
              {canArrange && <button onClick={() => setDueEdit(true)} className="font-semibold text-slate-500 hover:text-brand hover:underline">{due ? 'Change the due date' : 'Set a due date'}</button>}
              {pkg.is_event && <Pill tone="blue" icon={PartyPopper}>Event{eventDays(pkg) ? ` · ${eventDays(pkg)}` : ''}</Pill>}
              {canArrange && <button onClick={() => setEventEdit(true)} className="font-semibold text-slate-500 hover:text-brand hover:underline">{pkg.is_event ? 'Event days' : 'Is it an event? (dismantled after)'}</button>}
            </p>
            {placed.length > 0 && (
              <div className="mt-3.5 max-w-xl">
                <div className="flex justify-between text-xs text-slate-600 dark:text-slate-300"><span>Plan done</span><span className="font-semibold tabular-nums">{pct}%</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Plan done">
                  <div className="h-full rounded-full bg-[var(--pc)]" style={{ width: `${pct}%` }} />
                </div>
              </div>
            )}
          </div>
          <div className="grid flex-[1_1_520px] grid-cols-3 gap-2 sm:grid-cols-5">
            <Stat label="Late" value={counts.late} tone={counts.late ? 'red' : undefined} title="Past their due date and not done" />
            <Stat label="At risk" value={counts.risk} tone={counts.risk ? 'amber' : undefined} title="Due within 3 days and under half done" />
            <Stat label="Working" value={counts.working} title="Pieces in progress" />
            <Stat label="Waiting" value={counts.waiting} tone={counts.waiting ? 'red' : undefined} title="Waiting on a stage before it" />
            <Stat label={pkg.is_event ? 'Finished' : 'QC passed'} value={counts.done} sub={counts.qc ? `${counts.qc} ready for QC` : undefined}
              title={pkg.is_event ? 'Back in the store, or it stays with the client' : undefined} />
          </div>
        </div>
      </section>

      <section id="stages" className={`${card} overflow-hidden`}>
        <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Each piece, stage by stage</h2>
          <span className="text-xs text-slate-500">{isEvent ? 'Left to right, 1 to 9: made, delivered, installed, at the event, then brought back' : "Each box: who leads it, how far it is, when it's due"}</span>
          {canArrange && <span className="ml-auto flex flex-wrap gap-2">
            <button onClick={() => setFromBoq(true)} title="Each BOQ line you tick becomes a piece" className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"><Plus className="h-3.5 w-3.5" /> From the BOQ</button>
            <button onClick={() => setEditing('new')} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"><Plus className="h-3.5 w-3.5" /> Add a piece</button>
          </span>}
        </header>
        {views.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">No pieces yet.{canArrange ? (unplaced.length ? ' Make the work orders below pieces in one tap, or add the pieces being made or built (barstools, a sofa, the gypsum ceiling) and put each work order on its piece.' : ' Add the pieces being made or built (barstools, a sofa, the gypsum ceiling), then put each work order on its piece.') : ''}</p>
        ) : (
          <>
          {isEvent && <EventStrip pkg={pkg} project={project} views={views} byId={byId} trips={trips} leadName={leadName} canArrange={canArrange} canReturn={canReturn} busy={busy} run={run}
            onPickDismantle={() => setPickDismantle(true)} />}
          {isEvent && <EventRuns pkg={pkg} pieces={data.pieces} canArrange={canArrange} />}
          <StageScroller col={isEvent ? firstCol : 1}>
            <div className={`space-y-2 p-4 ${isEvent ? 'md:min-w-[1580px]' : 'md:min-w-[1040px]'}`}>
              {isEvent && (
                <div className={`hidden ${GRID_EVENT} gap-2 text-[11px] font-semibold uppercase tracking-wide md:grid`}>
                  <span className={`${STICKY} bg-white dark:bg-slate-800`} />
                  <span className="col-span-5 border-b-2 border-slate-300 pb-1 text-slate-600 dark:border-slate-600 dark:text-slate-300">Making it</span>
                  <span className="col-span-4 flex items-center gap-1 border-b-2 border-blue-300 pb-1 pl-3 text-blue-700 dark:border-blue-800 dark:text-blue-300"><PartyPopper className="h-3.5 w-3.5" /> The event{eventDays(pkg) ? ` · ${eventDays(pkg)}` : ''}, then back to the store</span>
                </div>
              )}
              <div className={`hidden ${isEvent ? GRID_EVENT : GRID_MAKE} gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:grid`}>
                <span className={isEvent ? `${STICKY} bg-white dark:bg-slate-800` : ''}>Piece</span>
                {(isEvent ? STAGE_COLS : STAGE_COLS.slice(0, 5)).map((t, i) => <span key={t} data-col={i + 1} className={i === 5 ? 'border-l-2 border-blue-200 pl-3 dark:border-blue-900' : ''}>{i + 1} · {t}</span>)}
              </div>
              {views.map(v => (
                <PieceRow key={v.piece.id} v={v} byId={byId} leadName={leadName} canArrange={canArrange} busy={busy} pkg={pkg} trips={trips} today={today} clash={clashPieces.has(v.piece.id)} originLine={originLine}
                  onEdit={() => setEditing(v.piece)} onPlace={(wo, stage) => setPlacing({ wo, pieceId: v.piece.id, stage })} onSkip={(stage, on) => skip(v.piece, stage, on)}
                  onQc={undo => signQc(v.piece, undo)} onDelivered={undo => delivered(v.piece, undo)}
                  after={isEvent ? <EventCells pkg={pkg} project={project} v={v} byId={byId} trips={trips} leadName={leadName} canArrange={canArrange} canReturn={canReturn} busy={busy} run={run}
                    onPlace={(pieceId, wo, stage) => setPlacing({ wo, pieceId, stage })} /> : undefined} />
              ))}
            </div>
          </StageScroller>
          </>
        )}
      </section>

      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-[999_1_520px] space-y-4">
          <Panel title="What should happen next" icon={ListChecks} count={allSteps.length || null}>
            {allSteps.length === 0 ? <p className="text-sm text-slate-500">Nothing waiting on anyone.</p> : (
              <ol className="divide-y dark:divide-slate-700">
                {allSteps.map((s, i) => {
                  const v = s.pieceId ? views.find(x => x.piece.id === s.pieceId) : null
                  const w = s.orderId ? byId.get(s.orderId) : null
                  let act: ReactNode = null
                  if (s.kind === 'qc' && v && canArrange) act = <button disabled={busy} onClick={() => signQc(v.piece)} className="text-sm font-semibold text-emerald-700 hover:underline">Sign off QC</button>
                  else if (s.kind === 'deliver' && v && fromKit(v.piece)) act = <Link to={`/projects/${pkg.project_id}?tab=scope#section-closing`} className="text-sm font-semibold text-blue-700 hover:underline">Send it out on the store sheet</Link>
                  else if (s.kind === 'deliver' && v) act = <span className="flex flex-wrap items-center gap-3">{v.piece.delivery_trip_id ? <TripLine id={v.piece.delivery_trip_id} trip={trips.get(v.piece.delivery_trip_id)} /> : <Link to={deliveryTripHref(pkg, v.piece)} className="text-sm font-semibold text-blue-700 hover:underline">Book the trip</Link>}{canArrange && <button disabled={busy} onClick={() => delivered(v.piece)} className="text-sm text-slate-500 hover:underline">Mark delivered</button>}</span>
                  else if (s.kind === 'skip_finishing' && v && canArrange) act = <span className="flex gap-3"><button disabled={busy} onClick={() => skip(v.piece, 'finishing', true)} className="text-sm font-semibold text-emerald-700 hover:underline">No finishing</button><button onClick={() => setPlacing({ wo: null, pieceId: v.piece.id, stage: 'finishing' })} className="text-sm text-slate-500 hover:underline">Add finishing</button></span>
                  else if ((s.kind === 'add_finishing' || s.kind === 'add_fabrication' || s.kind === 'add_install') && v && canArrange) {
                    const stage: PackageStage = s.kind === 'add_finishing' ? 'finishing' : s.kind === 'add_install' ? 'install' : 'fabrication'
                    act = <span className="flex gap-3"><button onClick={() => setPlacing({ wo: null, pieceId: v.piece.id, stage })} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Add work order</button><button disabled={busy} onClick={() => skip(v.piece, stage, true)} className="text-sm text-slate-500 hover:underline">Not needed</button></span>
                  }
                  else if (s.kind === 'event_dates' && canArrange) act = <button onClick={() => setEventEdit(true)} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Set the days</button>
                  else if (s.kind === 'add_dismantle' && canArrange) act = <span className="flex gap-3"><Link to={dismantleOrderHref(pkg, project)} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Raise it</Link><button onClick={() => setPickDismantle(true)} className="text-sm text-slate-500 hover:underline">Pick one</button></span>
                  else if (s.kind === 'return') act = <span className="flex flex-wrap items-center gap-3">{toReturn.some(v => !v.piece.return_trip_id) ? <Link to={returnTripHref(pkg, project, pkg.dismantle_work_order_id, toReturn.filter(v => !v.piece.return_trip_id).map(v => v.piece.id))} className="text-sm font-semibold text-blue-700 hover:underline">Book the trip</Link> : <a href="#stages" className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Trip booked</a>}{canReturn && <button disabled={busy} onClick={() => run(() => supabase.rpc('mark_workshop_pieces_returned', { p_pieces: toReturn.map(v => v.piece.id), p_trip: null, p_undo: false }), 'Marked back at the workshop')} className="text-sm text-slate-500 hover:underline">Mark all back</button>}</span>
                  else if (s.kind === 'store_check') act = <a href="#stages" className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Check them</a>
                  else if (s.kind === 'dates' && w) act = <Link to={`/work-orders/${w.id}`} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Fix the dates</Link>
                  else if (w) act = <span className="flex items-center gap-3">{s.kind === 'not_started' && canArrange && <StartOrderButton wo={w} />}<Link to={`/work-orders/${w.id}`} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Open {w.code ?? 'it'}</Link></span>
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
                      {pkg.is_event && !pkg.dismantle_work_order_id && <button disabled={busy} onClick={() => setWhole(w)} title="The work order that takes the whole event down" className="rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">It dismantles the event</button>}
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
          <Panel title="Leads this week" icon={Users} count={leads.length || null}>
            <p className="-mt-1 mb-1 text-xs text-slate-500">Open stages on every work plan, not just this one</p>
            {leads.length === 0 ? <p className="text-sm text-slate-500">No work orders placed yet.</p> : (
              <ul className="divide-y dark:divide-slate-700">
                {leads.map(l => {
                  const n = l.open.length
                  const load = !n ? 'Free' : [`${n} open`, l.late && `${l.late} late`, !l.late && l.risk && 'at risk', l.waiting && `${l.waiting} waiting`].filter(Boolean).join(' · ')
                  const ink = !n ? 'text-emerald-700 dark:text-emerald-300' : l.late || l.waiting ? 'font-semibold text-red-700 dark:text-red-300' : l.risk ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-slate-500'
                  return (
                    <li key={l.id} className="py-2">
                      <div className="flex items-baseline justify-between gap-3 text-sm">{canArrange ? <Link to={`/work-plans/mine?lead=${l.id}`} title="Their phone view, to send them on Telegram" className="font-medium text-slate-700 hover:text-brand hover:underline dark:text-slate-200">{l.name}</Link>
                        : <span className="font-medium text-slate-700 dark:text-slate-200">{l.name}</span>}<span className={`shrink-0 text-xs ${ink}`}>{load}</span></div>
                      <p className="text-xs text-slate-500">{n ? `${l.where.slice(0, 3).join(' · ')}${n > 3 ? ` · and ${n - 3} more` : ''}` : `${l.done} done on this plan`}</p>
                      {canArrange && n > 0 && signsIn && !signsIn.has(l.id) && (
                        <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">Can't sign in yet. <Link to={`/work-plans/mine?lead=${l.id}`} className="font-semibold text-blue-700 hover:underline">Record their progress</Link></p>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </Panel>
        </div>
      </div>

      {dueEdit && <DueDialog pkg={pkg} onClose={() => setDueEdit(false)} onSaved={() => { setDueEdit(false); refresh() }} />}
      {eventEdit && <EventDialog pkg={pkg} onClose={() => setEventEdit(false)} onSaved={() => { setEventEdit(false); refresh() }} />}
      {pickDismantle && <DismantleDialog pkg={pkg} orders={orders} leadName={leadName} onClose={() => setPickDismantle(false)} onSaved={() => { setPickDismantle(false); refresh() }} />}
      {placing && <PlaceDialog placing={placing} pieces={data.pieces} orders={orders} unplaced={unplaced} projectId={pkg.project_id} leadName={leadName} isEvent={pkg.is_event}
        onClose={() => setPlacing(null)} onSaved={() => { setPlacing(null); refresh() }} />}
      {fromBoq && <BoqPiecesDialog packageId={pkg.id} projectId={pkg.project_id} taken={new Set((data.pieces ?? []).map(p => p.boq_item_id).filter((x): x is string => !!x))}
        onClose={() => setFromBoq(false)} onSaved={() => { setFromBoq(false); refresh() }} />}
      {editing && <PieceDialog piece={editing === 'new' ? null : editing} packageId={pkg.id} hasOrders={editing !== 'new' && orders.some(w => w.package_piece_id === editing.id)}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />}
    </div>
  )
}

type SkipStage = BuildStage | 'delivery'
const SKIP_TEXT: Record<SkipStage, string> = { fabrication: 'Not needed: made before, or built on site', finishing: 'No finishing needed', delivery: 'Nothing to deliver: built on site', install: 'Nothing to install' }

const GRID_MAKE = 'md:grid-cols-[170px_repeat(5,minmax(0,1fr))]'
const GRID_EVENT = 'md:grid-cols-[180px_repeat(9,minmax(0,1fr))]'
/** The piece column stays put while an event row scrolls sideways. */
const STICKY = 'md:sticky md:left-0 md:z-10'
const STAGE_COLS = ['Fabrication', 'Finishing', 'Delivery', 'Install', 'QC', 'Live', 'Dismantle', 'Bring back', 'Back in store']
/** Which column a piece is at, 1 to 9. */
const STATE_COL: Partial<Record<PieceView['state'], number>> = {
  not_started: 1, empty: 1, fabrication: 1, finishing: 2, to_deliver: 3, install: 4, qc: 5, done: 5,
  live: 6, dismantle: 7, to_return: 8, to_check: 9, stored: 9,
}

/**
 * A stage's work orders in the order they are done: one that comes after
 * another in the same stage (paint after the sanding) goes below it.
 */
export function inChain(list: StageOrder[]) {
  const ids = new Set(list.map(w => w.id))
  const out: StageOrder[] = []
  const add = (w: StageOrder) => {
    if (out.includes(w)) return
    out.push(w)
    list.filter(x => x.after_work_order_id === w.id).forEach(add)
  }
  list.filter(w => !w.after_work_order_id || !ids.has(w.after_work_order_id)).forEach(add)
  list.forEach(add) // anything left over, e.g. two that wait for each other
  return out
}

/** Scrolls sideways so the column where the work is now sits near the left, next to the piece names. */
function StageScroller({ col, children }: { col: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = ref.current
    if (!box || col <= 2 || box.scrollWidth <= box.clientWidth) return
    const head = box.querySelector<HTMLElement>(`[data-col="${col - 1}"]`)
    // Put the stage before it just right of the piece names (180px and the padding).
    if (head) box.scrollLeft = Math.max(0, head.getBoundingClientRect().left - box.getBoundingClientRect().left + box.scrollLeft - 204)
  }, [col])
  return <div ref={ref} className="overflow-x-auto">{children}</div>
}

function PieceRow({ v, byId, leadName, canArrange, busy, pkg, trips, today, clash, after, originLine, onEdit, onPlace, onSkip, onQc, onDelivered }: {
  v: PieceView; byId: Map<string, StageOrder>; leadName: (id: string | null) => string; canArrange: boolean; busy: boolean
  pkg: Pick<WorkshopPackage, 'id' | 'project_id' | 'run_no' | 'run_started_at'>; trips: Map<string, PieceTrip>; today: string; clash: boolean
  /** Where the piece comes from (627), as one line. */
  originLine: (p: WorkshopPiece) => string | null
  /** An event plan's stages 6 to 9, after QC in the same row. */
  after?: ReactNode
  onEdit: () => void; onPlace: (wo: StageOrder | null, stage: BuildStage) => void; onSkip: (stage: SkipStage, on: boolean) => void; onQc: (undo: boolean) => void; onDelivered: (undo: boolean) => void
}) {
  const kit = fromKit(v.piece)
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
      {inChain(list).map(w => {
        const t = woTone(w, byId)
        const d = orderDue(w, today)
        const waits = !!waitingOn(w, byId)
        // Late or waiting: red. At risk: amber. Done: green. Otherwise plain, with its bar.
        const cell = d.health === 'done' ? 'green' : waits || d.health === 'late' ? 'red' : d.health === 'risk' ? 'amber' : 'slate'
        const pct = orderPct(w)
        const bar = d.health === 'late' ? 'bg-red-500' : d.health === 'risk' ? 'bg-amber-500' : 'bg-slate-700 dark:bg-slate-300'
        return (
          <div key={w.id} className={`rounded-lg border px-3 py-2 ${TONE_CELL[cell]}`}>
            <div className="flex items-start gap-2">
              <Link to={`/work-orders/${w.id}`} className="min-w-0 flex-1 hover:underline">
                <span className="block font-mono text-[11px] text-slate-500">{w.code}{d.health !== 'done' && pct > 0 ? <span className="font-sans font-semibold text-slate-700 dark:text-slate-200"> · {pct}%</span> : ''}</span>
                <span className="block text-[13px] font-semibold leading-snug text-slate-800 dark:text-slate-100">{woName(w)}</span>
              </Link>
              {canArrange && <button onClick={() => onPlace(w, stage)} aria-label={`Move ${w.code ?? 'work order'}`} className="rounded p-1 text-slate-400 hover:bg-white/60 hover:text-slate-600"><Pencil className="h-3.5 w-3.5" /></button>}
            </div>
            <span className="block text-xs text-slate-600 dark:text-slate-300">{leadName(w.assigned_lead_staff_id)}</span>
            {d.health !== 'done' && w.status !== 'cancelled' && (
              <span className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" aria-hidden="true"><span className={`block h-full rounded-full ${bar}`} style={{ width: `${pct}%` }} /></span>
            )}
            <span className={`mt-1 block text-[11px] ${DUE_INK[d.health]}`}>{d.text}</span>
            {(waits || (d.health !== 'done' && !pct)) && <span className="mt-1 flex flex-wrap items-center gap-2"><Pill tone={!waits && !notStarted(w) ? 'blue' : t.tone}>{t.label}</Pill>{canArrange && notStarted(w) && <StartOrderButton wo={w} />}</span>}
          </div>
        )
      })}
      {list.length > 0 && canArrange && !p.qc_signed_at && (
        <button onClick={() => onPlace(null, stage)} title={`Another ${STAGE_LABEL[stage].toLowerCase()} work order on this piece, with its own lead`} className="flex items-center gap-1 self-start whitespace-nowrap rounded-md border border-dashed border-slate-300 px-2 py-0.5 text-xs font-semibold text-slate-600 hover:border-slate-400 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700/40">
          <Plus className="h-3 w-3" /> Add another
        </button>
      )}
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
      {kit ? <span className="mt-1 block text-xs text-slate-500">Sent out on the store sheet</span>
        : canArrange && !p.qc_signed_at && <button disabled={busy} onClick={() => onDelivered(true)} className="mt-1 text-xs text-slate-500 hover:underline">Not delivered</button>}
    </div>
  ) : kit ? (
    // A kit piece goes out on the store sheet (626): the dispatch there marks it delivered.
    <div className="flex flex-col gap-1 rounded-lg border border-dashed border-blue-300 px-3 py-2 text-xs dark:border-blue-800">
      <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">From the store</span>
      <Link to={`/projects/${pkg.project_id}?tab=scope#section-closing`} className="font-semibold text-blue-700 hover:underline">Sent out on the store sheet</Link>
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
  // What is slipping on this piece: its first late or at-risk stage, or dates out of order.
  const slipping = [...v.fabrication, ...v.finishing, ...v.install].map(w => ({ w, h: orderDue(w, today).health })).sort((a, b) => Number(a.h !== 'late') - Number(b.h !== 'late'))
    .find(x => x.h === 'late' || x.h === 'risk')
  const flag = slipping ? { text: `${STAGE_LABEL[slipping.w.package_stage ?? 'fabrication']} ${slipping.h === 'late' ? 'late' : 'at risk'}`, cls: slipping.h === 'late' ? 'text-red-700 dark:text-red-300' : 'text-amber-800 dark:text-amber-300' }
    : clash ? { text: 'Dates out of order', cls: 'text-amber-800 dark:text-amber-300' } : null
  return (
    <div className={`grid grid-cols-1 items-stretch gap-2 border-t pt-2 ${after ? GRID_EVENT : GRID_MAKE} dark:border-slate-700`}>
      <div className={`flex flex-col justify-center gap-1 ${after ? `${STICKY} md:bg-white md:pr-2 md:shadow-[6px_0_6px_-6px_rgba(0,0,0,0.15)] md:dark:bg-slate-800` : ''}`}>
        <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{pieceLabel(p)}</span>
        {kit && <span className="text-xs text-slate-500">From the job's kit</span>}
        {originLine(p) && <span className="text-xs text-slate-500">{originLine(p)}</span>}
        {notInRun(pkg, p) && <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Not in run {pkg.run_no}: stayed in the store</span>}
        {flag && <span className={`text-xs font-semibold ${flag.cls}`}>{flag.text}</span>}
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
      {after}
    </div>
  )
}

/** A stage cell; on a phone it says which stage it is, as the column heads are hidden. */
function Cell({ n, children }: { n: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1"><span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:hidden">{n}</span>{children}</div>
}

/** The plan's own due date: when the whole project's work should be done. */
function DueDialog({ pkg, onClose, onSaved }: { pkg: { project_id: string; title: string; note: string | null; target_date: string | null }; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast()
  const [date, setDate] = useState(pkg.target_date ?? '')
  const [busy, setBusy] = useState(false)
  async function save(target: string | null) {
    setBusy(true)
    const { error } = await supabase.rpc('save_workshop_package', { p_project: pkg.project_id, p_title: pkg.title, p_target: target, p_note: pkg.note })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(target ? `Due ${formatDate(target)}` : 'Due date taken off', 'success'); onSaved()
  }
  return (
    <ActionDialog title={pkg.target_date ? 'Change the due date' : 'Set a due date'} description="When the whole plan should be done. Each stage keeps its own date on its work order."
      confirmLabel="Save" busy={busy} canConfirm={!!date && date !== pkg.target_date} onConfirm={() => save(date)} onClose={onClose}>
      <div><span className={label}>Due</span><input type="date" className={input} value={date} onChange={e => setDate(e.target.value)} /></div>
      {pkg.target_date && <button disabled={busy} onClick={() => save(null)} className="text-xs font-semibold text-red-600 hover:underline">No due date</button>}
    </ActionDialog>
  )
}

function PlaceDialog({ placing, pieces, orders, unplaced, projectId, leadName, isEvent, onClose, onSaved }: {
  placing: Placing; pieces: WorkshopPiece[]; orders: StageOrder[]; unplaced: StageOrder[]; projectId: string; leadName: (id: string | null) => string; isEvent: boolean
  onClose: () => void; onSaved: () => void
}) {
  const { toast } = useToast()
  const [woId, setWoId] = useState<string | null>(placing.wo?.id ?? null)
  const [pieceId, setPieceId] = useState<string | null>(placing.pieceId)
  const [stage, setStage] = useState<PackageStage>(placing.wo?.package_stage ?? placing.stage)
  // A new order in a stage that has some already starts after the last of them.
  const [after, setAfter] = useState<string | null>(() => placing.wo ? placing.wo.after_work_order_id
    : inChain(orders.filter(w => w.package_piece_id === placing.pieceId && w.package_stage === placing.stage && w.status !== 'cancelled')).at(-1)?.id ?? null)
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
  // Another order in a stage that has some already (a second coat, the
  // upholstery after the paint) most likely follows the last one in it.
  const same = pieceId ? inChain(orders.filter(w => w.package_piece_id === pieceId && w.package_stage === stage && w.id !== woId && w.status !== 'cancelled')) : []
  const suggested = same.at(-1) ?? (pieceId ? before.map(b => orders.find(w => w.package_piece_id === pieceId && w.package_stage === b && w.id !== woId && w.status !== 'cancelled')).find(Boolean) : undefined)

  async function save(remove = false) {
    if (!woId) return
    setBusy(true)
    const { error } = await supabase.rpc('place_work_order', { p_wo: woId, p_piece: remove ? null : pieceId, p_stage: remove ? null : stage, p_after: remove ? null : after })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(remove ? 'Taken off the piece' : 'Placed', 'success'); onSaved()
  }
  // Install and dismantle are site work orders. Fabrication, finishing and repair can be done in the workshop or on site: the likelier one first.
  const siteOnly = stage === 'install' || stage === 'dismantle'
  const newHref = (site: boolean) => site ? `/work-orders/new?project_id=${projectId}${pieceId ? `&piece=${pieceId}` : ''}&stage=${stage}` : `/workshop/job/new?project=${projectId}${pieceId ? `&piece=${pieceId}` : ''}&stage=${stage}`
  return (
    <ActionDialog title={placing.wo ? `Move ${placing.wo.code ?? 'work order'}` : same.length ? `Add another ${STAGE_LABEL[stage].toLowerCase()} work order` : 'Add a work order to this piece'}
      description={!placing.wo && same.length ? `It already has ${same.map(w => w.code ?? woName(w)).join(', ')}. Each is its own work order with its own lead, and the stage is done when all of them are.` : undefined}
      confirmLabel="Save" busy={busy} canConfirm={!!woId && !!pieceId}
      onConfirm={() => save(false)} onClose={onClose}>
      <div>
        <span className={label}>Work order</span>
        {choices.length ? <SearchableSelect value={woId} onChange={setWoId} options={choices} placeholder="Pick a work order on this project" />
          : <p className="text-sm text-slate-500">Every work order on this project is already on a piece.</p>}
        {!placing.wo && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">Or raise a new one:</span>
            {(siteOnly ? [true] : onSite ? [true, false] : [false, true]).map(site => (
              <Link key={String(site)} to={newHref(site)} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"><Plus className="h-3 w-3" /> {site ? 'On site' : 'In the workshop'}</Link>
            ))}
          </div>
        )}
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
  // Where it comes from (627): new, reused as it is, or remodeled from an earlier structure.
  const [origin, setOrigin] = useState<PieceOrigin>(piece?.origin ?? 'new')
  const [from, setFrom] = useState<string | null>(joinFrom(piece))
  const pickOrigin = (o: PieceOrigin) => { setOrigin(o); if (o !== 'new') setMadeBefore(true); if (o === 'reused') setNoFinishing(true) }
  const [busy, setBusy] = useState(false)
  // Built on site: nothing is fabricated in the workshop or delivered.
  const onSite = madeBefore && noDelivery
  async function save() {
    setBusy(true)
    const { data: savedId, error } = await supabase.rpc('save_workshop_piece', {
      p_package: packageId, p_id: piece?.id ?? null, p_name: name.trim(), p_quantity: qty ? Number(qty) : null,
      p_made_before: madeBefore, p_no_finishing: noFinishing, p_no_delivery: noDelivery, p_no_install: noInstall,
    })
    if (error) { setBusy(false); toast(error.message, 'error'); return }
    const id = piece?.id ?? (savedId as string | null)
    if (id && (origin !== (piece?.origin ?? 'new') || from !== joinFrom(piece))) {
      const f = splitFrom(from)
      const { error: e2 } = await supabase.rpc('set_workshop_piece_origin', { p_piece: id, p_origin: origin, p_from_piece: f.piece, p_from_type: f.type })
      if (e2) { setBusy(false); toast(`Saved, but not where it comes from: ${e2.message}`, 'error'); onSaved(); return }
    }
    setBusy(false)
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
      <OriginFields pieceId={piece?.id ?? null} origin={origin} from={from} onOrigin={pickOrigin} onFrom={setFrom} />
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
