import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { useStaffDirectory } from '@/hooks/useLookups'
import { fieldCls } from '@/lib/formStyles'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import { StockNameInput } from '@/components/stock/StockNameInput'
import { useStockMatches, type StockMatch } from '@/lib/stockMatch'
import {
  JOB_STATUS, PRIORITY, hoursWord, isOpen, maintCard, refreshMaint, tradeOf, useGarageTrips, useIsMaintManager, useKeepsMachines, useMaintBuckets, useMaintCosts,
  useMaintJob, useMaintMachines, useMaintMaterials, useMaintPlaces, useMaintTime, useTradePeople,
  type MaintJob, type Priority, type Trade,
} from '@/lib/maintenance'
import type { DeliveryPhoto } from '@/types/database'
import { Label, Sheet, TradePicker } from './MaintParts'
import { JobPartsCard } from './MaintRequest'
import { JobNeedsCard } from './MaintPay'
import {
  AlertOctagon, ArrowLeft, CheckCircle2, Clock, Package, Pause, Pencil, Play, Power, RotateCcw, Send, ShoppingCart, Trash2, User, XCircle,
} from 'lucide-react'

const STORE_ROLES = ['admin', 'executive', 'stock_manager', 'procurement_officer'] as const // as is_stock_keeper()
const COST_ROLES = ['admin', 'executive', 'operations_manager', 'project_manager', 'finance'] as const
const etb = (n: number | null | undefined) => n == null ? '—' : `ETB ${Math.round(n).toLocaleString('en-US')}`
const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const when = (ts: string) => new Date(ts).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

type Prompt = 'hold' | 'done' | 'reopen' | 'cancel' | 'edit' | 'bought' | 'store' | null

export default function MaintenanceJobPage() {
  const { id } = useParams()
  const qc = useQueryClient()
  const { toast } = useToast()
  const { user, hasRole, isOpsManager } = useAuth()
  const { data: j, isLoading } = useMaintJob(id)
  const { data: me } = useMyStaffId()
  const { data: manager = false } = useIsMaintManager()
  const { data: tradePeople = [] } = useTradePeople()
  const { data: directory = [] } = useStaffDirectory()
  const canSeeCosts = hasRole(...COST_ROLES) || isOpsManager
  const { data: costs } = useMaintCosts(canSeeCosts)
  const { data: keeps = false } = useKeepsMachines()
  const { data: trips = [] } = useGarageTrips()
  const [prompt, setPrompt] = useState<Prompt>(null)
  const [busy, setBusy] = useState(false)

  if (isLoading) return <p className="py-16 text-center text-sm text-slate-400">Loading…</p>
  if (!j) return <p className="py-16 text-center text-sm text-slate-500">This maintenance job wasn't found. <Link to="/maintenance" className="text-blue-600 hover:underline">Back to the list</Link></p>

  const myId = me?.id ?? null
  const onTrade = tradePeople.some(p => p.trade === j.trade && p.staff_id === myId)
  const canWork = manager || onTrade || (!!myId && j.assigned_staff_id === myId)
  const isReporter = !!user && j.reported_by === user.id
  const open = isOpen(j.status)
  // Away: taking it back from the garage is what moves the job on.
  const away = trips.some(t => t.items.some(i => i.job_id === j.id && !i.back_on))
  const st = JOB_STATUS[j.status]
  const t = tradeOf(j.trade)
  const cost = costs?.get(j.id)

  async function act(action: string, data: Record<string, unknown> = {}, msg?: string) {
    setBusy(true)
    const { error } = await supabase.rpc('maint_update', { p_job: j!.id, p_action: action, p_data: data })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return false }
    refreshMaint(qc, j!.id)
    if (msg) toast(msg, 'success')
    return true
  }

  async function uncancel() {
    setBusy(true)
    const { error } = await supabase.rpc('maint_uncancel', { p_job: j!.id })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, j!.id)
    toast('Reopened', 'success')
  }

  // Trade people first, then everyone else.
  const assignOptions = [
    ...tradePeople.filter(p => p.trade === j.trade).map(p => directory.find(d => d.id === p.staff_id)).filter(Boolean),
    ...directory.filter(d => !tradePeople.some(p => p.trade === j.trade && p.staff_id === d.id)),
  ] as typeof directory

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-24">
      <Link to="/maintenance" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"><ArrowLeft className="h-4 w-4" /> Maintenance</Link>

      {/* Head */}
      <div className={`${maintCard} p-4 ${j.is_down ? 'border-red-300 ring-1 ring-red-200 dark:border-red-800' : ''}`}>
        <div className="flex items-start gap-3">
          <span className="text-2xl leading-none" title={t.label}>{t.emoji}</span>
          <div className="min-w-0 flex-1">
            <h1 className="text-lg font-semibold leading-snug text-slate-900 dark:text-slate-50">{j.title}</h1>
            <p className="text-xs text-slate-500">
              {j.code} · {t.label}{j.place_name ? ` · ${j.place_name}` : ''}{j.location_note ? ` · ${j.location_note}` : ''}
            </p>
            {j.machine_id && <p className="text-xs text-slate-500">Machine: {j.machine_code} {j.machine_name}</p>}
          </div>
          {canWork && <button onClick={() => setPrompt('edit')} aria-label="Edit" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><Pencil className="h-4 w-4" /></button>}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <Pill tone={st.tone}>{st.label}</Pill>
          {j.is_down ? <Pill tone="red" icon={AlertOctagon}>Work stopped {hoursWord(j.down_hours)}</Pill>
            : j.stops_work && j.back_up_at ? <Pill tone="green" icon={Power}>Running again {when(j.back_up_at)}{j.down_hours ? ` · was stopped ${hoursWord(j.down_hours)}` : ''}</Pill> : null}
          {j.priority !== 'normal' && open && <Pill tone={PRIORITY[j.priority].tone}>{PRIORITY[j.priority].label}</Pill>}
          {j.kind === 'check' && <Pill tone="violet">From a planned check</Pill>}
          {j.due_date && open && <span className={j.overdue ? 'font-medium text-red-600' : 'text-slate-500'}>Due {formatDate(j.due_date)}</span>}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
          <div><dt className="text-slate-400">Reported</dt><dd className="text-slate-700 dark:text-slate-200">{when(j.reported_at)}{j.reported_by_name ? ` · ${j.reported_by_name}` : ''}</dd></div>
          <div><dt className="text-slate-400">On it</dt><dd className="text-slate-700 dark:text-slate-200">{j.assigned_name ?? <span className="text-amber-600">Nobody yet</span>}</dd></div>
          {j.started_at && <div><dt className="text-slate-400">Started</dt><dd className="text-slate-700 dark:text-slate-200">{when(j.started_at)}</dd></div>}
          {j.done_at && <div><dt className="text-slate-400">{j.status === 'cancelled' ? 'Cancelled' : 'Fixed'}</dt><dd className="text-slate-700 dark:text-slate-200">{when(j.done_at)}</dd></div>}
          {canSeeCosts && <div><dt className="text-slate-400">Cost bucket</dt><dd className="text-slate-700 dark:text-slate-200">{j.cost_bucket ?? '—'}</dd></div>}
        </dl>
        {j.details && <p className="mt-3 whitespace-pre-line text-sm text-slate-700 dark:text-slate-200">{j.details}</p>}
        {j.status === 'on_hold' && j.hold_reason && <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">Waiting: {j.hold_reason}</p>}
        {j.fix_note && <p className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300"><b>What was done:</b> {j.fix_note}</p>}
        {j.cancel_reason && <p className="mt-3 rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-600 dark:bg-slate-700/50 dark:text-slate-300">Cancelled: {j.cancel_reason}</p>}
        <Photos label="Photos" photos={j.photos} />
        <Photos label="After" photos={j.after_photos} />
      </div>

      {/* What to do next */}
      {open && canWork && (
        <div className={`${maintCard} space-y-3 p-4`}>
          <div className="flex flex-wrap gap-2 empty:hidden">
            {j.status === 'reported' && <Btn tone="brand" icon={Play} disabled={busy} onClick={() => act('start', {}, 'Started')}>Start</Btn>}
            {j.status === 'on_hold' && !away && <Btn tone="brand" icon={Play} disabled={busy} onClick={() => act('resume', {}, 'Back on it')}>Carry on</Btn>}
            {j.is_down && <Btn tone="green" icon={Power} disabled={busy} onClick={() => act('running', {}, 'Marked as running again')}>Running again</Btn>}
            {j.status !== 'on_hold' && <Btn icon={Pause} disabled={busy} onClick={() => setPrompt('hold')}>Waiting for…</Btn>}
            {!away && <Btn tone="green" icon={CheckCircle2} disabled={busy} onClick={() => setPrompt('done')}>Fixed</Btn>}
            {(manager || isReporter) && !away && j.hours === 0 && j.material_lines === 0 && <Btn icon={XCircle} disabled={busy} onClick={() => setPrompt('cancel')}>Cancel</Btn>}
          </div>
          {j.is_down && <p className="text-xs text-slate-500">“Running again” stops the clock on lost work as soon as people can work, even if the job isn't finished.</p>}
          {manager ? (
            <label className="block max-w-sm"><Label>Who's on it</Label>
              <select value={j.assigned_staff_id ?? ''} disabled={busy} onChange={e => act('assign', { staff: e.target.value || null }, 'Given to them — they have been told')} className={fieldCls}>
                <option value="">Nobody yet</option>
                {assignOptions.map(d => <option key={d.id} value={d.id}>{d.employee_name}{d.role ? ` · ${d.role}` : ''}</option>)}
              </select>
            </label>
          ) : !j.assigned_staff_id && myId && <Btn icon={User} disabled={busy} onClick={() => act('assign', { staff: myId }, 'It’s yours')}>Take it</Btn>}
        </div>
      )}
      {open && !canWork && isReporter && (
        <div className={`${maintCard} flex flex-wrap items-center gap-2 p-4 text-sm text-slate-600 dark:text-slate-300`}>
          You reported this. You'll get a notice when it's fixed.
          {j.hours === 0 && j.material_lines === 0 && <Btn icon={XCircle} disabled={busy} onClick={() => setPrompt('cancel')}>Not needed any more</Btn>}
        </div>
      )}
      {j.status === 'done' && (canWork || isReporter) && (
        <div className={`${maintCard} flex flex-wrap items-center gap-2 p-4 text-sm text-slate-600 dark:text-slate-300`}>
          Still not right? <Btn icon={RotateCcw} disabled={busy} onClick={() => setPrompt('reopen')}>Not fixed — reopen</Btn>
        </div>
      )}

      {j.status === 'cancelled' && (canWork || isReporter) && (
        <div className={`${maintCard} flex flex-wrap items-center gap-2 p-4 text-sm text-slate-600 dark:text-slate-300`}>
          Cancelled by mistake? <Btn icon={RotateCcw} disabled={busy} onClick={uncancel}>Reopen</Btn>
        </div>
      )}

      <JobNeedsCard job={j} canWork={canWork} keeps={keeps} />
      <JobPartsCard job={j} canWork={canWork} />
      <HoursCard job={j} canWork={canWork} manager={manager} myId={myId} directory={directory} />
      <MaterialsCard job={j} canWork={canWork} isKeeper={hasRole(...STORE_ROLES)} onAdd={setPrompt} />

      {canSeeCosts && cost && (
        <div className={`${maintCard} grid grid-cols-3 gap-2 p-4 text-sm`}>
          <div><p className="text-xs text-slate-400">Labour ({Number(cost.hours)} h)</p><p className="font-semibold tabular-nums">{etb(cost.labour)}</p></div>
          <div><p className="text-xs text-slate-400">Parts and services</p><p className="font-semibold tabular-nums">{etb(cost.materials)}</p></div>
          <div><p className="text-xs text-slate-400">Total</p><p className="font-semibold tabular-nums">{etb(cost.total)}</p></div>
          {cost.unpriced_hours > 0 && <p className="col-span-3 text-xs text-amber-600">{Number(cost.unpriced_hours)} h by people with no day rate set aren't priced.</p>}
        </div>
      )}

      {prompt === 'hold' && <ReasonSheet title="Waiting for what?" placeholder="e.g. A 63 A breaker from Merkato, the owner's OK" cta="Put on hold" onClose={() => setPrompt(null)} onSave={r => act('hold', { reason: r }, 'On hold')} />}
      {prompt === 'reopen' && <ReasonSheet title="What's still wrong?" cta="Reopen" onClose={() => setPrompt(null)} onSave={r => act('reopen', { reason: r }, 'Reopened — the person on it has been told')} />}
      {prompt === 'cancel' && <ReasonSheet title="Why cancel it?" placeholder="e.g. Reported twice, not a fault" cta="Cancel the job" onClose={() => setPrompt(null)} onSave={r => act('cancel', { reason: r }, 'Cancelled')} />}
      {prompt === 'done' && <DoneSheet job={j} onClose={() => setPrompt(null)} onSave={(note, photos) => act('done', { fix_note: note, after_photos: photos }, 'Marked fixed — the person who reported it has been told')} />}
      {prompt === 'edit' && <EditSheet job={j} manager={manager} onClose={() => setPrompt(null)} onSave={d => act('edit', d, 'Saved')} />}
      {prompt === 'bought' && <BoughtSheet job={j} onClose={() => setPrompt(null)} />}
      {prompt === 'store' && <StoreSheet job={j} onClose={() => setPrompt(null)} />}
    </div>
  )
}

function Btn({ children, icon: Icon, tone, ...rest }: { children: React.ReactNode; icon: typeof Play; tone?: 'brand' | 'green' } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const cls = tone === 'brand' ? 'bg-brand text-white' : tone === 'green' ? 'bg-emerald-600 text-white' : 'border text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'
  return <button {...rest} className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50 ${cls}`}><Icon className="h-4 w-4" />{children}</button>
}

function Photos({ label, photos }: { label: string; photos: DeliveryPhoto[] }) {
  if (!photos?.length) return null
  return (
    <div className="mt-3">
      <p className="mb-1 text-xs text-slate-400">{label}</p>
      <div className="flex gap-2 overflow-x-auto">{photos.map(p => <a key={p.url} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.name ?? ""} className="h-24 w-24 rounded-md object-cover" /></a>)}</div>
    </div>
  )
}

function ReasonSheet({ title, placeholder, cta, onClose, onSave }: { title: string; placeholder?: string; cta: string; onClose: () => void; onSave: (r: string) => Promise<boolean> }) {
  const [r, setR] = useState('')
  const [saving, setSaving] = useState(false)
  return (
    <Sheet title={title} onClose={onClose}>
      <textarea value={r} onChange={e => setR(e.target.value)} rows={2} placeholder={placeholder} className={fieldCls} autoFocus />
      <button disabled={!r.trim() || saving} onClick={async () => { setSaving(true); if (await onSave(r.trim())) onClose(); setSaving(false) }}
        className="mt-3 w-full rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : cta}</button>
    </Sheet>
  )
}

function DoneSheet({ job, onClose, onSave }: { job: MaintJob; onClose: () => void; onSave: (note: string, photos: DeliveryPhoto[]) => Promise<boolean> }) {
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<DeliveryPhoto[]>(job.after_photos ?? [])
  const [saving, setSaving] = useState(false)
  return (
    <Sheet title="Fixed" sub="Say what you found and what you did — it goes to the person who reported it and onto the machine's history." onClose={onClose}>
      <div className="space-y-3">
        <label className="block"><Label>What was wrong, what you did</Label>
          <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} placeholder="e.g. Burnt contactor on the CNC; replaced with a 32 A one from the store, tested on load" className={fieldCls} autoFocus />
        </label>
        <div><Label hint="(optional)">Photo after</Label><PhotoUploader photos={photos} onChange={setPhotos} folder="maintenance" label="Add photo" /></div>
        {job.hours === 0 && <p className="text-xs text-amber-600">No hours are on this job yet — add them below so the work is counted.</p>}
        <button disabled={!note.trim() || saving} onClick={async () => { setSaving(true); if (await onSave(note.trim(), photos)) onClose(); setSaving(false) }}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white disabled:opacity-50"><CheckCircle2 className="h-4 w-4" />{saving ? 'Saving…' : 'Mark fixed'}</button>
      </div>
    </Sheet>
  )
}

function EditSheet({ job, manager, onClose, onSave }: { job: MaintJob; manager: boolean; onClose: () => void; onSave: (d: Record<string, unknown>) => Promise<boolean> }) {
  const { data: places = [] } = useMaintPlaces()
  const { data: machines = [] } = useMaintMachines()
  const { data: buckets = [] } = useMaintBuckets()
  const [f, setF] = useState(() => ({
    title: job.title, details: job.details ?? '', trade: job.trade as Trade, property: job.property_id ?? '', machine: job.machine_id ?? '',
    location: job.location_note ?? '', stops_work: job.stops_work, priority: job.priority as Priority, due_date: job.due_date ?? '', cost_project: job.cost_project_id ?? '',
  }))
  const [saving, setSaving] = useState(false)
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }))
  async function save() {
    const { priority, due_date, cost_project, ...rest } = f
    setSaving(true)
    const ok = await onSave(manager ? { ...rest, priority, due_date, cost_project } : { ...rest, due_date })
    setSaving(false)
    if (ok) onClose()
  }
  return (
    <Sheet title={`Edit ${job.code}`} onClose={onClose} wide>
      <div className="space-y-3">
        <label className="block"><Label>What is wrong</Label><input value={f.title} onChange={e => set({ title: e.target.value })} className={fieldCls} /></label>
        <div><Label>Trade</Label><TradePicker value={f.trade} onChange={t => set({ trade: t })} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><Label>Where</Label>
            <select value={f.property} onChange={e => set({ property: e.target.value })} className={fieldCls}><option value="">—</option>{places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
          </label>
          <label className="block"><Label>Machine</Label>
            <select value={f.machine} onChange={e => set({ machine: e.target.value })} className={fieldCls}><option value="">Not a machine</option>{machines.filter(m => m.status !== 'retired' || m.id === f.machine).map(m => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}</select>
          </label>
          <label className="block"><Label>Exactly where</Label><input value={f.location} onChange={e => set({ location: e.target.value })} className={fieldCls} /></label>
          <label className="block"><Label>Due by</Label><input type="date" value={f.due_date} onChange={e => set({ due_date: e.target.value })} className={fieldCls} /></label>
          {manager && <>
            <label className="block"><Label>Priority</Label>
              <select value={f.priority} onChange={e => set({ priority: e.target.value as Priority })} className={fieldCls}>{(Object.keys(PRIORITY) as Priority[]).map(p => <option key={p} value={p}>{PRIORITY[p].label}</option>)}</select>
            </label>
            <label className="block"><Label>Cost bucket</Label>
              <select value={f.cost_project} onChange={e => set({ cost_project: e.target.value })} className={fieldCls}>{buckets.map(b => <option key={b.id} value={b.id}>{b.project_name}</option>)}</select>
            </label>
          </>}
        </div>
        <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200"><input type="checkbox" checked={f.stops_work} onChange={e => set({ stops_work: e.target.checked })} /> It stops work</label>
        <label className="block"><Label>Details</Label><textarea value={f.details} onChange={e => set({ details: e.target.value })} rows={3} className={fieldCls} /></label>
        <button onClick={save} disabled={!f.title.trim() || saving} className="w-full rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </Sheet>
  )
}

// ── Hours ─────────────────────────────────────────────────────────────
function HoursCard({ job, canWork, manager, myId, directory }: {
  job: MaintJob; canWork: boolean; manager: boolean; myId: string | null
  directory: { id: string; employee_name: string | null }[]
}) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: rows = [] } = useMaintTime(job.id)
  const [staff, setStaff] = useState(myId ?? job.assigned_staff_id ?? '')
  const [day, setDay] = useState(localDay)
  const [hours, setHours] = useState('')
  const [saving, setSaving] = useState(false)
  const name = (id: string) => directory.find(d => d.id === id)?.employee_name ?? '—'
  const who = manager ? staff : myId ?? ''
  async function log(staffId: string, date: string, h: number) {
    setSaving(true)
    const { error } = await supabase.rpc('maint_log_time', { p_job: job.id, p_staff: staffId, p_date: date, p_hours: h })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, job.id)
    setHours('')
  }
  const total = rows.reduce((s, r) => s + Number(r.hours), 0)
  if (!canWork && rows.length === 0) return null
  return (
    <div className={`${maintCard} p-4`}>
      <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><Clock className="h-4 w-4 text-slate-400" /> Hours <span className="font-normal text-slate-500">{total ? `· ${total} h` : ''}</span></p>
      {rows.length > 0 && (
        <ul className="mb-3 divide-y text-sm dark:divide-slate-700">
          {rows.map(r => (
            <li key={r.id} className="flex items-center gap-2 py-1.5">
              <span className="flex-1 text-slate-700 dark:text-slate-200">{name(r.staff_id)}</span>
              <span className="text-xs text-slate-500">{formatDate(r.work_date)}</span>
              <span className="w-12 text-right tabular-nums">{Number(r.hours)} h</span>
              {canWork && (manager || r.staff_id === myId) && open(job) && <button disabled={saving} onClick={() => log(r.staff_id, r.work_date, 0)} aria-label="Remove" className="rounded p-1 text-slate-400 hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
      {canWork && open(job) && (who || manager) && (
        <div className="flex flex-wrap items-end gap-2">
          {manager && (
            <label className="min-w-[10rem] flex-1"><Label>Who</Label>
              <select value={staff} onChange={e => setStaff(e.target.value)} className={fieldCls}>
                <option value="">—</option>{directory.map(d => <option key={d.id} value={d.id}>{d.employee_name}</option>)}
              </select>
            </label>
          )}
          <label><Label>Day</Label><input type="date" value={day} onChange={e => setDay(e.target.value)} className={fieldCls} /></label>
          <label className="w-24"><Label>Hours</Label><input inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} placeholder="e.g. 2.5" className={fieldCls} /></label>
          <button disabled={!who || !(Number(hours) > 0 && Number(hours) <= 16) || saving} onClick={() => log(who, day, Number(hours))}
            className="rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">Add</button>
        </div>
      )}
      {canWork && !myId && !manager && <p className="text-xs text-amber-600">Your login isn't linked to a staff record, so hours can't be added for you. Ask HR to link it.</p>}
    </div>
  )
}
// Hours and materials stay editable on a job marked fixed (the reopen path), but not once cancelled.
const open = (j: MaintJob) => j.status !== 'cancelled'

// ── Materials ─────────────────────────────────────────────────────────
function MaterialsCard({ job, canWork, isKeeper, onAdd }: { job: MaintJob; canWork: boolean; isKeeper: boolean; onAdd: (p: Prompt) => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: rows = [] } = useMaintMaterials(job.id)
  const [busy, setBusy] = useState(false)
  async function remove(id: string) {
    setBusy(true)
    const { error } = await supabase.rpc('maint_remove_material', { p_id: id })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, job.id)
  }
  if (!canWork && !isKeeper && rows.length === 0) return null
  return (
    <div className={`${maintCard} p-4`}>
      <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><Package className="h-4 w-4 text-slate-400" /> Materials used</p>
      {rows.length === 0 ? <p className="mb-2 text-sm text-slate-500">None used yet.</p> : (
        <ul className="mb-3 divide-y text-sm dark:divide-slate-700">
          {rows.map(m => (
            <li key={m.id} className="flex items-center gap-2 py-1.5">
              <span className="flex-1 text-slate-700 dark:text-slate-200">{m.description}</span>
              <span className="text-xs text-slate-500">{m.quantity != null ? `${Number(m.quantity)} ${m.unit ?? ''}` : ''}</span>
              <span className="text-[11px] text-slate-400">{m.source === 'store' ? 'store' : m.source === 'request' ? 'received' : 'bought'}</span>
              {m.amount != null && <span className="w-24 text-right tabular-nums">{etb(m.amount)}</span>}
              {canWork && m.source === 'bought' && open(job) && <button disabled={busy} onClick={() => remove(m.id)} aria-label={`Remove ${m.description}`} className="rounded p-1 text-slate-400 hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
      {open(job) && (
        <div className="flex flex-wrap gap-2">
          {canWork && <Btn icon={ShoppingCart} onClick={() => onAdd('bought')}>Bought for it</Btn>}
          {isKeeper && <Btn icon={Package} onClick={() => onAdd('store')}>Give out from the store</Btn>}
        </div>
      )}
      {canWork && !isKeeper && open(job) && <p className="mt-2 text-xs text-slate-500">Need something? Use Buy parts above. What arrives counts here by itself.</p>}
    </div>
  )
}

function BoughtSheet({ job, onClose }: { job: MaintJob; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [f, setF] = useState({ description: '', quantity: '', unit: 'pcs', amount: '' })
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const { error } = await supabase.rpc('maint_add_bought', {
      p_job: job.id, p_description: f.description.trim(), p_quantity: Number(f.quantity) || null, p_unit: f.unit.trim() || null, p_amount: Number(f.amount) || 0,
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, job.id)
    toast('Added', 'success')
    onClose()
  }
  return (
    <Sheet title="Bought for this job" sub="Already bought with petty cash or on the way. For things still to buy, use Request parts." onClose={onClose}>
      <div className="space-y-3">
        <label className="block"><Label>What</Label><input value={f.description} onChange={e => setF({ ...f, description: e.target.value })} placeholder="e.g. 32 A contactor, 10 m 4 mm² cable" className={fieldCls} autoFocus /></label>
        <div className="grid grid-cols-3 gap-2">
          <label><Label>Qty</Label><input inputMode="decimal" value={f.quantity} onChange={e => setF({ ...f, quantity: e.target.value })} className={fieldCls} /></label>
          <label><Label>Unit</Label><input value={f.unit} onChange={e => setF({ ...f, unit: e.target.value })} className={fieldCls} /></label>
          <label><Label>Paid (ETB)</Label><input inputMode="decimal" value={f.amount} onChange={e => setF({ ...f, amount: e.target.value })} className={fieldCls} /></label>
        </div>
        <button onClick={save} disabled={!f.description.trim() || !(Number(f.amount) > 0) || saving} className="w-full rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Add'}</button>
      </div>
    </Sheet>
  )
}

interface IssueLine { id: string; name: string; unit: string; have: number; qty: string }

function StoreSheet({ job, onClose }: { job: MaintJob; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [search, setSearch] = useState('')
  const [lines, setLines] = useState<IssueLine[]>([])
  const [saving, setSaving] = useState(false)
  const { data: matches = [], isFetching } = useStockMatches(search, { limit: 8 })
  function add(m: StockMatch) {
    setSearch('')
    if (lines.some(l => l.id === m.id)) return
    setLines(ls => [...ls, { id: m.id, name: m.item_name, unit: m.unit, have: Number(m.qty_on_hand ?? 0), qty: '' }])
  }
  const ready = useMemo(() => lines.length > 0 && lines.every(l => Number(l.qty) > 0 && Number(l.qty) <= l.have), [lines])
  async function submit() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_issue_stock', { p_job: job.id, p_lines: lines.map(l => ({ stock_item_id: l.id, quantity: Number(l.qty) })) })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    for (const k of ['stock-levels', 'stock-items', 'stock-catalog', 'stock-issues']) qc.invalidateQueries({ queryKey: [k] })
    refreshMaint(qc, job.id)
    toast(`${data} item${data === 1 ? '' : 's'} given out for ${job.code}`, 'success')
    onClose()
  }
  return (
    <Sheet title="Give out from the store" sub={`For ${job.code}. Costed at the item's average price, to ${job.cost_bucket ?? 'Workshop Maintenance'}.`} onClose={onClose}>
      <StockNameInput value={search} onChange={setSearch} matches={matches} loading={isFetching} onPick={add} placeholder="Find an item — name or code" className={fieldCls} />
      <ul className="mt-2 space-y-1.5">
        {lines.map(l => {
          const over = Number(l.qty) > l.have
          return (
            <li key={l.id} className="flex items-center gap-2 rounded-lg border px-3 py-2 dark:border-slate-700">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-slate-800 dark:text-slate-100">{l.name}</p>
                <p className={`text-[11px] ${over || l.have <= 0 ? 'text-red-600' : 'text-slate-500'}`}>{l.have} {l.unit} in the store</p>
              </div>
              <input inputMode="decimal" value={l.qty} onChange={e => setLines(ls => ls.map(x => x.id === l.id ? { ...x, qty: e.target.value } : x))} aria-label={`Quantity of ${l.name}`}
                className={`w-20 rounded-md border px-2 py-1.5 text-right text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-900 ${over ? 'border-red-300' : 'dark:border-slate-600'}`} />
              <span className="w-10 text-xs text-slate-400">{l.unit}</span>
              <button onClick={() => setLines(ls => ls.filter(x => x.id !== l.id))} aria-label={`Remove ${l.name}`} className="rounded p-1 text-slate-400 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
            </li>
          )
        })}
      </ul>
      <button onClick={submit} disabled={!ready || saving} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4" /> {saving ? 'Saving…' : 'Give out'}</button>
    </Sheet>
  )
}
