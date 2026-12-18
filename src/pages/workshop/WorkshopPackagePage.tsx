import { useMemo, useState, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, CheckCircle2, Hammer, Pencil, Plus, Truck, Users, ListChecks, Clock } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { formatDate } from '@/lib/utils'
import { Pill, Panel, Stat } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { Segmented } from '@/components/shared/Segmented'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  PACKAGE_KEYS, PIECE_STATE, STAGE_LABEL, nextSteps, pieceLabel, piecesView, usePackage, useCanArrangePackages, waitingOn, woName, woTone,
  type PackageStage, type PieceView, type StageOrder, type WorkshopPiece,
} from '@/lib/workshopPackages'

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

type Placing = { wo: StageOrder | null; pieceId: string | null; stage: PackageStage }

/**
 * A project's workshop package (606): one row per piece, one column per
 * stage. Each work order is one stage of a piece, given to the lead for its
 * trade; QC and delivery are signed on the piece. PMs and operations arrange
 * it; everyone can read it.
 */
export default function WorkshopPackagePage() {
  const { id } = useParams()
  const qc = useQueryClient()
  const { toast } = useToast()
  const canArrange = useCanArrangePackages()
  const { data, isLoading, error } = usePackage(id)
  const { data: staff = [] } = useStaffDirectory()
  const staffName = useMemo(() => new Map((staff as { id: string; employee_name: string }[]).map(s => [s.id, s.employee_name])), [staff])
  const leadName = (sid: string | null) => (sid && staffName.get(sid)) || 'no lead'
  const tradeOf = useMemo(() => new Map((staff as { id: string; trade_tag?: string | null }[]).map(s => [s.id, s.trade_tag ?? null])), [staff])
  const leadTrade = (sid: string | null) => (sid && tradeOf.get(sid)) || null

  const [placing, setPlacing] = useState<Placing | null>(null)
  const [editing, setEditing] = useState<WorkshopPiece | 'new' | null>(null)
  const [busy, setBusy] = useState(false)

  const orders = data?.orders ?? NO_ORDERS
  const byId = useMemo(() => new Map(orders.map(w => [w.id, w])), [orders])
  const views = useMemo(() => piecesView(data?.pieces ?? NO_PIECES, orders), [data?.pieces, orders])
  const steps = useMemo(() => nextSteps(views, byId, leadName, leadTrade), [views, byId, staffName, tradeOf]) // eslint-disable-line react-hooks/exhaustive-deps
  const unplaced = orders.filter(w => !w.package_piece_id && w.status !== 'cancelled')
  const placed = orders.filter(w => w.package_piece_id && w.status !== 'cancelled')
  const leads = useMemo(() => {
    const m = new Map<string, { name: string; done: number; open: number; waiting: number }>()
    for (const w of placed) {
      const k = w.assigned_lead_staff_id ?? 'none'
      const r = m.get(k) ?? { name: leadName(w.assigned_lead_staff_id), done: 0, open: 0, waiting: 0 }
      if (w.status === 'completed') r.done++
      else if (waitingOn(w, byId)) r.waiting++
      else r.open++
      m.set(k, r)
    }
    return [...m.values()].sort((a, b) => b.waiting - a.waiting || b.open - a.open)
  }, [placed, byId, staffName]) // eslint-disable-line react-hooks/exhaustive-deps

  if (isLoading) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  if (error) return <p className="p-6 text-sm text-red-600">{(error as Error).message}</p>
  if (!data) return <p className="p-6 text-sm text-slate-500">This workshop package was not found.</p>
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
  // A piece that skips a stage: straight from fabrication to QC (upholstery), or made before this system.
  const skip = (p: WorkshopPiece, stage: PackageStage, on: boolean) => run(() => supabase.rpc('save_workshop_piece', {
    p_package: p.package_id, p_id: p.id, p_name: p.name, p_quantity: p.quantity,
    p_made_before: stage === 'fabrication' ? on : p.made_before, p_no_finishing: stage === 'finishing' ? on : p.no_finishing,
  }), stage === 'finishing' ? (on ? `${p.name}: straight to QC after fabrication` : `${p.name}: needs a finishing stage`) : (on ? `${p.name}: made before this system` : `${p.name}: needs a fabrication stage`))
  const delivered = (p: WorkshopPiece, undo = false) => run(() => supabase.rpc('mark_workshop_piece_delivered', { p_piece: p.id, p_trip: null, p_undo: undo }), undo ? 'Marked not delivered' : `${p.name}: delivered`)

  const counts = {
    qc: views.filter(v => v.state === 'qc').length,
    working: views.filter(v => v.state === 'fabrication' || v.state === 'finishing').length,
    waiting: placed.filter(w => waitingOn(w, byId)).length,
    delivered: views.filter(v => v.state === 'delivered').length,
  }

  return (
    <div className="space-y-4">
      <Link to="/workshop/packages" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Workshop packages</Link>

      <section className={`${card} flex flex-wrap items-end gap-4 p-5`}>
        <div className="min-w-0 flex-[999_1_420px]">
          <p className="text-xs text-slate-500">{views.length} pieces · {placed.length} work orders · {leads.length} leads{pkg.target_date ? ` · due ${formatDate(pkg.target_date)}` : ''}</p>
          <h1 className="mt-1 text-2xl font-bold text-slate-800 dark:text-slate-100">{project}: workshop package</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Each work order is one stage of a piece, given to the lead for that trade. A piece moves right as each stage is done.</p>
        </div>
        <div className="grid flex-[1_1_460px] grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="For QC" value={counts.qc} tone={counts.qc ? 'green' : undefined} />
          <Stat label="Being made" value={counts.working} />
          <Stat label="Waiting" value={counts.waiting} tone={counts.waiting ? 'red' : undefined} />
          <Stat label="Delivered" value={counts.delivered} />
        </div>
      </section>

      <section className={`${card} overflow-hidden`}>
        <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Each piece, stage by stage</h2>
          {canArrange && <button onClick={() => setEditing('new')} className="ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"><Plus className="h-3.5 w-3.5" /> Add a piece</button>}
        </header>
        {views.length === 0 ? (
          <p className="p-6 text-center text-sm text-slate-500">No pieces yet.{canArrange ? ' Add the pieces being made (barstools, a sofa, the Wanza works), then put each work order on its piece.' : ''}</p>
        ) : (
          <div className="overflow-x-auto">
            <div className="space-y-2 p-4 md:min-w-[920px]">
              <div className="hidden grid-cols-[180px_repeat(4,minmax(0,1fr))] gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:grid">
                <span>Piece</span><span>1 · Fabrication</span><span>2 · Finishing</span><span>3 · QC</span><span>4 · Delivery</span>
              </div>
              {views.map(v => (
                <PieceRow key={v.piece.id} v={v} byId={byId} leadName={leadName} canArrange={canArrange} busy={busy} projectId={pkg.project_id}
                  onEdit={() => setEditing(v.piece)} onPlace={(wo, stage) => setPlacing({ wo, pieceId: v.piece.id, stage })} onSkip={(stage, on) => skip(v.piece, stage, on)}
                  onQc={undo => signQc(v.piece, undo)} onDelivered={undo => delivered(v.piece, undo)} />
              ))}
            </div>
          </div>
        )}
      </section>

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
                  else if (s.kind === 'deliver' && v) act = <Link to={`/transportation/new?project_id=${pkg.project_id}&name=${encodeURIComponent(`Delivery: ${v.piece.name}`)}`} className="text-sm font-semibold text-blue-700 hover:underline">Book the trip</Link>
                  else if (s.kind === 'straight_to_qc' && v && canArrange) act = <span className="flex gap-3"><button disabled={busy} onClick={() => skip(v.piece, 'finishing', true)} className="text-sm font-semibold text-emerald-700 hover:underline">Straight to QC</button><button onClick={() => setPlacing({ wo: null, pieceId: v.piece.id, stage: 'finishing' })} className="text-sm text-slate-500 hover:underline">Add finishing</button></span>
                  else if ((s.kind === 'add_finishing' || s.kind === 'add_fabrication') && v && canArrange) act = <button onClick={() => setPlacing({ wo: null, pieceId: v.piece.id, stage: s.kind === 'add_finishing' ? 'finishing' : 'fabrication' })} className="text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Add work order</button>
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
            <Panel title="Work orders on this project not on a piece yet" icon={Hammer} count={unplaced.length}>
              <ul className="divide-y dark:divide-slate-700">
                {unplaced.map(w => (
                  <li key={w.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <Link to={`/work-orders/${w.id}`} className="min-w-0 flex-[999_1_260px] text-sm text-slate-700 hover:text-brand dark:text-slate-200">
                      <span className="mr-1.5 font-mono text-xs text-slate-400">{w.code}</span>{woName(w)}
                      <span className="block text-xs text-slate-500">{leadName(w.assigned_lead_staff_id)} · {woTone(w, byId).label}{w.work_type === 'site' ? ' · site work' : ''}</span>
                    </Link>
                    {canArrange && views.length > 0 && <button onClick={() => setPlacing({ wo: w, pieceId: views[0].piece.id, stage: 'fabrication' })} className="rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">Put on a piece</button>}
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>

        <div className="min-w-0 flex-[1_1_300px]">
          <Panel title="Leads on this package" icon={Users} count={leads.length || null}>
            {leads.length === 0 ? <p className="text-sm text-slate-500">No work orders placed yet.</p> : (
              <ul className="divide-y dark:divide-slate-700">
                {leads.map(l => (
                  <li key={l.name} className="flex items-center justify-between gap-3 py-2 text-sm">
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

      {placing && <PlaceDialog placing={placing} pieces={data.pieces} orders={orders} unplaced={unplaced} projectId={pkg.project_id} leadName={leadName}
        onClose={() => setPlacing(null)} onSaved={() => { setPlacing(null); refresh() }} />}
      {editing && <PieceDialog piece={editing === 'new' ? null : editing} packageId={pkg.id} hasOrders={editing !== 'new' && orders.some(w => w.package_piece_id === editing.id)}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh() }} />}
    </div>
  )
}

function PieceRow({ v, byId, leadName, canArrange, busy, projectId, onEdit, onPlace, onSkip, onQc, onDelivered }: {
  v: PieceView; byId: Map<string, StageOrder>; leadName: (id: string | null) => string; canArrange: boolean; busy: boolean; projectId: string
  onEdit: () => void; onPlace: (wo: StageOrder | null, stage: PackageStage) => void; onSkip: (stage: PackageStage, on: boolean) => void; onQc: (undo: boolean) => void; onDelivered: (undo: boolean) => void
}) {
  const p = v.piece
  const st = PIECE_STATE[v.state]
  const muted = (t: string) => <div className="flex min-h-16 items-center rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-400 dark:border-slate-700 dark:bg-slate-900/40">{t}</div>
  const stageCell = (stage: PackageStage, list: StageOrder[], skip: boolean, skipText: string) => (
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
      {list.length === 0 && (skip ? (
        <div className="flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900/40">
          <span className="flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300">{stage === 'finishing' && <ArrowRight className="h-3.5 w-3.5" />}{skipText}</span>
          {canArrange && <button disabled={busy} onClick={() => onSkip(stage, false)} className="self-start text-slate-500 hover:underline">Undo</button>}
        </div>
      ) : (
        <div className="flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-500 dark:border-slate-600">
          No {STAGE_LABEL[stage].toLowerCase()} work order
          {canArrange && <span className="flex flex-wrap gap-x-3">
            <button onClick={() => onPlace(null, stage)} className="font-semibold text-slate-700 hover:underline dark:text-slate-200">+ Add one</button>
            {stage === 'finishing'
              ? v.fabrication.length > 0 && <button disabled={busy} onClick={() => onSkip(stage, true)} className="font-semibold text-emerald-700 hover:underline">Straight to QC</button>
              : <button disabled={busy} onClick={() => onSkip(stage, true)} className="font-semibold text-slate-500 hover:underline">Made before this system</button>}
          </span>}
        </div>
      ))}
    </div>
  )
  return (
    <div className="grid grid-cols-1 items-stretch gap-2 border-t pt-2 md:grid-cols-[180px_repeat(4,minmax(0,1fr))] dark:border-slate-700">
      <div className="flex flex-col justify-center gap-1">
        <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{pieceLabel(p)}</span>
        <span><Pill tone={st.tone}>{st.label}</Pill></span>
        {canArrange && <button onClick={onEdit} className="self-start text-xs text-slate-500 hover:text-brand hover:underline">Edit piece</button>}
      </div>
      <Cell n="1 · Fabrication">{stageCell('fabrication', v.fabrication, p.made_before, 'Made before this system')}</Cell>
      <Cell n="2 · Finishing">{stageCell('finishing', v.finishing, p.no_finishing, 'Straight to QC')}</Cell>
      <Cell n="3 · QC">{p.qc_signed_at ? (
        <div className={`rounded-lg border px-3 py-2 ${TONE_CELL.green}`}>
          <span className="flex items-center gap-1 text-[13px] font-semibold text-emerald-800 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" /> QC passed</span>
          <span className="block text-xs text-slate-600 dark:text-slate-300">{p.qc_signed_by_name} · {formatDate(p.qc_signed_at)}</span>
          {canArrange && !p.delivered_at && <button disabled={busy} onClick={() => onQc(true)} className="mt-1 text-xs text-slate-500 hover:underline">Take back</button>}
        </div>
      ) : v.readyForQc ? (
        <div className={`rounded-lg border px-3 py-2 ${TONE_CELL.green}`}>
          <span className="block text-[13px] font-semibold text-slate-800 dark:text-slate-100">Ready for QC</span>
          <span className="block text-xs text-slate-600 dark:text-slate-300">Every stage is done</span>
          {canArrange && <button disabled={busy} onClick={() => onQc(false)} className="mt-1 rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">Sign off QC</button>}
        </div>
      ) : muted('After the stages are done')}</Cell>
      <Cell n="4 · Delivery">{p.delivered_at ? (
        <div className={`rounded-lg border px-3 py-2 ${TONE_CELL.green}`}>
          <span className="flex items-center gap-1 text-[13px] font-semibold text-emerald-800 dark:text-emerald-300"><Truck className="h-3.5 w-3.5" /> Delivered</span>
          <span className="block text-xs text-slate-600 dark:text-slate-300">{formatDate(p.delivered_at)}{p.delivered_by_name ? ` · ${p.delivered_by_name}` : ''}</span>
          {canArrange && <button disabled={busy} onClick={() => onDelivered(true)} className="mt-1 text-xs text-slate-500 hover:underline">Not delivered</button>}
        </div>
      ) : p.qc_signed_at ? (
        <div className="flex flex-col gap-1 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs dark:border-slate-600">
          <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">Not delivered</span>
          <Link to={`/transportation/new?project_id=${projectId}&name=${encodeURIComponent(`Delivery: ${p.name}`)}`} className="font-semibold text-blue-700 hover:underline">Book the trip</Link>
          {canArrange && <button disabled={busy} onClick={() => onDelivered(false)} className="self-start font-semibold text-slate-700 hover:underline dark:text-slate-200">Mark delivered</button>}
        </div>
      ) : muted('After QC')}</Cell>
    </div>
  )
}

/** A stage cell; on a phone it says which stage it is, as the column heads are hidden. */
function Cell({ n, children }: { n: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1"><span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:hidden">{n}</span>{children}</div>
}

function PlaceDialog({ placing, pieces, orders, unplaced, projectId, leadName, onClose, onSaved }: {
  placing: Placing; pieces: WorkshopPiece[]; orders: StageOrder[]; unplaced: StageOrder[]; projectId: string; leadName: (id: string | null) => string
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
  // Finishing usually comes after the fabrication on the same piece: offer it.
  const suggested = stage === 'finishing' && pieceId ? orders.find(w => w.package_piece_id === pieceId && w.package_stage === 'fabrication' && w.id !== woId) : undefined

  async function save(remove = false) {
    if (!woId) return
    setBusy(true)
    const { error } = await supabase.rpc('place_work_order', { p_wo: woId, p_piece: remove ? null : pieceId, p_stage: remove ? null : stage, p_after: remove ? null : after })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(remove ? 'Taken off the piece' : 'Placed', 'success'); onSaved()
  }
  const newHref = `/workshop/job/new?project=${projectId}${pieceId ? `&piece=${pieceId}` : ''}&stage=${stage}`
  return (
    <ActionDialog title={placing.wo ? `Move ${placing.wo.code ?? 'work order'}` : 'Add a work order to this piece'} confirmLabel="Save" busy={busy} canConfirm={!!woId && !!pieceId}
      onConfirm={() => save(false)} onClose={onClose}>
      <div>
        <span className={label}>Work order</span>
        {choices.length ? <SearchableSelect value={woId} onChange={setWoId} options={choices} placeholder="Pick a work order on this project" />
          : <p className="text-sm text-slate-500">Every work order on this project is already on a piece.</p>}
        {!placing.wo && <Link to={newHref} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"><Plus className="h-3 w-3" /> Or raise a new workshop work order for it</Link>}
      </div>
      <div>
        <span className={label}>Piece</span>
        <select className={input} value={pieceId ?? ''} onChange={e => setPieceId(e.target.value || null)}>
          {pieces.map(p => <option key={p.id} value={p.id}>{pieceLabel(p)}</option>)}
        </select>
      </div>
      <div>
        <span className={label}>Stage</span>
        <Segmented value={stage} onChange={setStage} options={[{ value: 'fabrication', label: 'Fabrication' }, { value: 'finishing', label: 'Finishing' }]} ariaLabel="Stage" />
      </div>
      <div>
        <span className={label}>Comes after (only flagged, never blocks)</span>
        <SearchableSelect value={after} onChange={setAfter} options={afterChoices} placeholder="Nothing: it can start any time" />
        {suggested && after !== suggested.id && <button onClick={() => setAfter(suggested.id)} className="mt-1 text-xs font-semibold text-blue-700 hover:underline">After {suggested.code} {woName(suggested)}?</button>}
      </div>
      {placing.wo?.package_piece_id && <button disabled={busy} onClick={() => save(true)} className="text-xs font-semibold text-red-600 hover:underline">Take it off the package</button>}
    </ActionDialog>
  )
}

function PieceDialog({ piece, packageId, hasOrders, onClose, onSaved }: { piece: WorkshopPiece | null; packageId: string; hasOrders: boolean; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast()
  const [name, setName] = useState(piece?.name ?? '')
  const [qty, setQty] = useState(piece?.quantity ? String(piece.quantity) : '')
  const [madeBefore, setMadeBefore] = useState(piece?.made_before ?? false)
  const [noFinishing, setNoFinishing] = useState(piece?.no_finishing ?? false)
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('save_workshop_piece', {
      p_package: packageId, p_id: piece?.id ?? null, p_name: name.trim(), p_quantity: qty ? Number(qty) : null, p_made_before: madeBefore, p_no_finishing: noFinishing,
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
  return (
    <ActionDialog title={piece ? `Edit ${piece.name}` : 'Add a piece'} description="A piece is one thing being made, like the barstools or the sofa."
      confirmLabel="Save" busy={busy} canConfirm={!!name.trim() && (!qty || Number(qty) > 0)} onConfirm={save} onClose={onClose}>
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <div><span className={label}>Piece</span><input className={input} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Barstools" /></div>
        <div><span className={label}>How many</span><input className={input} inputMode="numeric" value={qty} onChange={e => setQty(e.target.value.replace(/[^0-9.]/g, ''))} placeholder="—" /></div>
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200"><input type="checkbox" checked={madeBefore} onChange={e => setMadeBefore(e.target.checked)} /> Made before this system (no fabrication work order)</label>
      <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200"><input type="checkbox" checked={noFinishing} onChange={e => setNoFinishing(e.target.checked)} /> Straight to QC after fabrication (no finishing, e.g. upholstery)</label>
      {piece && <button disabled={busy} onClick={remove} className="text-xs font-semibold text-red-600 hover:underline">Remove this piece{hasOrders ? ' (its work orders stay on the project)' : ''}</button>}
      <p className="flex items-center gap-1 text-xs text-slate-400"><Clock className="h-3 w-3" /> QC and delivery are signed on the piece.</p>
    </ActionDialog>
  )
}
