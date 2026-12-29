import { useMemo, useState, type CSSProperties } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, Boxes, ListChecks, Plus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useProjects, useStaffDirectory } from '@/hooks/useLookups'
import { Pill, Panel } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { Segmented } from '@/components/shared/Segmented'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FoldButton, FoldedColumn } from '@/components/shared/FoldedColumn'
import { useFolded } from '@/lib/useFolded'
import {
  HEALTH_PILL, PACKAGE_KEYS, PIECE_STATE, STAGE_LABEL, byPlanHealth, dismantleDay, eventDays, isFinished, shortDay, pieceLabel, piecesView, planColors, planSummary, todayISO, useAllPackages, useCanArrangePackages, waitingOn, woName, woTone,
  type EventState, type StageOrder, type WorkshopPackage, type WorkshopPiece,
} from '@/lib/workshopPackages'
import { PlanCards, PlanDetail, ProjectTag } from './PlanCards'

const NO_PACKAGES: WorkshopPackage[] = []
const NO_PIECES: WorkshopPiece[] = []
const NO_ORDERS: StageOrder[] = []

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
type View = 'project' | 'stage' | 'lead'
const TONE_RANK = { red: 0, amber: 1, slate: 2, green: 3 } as const
interface BoardCard { key: string; href: string; pkgId: string; project: string; piece: string; title: string; who: string; tone: 'green' | 'amber' | 'red' | 'slate'; state: string }

/**
 * Every work plan (606), and every stage across them (607): the open work
 * orders in fabrication, finishing and install, the pieces ready to deliver
 * and the ones ready for QC. By lead, it is each lead's queue. Event plans
 * (615) add Live, Dismantle, Bring back and Back in store, a card per event.
 * On top, a card per project in its own colour, late plans first; pressing
 * one opens that plan's pieces stage by stage (?plan=<id>).
 */
export default function WorkshopPackagesPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const canArrange = useCanArrangePackages()
  const { data, isLoading } = useAllPackages()
  const { data: staff = [] } = useStaffDirectory()
  const { data: projects = [] } = useProjects()
  const staffName = useMemo(() => new Map((staff as { id: string; employee_name: string }[]).map(s => [s.id, s.employee_name])), [staff])
  const leadName = (sid: string | null) => (sid && staffName.get(sid)) || 'No lead'
  const [view, setView] = useState<View>('project')
  const [params, setParams] = useSearchParams()
  const { isFolded, toggle } = useFolded('work-plans-stages')
  const [starting, setStarting] = useState(false)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Open work orders, workshop and site, that no plan holds yet.
  const { data: loose = [] } = useQuery({
    queryKey: ['work-orders', 'workshop-unplaced'],
    queryFn: async () => {
      const { data, error } = await supabase.from('work_orders').select('id, code, title, scope_of_work, project_id, assigned_lead_staff_id, projects(project_name, costing_closed_at)')
        .is('package_piece_id', null).in('status', ['requested', 'in_progress'])
      if (error) throw error
      return ((data ?? []) as unknown as { id: string; code: string | null; title: string | null; scope_of_work: string; project_id: string; assigned_lead_staff_id: string | null; projects: { project_name: string; costing_closed_at: string | null } | null }[])
        .filter(w => !w.projects?.costing_closed_at)
    },
  })

  const packages = data?.packages ?? NO_PACKAGES
  const orders = data?.orders ?? NO_ORDERS
  const pieces = data?.pieces ?? NO_PIECES
  const byId = useMemo(() => new Map(orders.map(w => [w.id, w])), [orders])
  const pkgOf = useMemo(() => new Map(packages.map(p => [p.id, p])), [packages])
  const pieceOf = useMemo(() => new Map(pieces.map(p => [p.id, p])), [pieces])
  const projectOfPiece = (pieceId: string) => pkgOf.get(pieceOf.get(pieceId)?.package_id ?? '')
  const viewsByPackage = useMemo(() => new Map(packages.map(p => [p.id, piecesView(pieces.filter(c => c.package_id === p.id), orders, p)])), [packages, pieces, orders])
  const pkgOfDismantle = useMemo(() => new Map(packages.filter(p => p.dismantle_work_order_id).map(p => [p.dismantle_work_order_id!, p])), [packages])
  const packageOfProject = useMemo(() => new Map(packages.map(p => [p.project_id, p.id])), [packages])

  const open = orders.filter(w => w.status !== 'completed' && w.status !== 'cancelled')
  const waiting = open.filter(w => waitingOn(w, byId))
  const toCard = (w: StageOrder): BoardCard => {
    // On a piece, or the order that dismantles a whole event.
    const pkg = w.package_piece_id ? projectOfPiece(w.package_piece_id) : pkgOfDismantle.get(w.id)
    const t = woTone(w, byId)
    return { key: w.id, href: `/work-orders/${w.id}`, pkgId: pkg?.id ?? '', project: pkg?.projects?.project_name?.trim() ?? '', piece: w.package_piece_id ? pieceOf.get(w.package_piece_id)?.name ?? '' : 'The whole event', title: `${w.code ?? ''} ${woName(w)}`.trim(), who: leadName(w.assigned_lead_staff_id), tone: t.tone, state: t.label }
  }
  const pieceCards = (state: 'qc' | 'to_deliver'): BoardCard[] => packages.flatMap(p => (viewsByPackage.get(p.id) ?? []).filter(v => v.state === state).map(v => ({
    key: v.piece.id, href: `/work-plans/${p.id}`, pkgId: p.id, project: p.projects?.project_name?.trim() ?? '', piece: pieceLabel(v.piece),
    title: state === 'qc' ? 'Every stage done' : 'Made, not delivered yet', who: '', tone: state === 'qc' ? 'green' as const : 'amber' as const, state: PIECE_STATE[state].label,
  })))
  const columns: { name: string; cards: BoardCard[] }[] = [
    { name: 'Fabrication', cards: open.filter(w => w.package_stage === 'fabrication').map(toCard) },
    { name: 'Finishing', cards: open.filter(w => w.package_stage === 'finishing').map(toCard) },
    { name: 'Delivery', cards: pieceCards('to_deliver') },
    { name: 'Install', cards: open.filter(w => w.package_stage === 'install').map(toCard) },
    { name: 'QC', cards: pieceCards('qc') },
  ]
  // Events: a card per event plan in each of its after-event stages.
  const today = todayISO()
  const events = packages.filter(p => p.is_event && (viewsByPackage.get(p.id) ?? []).some(v => !isFinished(v, p)))
  const eventCard = (p: WorkshopPackage, state: EventState): BoardCard[] => {
    const n = (viewsByPackage.get(p.id) ?? []).filter(v => v.state === state).length
    if (!n) return []
    const name = p.projects?.project_name?.trim() ?? ''
    const whole = p.dismantle_work_order_id ? byId.get(p.dismantle_work_order_id) : undefined
    const day = dismantleDay(p)
    const pcs = n === 1 ? '1 piece' : `${n} pieces`
    const base = { key: `${p.id}:${state}`, href: `/work-plans/${p.id}`, pkgId: p.id, project: name, piece: eventDays(p) || 'Event' }
    if (state === 'live') return [{ ...base, title: `${pcs} at the event`, who: whole ? `Dismantle: ${leadName(whole.assigned_lead_staff_id)}` : 'No dismantle crew yet',
      tone: whole ? 'slate' : day && day <= today ? 'red' : 'amber', state: day ? `Comes down ${shortDay(day)}` : 'No dismantle day' }]
    if (state === 'dismantle') {
      const t = whole ? woTone(whole, byId) : null
      return [{ ...base, title: `${pcs} to dismantle`, who: whole ? `${whole.code ?? ''} · ${leadName(whole.assigned_lead_staff_id)}` : 'No dismantle work order', tone: t?.tone ?? 'red', state: t?.label ?? 'Raise the work order' }]
    }
    if (state === 'to_return') return [{ ...base, title: `${pcs} to bring back`, who: 'Book the return trip', tone: 'amber', state: PIECE_STATE.to_return.label }]
    return [{ ...base, title: `${pcs} back, to check`, who: 'Reuse, repair or dispose', tone: 'amber', state: PIECE_STATE.to_check.label }]
  }
  const repairs = open.filter(w => w.package_stage === 'repair').map(toCard)
  if (events.length || repairs.length) columns.push(
    { name: 'Live', cards: events.flatMap(p => eventCard(p, 'live')) },
    { name: 'Dismantle', cards: events.flatMap(p => eventCard(p, 'dismantle')) },
    { name: 'Bring back', cards: events.flatMap(p => eventCard(p, 'to_return')) },
    { name: 'Back in store', cards: [...events.flatMap(p => eventCard(p, 'to_check')), ...repairs] },
  )
  // The project cards: late and at-risk plans first, each in its own colour.
  const summaries = useMemo(() => packages.map(p => planSummary(p, viewsByPackage.get(p.id) ?? [], today)).sort(byPlanHealth), [packages, viewsByPackage, today])
  const colorOf = useMemo(() => planColors(packages), [packages])
  const colorFor = (pkgId: string) => colorOf.get(pkgId) ?? '#64748b'
  const picked = summaries.find(s => s.pkg.id === params.get('plan')) ?? null
  const pick = (id: string | null) => {
    setParams(prev => { const n = new URLSearchParams(prev); if (id) n.set('plan', id); else n.delete('plan'); return n }, { replace: true })
    if (id) requestAnimationFrame(() => document.getElementById('plan-detail')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }))
  }
  // By project: each plan's open cards, from every stage column, worst first.
  const lanes = summaries.map(s => ({ s, cards: columns.flatMap(c => c.cards.filter(k => k.pkgId === s.pkg.id).map(k => ({ ...k, stage: c.name }))).sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone]) }))
    .filter(l => l.cards.length)

  const byLead = useMemo(() => {
    const m = new Map<string, StageOrder[]>()
    for (const w of open) m.set(leadName(w.assigned_lead_staff_id), [...(m.get(leadName(w.assigned_lead_staff_id)) ?? []), w])
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length)
  }, [open, staffName]) // eslint-disable-line react-hooks/exhaustive-deps

  const looseByProject = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>()
    for (const w of loose) m.set(w.project_id, { name: w.projects?.project_name?.trim() ?? '', n: (m.get(w.project_id)?.n ?? 0) + 1 })
    return [...m.entries()].sort((a, b) => b[1].n - a[1].n)
  }, [loose])
  const projectOptions = useMemo(() => (projects as { id: string; project_name: string; costing_closed_at: string | null }[])
    .filter(p => !p.costing_closed_at && !packageOfProject.has(p.id)).map(p => ({ id: p.id, label: p.project_name.trim() })), [projects, packageOfProject])

  async function start(pid: string) {
    setBusy(true)
    const { data: id, error } = await supabase.rpc('save_workshop_package', { p_project: pid, p_title: null, p_target: null, p_note: null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    for (const k of PACKAGE_KEYS) qc.invalidateQueries({ queryKey: [k] })
    navigate(`/work-plans/${id as string}`)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-[999_1_320px]">
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Boxes className="h-5 w-5 text-brand" /> Work plans</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Each project's work, in the workshop and on site, as one plan. Every work order is one stage of a piece, given to the lead for that trade.</p>
        </div>
        <Segmented value={view} onChange={v => { setView(v); pick(null) }} options={[{ value: 'project', label: 'By project' }, { value: 'stage', label: 'By stage' }, { value: 'lead', label: 'By lead' }]} ariaLabel="Group by" />
        <Link to="/work-plans/mine" className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700/40"><ListChecks className="h-4 w-4" /> {canArrange ? "A lead's stages" : 'My stages'}</Link>
        {canArrange && <button onClick={() => setStarting(true)} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm font-semibold text-white"><Plus className="h-4 w-4" /> Start a work plan</button>}
      </div>

      {waiting.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm dark:border-red-800 dark:bg-red-900/20">
          <strong className="text-red-800 dark:text-red-300">{waiting.length === 1 ? '1 stage is' : `${waiting.length} stages are`} waiting on another</strong>
          <span className="text-red-700 dark:text-red-300">{waiting.slice(0, 2).map(w => `${leadName(w.assigned_lead_staff_id)}'s ${w.code} waits on ${byId.get(w.after_work_order_id!)?.code}`).join('; ')}{waiting.length > 2 ? '…' : ''}</span>
        </div>
      )}

      {isLoading ? <p className="text-sm text-slate-500">Loading…</p> : packages.length === 0 ? <p className={`${card} p-5 text-sm text-slate-500`}>No work plans yet.</p> : (
        <PlanCards plans={summaries} colorOf={colorOf} picked={picked?.pkg.id ?? null} onPick={pick} />
      )}

      {isLoading || packages.length === 0 ? null : picked ? (
        <PlanDetail key={picked.pkg.id} s={picked} color={colorFor(picked.pkg.id)} views={viewsByPackage.get(picked.pkg.id) ?? []} byId={byId} allOrders={orders} leadName={leadName} onClose={() => pick(null)} />
      ) : view === 'project' ? (
        <div className="space-y-3">
          {lanes.length === 0 && <p className="text-sm text-slate-500">No open work on any plan.</p>}
          {lanes.map(({ s, cards }) => (
            <section key={s.pkg.id} style={{ '--pc': colorFor(s.pkg.id) } as CSSProperties} className="overflow-hidden rounded-xl border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-900/50">
              <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-l-[6px] border-[var(--pc)] bg-[color-mix(in_srgb,var(--pc)_12%,white)] px-4 py-2.5 dark:bg-[color-mix(in_srgb,var(--pc)_22%,transparent)]">
                <button type="button" onClick={() => pick(s.pkg.id)} className="text-base font-bold text-slate-900 hover:underline dark:text-slate-50">{s.name}</button>
                <span className="text-sm text-slate-600 dark:text-slate-300">{s.kind}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${HEALTH_PILL[s.health]}`}>{s.label}</span>
                <Link to={`/work-plans/${s.pkg.id}`} className="ml-auto inline-flex items-center gap-1 text-sm font-semibold text-slate-700 hover:underline dark:text-slate-200">Open the plan <ArrowRight className="h-4 w-4" /></Link>
              </header>
              <div className="grid gap-2 p-2.5 [grid-template-columns:repeat(auto-fill,minmax(min(220px,100%),1fr))]">
                {cards.map(k => (
                  <Link key={k.key} to={k.href} className={`block space-y-1 rounded-lg border bg-white px-3 py-2.5 hover:shadow-sm dark:bg-slate-800 ${k.tone === 'red' ? 'border-red-300 dark:border-red-800' : 'border-transparent'}`}>
                    <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">{k.stage} · <span className="font-normal normal-case tracking-normal">{k.piece}</span></span>
                    <span className="block text-[13px] font-semibold leading-snug text-slate-800 dark:text-slate-100">{k.title}</span>
                    {k.who && <span className="block text-xs text-slate-500">{k.who}</span>}
                    <Pill tone={k.tone}>{k.state}</Pill>
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </div>
      ) : view === 'stage' ? (
        <div className="flex flex-col gap-2.5 md:flex-row md:flex-wrap md:items-start">
          {columns.map(c => isFolded(c.name) ? <FoldedColumn key={c.name} title={c.name} count={c.cards.length} onOpen={() => toggle(c.name)} /> : (
            <section key={c.name} className="min-w-0 space-y-2 rounded-xl bg-slate-100 p-2.5 md:flex-[1_1_180px] dark:bg-slate-900/50">
              <header className="flex items-center gap-2 px-1"><h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">{c.name}</h2><span className="ml-auto rounded-full bg-white px-2 text-xs font-semibold text-slate-500 dark:bg-slate-800">{c.cards.length}</span><FoldButton title={c.name} onFold={() => toggle(c.name)} /></header>
              {c.cards.length === 0 && <p className="px-1 py-2 text-xs text-slate-500">Nothing here</p>}
              {c.cards.map(k => (
                <Link key={k.key} to={k.href} className={`block space-y-1 rounded-lg border bg-white px-3 py-2.5 hover:shadow-sm dark:bg-slate-800 ${k.tone === 'red' ? 'border-red-300 dark:border-red-800' : 'border-transparent'}`}>
                  <ProjectTag name={k.project} color={colorFor(k.pkgId)} />
                  <span className="block text-[11px] text-slate-500">{k.piece}</span>
                  <span className="block text-[13px] font-semibold leading-snug text-slate-800 dark:text-slate-100">{k.title}</span>
                  {k.who && <span className="block text-xs text-slate-500">{k.who}</span>}
                  <Pill tone={k.tone}>{k.state}</Pill>
                </Link>
              ))}
            </section>
          ))}
        </div>
      ) : (
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(280px,100%),1fr))]">
          {byLead.length === 0 && <p className="text-sm text-slate-500">No open work orders on a work plan.</p>}
          {byLead.map(([name, list]) => (
            <Panel key={name} title={name} count={list.length}>
              <ul className="divide-y dark:divide-slate-700">
                {list.map(w => { const k = toCard(w); return (
                  <li key={w.id} className="py-2"><Link to={k.href} className="block hover:text-brand">
                    <ProjectTag name={k.project} color={colorFor(k.pkgId)} />
                    <span className="block text-[11px] text-slate-500">{k.piece} · {STAGE_LABEL[w.package_stage ?? 'fabrication']}</span>
                    <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">{k.title}</span>
                    <Pill tone={k.tone}>{k.state}</Pill>
                  </Link></li>
                ) })}
              </ul>
            </Panel>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-start gap-4">
        {looseByProject.length > 0 && (
          <section className={`${card} min-w-0 flex-[0_1_520px] overflow-hidden`}>
            <header className="flex items-center gap-2 border-b px-4 py-3 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200"><AlertTriangle className="h-4 w-4 text-amber-500" /> Open work orders not on a work plan</header>
            <ul className="divide-y dark:divide-slate-700">
              {looseByProject.map(([pid, r]) => (
                <li key={pid} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">{r.name}<span className="block text-xs text-slate-500">{r.n} open</span></span>
                  {packageOfProject.has(pid)
                    ? <Link to={`/work-plans/${packageOfProject.get(pid)}`} className="text-xs font-semibold text-blue-700 hover:underline">Place them</Link>
                    : canArrange && <button disabled={busy} onClick={() => start(pid)} className="text-xs font-semibold text-blue-700 hover:underline">Start its work plan</button>}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      {starting && (
        <ActionDialog title="Start a work plan" description="One per project. Add its pieces next, then put each work order on its piece."
          confirmLabel="Start" busy={busy} canConfirm={!!projectId} onConfirm={() => projectId && start(projectId)} onClose={() => setStarting(false)}>
          <SearchableSelect value={projectId} onChange={setProjectId} options={projectOptions} placeholder="Which project?" />
        </ActionDialog>
      )}
    </div>
  )
}
