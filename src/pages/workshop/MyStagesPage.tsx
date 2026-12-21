import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, Camera, CheckCircle2, Hand, ListChecks, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { FileUpload } from '@/components/shared/FileUpload'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  PACKAGE_KEYS, STAGE_LABEL, dueLine, orderHealth, orderPct, piecesView, planColors, shortDay, stageNeighbours, todayISO, useAllPackages, useCanArrangePackages,
  waitingOn, workDone, type PieceView, type StageOrder, type WorkshopPackage,
} from '@/lib/workshopPackages'
import { ProjectTag } from './PlanCards'

const NO_ORDERS: StageOrder[] = []
const STEPS = [25, 50, 75] as const
const HELD_UP = ['Waiting for material', 'Waiting on the stage before', 'Not enough people', 'A machine or tool is down', 'Waiting on the client or the PM']

type Where = { v: PieceView | null; pkg: WorkshopPackage | null }
interface Stage { w: StageOrder; where: Where; title: string; project: string; color: string; blockedBy: StageOrder | null; beforeText: string | null; nextText: string | null }

/**
 * A lead's phone view (606): the stages they lead on every work plan. The
 * ones they can work on now come first, late and at risk on top, with one
 * tap for how far it is. Then what is coming to them once the stage before
 * is done, and what they finished this month. Done sets it to 100%; the
 * PM closes the order. PMs and operations can look at any lead's view.
 */
export default function MyStagesPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const canArrange = useCanArrangePackages()
  const { data: me, isLoading: meLoading } = useMyStaffId()
  const { data: all, isLoading } = useAllPackages()
  const { data: staff = [] } = useStaffDirectory()
  const [params, setParams] = useSearchParams()
  const [note, setNote] = useState<{ w: StageOrder; mode: 'held' | 'photo' } | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const today = todayISO()

  const dir = staff as { id: string; employee_name: string; role?: string | null; trade_tag?: string | null }[]
  const person = useMemo(() => new Map(dir.map(s => [s.id, s])), [dir])
  const leadName = (id: string | null) => (id && person.get(id)?.employee_name) || 'No lead'
  // PMs and operations can open any lead's view; everyone else sees their own.
  const leadId = (canArrange && params.get('lead')) || me?.id || null
  const lead = leadId ? person.get(leadId) : undefined

  const orders = all?.orders ?? NO_ORDERS
  const byId = useMemo(() => new Map(orders.map(w => [w.id, w])), [orders])
  const colorOf = useMemo(() => planColors(all?.packages ?? []), [all])
  // Where each order sits: its piece's view and its plan.
  const whereOf = useMemo(() => {
    const m = new Map<string, Where>()
    for (const pkg of all?.packages ?? []) {
      if (pkg.dismantle_work_order_id) m.set(pkg.dismantle_work_order_id, { v: null, pkg })
      for (const v of piecesView((all?.pieces ?? []).filter(p => p.package_id === pkg.id), orders, pkg)) {
        for (const w of [...v.fabrication, ...v.finishing, ...v.install, ...v.dismantle, ...v.repair]) m.set(w.id, { v, pkg })
      }
    }
    return m
  }, [all, orders])

  const mine = orders.filter(w => w.assigned_lead_staff_id === leadId && w.status !== 'cancelled')
  const stageOf = (w: StageOrder): Stage => {
    const where = whereOf.get(w.id) ?? { v: null, pkg: null }
    const stage = (w.package_stage ? STAGE_LABEL[w.package_stage] : 'Work').toLowerCase()
    const n = where.v ? stageNeighbours(where.v, w) : { before: [], beforeStage: null, next: null }
    const notDone = n.before.find(b => !workDone(b))
    const blockedBy = waitingOn(w, byId) ?? notDone ?? null
    const beforeText = n.beforeStage && n.before.length
      ? `${STAGE_LABEL[n.beforeStage]} by ${[...new Set(n.before.map(b => leadName(b.assigned_lead_staff_id)))].join(', ')}: ${notDone ? `${orderPct(notDone)}%` : 'done'}.` : null
    return {
      w, where, blockedBy, beforeText, nextText: n.next ? `Next after you: ${n.next}.` : null,
      title: `${where.v?.piece.name ?? 'The whole event'}: ${stage}`, project: where.pkg?.projects?.project_name?.trim() ?? '', color: colorOf.get(where.pkg?.id ?? '') ?? '#64748b',
    }
  }
  const rank = (w: StageOrder) => ({ late: 0, risk: 1, ok: 2, done: 3 })[orderHealth(w, today)]
  const open = mine.filter(w => !workDone(w)).map(stageOf)
  const now = open.filter(s => !s.blockedBy && !(s.w.status === 'requested' && waitingOn(s.w, byId)))
    .sort((a, b) => rank(a.w) - rank(b.w) || (a.w.target_completion_date ?? '9999').localeCompare(b.w.target_completion_date ?? '9999'))
  const coming = open.filter(s => s.blockedBy)
  const monthStart = `${today.slice(0, 8)}01`
  const done = mine.filter(w => workDone(w) && w.updated_at.slice(0, 10) >= monthStart).map(stageOf)
    .sort((a, b) => b.w.updated_at.localeCompare(a.w.updated_at))
  const late = now.filter(s => orderHealth(s.w, today) === 'late')
  const risk = now.filter(s => orderHealth(s.w, today) === 'risk')

  // Orders whose progress comes from their parts: % is set part by part, on the order.
  const ids = now.map(s => s.w.id)
  const { data: withParts = new Set<string>() } = useQuery({
    queryKey: ['work-order-items-of', ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from('work_order_items').select('work_order_id').in('work_order_id', ids)
      if (error) throw error
      return new Set((data ?? []).map(r => (r as { work_order_id: string }).work_order_id))
    },
  })
  const leadOptions = useMemo(() => [...new Set(orders.filter(w => w.assigned_lead_staff_id && !workDone(w) && w.status !== 'cancelled').map(w => w.assigned_lead_staff_id!))]
    .map(id => ({ id, label: person.get(id)?.employee_name ?? '…' })).sort((a, b) => a.label.localeCompare(b.label)), [orders, person])

  const refresh = (id: string) => { for (const k of PACKAGE_KEYS) qc.invalidateQueries({ queryKey: [k] }); qc.invalidateQueries({ queryKey: ['work-order', id] }) }
  async function setPct(w: StageOrder, pct: number) {
    setSaving(w.id)
    const { error } = await supabase.rpc('record_work_order_progress', { p_wo: w.id, p_items: [], p_note: pct >= 100 ? 'Done: ready to close' : null, p_photo: null, p_percent: pct })
    setSaving(null)
    if (error) { toast(error.message, 'error'); return }
    toast(pct >= 100 ? `${w.code ?? 'It'} is done. The PM closes it.` : `${w.code ?? 'It'}: ${pct}%`, 'success')
    refresh(w.id)
  }

  if (isLoading || meLoading) return <p className="p-6 text-sm text-slate-500">Loading…</p>
  const role = [lead?.trade_tag, lead?.role].find(Boolean)

  return (
    <div className="mx-auto flex max-w-md flex-col gap-3.5 pb-8">
      <Link to="/work-plans" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Work plans</Link>
      <div>
        <p className="text-[13px] text-slate-500">{lead ? `${lead.employee_name}${role ? ` · ${role}` : ''}` : leadId ? '…' : ''}</p>
        <h1 className="mt-0.5 flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-slate-50"><ListChecks className="h-6 w-6 text-brand" /> {leadId && leadId !== me?.id ? 'Their stages' : 'My stages'}</h1>
      </div>
      {canArrange && leadOptions.length > 0 && (
        <div>
          <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400">See a lead's view</span>
          <SearchableSelect value={leadId} onChange={id => setParams(id ? { lead: id } : {}, { replace: true })} options={leadOptions} placeholder="Pick a lead" />
        </div>
      )}

      {!leadId ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300">Your login is not linked to a staff record, so there are no stages to show. Ask an admin to link it.</p>
      ) : open.length === 0 && done.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300">No stages for {leadId === me?.id ? 'you' : 'this lead'} on a work plan right now.</p>
      ) : <>
        {late.length > 0 ? <Banner tone="red" title={`${late.length === 1 ? '1 stage is' : `${late.length} stages are`} late`} text={`${late[0].title} was due ${shortDay(late[0].w.target_completion_date!)} and is at ${orderPct(late[0].w)}%.`} />
          : risk.length > 0 ? <Banner tone="amber" title={`${risk.length === 1 ? '1 stage' : `${risk.length} stages`} at risk`} text={`${risk[0].title} is ${orderPct(risk[0].w)}% done and ${dueLine(risk[0].w, today).split(' · ')[1] ?? 'due soon'}.`} />
          : now.length > 0 && <Banner tone="green" title="Everything on time" text={`${now.length === 1 ? '1 stage' : `${now.length} stages`} to work on.`} />}

        {now.map(s => <StageCard key={s.w.id} s={s} today={today} parts={withParts.has(s.w.id)} saving={saving === s.w.id} onPct={pct => setPct(s.w, pct)} onNote={mode => setNote({ w: s.w, mode })} />)}

        {coming.length > 0 && <>
          <h2 className="mt-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-500">Coming to {leadId === me?.id ? 'me' : 'them'}</h2>
          {coming.map(s => (
            <section key={s.w.id} className="rounded-2xl border border-dashed border-slate-300 bg-white p-3.5 dark:border-slate-600 dark:bg-slate-800">
              <ProjectTag name={s.project} color={s.color} />
              <p className="mt-1.5 text-[15px] font-semibold text-slate-900 dark:text-slate-50">{s.title}</p>
              <p className="mt-1 text-[13px] text-slate-600 dark:text-slate-300">
                Starts when {leadName(s.blockedBy!.assigned_lead_staff_id)} finishes {(s.blockedBy!.package_stage ? STAGE_LABEL[s.blockedBy!.package_stage] : 'the stage before').toLowerCase()} ({orderPct(s.blockedBy!)}% now).
              </p>
              <p className="mt-0.5 text-xs text-slate-500">{s.w.code} · {dueLine(s.w, today)}</p>
            </section>
          ))}
        </>}

        {done.length > 0 && <>
          <h2 className="mt-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-500">Done this month</h2>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white px-3.5 dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
            {done.map(s => (
              <li key={s.w.id}><Link to={`/work-orders/${s.w.id}`} className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                <span className="min-w-0 text-slate-800 dark:text-slate-100">{s.project}: {s.title}</span>
                <span className="shrink-0 text-xs text-emerald-700 dark:text-emerald-300">{s.w.status === 'completed' ? shortDay(s.w.updated_at.slice(0, 10)) : 'PM to close'}</span>
              </Link></li>
            ))}
          </ul>
        </>}
      </>}

      {note && <NoteSheet w={note.w} mode={note.mode} onClose={() => setNote(null)} onSaved={() => { refresh(note.w.id); setNote(null) }} />}
    </div>
  )
}

const BANNER = {
  red: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300',
  amber: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300',
  green: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300',
} as const

function Banner({ tone, title, text }: { tone: keyof typeof BANNER; title: string; text: string }) {
  const Icon = tone === 'green' ? CheckCircle2 : AlertTriangle
  return (
    <div className={`flex gap-2.5 rounded-xl border px-3.5 py-3 ${BANNER[tone]}`} role={tone === 'green' ? undefined : 'status'}>
      <Icon className="mt-0.5 h-4 w-4 flex-none" />
      <div><p className="text-sm font-semibold">{title}</p><p className="mt-0.5 text-[13px]">{text}</p></div>
    </div>
  )
}

function StageCard({ s, today, parts, saving, onPct, onNote }: { s: Stage; today: string; parts: boolean; saving: boolean; onPct: (pct: number) => void; onNote: (mode: 'held' | 'photo') => void }) {
  const h = orderHealth(s.w, today)
  const pct = orderPct(s.w)
  const ring = h === 'late' ? 'border-red-300 dark:border-red-800' : h === 'risk' ? 'border-amber-300 dark:border-amber-700' : 'border-slate-200 dark:border-slate-700'
  const ink = h === 'late' ? 'font-semibold text-red-700 dark:text-red-300' : h === 'risk' ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300'
  const bar = h === 'late' ? 'bg-red-500' : h === 'risk' ? 'bg-amber-500' : 'bg-slate-800 dark:bg-slate-200'
  const btn = 'min-h-11 rounded-xl text-sm font-semibold transition active:scale-95 disabled:opacity-50'
  return (
    <section className={`flex flex-col gap-2.5 rounded-2xl border bg-white p-3.5 dark:bg-slate-800 ${ring}`} aria-busy={saving}>
      <div>
        <div className="flex items-center gap-2"><ProjectTag name={s.project} color={s.color} /><Link to={`/work-orders/${s.w.id}`} className="font-mono text-xs text-slate-500 hover:underline">{s.w.code}</Link></div>
        <h2 className="mt-1.5 text-[17px] font-semibold leading-snug text-slate-900 dark:text-slate-50">{s.title}</h2>
        <p className={`mt-0.5 text-[13px] ${ink}`}>{dueLine(s.w, today)}{h === 'risk' ? ' · at risk' : ''}</p>
      </div>
      <div>
        <div className="flex justify-between text-[13px]"><span className="text-slate-600 dark:text-slate-300">How far</span><span className="font-semibold tabular-nums text-slate-900 dark:text-slate-50">{pct}%</span></div>
        <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="How far">
          <div className={`h-full rounded-full transition-[width] ${bar}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
      {parts ? (
        <Link to={`/work-orders/${s.w.id}`} className={`${btn} flex items-center justify-center border border-slate-300 text-slate-800 dark:border-slate-600 dark:text-slate-100`}>Update the parts on {s.w.code ?? 'the order'}</Link>
      ) : (
        <div className="grid grid-cols-4 gap-1.5">
          {STEPS.map(n => (
            <button key={n} type="button" disabled={saving || n === pct} onClick={() => onPct(n)} aria-pressed={pct >= n}
              className={`${btn} border ${pct >= n ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900' : 'border-slate-300 bg-white text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'}`}>{n}%</button>
          ))}
          <button type="button" disabled={saving} onClick={() => onPct(100)} className={`${btn} bg-emerald-700 text-white`}>Done</button>
        </div>
      )}
      {(s.beforeText || s.nextText) && <p className="text-xs text-slate-500">{[s.beforeText, s.nextText].filter(Boolean).join(' ')}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={() => onNote('held')} className={`${btn} inline-flex flex-1 items-center justify-center gap-1.5 border border-slate-300 font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200`}><Hand className="h-4 w-4" /> Held up by…</button>
        <button type="button" onClick={() => onNote('photo')} className={`${btn} inline-flex flex-1 items-center justify-center gap-1.5 border border-slate-300 font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200`}><Camera className="h-4 w-4" /> Add a photo</button>
      </div>
    </section>
  )
}

/** A note on the order's timeline: what holds it up, or a photo of how it looks. */
function NoteSheet({ w, mode, onClose, onSaved }: { w: StageOrder; mode: 'held' | 'photo'; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast()
  const [reason, setReason] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [photo, setPhoto] = useState<{ url: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const body = mode === 'held' ? [reason && `Held up: ${reason}.`, text.trim()].filter(Boolean).join(' ') : text.trim()
  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('record_work_order_progress', { p_wo: w.id, p_items: [], p_note: body || null, p_photo: photo?.url ?? null, p_percent: null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(mode === 'held' ? 'Noted on the work order. The PM sees it.' : 'Photo added', 'success'); onSaved()
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={mode === 'held' ? 'What holds it up' : 'Add a photo'} onClick={e => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl dark:bg-slate-800 sm:rounded-2xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div><h3 className="font-semibold text-slate-800 dark:text-slate-100">{mode === 'held' ? 'What holds it up?' : 'Add a photo'}</h3><p className="text-xs text-slate-500">{w.code} · goes on the work order's timeline</p></div>
          <button onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
        </div>
        {mode === 'held' && (
          <div className="mb-3 flex flex-wrap gap-2">
            {HELD_UP.map(r => (
              <button key={r} type="button" onClick={() => setReason(reason === r ? null : r)} aria-pressed={reason === r}
                className={`min-h-10 rounded-full border px-3 text-sm ${reason === r ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900' : 'border-slate-300 text-slate-700 dark:border-slate-600 dark:text-slate-200'}`}>{r}</button>
            ))}
          </div>
        )}
        {mode === 'photo' && (
          <div className="mb-3"><FileUpload bucket="documents" folder="wo-progress-photos" fileUrl={photo?.url ?? null} fileName={photo?.name ?? null}
            onUpload={(url, name) => setPhoto({ url, name })} onClear={() => setPhoto(null)} accept="image/*" label="Photo" /></div>
        )}
        <textarea rows={2} value={text} onChange={e => setText(e.target.value)} placeholder={mode === 'held' ? 'Anything to add? (optional)' : 'What does it show? (optional)'}
          className="w-full rounded-lg border px-3 py-2 text-base outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 sm:text-sm" />
        <div className="mt-3 flex gap-2">
          <button onClick={onClose} className="min-h-11 flex-1 rounded-xl border text-sm dark:border-slate-600">Back</button>
          <button onClick={save} disabled={busy || (mode === 'held' ? !body : !photo)} className="min-h-11 flex-1 rounded-xl bg-brand text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  )
}
