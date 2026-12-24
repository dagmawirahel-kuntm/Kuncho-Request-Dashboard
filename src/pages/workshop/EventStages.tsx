import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CalendarDays, PackageCheck, PartyPopper, Plus, Truck, Wrench } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { TripLine } from '@/components/workshop/TripLine'
import {
  EVENT_STATES, LEFT_REASON, STORE_OUTCOME, backCount, fromKit, dismantleDay, dismantleOrderHref, eventDays, nothingBack, returnTripHref, shortDay, woName, woTone,
  type EventState, type LeftReason, type PackageStage, type PieceTrip, type PieceView, type StageOrder, type StoreOutcome, type WorkshopPackage, type WorkshopPiece,
} from '@/lib/workshopPackages'

// The event part of a work plan (615): after QC a piece is at the event, then
// it is dismantled (by the order that takes the whole event down, or its own),
// brought back to the workshop and checked in the store. A piece with a count
// comes back by count (616): how many came back, why the rest stayed, and the
// store splits what came back between reuse, repair and dispose.

const n = (x: number | null | undefined) => Number(x ?? 0).toLocaleString()
/** "8 kept in store · 2 to repair · 1 disposed", from the counts. */
function storeSplit(p: WorkshopPiece) {
  return ([['store_reuse_qty', 'kept in store'], ['store_repair_qty', 'to repair'], ['store_dispose_qty', 'disposed']] as const)
    .filter(([k]) => Number(p[k] ?? 0) > 0).map(([k, t]) => `${n(p[k])} ${t}`).join(' · ')
}

const input = 'w-full rounded border px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
const label = 'mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400'
const TONE_CELL = {
  green: 'border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20',
  amber: 'border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20',
  red: 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20',
  blue: 'border-blue-200 bg-blue-50 dark:border-blue-800 dark:bg-blue-900/20',
  slate: 'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-800',
} as const
const muted = 'flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-400 dark:border-slate-700 dark:bg-slate-900/40'

type Run = (fn: () => PromiseLike<{ error: { message: string } | null }>, ok: string) => Promise<boolean>

/**
 * The event, above the stages of a work plan: its days, the order that takes
 * the whole event down, and what is coming back. Each piece's own stages 6 to
 * 9 follow its making in the same row (EventCells).
 */
export function EventStrip({ pkg, project, views, byId, trips, leadName, canArrange, canReturn, busy, run, onPickDismantle }: {
  pkg: WorkshopPackage; project: string; views: PieceView[]; byId: Map<string, StageOrder>; trips: Map<string, PieceTrip>; leadName: (id: string | null) => string
  canArrange: boolean; canReturn: boolean; busy: boolean; run: Run; onPickDismantle: () => void
}) {
  const [checking, setChecking] = useState<{ ids: string[]; outcome: StoreOutcome } | null>(null)
  const whole = pkg.dismantle_work_order_id ? byId.get(pkg.dismantle_work_order_id) : undefined
  // Kit pieces come back on the store sheet (626), not here.
  const toReturn = views.filter(v => v.state === 'to_return' && !fromKit(v.piece))
  const toCheck = views.filter(v => v.state === 'to_check' && !fromKit(v.piece))
  // Coming back, not on a trip yet: the next return trip takes them (617).
  const unbooked = views.filter(v => (v.state === 'to_return' || v.state === 'dismantle') && !v.piece.return_trip_id).map(v => v.piece.id)
  const openTrips = [...new Set(views.filter(v => v.piece.return_trip_id && !v.piece.returned_at).map(v => v.piece.return_trip_id!))]
  const day = dismantleDay(pkg)
  const markBack = (ids: string[], undo = false) => run(() => supabase.rpc('mark_workshop_pieces_returned', { p_pieces: ids, p_trip: null, p_undo: undo }),
    undo ? 'Marked not back yet' : ids.length === 1 ? `${views.find(v => v.piece.id === ids[0])?.piece.name ?? 'Piece'}: back at the workshop` : `${ids.length} pieces back at the workshop`)

  return (
    <div id="after-event" className="border-b dark:border-slate-700">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 dark:border-slate-700">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200"><PartyPopper className="h-4 w-4 text-brand" /> The event</h3>
        <span className="text-xs text-slate-500">{[eventDays(pkg) && `Event ${eventDays(pkg)}`, day && `dismantle ${shortDay(day)}`].filter(Boolean).join(' · ') || 'No dates yet'}</span>
        <span className="ml-auto flex flex-wrap gap-2">
          {openTrips.map(id => <span key={id} className="inline-flex items-center rounded-md border px-2.5 py-1 dark:border-slate-600"><TripLine id={id} trip={trips.get(id)} /></span>)}
          {toReturn.some(v => !v.piece.return_trip_id) && <Link to={returnTripHref(pkg, project, pkg.dismantle_work_order_id, unbooked)} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-slate-600"><Truck className="h-3.5 w-3.5" /> Book the return trip</Link>}
          {canReturn && toReturn.length > 1 && <button disabled={busy} onClick={() => markBack(toReturn.map(v => v.piece.id))} className="rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50">All {toReturn.length} back</button>}
          {canReturn && toCheck.length > 1 && <button disabled={busy} onClick={() => setChecking({ ids: toCheck.map(v => v.piece.id), outcome: 'reuse' })} className="rounded-md border px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:border-slate-600">Check all {toCheck.length}: reuse</button>}
        </span>
      </header>

      <div className="border-b px-4 py-3 dark:border-slate-700">
        {whole ? (() => { const t = woTone(whole, byId); return (
          <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 ${TONE_CELL[t.tone]}`}>
            <Wrench className="h-4 w-4 shrink-0 text-slate-500" />
            <Link to={`/work-orders/${whole.id}`} className="min-w-0 flex-[999_1_240px] hover:underline">
              <span className="block text-[11px] text-slate-500">Dismantles the whole event</span>
              <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100"><span className="mr-1.5 font-mono text-xs text-slate-500">{whole.code}</span>{woName(whole)}</span>
              <span className="block text-xs text-slate-600 dark:text-slate-300">{leadName(whole.assigned_lead_staff_id)} and the crew on it: their days and overtime go on its sheets</span>
            </Link>
            <Pill tone={t.tone}>{t.label}</Pill>
            {canArrange && <button onClick={onPickDismantle} className="text-xs text-slate-500 hover:underline">Change</button>}
          </div>
        ) })() : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed border-amber-300 px-3 py-2 dark:border-amber-800">
            <Wrench className="h-4 w-4 shrink-0 text-amber-600" />
            <span className="min-w-0 flex-[999_1_260px] text-sm text-slate-700 dark:text-slate-200">No dismantle work order yet<span className="block text-xs text-slate-500">One site work order takes it down, with its lead and crew, so their days and overtime count</span></span>
            {canArrange && <span className="flex flex-wrap gap-2">
              <Link to={dismantleOrderHref(pkg, project)} className="inline-flex items-center gap-1 rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-white"><Plus className="h-3.5 w-3.5" /> Raise it</Link>
              <button onClick={onPickDismantle} className="rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">Pick one already raised</button>
            </span>}
          </div>
        )}
      </div>
      {checking && <StoreDialog ids={checking.ids} outcome={checking.outcome} names={checking.ids.map(id => views.find(v => v.piece.id === id)?.piece.name ?? '')}
        count={null} onClose={() => setChecking(null)} onSaved={() => setChecking(null)} run={run} />}
    </div>
  )
}

/**
 * One piece's stages after the event, 6 to 9, in the same row as its making:
 * live, dismantle, bring back and back in the store.
 */
export function EventCells({ pkg, project, v, byId, trips, leadName, canArrange, canReturn, busy, run, onPlace }: {
  pkg: WorkshopPackage; project: string; v: PieceView; byId: Map<string, StageOrder>; trips: Map<string, PieceTrip>; leadName: (id: string | null) => string
  canArrange: boolean; canReturn: boolean; busy: boolean; run: Run; onPlace: (pieceId: string, wo: StageOrder | null, stage: PackageStage) => void
}) {
  const [checking, setChecking] = useState<StoreOutcome | null>(null)
  const [counting, setCounting] = useState(false)
  const p = v.piece
  // A piece from the job's kit is counted out and back on the store sheet (626), so nobody counts it twice here.
  const kit = fromKit(p)
  const byHand = canReturn && !kit
  const sheet = <Link to={`/projects/${pkg.project_id}?tab=scope#section-closing`} className="self-start text-xs font-semibold text-blue-700 hover:underline">Counted on the store sheet</Link>
  const phase = EVENT_STATES.includes(v.state as EventState)
  const at = (s: EventState) => EVENT_STATES.indexOf(v.state as EventState) - EVENT_STATES.indexOf(s)
  const markBack = (ids: string[], undo = false) => run(() => supabase.rpc('mark_workshop_pieces_returned', { p_pieces: ids, p_trip: null, p_undo: undo }), undo ? 'Marked not back yet' : `${p.name}: back at the workshop`)
  const uncheck = (id: string) => run(() => supabase.rpc('check_workshop_pieces_in_store', { p_pieces: [id], p_outcome: null, p_note: null, p_undo: true }), 'Store check taken back')
  const noDismantle = (id: string, on: boolean) => run(() => supabase.rpc('set_workshop_piece_no_dismantle', { p_piece: id, p_on: on }), on ? 'It stays: nothing to dismantle' : 'It comes down with the rest')
  return (
    <>
                  {p.no_dismantle ? (
                    <div className={`${muted} md:col-span-4`}>
                      <span className="flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300"><ArrowRight className="h-3.5 w-3.5 shrink-0" /> It stays: the client keeps it, or it is given away. Nothing to dismantle or bring back.</span>
                      {canArrange && <button disabled={busy} onClick={() => noDismantle(p.id, false)} className="self-start text-slate-500 hover:underline">Undo</button>}
                    </div>
                  ) : <>
                    <Cell n="6 · Live"><div className="flex flex-col gap-1">{!phase ? (
                      <div className={muted}>Once QC passed, or the event opens</div>
                    ) : (
                      <div className={`rounded-lg border px-3 py-2 ${v.state === 'live' ? TONE_CELL.blue : TONE_CELL.slate}`}>
                        <span className="flex items-center gap-1 text-[13px] font-semibold text-slate-800 dark:text-slate-100"><CalendarDays className="h-3.5 w-3.5" /> {v.state === 'live' ? 'At the event' : 'The event is over'}</span>
                        {eventDays(pkg) && <span className="block text-xs text-slate-600 dark:text-slate-300">{eventDays(pkg)}</span>}
                      </div>
                    )}
                      {canArrange && !p.returned_at && <button disabled={busy} onClick={() => noDismantle(p.id, true)} title="The client keeps it, or it is given away" className="self-start text-xs text-slate-500 hover:text-brand hover:underline">It stays at the venue</button>}
                    </div></Cell>
                    <Cell n="7 · Dismantle">
                      <div className="flex flex-col gap-1.5">
                        {v.dismantle.map(w => { const t = woTone(w, byId); const mine = w.package_piece_id === p.id; return (
                          <div key={w.id} className={`rounded-lg border px-3 py-2 ${TONE_CELL[t.tone]}`}>
                            <Link to={`/work-orders/${w.id}`} className="block hover:underline">
                              <span className="block font-mono text-[11px] text-slate-500">{w.code}{mine ? '' : ' · the whole event'}</span>
                              <span className="block text-[13px] font-semibold leading-snug text-slate-800 dark:text-slate-100">{woName(w)}</span>
                            </Link>
                            <span className="block text-xs text-slate-600 dark:text-slate-300">{leadName(w.assigned_lead_staff_id)}</span>
                            <span className="mt-1 flex flex-wrap items-center gap-2"><Pill tone={t.tone}>{t.label}</Pill>{canArrange && mine && <button onClick={() => onPlace(p.id, w, 'dismantle')} className="text-xs text-slate-500 hover:underline">Move</button>}</span>
                          </div>
                        ) })}
                        {v.dismantle.length > 0 && canArrange && (
                          <button onClick={() => onPlace(p.id, null, 'dismantle')} title="Another dismantle work order for this piece, with its own lead" className="flex items-center gap-1 self-start whitespace-nowrap rounded-md border border-dashed border-slate-300 px-2 py-0.5 text-xs font-semibold text-slate-600 hover:border-slate-400 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700/40">
                            <Plus className="h-3 w-3" /> {v.dismantle.some(w => w.package_piece_id === p.id) ? 'Add another' : 'Its own too'}
                          </button>
                        )}
                        {v.dismantle.length === 0 && (
                          <div className="flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-500 dark:border-slate-600">
                            No dismantle work order
                            {canArrange && <button onClick={() => onPlace(p.id, null, 'dismantle')} className="self-start font-semibold text-slate-700 hover:underline dark:text-slate-200">+ Its own</button>}
                          </div>
                        )}
                      </div>
                    </Cell>
                    <Cell n="8 · Bring back">{p.returned_at ? (
                      <div className={`rounded-lg border px-3 py-2 ${nothingBack(p) ? TONE_CELL.slate : TONE_CELL.green}`}>
                        <span className={`flex items-center gap-1 text-[13px] font-semibold ${nothingBack(p) ? 'text-slate-700 dark:text-slate-200' : 'text-emerald-800 dark:text-emerald-300'}`}><Truck className="h-3.5 w-3.5" /> {p.quantity != null && Number(p.left_qty ?? 0) > 0 ? `${n(backCount(p))} of ${n(p.quantity)} back` : 'Back at the workshop'}</span>
                        {Number(p.left_qty ?? 0) > 0 && <span className="block text-xs font-medium text-amber-800 dark:text-amber-300">{n(p.left_qty)} {p.left_reason ? LEFT_REASON[p.left_reason] : 'stayed'}{p.left_note ? `: ${p.left_note}` : ''}</span>}
                        <span className="block text-xs text-slate-600 dark:text-slate-300">{formatDate(p.returned_at)}{p.returned_by_name ? ` · ${p.returned_by_name}` : ''}</span>
                        {p.return_trip_id && <span className="mt-1 block"><TripLine id={p.return_trip_id} trip={trips.get(p.return_trip_id)} /></span>}
                        {kit && <span className="mt-1 block">{sheet}</span>}
                        {byHand && !p.store_outcome && <span className="mt-1 flex flex-wrap gap-x-3">
                          {p.quantity != null && <button disabled={busy} onClick={() => setCounting(true)} className="text-xs font-semibold text-slate-700 hover:underline dark:text-slate-200">Count again</button>}
                          <button disabled={busy} onClick={() => markBack([p.id], true)} className="text-xs text-slate-500 hover:underline">Not back yet</button>
                        </span>}
                      </div>
                    ) : at('dismantle') >= 0 ? (
                      <div className={`flex flex-col gap-1 rounded-lg border border-dashed px-3 py-2 text-xs ${v.state === 'to_return' ? 'border-blue-300 dark:border-blue-800' : 'border-slate-300 dark:border-slate-600'}`}>
                        <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">{v.state === 'to_return' ? 'Dismantled, to bring back' : 'Once it is taken down'}</span>
                        {p.return_trip_id ? <TripLine id={p.return_trip_id} trip={trips.get(p.return_trip_id)} />
                          : <Link to={returnTripHref(pkg, project, v.dismantle[0]?.id ?? pkg.dismantle_work_order_id, [p.id])} className="font-semibold text-blue-700 hover:underline">Book the trip</Link>}
                        {kit ? sheet : canReturn && <button disabled={busy} onClick={() => p.quantity != null ? setCounting(true) : markBack([p.id])} className="self-start font-semibold text-slate-700 hover:underline dark:text-slate-200">{p.quantity != null ? 'Mark back: how many?' : 'Mark back'}</button>}
                      </div>
                    ) : <div className={muted}>After it is dismantled</div>}</Cell>
                    <Cell n="9 · Back in store">{nothingBack(p) ? (
                      <div className={muted}><span className="font-medium text-slate-600 dark:text-slate-300">Nothing came back</span>{p.left_reason ? `All ${LEFT_REASON[p.left_reason]}` : ''}</div>
                    ) : p.store_outcome ? (
                      <div className={`rounded-lg border px-3 py-2 ${TONE_CELL[p.store_outcome === 'mixed' ? (Number(p.store_repair_qty ?? 0) > 0 ? 'amber' : 'green') : STORE_OUTCOME[p.store_outcome].tone]}`}>
                        <span className="flex items-center gap-1 text-[13px] font-semibold text-slate-800 dark:text-slate-100"><PackageCheck className="h-3.5 w-3.5" /> {p.store_outcome === 'mixed' ? 'Checked' : STORE_OUTCOME[p.store_outcome].done}</span>
                        {p.quantity != null && storeSplit(p) && <span className="block text-xs font-medium text-slate-700 dark:text-slate-200">{storeSplit(p)}</span>}
                        {p.store_note && <span className="block text-xs text-slate-700 dark:text-slate-200">{p.store_note}</span>}
                        <span className="block text-xs text-slate-500">{p.store_checked_by_name}{p.store_checked_at ? ` · ${formatDate(p.store_checked_at)}` : ''}</span>
                        {(p.store_outcome === 'repair' || Number(p.store_repair_qty ?? 0) > 0) && <RepairLine v={v} byId={byId} projectId={pkg.project_id} canArrange={canArrange} />}
                        {byHand && <button disabled={busy} onClick={() => uncheck(p.id)} className="mt-1 block text-xs text-slate-500 hover:underline">Take back</button>}
                      </div>
                    ) : p.returned_at ? (
                      <div className={`flex flex-col gap-1.5 rounded-lg border px-3 py-2 ${TONE_CELL.amber}`}>
                        <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">{p.quantity != null ? `Check the ${n(backCount(p))} back` : 'Check it'}</span>
                        {kit ? sheet : canReturn ? <span className="flex flex-wrap gap-1.5">
                          {(Object.keys(STORE_OUTCOME) as StoreOutcome[]).map(o => (
                            <button key={o} disabled={busy} onClick={() => setChecking(o)} className="rounded-md border bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">{STORE_OUTCOME[o].label}</button>
                          ))}
                        </span> : <span className="text-xs text-slate-600">The store says: reuse, repair or dispose</span>}
                      </div>
                    ) : <div className={muted}>Once it is back</div>}</Cell>
                  </>}
      {checking && <StoreDialog ids={[p.id]} outcome={checking} names={[p.name]} count={backCount(p)} onClose={() => setChecking(null)} onSaved={() => setChecking(null)} run={run} />}
      {counting && <ReturnDialog piece={p} run={run} onClose={() => setCounting(false)} onSaved={() => setCounting(false)} />}
    </>
  )
}

function RepairLine({ v, byId, projectId, canArrange }: { v: PieceView; byId: Map<string, StageOrder>; projectId: string; canArrange: boolean }) {
  if (v.repair.length) return (
    <span className="mt-1 flex flex-col gap-0.5">
      {v.repair.map(w => <Link key={w.id} to={`/work-orders/${w.id}`} className="text-xs font-semibold text-slate-700 hover:underline dark:text-slate-200">{w.code} {woName(w)} · {woTone(w, byId).label}</Link>)}
    </span>
  )
  return canArrange ? <Link to={`/workshop/job/new?project=${projectId}&piece=${v.piece.id}&stage=repair`} className="mt-1 flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"><Plus className="h-3 w-3" /> Raise the repair work order</Link> : null
}

function StoreDialog({ ids, outcome: first, names, count, run, onClose, onSaved }: {
  ids: string[]; outcome: StoreOutcome; names: string[]; run: Run; onClose: () => void; onSaved: () => void
  /** How many came back, for one piece with a count: the store splits it. */
  count: number | null
}) {
  const [outcome, setOutcome] = useState<StoreOutcome>(first)
  const split = count != null && count > 1
  const [qty, setQty] = useState<Record<StoreOutcome, string>>({ reuse: first === 'reuse' ? String(count ?? '') : '0', repair: first === 'repair' ? String(count ?? '') : '0', dispose: first === 'dispose' ? String(count ?? '') : '0' })
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const many = ids.length > 1
  const num = (o: StoreOutcome) => Number(qty[o] || 0)
  const total = num('reuse') + num('repair') + num('dispose')
  const disposing = split ? num('dispose') > 0 : outcome === 'dispose'
  const all = (o: StoreOutcome) => { setOutcome(o); setQty({ reuse: '0', repair: '0', dispose: '0', [o]: String(count ?? '') }) }
  async function save() {
    setBusy(true)
    const ok = split
      ? await run(() => supabase.rpc('check_workshop_piece_counts', { p_piece: ids[0], p_reuse: num('reuse'), p_repair: num('repair'), p_dispose: num('dispose'), p_note: note.trim() || null }), `${names[0]}: checked`)
      : await run(() => supabase.rpc('check_workshop_pieces_in_store', { p_pieces: ids, p_outcome: outcome, p_note: note.trim() || null, p_undo: false }),
        many ? `${ids.length} pieces checked: ${STORE_OUTCOME[outcome].done.toLowerCase()}` : `${names[0]}: ${STORE_OUTCOME[outcome].done.toLowerCase()}`)
    setBusy(false)
    if (ok) onSaved()
  }
  const kinds = Object.keys(STORE_OUTCOME) as StoreOutcome[]
  return (
    <ActionDialog title={many ? `Check ${ids.length} pieces in the store` : `Check ${names[0]} in the store`}
      description={many ? names.join(', ') : split ? `${count} came back: how many of them are reused, repaired or disposed?` : 'Back from the event: what happens to it now?'}
      confirmLabel="Save" busy={busy} canConfirm={(!disposing || !!note.trim()) && (!split || total === count)} onConfirm={save} onClose={onClose}>
      <div className="grid grid-cols-3 gap-2">
        {kinds.map(o => (
          <button key={o} type="button" onClick={() => all(o)}
            className={`rounded-lg border px-2 py-2 text-sm ${(split ? num(o) === count : outcome === o) ? 'border-brand bg-brand/5 font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{split ? `All ${STORE_OUTCOME[o].label.toLowerCase()}` : STORE_OUTCOME[o].label}</button>
        ))}
      </div>
      {split ? <>
        <div className="grid grid-cols-3 gap-2">
          {kinds.map(o => (
            <div key={o}><span className={label}>{STORE_OUTCOME[o].label}</span>
              <input className={input} inputMode="numeric" value={qty[o]} onChange={e => setQty(q => ({ ...q, [o]: e.target.value.replace(/[^0-9.]/g, '') }))} /></div>
          ))}
        </div>
        <p className={`text-xs ${total === count ? 'text-slate-500' : 'font-semibold text-red-600'}`}>{total === count ? `All ${count} counted.` : `${total} of ${count} counted: they must add up to ${count}.`}</p>
      </> : <p className="text-xs text-slate-500">{outcome === 'reuse' ? 'Kept in the store for the next event.' : outcome === 'repair' ? 'Damaged: raise a repair work order for it next.' : 'Broken or not worth keeping: say why.'}</p>}
      <div>
        <span className={label}>{split ? (disposing ? 'Note: why some are disposed (and where the rest are kept)' : 'Note (optional): where they are kept, what is broken') : outcome === 'reuse' ? 'Where it is kept (optional)' : outcome === 'repair' ? 'What is broken (optional)' : 'Why it is disposed'}</span>
        <input className={input} value={note} onChange={e => setNote(e.target.value)} placeholder={disposing ? 'e.g. MDF swollen from the rain' : outcome === 'repair' ? 'e.g. Two legs cracked' : 'e.g. Store B, top shelf'} />
      </div>
    </ActionDialog>
  )
}

/** Bring back a piece with a count: how many came back, and why the rest stayed. */
function ReturnDialog({ piece, run, onClose, onSaved }: { piece: WorkshopPiece; run: Run; onClose: () => void; onSaved: () => void }) {
  const total = Number(piece.quantity)
  const [back, setBack] = useState(String(piece.returned_at ? backCount(piece) ?? total : total))
  const [reason, setReason] = useState<LeftReason | null>(piece.left_reason)
  const [note, setNote] = useState(piece.left_note ?? '')
  const [busy, setBusy] = useState(false)
  const b = Number(back || 0)
  const ok = back !== '' && b >= 0 && b <= total && (b === total || !!reason)
  async function save() {
    setBusy(true)
    const done = await run(() => supabase.rpc('mark_workshop_piece_returned_count', { p_piece: piece.id, p_back: b, p_left_reason: b < total ? reason : null, p_left_note: b < total ? note.trim() || null : null, p_trip: null }),
      b === total ? `${piece.name}: all ${total} back` : `${piece.name}: ${b} of ${total} back`)
    setBusy(false)
    if (done) onSaved()
  }
  return (
    <ActionDialog title={`Bring back ${piece.name}`} description={`${total} went to the event. How many came back to the workshop?`}
      confirmLabel="Save" busy={busy} canConfirm={ok} onConfirm={save} onClose={onClose}>
      <div className="flex items-end gap-3">
        <div className="w-28"><span className={label}>Came back</span><input className={input} inputMode="numeric" value={back} onChange={e => setBack(e.target.value.replace(/[^0-9.]/g, ''))} /></div>
        <span className="pb-2 text-sm text-slate-500">of {total}</span>
        {b !== total && <button type="button" onClick={() => setBack(String(total))} className="pb-2 text-xs font-semibold text-blue-700 hover:underline">All {total}</button>}
      </div>
      {b > total && <p className="text-xs font-semibold text-red-600">Only {total} went to the event.</p>}
      {b < total && back !== '' && <>
        <p className={label}>Why did the other {total - b} stay?</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {(Object.keys(LEFT_REASON) as LeftReason[]).map(r => (
            <button key={r} type="button" onClick={() => setReason(r)}
              className={`rounded-lg border px-2 py-2 text-sm first-letter:uppercase ${reason === r ? 'border-brand bg-brand/5 font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{LEFT_REASON[r]}</button>
          ))}
        </div>
        <div><span className={label}>Note (optional)</span><input className={input} value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. The client kept the frames for next year" /></div>
      </>}
    </ActionDialog>
  )
}

/** Mark a plan an event, with its days. */
export function EventDialog({ pkg, onClose, onSaved }: { pkg: WorkshopPackage; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast()
  const [on, setOn] = useState(true)
  const [start, setStart] = useState(pkg.event_start ?? '')
  const [end, setEnd] = useState(pkg.event_end ?? '')
  const [down, setDown] = useState(pkg.dismantle_date ?? '')
  const [busy, setBusy] = useState(false)
  const bad = on && ((start && end && end < start) || (start && down && down < start))
  async function save(isEvent: boolean) {
    setBusy(true)
    const { error } = await supabase.rpc('save_work_plan_event', { p_package: pkg.id, p_is_event: isEvent, p_event_start: isEvent ? start || null : null, p_event_end: isEvent ? end || null : null, p_dismantle_date: isEvent ? down || null : null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(isEvent ? 'Event days saved' : 'No longer an event', 'success'); onSaved()
  }
  return (
    <ActionDialog title={pkg.is_event ? 'Event days' : 'Is this an event?'} description="An exhibition stand, a stage or a booth: it lives for the event's days, then it is dismantled, brought back and checked in the store."
      confirmLabel="Save" busy={busy} canConfirm={!bad} onConfirm={() => save(on)} onClose={onClose}>
      {!pkg.is_event && <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200"><input type="checkbox" className="mt-0.5" checked={on} onChange={e => setOn(e.target.checked)} /> Yes, it is dismantled after the event</label>}
      {on && <>
        <div className="grid grid-cols-2 gap-2">
          <div><span className={label}>Event opens</span><input type="date" className={input} value={start} onChange={e => setStart(e.target.value)} /></div>
          <div><span className={label}>Event ends</span><input type="date" className={input} value={end} min={start || undefined} onChange={e => setEnd(e.target.value)} /></div>
        </div>
        <div><span className={label}>Dismantle day (if not the last day)</span><input type="date" className={input} value={down} min={start || undefined} onChange={e => setDown(e.target.value)} /></div>
        {bad && <p className="text-xs text-red-600">{end && start && end < start ? 'The event ends before it opens.' : 'Dismantling is before the event opens.'}</p>}
        <p className="text-xs text-slate-500">The PM is reminded the day before it comes down if no dismantle crew is set.</p>
      </>}
      {pkg.is_event && <button disabled={busy} onClick={() => save(false)} className="text-xs font-semibold text-red-600 hover:underline">It is not an event</button>}
    </ActionDialog>
  )
}

/** Pick the site work order, already raised, that takes the whole event down. */
export function DismantleDialog({ pkg, orders, leadName, onClose, onSaved }: {
  pkg: WorkshopPackage; orders: StageOrder[]; leadName: (id: string | null) => string; onClose: () => void; onSaved: () => void
}) {
  const { toast } = useToast()
  const [woId, setWoId] = useState<string | null>(pkg.dismantle_work_order_id)
  const [busy, setBusy] = useState(false)
  const DISMANTLE = /dismantl|tear ?down|take ?down|ማፍረስ|ፈረሳ|ፍርስ/i
  const choices = orders.filter(w => w.status !== 'cancelled' && (!w.package_piece_id || w.id === pkg.dismantle_work_order_id))
    .sort((a, b) => Number(DISMANTLE.test(woName(b))) - Number(DISMANTLE.test(woName(a))) || Number(b.work_type === 'site') - Number(a.work_type === 'site'))
    .map(w => ({ id: w.id, label: `${w.code ?? ''} ${woName(w)}`.trim(), sub: `${leadName(w.assigned_lead_staff_id)}${w.work_type === 'site' ? ' · site' : ''}` }))
  async function save(clear = false) {
    setBusy(true)
    const { error } = await supabase.rpc('set_work_plan_dismantle_order', { p_package: pkg.id, p_wo: clear ? null : woId })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(clear ? 'No dismantle work order now' : 'Dismantle work order set', 'success'); onSaved()
  }
  return (
    <ActionDialog title="The dismantle work order" description="The site work order that takes the whole event down. Its lead and crew get the attendance and overtime sheets like any site work order."
      confirmLabel="Save" busy={busy} canConfirm={!!woId} onConfirm={() => save(false)} onClose={onClose}>
      {choices.length ? <SearchableSelect value={woId} onChange={setWoId} options={choices} placeholder="Pick a work order on this project" />
        : <p className="text-sm text-slate-500">No work order on this project is free to pick.</p>}
      {pkg.dismantle_work_order_id && <button disabled={busy} onClick={() => save(true)} className="text-xs font-semibold text-red-600 hover:underline">No dismantle work order</button>}
    </ActionDialog>
  )
}

function Cell({ n, children }: { n: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1"><span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:hidden">{n}</span>{children}</div>
}
