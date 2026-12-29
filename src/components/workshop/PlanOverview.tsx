import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { Stat } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { Segmented } from '@/components/shared/Segmented'
import { WorkPlanView, inChain } from '@/pages/workshop/WorkshopPackagePage'
import { StartOrderButton } from '@/components/work-orders/StartOrder'
import {
  PACKAGE_KEYS, STAGE_LABEL, orderDue, orderPct, pieceFromOrder, pieceLabel, notStarted, startedLabel, todayISO, useCanArrangePackages, usePackage, woName,
  type PackageStage, type StageOrder, type WorkshopPiece,
} from '@/lib/workshopPackages'

// The job's Plan tab, laid out the way ERPs lay out a project (Odoo Project,
// ERPNext, Dynamics 365 Project Operations): one list of the work with a
// switch between views. Grid is a numbered breakdown (pieces with their
// stages, then site work, then what isn't placed yet); Board is a column per
// stage. Stages is the detailed stage-by-stage plan as before (QC, delivery,
// the event). Site work rows are pieces built on site (made_before and
// no_delivery), named "area · trade", with their work orders on install,
// so no new tables are needed.

type View = 'grid' | 'board' | 'stages'
type Filter = 'open' | 'late' | 'nolead' | 'loose' | 'done'
const STAGE_ORDER: PackageStage[] = ['fabrication', 'finishing', 'install', 'dismantle', 'repair']
const STATUS_LABEL: Record<StageOrder['status'], string> = { requested: 'Not started', in_progress: 'In progress', completed: 'Done', cancelled: 'Cancelled' }
/** Going with nothing to measure yet says when it started. */
const statusText = (w: StageOrder) => w.status === 'in_progress' && !orderPct(w) ? startedLabel(w) : STATUS_LABEL[w.status]
const DUE_INK = { done: 'text-emerald-700 dark:text-emerald-300', late: 'font-semibold text-red-700 dark:text-red-300', risk: 'font-semibold text-amber-800 dark:text-amber-300', ok: 'text-slate-600 dark:text-slate-300' } as const
const WHOLE_JOB = 'Whole job · Labour and cleaning'

/** A row built on site: nothing is made in the workshop or delivered. */
export const isSiteRow = (p: Pick<WorkshopPiece, 'made_before' | 'no_delivery'>) => p.made_before && p.no_delivery

type Line = { key: string; num: string; label: string; level: 0 | 1 | 2; order?: StageOrder; group?: 'loose'; pct?: number | null; empty?: boolean }

const avg = (list: StageOrder[]) => list.length ? Math.round(list.reduce((s, w) => s + orderPct(w), 0) / list.length) : null

export function PlanOverview({ id }: { id: string }) {
  const qc = useQueryClient()
  const canArrange = useCanArrangePackages()
  const { data, isLoading, error } = usePackage(id)
  const { data: staff = [] } = useStaffDirectory()
  const staffName = useMemo(() => new Map((staff as { id: string; employee_name: string }[]).map(s => [s.id, s.employee_name])), [staff])
  const leadName = (sid: string | null) => (sid && staffName.get(sid)) || 'No lead'
  const [view, setView] = useState<View>('grid')
  const [filter, setFilter] = useState<Filter>('open')
  const [folded, setFolded] = useState<Set<string>>(new Set())
  const [column, setColumn] = useState('loose')
  const [moving, setMoving] = useState<StageOrder | null>(null)
  const today = todayISO()

  const model = useMemo(() => {
    if (!data) return null
    const { pkg, pieces } = data
    const orders = data.orders.filter(w => w.status !== 'cancelled')
    const onPlan = (w: StageOrder) => !!w.package_piece_id || w.id === pkg.dismantle_work_order_id
    const loose = orders.filter(w => !onPlan(w))
    const site = pieces.filter(isSiteRow)
    const made = pieces.filter(p => !isSiteRow(p))
    const siteIds = new Set(site.map(p => p.id))
    const late = orders.filter(w => orderDue(w, today).health === 'late')
    const noLead = orders.filter(w => !w.assigned_lead_staff_id && w.status !== 'completed')
    const keep = (w: StageOrder) => filter === 'open' ? w.status !== 'completed'
      : filter === 'done' ? w.status === 'completed'
      : filter === 'late' ? orderDue(w, today).health === 'late'
      : filter === 'nolead' ? !w.assigned_lead_staff_id && w.status !== 'completed'
      : !onPlan(w)
    const ofPiece = (p: WorkshopPiece) => {
      const mine = orders.filter(w => w.package_piece_id === p.id)
      return STAGE_ORDER.flatMap(s => inChain(mine.filter(w => w.package_stage === s)))
    }
    const lines: Line[] = []
    let n = 0
    for (const p of made) {
      const all = ofPiece(p)
      const shown = all.filter(keep)
      if (!shown.length && !(filter === 'open' && !all.length)) continue
      n++
      lines.push({ key: p.id, num: `${n}`, label: pieceLabel(p), level: 0, pct: avg(all) })
      if (!all.length) lines.push({ key: `${p.id}-none`, num: '', label: 'No work order yet', level: 1, empty: true })
      shown.forEach((w, i) => lines.push({ key: w.id, num: `${n}.${i + 1}`, label: `${w.package_stage ? STAGE_LABEL[w.package_stage] : 'Work'}: ${woName(w)}`, level: 1, order: w }))
    }
    const whole = pkg.dismantle_work_order_id ? orders.find(w => w.id === pkg.dismantle_work_order_id) : null
    if (whole && keep(whole)) {
      n++
      lines.push({ key: 'whole-event', num: `${n}`, label: 'The whole event', level: 0, pct: orderPct(whole) })
      lines.push({ key: whole.id, num: `${n}.1`, label: `Dismantle: ${woName(whole)}`, level: 1, order: whole })
    }
    const siteLines: Line[] = []
    for (const p of site) {
      const all = ofPiece(p)
      const shown = all.filter(keep)
      if (!shown.length && !(filter === 'open' && !all.length)) continue
      if (all.length <= 1 && shown.length <= 1) siteLines.push({ key: p.id, num: '', label: p.name, level: 1, order: shown[0], empty: !shown[0] })
      else {
        siteLines.push({ key: p.id, num: '', label: p.name, level: 1, pct: avg(all) })
        shown.forEach((w, i) => siteLines.push({ key: w.id, num: `${i + 1}`, label: woName(w), level: 2, order: w }))
      }
    }
    if (siteLines.length) {
      n++
      lines.push({ key: 'site', num: `${n}`, label: 'Site work', level: 0, pct: avg(orders.filter(w => w.package_piece_id && siteIds.has(w.package_piece_id))) })
      let row = 0
      for (const l of siteLines) {
        if (l.level === 1) row++
        lines.push({ ...l, num: l.level === 1 ? `${n}.${row}` : `${n}.${row}.${l.num}` })
      }
    }
    const looseShown = loose.filter(keep)
    if (looseShown.length) {
      n++
      lines.push({ key: 'loose', num: `${n}`, label: 'Not placed yet', level: 0, group: 'loose' })
      looseShown.forEach((w, i) => lines.push({ key: w.id, num: `${n}.${i + 1}`, label: woName(w), level: 1, order: w, group: 'loose' }))
    }

    // Board: a column per stage, site work in its own column.
    const pieceOf = new Map(pieces.map(p => [p.id, p]))
    const shownOrders = orders.filter(keep)
    const cols: { id: string; label: string; cards: StageOrder[] }[] = [
      { id: 'loose', label: 'Not placed yet', cards: shownOrders.filter(w => !onPlan(w)) },
      ...STAGE_ORDER.map(s => ({ id: s, label: STAGE_LABEL[s], cards: shownOrders.filter(w => w.package_stage === s && onPlan(w) && !(w.package_piece_id && siteIds.has(w.package_piece_id))) })),
      { id: 'site', label: 'Site work', cards: shownOrders.filter(w => w.package_piece_id && siteIds.has(w.package_piece_id)) },
    ].filter(c => c.cards.length || ['loose', 'fabrication', 'finishing', 'install', 'site'].includes(c.id) || (pkg.is_event && (c.id === 'dismantle' || c.id === 'repair')))

    const open = orders.filter(w => w.status !== 'completed')
    return {
      pkg, pieces, orders, loose, lines, cols, pieceOf,
      tiles: {
        open: open.length,
        onPieces: open.filter(w => onPlan(w) && !(w.package_piece_id && siteIds.has(w.package_piece_id))).length,
        onSite: open.filter(w => w.package_piece_id && siteIds.has(w.package_piece_id)).length,
        loose: loose.filter(w => w.status !== 'completed').length,
      },
      counts: { open: open.length, late: late.length, nolead: noLead.length, loose: loose.length, done: orders.length - open.length },
    }
  }, [data, filter, today])

  if (isLoading) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  if (error) return <p className="p-6 text-sm text-red-600">{(error as Error).message}</p>
  if (!data || !model) return <p className="p-6 text-sm text-slate-500">This work plan was not found.</p>

  const toggle = (key: string) => setFolded(s => { const t = new Set(s); if (t.has(key)) t.delete(key); else t.add(key); return t })
  const visible: Line[] = []
  let hideUnder: { level: number } | null = null
  for (const l of model.lines) {
    if (hideUnder && l.level > hideUnder.level) continue
    hideUnder = null
    visible.push(l)
    if (folded.has(l.key) && l.level === 0) hideUnder = { level: l.level }
  }
  const pieceName = (w: StageOrder) => (w.package_piece_id && model.pieceOf.get(w.package_piece_id)?.name) || (w.id === model.pkg.dismantle_work_order_id ? 'The whole event' : null)
  const chips: { id: Filter; label: string; n: number }[] = [
    { id: 'open', label: 'All open', n: model.counts.open }, { id: 'late', label: 'Past due date', n: model.counts.late },
    { id: 'nolead', label: 'No lead', n: model.counts.nolead }, { id: 'loose', label: 'Not placed', n: model.counts.loose }, { id: 'done', label: 'Done', n: model.counts.done },
  ]
  const col = model.cols.find(c => c.id === column) ?? model.cols[0]

  return (
    <div className="space-y-4">
      {view !== 'stages' && (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Stat label="Open work orders" value={model.tiles.open} />
          <Stat label="On pieces" value={model.tiles.onPieces} />
          <Stat label="On site rows" value={model.tiles.onSite} />
          <Stat label="Not placed yet" value={model.tiles.loose} tone={model.tiles.loose ? 'amber' : undefined} />
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="Plan views" className="flex rounded-lg bg-slate-200 p-0.5 dark:bg-slate-700">
          {([['grid', 'Grid'], ['board', 'Board'], ['stages', 'Stages']] as const).map(([v, t]) => (
            <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)}
              className={`min-h-[40px] rounded-md px-4 text-sm font-semibold ${view === v ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-900 dark:text-white' : 'text-slate-600 dark:text-slate-300'}`}>{t}</button>
          ))}
          <button type="button" role="tab" aria-selected={false} disabled title="Needs a start date on each work order"
            className="min-h-[40px] cursor-not-allowed rounded-md px-4 text-sm font-semibold text-slate-400">Gantt</button>
        </div>
        {view !== 'stages' && (
          <div className="flex min-w-0 flex-[999_1_320px] gap-2 overflow-x-auto pb-0.5">
            {chips.map(c => (
              <button key={c.id} type="button" aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}
                className={`min-h-[36px] shrink-0 whitespace-nowrap rounded-full px-3 text-sm ${filter === c.id ? 'bg-slate-900 font-semibold text-white dark:bg-slate-100 dark:text-slate-900' : 'border bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'}`}>
                {c.label} · {c.n}
              </button>
            ))}
          </div>
        )}
      </div>

      {view === 'stages' && <WorkPlanView id={id} embedded />}

      {view === 'grid' && (visible.length === 0 ? <p className="rounded-xl border bg-white p-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800">Nothing here for this filter.</p> : (
        <>
          {/* PC: a numbered table. */}
          <div className="hidden overflow-x-auto rounded-xl border bg-white md:block dark:border-slate-700 dark:bg-slate-800">
            <table className="w-full min-w-[860px] text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold text-slate-500 dark:bg-slate-900/40">
                <tr>
                  <th scope="col" className="w-[38%] px-4 py-2.5">Piece, site row or stage</th>
                  <th scope="col" className="w-[11%] px-4 py-2.5">Work order</th>
                  <th scope="col" className="w-[16%] px-4 py-2.5">Lead</th>
                  <th scope="col" className="w-[14%] px-4 py-2.5">Due</th>
                  <th scope="col" className="w-[12%] px-4 py-2.5">Status</th>
                  <th scope="col" className="w-[9%] px-4 py-2.5">Done</th>
                </tr>
              </thead>
              <tbody className="divide-y dark:divide-slate-700">
                {visible.map(l => {
                  const w = l.order
                  const due = w ? orderDue(w, today) : null
                  const head = l.level === 0
                  const warn = l.group === 'loose'
                  return (
                    <tr key={l.key} className={head ? (warn ? 'bg-amber-50 dark:bg-amber-900/20' : 'bg-slate-50 dark:bg-slate-900/30') : ''}>
                      <th scope="row" className={`px-4 py-2.5 text-left ${head ? 'font-bold' : 'font-medium'} ${warn && head ? 'text-amber-900 dark:text-amber-200' : 'text-slate-800 dark:text-slate-100'}`}
                        style={{ paddingLeft: 16 + l.level * 22 }}>
                        <span className="flex items-center gap-2">
                          {head && <button type="button" onClick={() => toggle(l.key)} aria-label={folded.has(l.key) ? `Open ${l.label}` : `Fold ${l.label}`} className="text-slate-400 hover:text-slate-700">
                            {folded.has(l.key) ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</button>}
                          <span className="tabular-nums text-slate-400">{l.num}</span>
                          <span className={l.empty ? 'font-normal text-slate-400' : ''}>{l.label}</span>
                          {w && canArrange && <button type="button" onClick={() => setMoving(w)} className={`ml-1 text-xs font-semibold hover:underline ${warn ? 'text-amber-800 dark:text-amber-300' : 'text-slate-500'}`}>{warn ? 'Place' : 'Move'}</button>}
                        </span>
                      </th>
                      <td className="px-4 py-2.5">{w ? <Link to={`/work-orders/${w.id}`} className="font-mono text-xs text-blue-700 hover:underline dark:text-blue-300">{w.code ?? 'Open'}</Link> : null}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-200">{w ? leadName(w.assigned_lead_staff_id) : null}</td>
                      <td className={`px-4 py-2.5 ${due ? DUE_INK[due.health] : ''}`}>{due?.text}</td>
                      <td className="px-4 py-2.5 text-slate-700 dark:text-slate-200">{w ? <span className="flex flex-wrap items-center gap-x-2 gap-y-1">{statusText(w)}{canArrange && notStarted(w) && <StartOrderButton wo={w} />}</span> : null}</td>
                      <td className={`px-4 py-2.5 tabular-nums ${head ? 'font-semibold' : ''}`}>{w ? `${orderPct(w)}%` : l.pct != null ? `${l.pct}%` : null}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          {/* Phone: the same breakdown as a folding list. */}
          <div className="space-y-3 md:hidden">
            {groupsOf(visible).map(g => {
              const warn = g.head.group === 'loose'
              return (
                <section key={g.head.key} className={`overflow-hidden rounded-xl border ${warn ? 'border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20' : 'bg-white dark:border-slate-700 dark:bg-slate-800'}`}>
                  <button type="button" onClick={() => toggle(g.head.key)} aria-expanded={!folded.has(g.head.key)}
                    className={`flex min-h-[48px] w-full items-center justify-between gap-2 px-4 py-3 text-left ${warn ? 'bg-amber-100/70 dark:bg-amber-900/30' : 'bg-slate-50 dark:bg-slate-900/30'}`}>
                    <span className={`text-[15px] font-bold ${warn ? 'text-amber-900 dark:text-amber-200' : 'text-slate-800 dark:text-slate-100'}`}><span className="mr-1.5 text-slate-400">{g.head.num}</span>{g.head.label}</span>
                    <span className="flex items-center gap-2 text-sm font-semibold tabular-nums">{g.head.pct != null ? `${g.head.pct}%` : ''}{folded.has(g.head.key) ? <ChevronRight className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}</span>
                  </button>
                  {g.rows.map(l => {
                    const w = l.order
                    const due = w ? orderDue(w, today) : null
                    return (
                      <div key={l.key} className={`flex justify-between gap-3 border-t px-4 py-2.5 ${warn ? 'border-amber-200 dark:border-amber-800' : 'dark:border-slate-700'}`} style={{ paddingLeft: l.level === 2 ? 32 : 16 }}>
                        <div className="min-w-0">
                          <p className={`text-sm font-semibold ${l.empty ? 'font-normal text-slate-400' : 'text-slate-800 dark:text-slate-100'}`}><span className="mr-1.5 font-medium text-slate-400">{l.num}</span>{l.label}</p>
                          {w && <p className="text-xs text-slate-600 dark:text-slate-300">
                            <Link to={`/work-orders/${w.id}`} className="font-mono text-blue-700 hover:underline dark:text-blue-300">{w.code ?? 'Open'}</Link> · {leadName(w.assigned_lead_staff_id)} · <span className={due ? DUE_INK[due.health] : ''}>{due?.text}</span> · {statusText(w)}
                            {canArrange && notStarted(w) && <StartOrderButton wo={w} className="ml-2 min-h-9 px-3" />}
                            {canArrange && <button type="button" onClick={() => setMoving(w)} className={`ml-2 font-semibold hover:underline ${warn ? 'text-amber-800 dark:text-amber-300' : 'text-slate-500'}`}>{warn ? 'Place' : 'Move'}</button>}
                          </p>}
                        </div>
                        <span className="shrink-0 text-sm font-semibold tabular-nums">{w ? `${orderPct(w)}%` : l.pct != null ? `${l.pct}%` : ''}</span>
                      </div>
                    )
                  })}
                </section>
              )
            })}
          </div>
          <p className="text-xs text-slate-500">Site rows are pieces built on site, named by area and trade. Done on a piece or on Site work is the average of its work orders. Gantt waits until work orders carry a start date.</p>
        </>
      ))}

      {view === 'board' && (
        <>
          {/* Phone: one column at a time. */}
          <div className="flex gap-2 overflow-x-auto pb-0.5 md:hidden" role="tablist" aria-label="Board columns">
            {model.cols.map(c => (
              <button key={c.id} type="button" role="tab" aria-selected={col.id === c.id} onClick={() => setColumn(c.id)}
                className={`min-h-[36px] shrink-0 whitespace-nowrap rounded-full px-3 text-sm ${col.id === c.id ? 'bg-slate-900 font-semibold text-white dark:bg-slate-100 dark:text-slate-900' : 'border bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'}`}>
                {c.label} · {c.cards.length}
              </button>
            ))}
          </div>
          <div className="md:hidden"><BoardColumn c={col} {...{ pieceName, leadName, today, canArrange, onMove: setMoving }} /></div>
          {/* PC: every column side by side. */}
          <div className="hidden overflow-x-auto md:block">
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${model.cols.length}, minmax(220px, 1fr))` }}>
              {model.cols.map(c => <BoardColumn key={c.id} c={c} {...{ pieceName, leadName, today, canArrange, onMove: setMoving }} />)}
            </div>
          </div>
          <p className="text-xs text-slate-500">Move to… puts a work order on another piece, stage or site row. Cards in "Not placed yet" ask where they go.</p>
        </>
      )}

      {moving && <PlaceSheet wo={moving} pieces={model.pieces} orders={model.orders} packageId={model.pkg.id} isEvent={!!model.pkg.is_event}
        onClose={() => setMoving(null)} onSaved={() => { setMoving(null); for (const k of PACKAGE_KEYS) qc.invalidateQueries({ queryKey: [k] }) }} />}
    </div>
  )
}

function groupsOf(lines: Line[]) {
  const out: { head: Line; rows: Line[] }[] = []
  for (const l of lines) {
    if (l.level === 0) out.push({ head: l, rows: [] })
    else out.at(-1)?.rows.push(l)
  }
  return out
}

function BoardColumn({ c, pieceName, leadName, today, canArrange, onMove }: {
  c: { id: string; label: string; cards: StageOrder[] }; pieceName: (w: StageOrder) => string | null; leadName: (id: string | null) => string
  today: string; canArrange: boolean; onMove: (w: StageOrder) => void
}) {
  const warn = c.id === 'loose'
  return (
    <div className={`flex min-w-0 flex-col gap-2 rounded-xl p-2.5 ${warn ? 'bg-amber-50 dark:bg-amber-900/20' : 'bg-slate-100 dark:bg-slate-900/40'}`}>
      <p className={`px-1 text-sm font-bold ${warn ? 'text-amber-900 dark:text-amber-200' : 'text-slate-800 dark:text-slate-100'}`}>{c.label} · {c.cards.length}</p>
      {c.cards.length === 0 && <p className="px-1 pb-1 text-xs text-slate-500">None</p>}
      {c.cards.map(w => {
        const due = orderDue(w, today)
        const pct = orderPct(w)
        const where = pieceName(w)
        return (
          <article key={w.id} className="flex flex-col gap-1.5 rounded-lg border bg-white p-3 dark:border-slate-700 dark:bg-slate-800">
            <div className="flex justify-between gap-2 text-xs text-slate-500"><Link to={`/work-orders/${w.id}`} className="font-mono text-blue-700 hover:underline dark:text-blue-300">{w.code ?? 'Open'}</Link><span>{statusText(w)}</span></div>
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{woName(w)}</p>
            {where && <p className="text-xs text-slate-500">{where}</p>}
            <p className="text-xs text-slate-600 dark:text-slate-300">{leadName(w.assigned_lead_staff_id)} · <span className={DUE_INK[due.health]}>{due.text}</span></p>
            <div className="h-1.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${w.code ?? 'Work order'} done`}>
              <div className="h-full rounded-full bg-slate-800 dark:bg-slate-200" style={{ width: `${pct}%` }} />
            </div>
            {canArrange && <span className="mt-1 flex flex-wrap gap-2">
              {notStarted(w) && <StartOrderButton wo={w} className="min-h-[36px] px-3" />}
              <button type="button" onClick={() => onMove(w)} className="min-h-[36px] rounded-md border px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200">Move to…</button>
            </span>}
          </article>
        )
      })}
    </div>
  )
}

type Spot = 'site' | 'piece' | 'newsite' | 'whole' | 'newpiece'

/** Where a work order goes: a site row, a piece and its stage, a new site row, the whole job, or a new piece named after it. */
function PlaceSheet({ wo, pieces, orders, packageId, isEvent, onClose, onSaved }: {
  wo: StageOrder; pieces: WorkshopPiece[]; orders: StageOrder[]; packageId: string; isEvent: boolean; onClose: () => void; onSaved: () => void
}) {
  const { toast } = useToast()
  const site = pieces.filter(p => isSiteRow(p) && p.name !== WHOLE_JOB)
  const made = pieces.filter(p => !isSiteRow(p))
  const wholeRow = pieces.find(p => isSiteRow(p) && p.name === WHOLE_JOB)
  const current = wo.package_piece_id ? pieces.find(p => p.id === wo.package_piece_id) : null
  const [spot, setSpot] = useState<Spot>(current ? (isSiteRow(current) ? (current.name === WHOLE_JOB ? 'whole' : 'site') : 'piece')
    : wo.work_type === 'site' ? (site.length ? 'site' : 'newsite') : made.length ? 'piece' : 'newpiece')
  const [siteId, setSiteId] = useState<string | null>(current && isSiteRow(current) && current.name !== WHOLE_JOB ? current.id : site[0]?.id ?? null)
  const [pieceId, setPieceId] = useState<string | null>(current && !isSiteRow(current) ? current.id : made[0]?.id ?? null)
  const [stage, setStage] = useState<PackageStage>(wo.package_stage ?? (wo.work_type === 'site' ? 'install' : 'fabrication'))
  const [area, setArea] = useState('')
  const [trade, setTrade] = useState('')
  const [busy, setBusy] = useState(false)
  const f = pieceFromOrder(wo)

  const lastIn = (piece: string, s: PackageStage) => inChain(orders.filter(w => w.package_piece_id === piece && w.package_stage === s && w.id !== wo.id && w.status !== 'cancelled')).at(-1)?.id ?? null
  async function newRow(name: string, onSite: boolean, quantity: number | null = null) {
    const r = await supabase.rpc('save_workshop_piece', {
      p_package: packageId, p_id: null, p_name: name, p_quantity: quantity,
      p_made_before: onSite, p_no_finishing: false, p_no_delivery: onSite, p_no_install: false,
    })
    if (r.error) { toast(r.error.message, 'error'); return null }
    return r.data as string
  }
  async function place(piece: string | null, s: PackageStage | null) {
    const { error } = await supabase.rpc('place_work_order', { p_wo: wo.id, p_piece: piece, p_stage: s, p_after: piece && s ? lastIn(piece, s) : null })
    if (error) { toast(error.message, 'error'); return false }
    return true
  }
  async function save() {
    setBusy(true)
    let target: string | null = null
    let s: PackageStage = 'install'
    if (spot === 'site') target = siteId
    else if (spot === 'piece') { target = pieceId; s = stage }
    else if (spot === 'whole') target = wholeRow?.id ?? await newRow(WHOLE_JOB, true)
    else if (spot === 'newsite') target = await newRow([area.trim(), trade.trim()].filter(Boolean).join(' · '), true)
    else { target = await newRow(f.name, f.onSite, f.quantity); s = f.stage }
    const ok = target ? await place(target, s) : false
    setBusy(false)
    if (ok) { toast(`${wo.code ?? 'Work order'} placed`, 'success'); onSaved() }
  }
  async function takeOff() {
    setBusy(true)
    const ok = await place(null, null)
    setBusy(false)
    if (ok) { toast('Taken off the plan', 'success'); onSaved() }
  }
  const can = spot === 'site' ? !!siteId : spot === 'piece' ? !!pieceId : spot === 'newsite' ? !!area.trim() : true
  const radio = (v: Spot, text: string, sub?: string) => (
    <label className={`flex min-h-[44px] cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${spot === v ? 'border-slate-900 ring-1 ring-slate-900 dark:border-slate-100 dark:ring-slate-100' : 'dark:border-slate-600'}`}>
      <input type="radio" name="spot" checked={spot === v} onChange={() => setSpot(v)} className="h-4 w-4" />
      <span>{text}{sub && <span className="block text-xs text-slate-500">{sub}</span>}</span>
    </label>
  )
  const input = 'w-full rounded border px-2 py-2 text-sm outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'

  return (
    <ActionDialog title={`Where does ${woName(wo)} go?`} description={`${wo.code ?? ''}`.trim() || undefined}
      confirmLabel={current ? 'Move it' : 'Place it'} busy={busy} canConfirm={can && !busy} onConfirm={save} onClose={onClose}>
      <div className="space-y-2">
        {site.length > 0 && <>
          {radio('site', 'A site work row')}
          {spot === 'site' && <select aria-label="Site work row" className={input} value={siteId ?? ''} onChange={e => setSiteId(e.target.value || null)}>
            {site.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>}
        </>}
        {made.length > 0 && <>
          {radio('piece', 'A piece and its stage')}
          {spot === 'piece' && <div className="space-y-2">
            <select aria-label="Piece" className={input} value={pieceId ?? ''} onChange={e => setPieceId(e.target.value || null)}>
              {made.map(p => <option key={p.id} value={p.id}>{pieceLabel(p)}</option>)}
            </select>
            <Segmented value={stage} onChange={setStage} ariaLabel="Stage" options={[{ value: 'fabrication', label: 'Fabrication' }, { value: 'finishing', label: 'Finishing' }, { value: 'install', label: 'Install' },
              ...(isEvent ? [{ value: 'dismantle' as const, label: 'Dismantle' }, { value: 'repair' as const, label: 'Repair' }] : [])]} />
          </div>}
        </>}
        {radio('newsite', 'A new site work row', 'An area and a trade, like "12th floor terrace · Ceramic"')}
        {spot === 'newsite' && <div className="grid grid-cols-2 gap-2">
          <label className="text-xs text-slate-500">Area<input className={`${input} mt-1`} value={area} onChange={e => setArea(e.target.value)} placeholder="12th floor terrace" /></label>
          <label className="text-xs text-slate-500">Trade<input className={`${input} mt-1`} value={trade} onChange={e => setTrade(e.target.value)} placeholder="Ceramic" /></label>
        </div>}
        {radio('whole', 'Whole job', 'Labour or cleaning that serves every area')}
        {!current && radio('newpiece', `A new piece: ${pieceLabel(f)}`, f.onSite ? 'Built on site, with this order as its install' : 'With this order as its fabrication')}
        {current && <button type="button" disabled={busy} onClick={takeOff} className="text-xs font-semibold text-red-600 hover:underline">Take it off the plan</button>}
      </div>
    </ActionDialog>
  )
}
