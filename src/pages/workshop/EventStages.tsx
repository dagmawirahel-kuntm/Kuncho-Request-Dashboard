import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CalendarDays, PackageCheck, PartyPopper, Plus, Truck, Wrench } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  EVENT_STATES, PIECE_STATE, STORE_OUTCOME, dismantleDay, dismantleOrderHref, eventDays, pieceLabel, returnTripHref, shortDay, woName, woTone,
  type EventState, type PackageStage, type PieceView, type StageOrder, type StoreOutcome, type WorkshopPackage,
} from '@/lib/workshopPackages'

// The event part of a work plan (615): after QC a piece is at the event, then
// it is dismantled (by the order that takes the whole event down, or its own),
// brought back to the workshop and checked in the store.

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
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

export function EventSection({ pkg, project, views, byId, leadName, canArrange, canReturn, busy, run, onPlace, onPickDismantle }: {
  pkg: WorkshopPackage; project: string; views: PieceView[]; byId: Map<string, StageOrder>; leadName: (id: string | null) => string
  canArrange: boolean; canReturn: boolean; busy: boolean; run: Run
  onPlace: (pieceId: string, wo: StageOrder | null, stage: PackageStage) => void; onPickDismantle: () => void
}) {
  const [checking, setChecking] = useState<{ ids: string[]; outcome: StoreOutcome } | null>(null)
  const whole = pkg.dismantle_work_order_id ? byId.get(pkg.dismantle_work_order_id) : undefined
  const toReturn = views.filter(v => v.state === 'to_return')
  const toCheck = views.filter(v => v.state === 'to_check')
  const day = dismantleDay(pkg)
  const markBack = (ids: string[], undo = false) => run(() => supabase.rpc('mark_workshop_pieces_returned', { p_pieces: ids, p_trip: null, p_undo: undo }),
    undo ? 'Marked not back yet' : ids.length === 1 ? `${views.find(v => v.piece.id === ids[0])?.piece.name ?? 'Piece'}: back at the workshop` : `${ids.length} pieces back at the workshop`)
  const uncheck = (id: string) => run(() => supabase.rpc('check_workshop_pieces_in_store', { p_pieces: [id], p_outcome: null, p_note: null, p_undo: true }), 'Store check taken back')
  const noDismantle = (id: string, on: boolean) => run(() => supabase.rpc('set_workshop_piece_no_dismantle', { p_piece: id, p_on: on }), on ? 'It stays: nothing to dismantle' : 'It comes down with the rest')

  return (
    <section id="after-event" className={`${card} overflow-hidden`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-3 dark:border-slate-700">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200"><PartyPopper className="h-4 w-4 text-brand" /> After the event</h2>
        <span className="text-xs text-slate-500">{[eventDays(pkg) && `Event ${eventDays(pkg)}`, day && `dismantle ${shortDay(day)}`].filter(Boolean).join(' · ') || 'No dates yet'}</span>
        <span className="ml-auto flex flex-wrap gap-2">
          {toReturn.length > 0 && <Link to={returnTripHref(pkg.project_id, project, pkg.dismantle_work_order_id)} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-slate-600"><Truck className="h-3.5 w-3.5" /> Book the return trip</Link>}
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
            <span className="min-w-0 flex-[999_1_260px] text-sm text-slate-700 dark:text-slate-200">No dismantle job order yet<span className="block text-xs text-slate-500">One site job order takes it down, with its lead and crew, so their days and overtime count</span></span>
            {canArrange && <span className="flex flex-wrap gap-2">
              <Link to={dismantleOrderHref(pkg, project)} className="inline-flex items-center gap-1 rounded-md bg-brand px-2.5 py-1 text-xs font-semibold text-white"><Plus className="h-3.5 w-3.5" /> Raise it</Link>
              <button onClick={onPickDismantle} className="rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">Pick one already raised</button>
            </span>}
          </div>
        )}
      </div>

      {views.length === 0 ? <p className="p-6 text-center text-sm text-slate-500">Add the pieces first.</p> : (
        <div className="overflow-x-auto">
          <div className="space-y-2 p-4 md:min-w-[960px]">
            <div className="hidden grid-cols-[170px_repeat(4,minmax(0,1fr))] gap-2 text-[11px] font-semibold uppercase tracking-wide text-slate-500 md:grid">
              <span>Piece</span><span>6 · Live</span><span>7 · Dismantle</span><span>8 · Bring back</span><span>9 · Back in store</span>
            </div>
            {views.map(v => {
              const p = v.piece
              const st = PIECE_STATE[v.state]
              const phase = EVENT_STATES.includes(v.state as EventState)
              const at = (s: EventState) => EVENT_STATES.indexOf(v.state as EventState) - EVENT_STATES.indexOf(s)
              return (
                <div key={p.id} className="grid grid-cols-1 items-stretch gap-2 border-t pt-2 md:grid-cols-[170px_repeat(4,minmax(0,1fr))] dark:border-slate-700">
                  <div className="flex flex-col justify-center gap-1">
                    <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{pieceLabel(p)}</span>
                    {!p.no_dismantle && <span><Pill tone={phase ? st.tone : 'slate'}>{phase ? st.label : 'Being made'}</Pill></span>}
                    {!p.no_dismantle && canArrange && !p.returned_at && <button disabled={busy} onClick={() => noDismantle(p.id, true)} title="The client keeps it, or it is given away" className="self-start text-xs text-slate-500 hover:text-brand hover:underline">It stays at the venue</button>}
                  </div>
                  {p.no_dismantle ? (
                    <div className={`${muted} md:col-span-4`}>
                      <span className="flex items-center gap-1 font-medium text-slate-600 dark:text-slate-300"><ArrowRight className="h-3.5 w-3.5 shrink-0" /> It stays: the client keeps it, or it is given away. Nothing to dismantle or bring back.</span>
                      {canArrange && <button disabled={busy} onClick={() => noDismantle(p.id, false)} className="self-start text-slate-500 hover:underline">Undo</button>}
                    </div>
                  ) : <>
                    <Cell n="6 · Live">{!phase ? (
                      <div className={muted}>Once QC passed, or the event opens</div>
                    ) : (
                      <div className={`rounded-lg border px-3 py-2 ${v.state === 'live' ? TONE_CELL.blue : TONE_CELL.slate}`}>
                        <span className="flex items-center gap-1 text-[13px] font-semibold text-slate-800 dark:text-slate-100"><CalendarDays className="h-3.5 w-3.5" /> {v.state === 'live' ? 'At the event' : 'The event is over'}</span>
                        {eventDays(pkg) && <span className="block text-xs text-slate-600 dark:text-slate-300">{eventDays(pkg)}</span>}
                      </div>
                    )}</Cell>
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
                        {v.dismantle.length === 0 && (
                          <div className="flex min-h-16 flex-col justify-center gap-0.5 rounded-lg border border-dashed border-slate-300 px-3 py-2 text-xs text-slate-500 dark:border-slate-600">
                            No dismantle job order
                            {canArrange && <button onClick={() => onPlace(p.id, null, 'dismantle')} className="self-start font-semibold text-slate-700 hover:underline dark:text-slate-200">+ Its own</button>}
                          </div>
                        )}
                      </div>
                    </Cell>
                    <Cell n="8 · Bring back">{p.returned_at ? (
                      <div className={`rounded-lg border px-3 py-2 ${TONE_CELL.green}`}>
                        <span className="flex items-center gap-1 text-[13px] font-semibold text-emerald-800 dark:text-emerald-300"><Truck className="h-3.5 w-3.5" /> Back at the workshop</span>
                        <span className="block text-xs text-slate-600 dark:text-slate-300">{formatDate(p.returned_at)}{p.returned_by_name ? ` · ${p.returned_by_name}` : ''}</span>
                        {canReturn && !p.store_outcome && <button disabled={busy} onClick={() => markBack([p.id], true)} className="mt-1 text-xs text-slate-500 hover:underline">Not back yet</button>}
                      </div>
                    ) : at('dismantle') >= 0 ? (
                      <div className={`flex flex-col gap-1 rounded-lg border border-dashed px-3 py-2 text-xs ${v.state === 'to_return' ? 'border-blue-300 dark:border-blue-800' : 'border-slate-300 dark:border-slate-600'}`}>
                        <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">{v.state === 'to_return' ? 'Dismantled, to bring back' : 'Once it is taken down'}</span>
                        <Link to={returnTripHref(pkg.project_id, project, v.dismantle[0]?.id ?? pkg.dismantle_work_order_id)} className="font-semibold text-blue-700 hover:underline">Book the trip</Link>
                        {canReturn && <button disabled={busy} onClick={() => markBack([p.id])} className="self-start font-semibold text-slate-700 hover:underline dark:text-slate-200">Mark back</button>}
                      </div>
                    ) : <div className={muted}>After it is dismantled</div>}</Cell>
                    <Cell n="9 · Back in store">{p.store_outcome ? (
                      <div className={`rounded-lg border px-3 py-2 ${TONE_CELL[STORE_OUTCOME[p.store_outcome].tone]}`}>
                        <span className="flex items-center gap-1 text-[13px] font-semibold text-slate-800 dark:text-slate-100"><PackageCheck className="h-3.5 w-3.5" /> {STORE_OUTCOME[p.store_outcome].done}</span>
                        {p.store_note && <span className="block text-xs text-slate-700 dark:text-slate-200">{p.store_note}</span>}
                        <span className="block text-xs text-slate-500">{p.store_checked_by_name}{p.store_checked_at ? ` · ${formatDate(p.store_checked_at)}` : ''}</span>
                        {p.store_outcome === 'repair' && <RepairLine v={v} byId={byId} projectId={pkg.project_id} canArrange={canArrange} />}
                        {canReturn && <button disabled={busy} onClick={() => uncheck(p.id)} className="mt-1 text-xs text-slate-500 hover:underline">Take back</button>}
                      </div>
                    ) : p.returned_at ? (
                      <div className={`flex flex-col gap-1.5 rounded-lg border px-3 py-2 ${TONE_CELL.amber}`}>
                        <span className="text-[13px] font-semibold text-slate-800 dark:text-slate-100">Check it</span>
                        {canReturn ? <span className="flex flex-wrap gap-1.5">
                          {(Object.keys(STORE_OUTCOME) as StoreOutcome[]).map(o => (
                            <button key={o} disabled={busy} onClick={() => setChecking({ ids: [p.id], outcome: o })} className="rounded-md border bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200">{STORE_OUTCOME[o].label}</button>
                          ))}
                        </span> : <span className="text-xs text-slate-600">The store says: reuse, repair or dispose</span>}
                      </div>
                    ) : <div className={muted}>Once it is back</div>}</Cell>
                  </>}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {checking && <StoreDialog ids={checking.ids} outcome={checking.outcome} names={checking.ids.map(id => views.find(v => v.piece.id === id)?.piece.name ?? '')}
        onClose={() => setChecking(null)} onSaved={() => setChecking(null)} run={run} />}
    </section>
  )
}

function RepairLine({ v, byId, projectId, canArrange }: { v: PieceView; byId: Map<string, StageOrder>; projectId: string; canArrange: boolean }) {
  if (v.repair.length) return (
    <span className="mt-1 flex flex-col gap-0.5">
      {v.repair.map(w => <Link key={w.id} to={`/work-orders/${w.id}`} className="text-xs font-semibold text-slate-700 hover:underline dark:text-slate-200">{w.code} {woName(w)} · {woTone(w, byId).label}</Link>)}
    </span>
  )
  return canArrange ? <Link to={`/workshop/job/new?project=${projectId}&piece=${v.piece.id}&stage=repair`} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline"><Plus className="h-3 w-3" /> Raise the repair work order</Link> : null
}

function StoreDialog({ ids, outcome: first, names, run, onClose, onSaved }: {
  ids: string[]; outcome: StoreOutcome; names: string[]; run: Run; onClose: () => void; onSaved: () => void
}) {
  const [outcome, setOutcome] = useState<StoreOutcome>(first)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const many = ids.length > 1
  async function save() {
    setBusy(true)
    const ok = await run(() => supabase.rpc('check_workshop_pieces_in_store', { p_pieces: ids, p_outcome: outcome, p_note: note.trim() || null, p_undo: false }),
      many ? `${ids.length} pieces checked: ${STORE_OUTCOME[outcome].done.toLowerCase()}` : `${names[0]}: ${STORE_OUTCOME[outcome].done.toLowerCase()}`)
    setBusy(false)
    if (ok) onSaved()
  }
  return (
    <ActionDialog title={many ? `Check ${ids.length} pieces in the store` : `Check ${names[0]} in the store`}
      description={many ? names.join(', ') : 'Back from the event: what happens to it now?'}
      confirmLabel="Save" busy={busy} canConfirm={outcome !== 'dispose' || !!note.trim()} onConfirm={save} onClose={onClose}>
      <div className="grid grid-cols-3 gap-2">
        {(Object.keys(STORE_OUTCOME) as StoreOutcome[]).map(o => (
          <button key={o} type="button" onClick={() => setOutcome(o)}
            className={`rounded-lg border px-2 py-2 text-sm ${outcome === o ? 'border-brand bg-brand/5 font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{STORE_OUTCOME[o].label}</button>
        ))}
      </div>
      <p className="text-xs text-slate-500">{outcome === 'reuse' ? 'Kept in the store for the next event.' : outcome === 'repair' ? 'Damaged: raise a repair work order for it next.' : 'Broken or not worth keeping: say why.'}</p>
      <div>
        <span className={label}>{outcome === 'reuse' ? 'Where it is kept (optional)' : outcome === 'repair' ? 'What is broken (optional)' : 'Why it is disposed'}</span>
        <input className={input} value={note} onChange={e => setNote(e.target.value)} placeholder={outcome === 'reuse' ? 'e.g. Store B, top shelf' : outcome === 'repair' ? 'e.g. Two legs cracked' : 'e.g. MDF swollen from the rain'} />
      </div>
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

/** Pick the site job order, already raised, that takes the whole event down. */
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
    toast(clear ? 'No dismantle job order now' : 'Dismantle job order set', 'success'); onSaved()
  }
  return (
    <ActionDialog title="The dismantle job order" description="The site job order that takes the whole event down. Its lead and crew get the attendance and overtime sheets like any site job order."
      confirmLabel="Save" busy={busy} canConfirm={!!woId} onConfirm={() => save(false)} onClose={onClose}>
      {choices.length ? <SearchableSelect value={woId} onChange={setWoId} options={choices} placeholder="Pick a job order on this project" />
        : <p className="text-sm text-slate-500">No job order on this project is free to pick.</p>}
      {pkg.dismantle_work_order_id && <button disabled={busy} onClick={() => save(true)} className="text-xs font-semibold text-red-600 hover:underline">No dismantle job order</button>}
    </ActionDialog>
  )
}

function Cell({ n, children }: { n: string; children: ReactNode }) {
  return <div className="flex flex-col gap-1"><span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400 md:hidden">{n}</span>{children}</div>
}
