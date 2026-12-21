import type { CSSProperties, ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, X } from 'lucide-react'
import {
  HEALTH_PILL, PIECE_STATE, STAGE_LABEL, daysBetween, nextSteps, orderHealth, orderPct, pieceLabel, shortDay, todayISO,
  type OrderHealth, type PieceView, type PlanSummary, type StageOrder,
} from '@/lib/workshopPackages'

// The Work plans page's project cards and the details panel a card opens
// (the layout agreed on the design canvas, Dec 2026).

const tint = 'bg-[color-mix(in_srgb,var(--pc)_12%,white)] dark:bg-[color-mix(in_srgb,var(--pc)_22%,transparent)]'
const deep = 'text-[color-mix(in_srgb,var(--pc)_70%,black)] dark:text-[color-mix(in_srgb,var(--pc)_55%,white)]'
const pc = (color: string) => ({ '--pc': color }) as CSSProperties
const initials = (name: string) => name.split(/[\s-]+/).filter(w => /^[\p{L}\p{N}]/u.test(w)).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '·'

/** One card per project: its colour, its name and what kind of work it is. */
export function PlanCards({ plans, colorOf, picked, onPick }: {
  plans: PlanSummary[]; colorOf: Map<string, string>; picked: string | null; onPick: (id: string | null) => void
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3.5">
      {plans.map(s => {
        const on = picked === s.pkg.id
        const color = colorOf.get(s.pkg.id) ?? '#64748b'
        return (
          <button key={s.pkg.id} type="button" onClick={() => onPick(on ? null : s.pkg.id)} aria-expanded={on} aria-controls={on ? 'plan-detail' : undefined}
            title={`${s.label} · ${s.pct}% done`} style={pc(color)}
            className={`plan-card relative flex flex-col overflow-hidden rounded-2xl border text-left outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 dark:focus-visible:ring-white dark:focus-visible:ring-offset-slate-900 ${on ? `${tint} border-transparent shadow-[0_0_0_3px_var(--pc)]` : 'bg-white dark:bg-slate-800'} ${picked && !on ? 'opacity-55' : ''} ${!on && s.health === 'late' ? 'border-red-300 dark:border-red-800' : !on && s.health === 'risk' ? 'border-amber-300 dark:border-amber-700' : !on ? 'border-slate-200 dark:border-slate-700' : ''}`}>
            <span aria-hidden="true" className="plan-card-scales absolute inset-y-0 left-[38%] right-0" />
            <span className="relative block h-2 bg-[var(--pc)]" />
            <span className="relative flex flex-1 items-center gap-3.5 px-5 py-5">
              <span aria-hidden="true" className={`flex h-12 w-12 flex-none items-center justify-center rounded-xl text-lg font-bold ${tint} ${deep}`}>{initials(s.name)}</span>
              <span className="min-w-0">
                <span className="block text-xl font-bold leading-tight text-slate-900 dark:text-slate-50">{s.name}</span>
                <span className="mt-1 block text-sm text-slate-600 dark:text-slate-300">{s.kind}</span>
              </span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

/** A project's name in its colour, for the cards on the stage and lead boards. */
export function ProjectTag({ name, color }: { name: string; color: string }) {
  return (
    <span style={pc(color)} className={`inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-bold text-slate-900 dark:text-slate-50 ${tint}`}>
      <span aria-hidden="true" className="h-2 w-2 flex-none rounded-sm bg-[var(--pc)]" /><span className="truncate">{name}</span>
    </span>
  )
}

type CellKind = 'done' | 'late' | 'risk' | 'work' | 'none' | 'later' | 'skip'
interface Cell { kind: CellKind; top: string; who?: string; sub: string; href?: string }
const CELL: Record<CellKind, string> = {
  done: 'border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20',
  late: 'border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-900/20',
  risk: 'border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-900/20',
  work: 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800',
  none: 'border-dashed border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800',
  later: 'border-dashed border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900/40',
  skip: 'border-dashed border-slate-200 bg-transparent dark:border-slate-700',
}
const SUB: Record<CellKind, string> = {
  done: 'text-emerald-700 dark:text-emerald-300', late: 'text-red-700 dark:text-red-300', risk: 'text-amber-800 dark:text-amber-300',
  work: 'text-slate-600 dark:text-slate-300', none: 'text-blue-700 dark:text-blue-300', later: 'text-slate-500', skip: 'text-slate-500',
}
const WORST: OrderHealth[] = ['late', 'risk', 'ok', 'done']
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

function orderCell(list: StageOrder[], leadName: (id: string | null) => string, today: string): Cell {
  const health = WORST.find(h => list.some(w => orderHealth(w, today) === h)) ?? 'ok'
  const w = list.find(x => orderHealth(x, today) === health) ?? list[0]
  const pct = orderPct(w)
  const top = list.length > 1 ? list.map(x => x.code ?? 'WO').join(', ')
    : `${w.code ?? 'Work order'} · ${w.status === 'completed' ? 'done' : w.status === 'requested' && !pct ? 'not started' : `${pct}%`}`
  const who = [...new Set(list.map(x => leadName(x.assigned_lead_staff_id)))].join(', ')
  const due = w.target_completion_date
  const sub = health === 'done' ? 'Done'
    : health === 'late' ? `${plural(daysBetween(due!, today), 'day')} late · due ${shortDay(due!)}`
    : health === 'risk' ? `Due ${shortDay(due!)} · at risk`
    : due ? `Due ${shortDay(due)}` : 'No date set'
  return { kind: health === 'ok' ? 'work' : health, top, who, sub, href: list.length === 1 ? `/work-orders/${w.id}` : undefined }
}

function pieceCells(v: PieceView, planHref: string, leadName: (id: string | null) => string, today: string): { label: string; cell: Cell }[] {
  const p = v.piece
  const orders = (label: string, list: StageOrder[], skip: boolean, skipText: string): { label: string; cell: Cell } => ({
    label, cell: list.length ? orderCell(list, leadName, today) : skip ? { kind: 'skip', top: 'Not needed', sub: skipText } : { kind: 'none', top: 'No work order', sub: '+ Add, or not needed', href: planHref },
  })
  const delivery: Cell = p.no_delivery ? { kind: 'skip', top: 'Not needed', sub: 'Built on site' }
    : p.delivered_at ? { kind: 'done', top: 'Delivered', sub: shortDay(p.delivered_at.slice(0, 10)) }
    : v.made ? { kind: 'work', top: 'Ready to deliver', sub: 'Book the trip', href: planHref }
    : { kind: 'later', top: 'Not yet', sub: 'After it is made' }
  const qc: Cell = p.qc_signed_at ? { kind: 'done', top: 'Signed off', sub: shortDay(p.qc_signed_at.slice(0, 10)) }
    : v.readyForQc ? { kind: 'work', top: 'Ready for QC', sub: 'Check and sign it off', href: planHref }
    : { kind: 'later', top: 'Not yet', sub: 'At the end' }
  return [
    orders(STAGE_LABEL.fabrication, v.fabrication, p.made_before, 'Made before, or on site'),
    orders(STAGE_LABEL.finishing, v.finishing, p.no_finishing, 'No finishing'),
    { label: 'Delivery', cell: delivery },
    orders(STAGE_LABEL.install, v.install, p.no_install, 'Delivered ready'),
    { label: 'QC', cell: qc },
  ]
}

function CellBox({ label, cell }: { label: string; cell: Cell }) {
  const body: ReactNode = (
    <>
      <span className="block text-[10px] font-bold uppercase tracking-wider text-slate-500">{label}</span>
      <span className={`mt-0.5 block text-[13px] font-semibold ${cell.kind === 'skip' || cell.kind === 'later' ? 'text-slate-500' : 'text-slate-900 dark:text-slate-50'}`}>{cell.top}</span>
      {cell.who && <span className="block truncate text-xs text-slate-700 dark:text-slate-300">{cell.who}</span>}
      <span className={`mt-0.5 block text-[11px] font-semibold ${SUB[cell.kind]}`}>{cell.sub}</span>
    </>
  )
  const cls = `block min-h-[84px] rounded-lg border px-2.5 py-2 ${CELL[cell.kind]}`
  return cell.href ? <Link to={cell.href} className={`${cls} transition-shadow hover:shadow-md`}>{body}</Link> : <div className={cls}>{body}</div>
}

const DOT = { red: 'bg-red-500', amber: 'bg-amber-500', green: 'bg-emerald-500', slate: 'bg-slate-400' } as const
interface Attention { key: string; tone: keyof typeof DOT; text: string; sub: string; href?: string }

/** Everything about one plan, opened from its card. */
export function PlanDetail({ s, color, views, byId, allOrders, leadName, onClose }: {
  s: PlanSummary; color: string; views: PieceView[]; byId: Map<string, StageOrder>; allOrders: StageOrder[]
  leadName: (id: string | null) => string; onClose: () => void
}) {
  const today = todayISO()
  const planHref = `/work-plans/${s.pkg.id}`
  const pieceOf = new Map(views.flatMap(v => [...v.fabrication, ...v.finishing, ...v.install, ...v.dismantle, ...v.repair].map(w => [w.id, v.piece.name] as const)))
  const stageName = (w: StageOrder) => (w.package_stage ? STAGE_LABEL[w.package_stage] : 'Work').toLowerCase()
  const where = (w: StageOrder) => `${pieceOf.get(w.id) ?? 'The whole event'} ${stageName(w)}`

  const attention: Attention[] = [
    ...s.late.map(w => ({ key: `l${w.id}`, tone: 'red' as const, href: `/work-orders/${w.id}`,
      text: `${where(w)} is ${plural(daysBetween(w.target_completion_date!, today), 'day')} late${w.status === 'requested' && !orderPct(w) ? ' and not started' : `, at ${orderPct(w)}%`}`,
      sub: `${w.code ?? ''} · ${leadName(w.assigned_lead_staff_id)} · was due ${shortDay(w.target_completion_date!)}` })),
    ...s.risk.map(w => ({ key: `r${w.id}`, tone: 'amber' as const, href: `/work-orders/${w.id}`,
      text: `${where(w)} is ${orderPct(w)}% done, due ${daysBetween(today, w.target_completion_date!) === 0 ? 'today' : `in ${plural(daysBetween(today, w.target_completion_date!), 'day')}`}`,
      sub: `${w.code ?? ''} · ${leadName(w.assigned_lead_staff_id)}` })),
    ...s.clashes.map(c => ({ key: `c${c.then.id}`, tone: 'amber' as const, href: planHref,
      text: `${c.piece.name}: ${stageName(c.then)} is due before its ${stageName(c.first)}`,
      sub: `${STAGE_LABEL[c.then.package_stage!]} ${shortDay(c.then.target_completion_date!)}, ${stageName(c.first)} ${shortDay(c.first.target_completion_date!)}: one date is wrong` })),
  ]
  const seen = new Set(attention.map(a => a.key.slice(1)))
  for (const n of nextSteps(views, byId, leadName, undefined, s.pkg, today)) {
    if (attention.length >= 7) break
    if (n.orderId && seen.has(n.orderId)) continue
    attention.push({ key: `n${attention.length}`, tone: n.tone, text: n.text, sub: n.sub, href: n.orderId ? `/work-orders/${n.orderId}` : planHref })
  }

  const leads = s.leadIds.map(id => {
    const mine = s.orders.filter(w => w.assigned_lead_staff_id === id)
    const open = mine.filter(w => w.status !== 'completed')
    const late = open.filter(w => s.late.includes(w)).length
    const elsewhere = allOrders.filter(w => w.assigned_lead_staff_id === id && w.status !== 'completed' && w.status !== 'cancelled' && !mine.includes(w)).length
    const what = open.length ? `${open.map(where).join(', ')}${late ? ` · ${late} late` : ''}` : `${plural(mine.length, 'stage')} done`
    return { id, name: leadName(id), what, elsewhere }
  }).sort((a, b) => b.what.length - a.what.length)
  const due = s.pkg.target_date ? `due ${shortDay(s.pkg.target_date)}` : s.pkg.is_event && s.pkg.event_start ? `event ${shortDay(s.pkg.event_start)}` : 'no due date set'

  return (
    <section id="plan-detail" aria-label={`${s.name}: details`} style={pc(color)}
      className="plan-detail overflow-hidden rounded-2xl border-2 border-[var(--pc)] bg-white shadow-[0_18px_44px_rgb(15_23_42/.14)] dark:bg-slate-800">
      <div className={`flex flex-wrap items-end gap-5 px-6 py-5 ${tint}`}>
        <div className="min-w-0 flex-[999_1_380px]">
          <p className={`text-xs font-semibold uppercase tracking-wider ${deep}`}>Work plan</p>
          <h2 className="mt-1 text-3xl font-bold leading-tight text-slate-900 dark:text-slate-50">{s.name}</h2>
          <p className="mt-1.5 text-sm text-slate-700 dark:text-slate-300">{s.kind} · {plural(views.length, 'piece')} · {plural(s.orders.length, 'work order')} · {due}</p>
          <span className={`mt-2.5 inline-block rounded-full px-2.5 py-1 text-sm font-semibold ${HEALTH_PILL[s.health]}`}>{s.label}</span>
        </div>
        <div className="flex flex-[1_1_300px] flex-col gap-2.5">
          <div className="flex items-baseline justify-between"><span className="text-sm text-slate-700 dark:text-slate-300">Plan done</span><span className="text-3xl font-bold text-slate-900 dark:text-slate-50">{s.pct}%</span></div>
          <div className="h-2.5 overflow-hidden rounded-full bg-white dark:bg-slate-900" role="progressbar" aria-valuenow={s.pct} aria-valuemin={0} aria-valuemax={100} aria-label="Plan done">
            <div className="h-full rounded-full bg-[var(--pc)]" style={{ width: `${s.pct}%` }} />
          </div>
          <div className="flex gap-2">
            <Link to={planHref} className="inline-flex flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg bg-slate-900 px-3 py-2.5 text-sm font-semibold text-white transition active:scale-95 dark:bg-white dark:text-slate-900">Open the full plan <ArrowRight className="h-4 w-4" /></Link>
            <button type="button" onClick={onClose} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-800 transition active:scale-95 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"><X className="h-4 w-4" /> Close</button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-start gap-5 px-6 pb-6 pt-5">
        <div className="flex min-w-0 flex-[999_1_600px] flex-col gap-4">
          {views.length === 0 && <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300">No pieces on this plan yet. <Link to={planHref} className="font-semibold text-blue-700 hover:underline dark:text-blue-300">Add the pieces</Link>, then put each work order on its piece.</p>}
          {views.map(v => {
            const late = s.late.filter(w => pieceOf.get(w.id) === v.piece.name).length
            const clash = s.clashes.some(c => c.piece.id === v.piece.id)
            const st = PIECE_STATE[v.state]
            const note = late ? { text: `${late} late`, cls: 'text-red-700 dark:text-red-300' } : clash ? { text: 'Dates out of order', cls: 'text-amber-800 dark:text-amber-300' }
              : { text: st.label, cls: st.tone === 'green' ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-600 dark:text-slate-300' }
            return (
              <div key={v.piece.id}>
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5"><h3 className="text-base font-bold text-slate-900 dark:text-slate-50">{pieceLabel(v.piece)}</h3><span className={`text-sm font-semibold ${note.cls}`}>{note.text}</span></div>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {pieceCells(v, planHref, leadName, today).map(c => <CellBox key={c.label} label={c.label} cell={c.cell} />)}
                </div>
              </div>
            )
          })}
        </div>

        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-4">
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">Needs attention</h3>
            {attention.length === 0 ? <p className="text-sm text-slate-500">Nothing waiting on anyone.</p> : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                {attention.map(a => (
                  <li key={a.key}>
                    <Link to={a.href ?? planHref} className="flex gap-2.5 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                      <span aria-hidden="true" className={`mt-1.5 h-2 w-2 flex-none rounded-full ${DOT[a.tone]}`} />
                      <span className="min-w-0 text-sm text-slate-800 dark:text-slate-100">{a.text}<span className="block text-xs text-slate-500">{a.sub}</span></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h3 className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">Leads</h3>
            {leads.length === 0 ? <p className="text-sm text-slate-500">No leads yet: they come with the work orders.</p> : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                {leads.map(l => (
                  <li key={l.id} className="py-2">
                    <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{l.name}</p>
                    <p className="text-xs text-slate-500">{l.what}{l.elsewhere ? ` · also ${plural(l.elsewhere, 'open stage')} on other plans` : ''}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
