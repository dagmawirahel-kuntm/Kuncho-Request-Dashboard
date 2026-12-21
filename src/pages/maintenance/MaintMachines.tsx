import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { fieldCls } from '@/lib/formStyles'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import {
  JOB_STATUS, maintCard, refreshMaint, tradeOf, useMaintJobs, useMaintMachines, useMaintPlaces,
  type MaintMachine, type Trade,
} from '@/lib/maintenance'
import type { DeliveryPhoto } from '@/types/database'
import { Empty, Label, ReportSheet, Sheet, TradePicker } from './MaintParts'
import { AlertOctagon, Megaphone, Pencil, Plus, Search } from 'lucide-react'

const STATUS: Record<MaintMachine['status'], string> = { in_use: 'In use', stored: 'Stored', retired: 'Retired' }

export function MachinesTab({ manager }: { manager: boolean }) {
  const { data: machines = [], isLoading } = useMaintMachines()
  const [q, setQ] = useState('')
  const [showRetired, setShowRetired] = useState(false)
  const [edit, setEdit] = useState<MaintMachine | 'new' | null>(null)
  const [open, setOpen] = useState<MaintMachine | null>(null)
  const [report, setReport] = useState<MaintMachine | null>(null)
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    return machines.filter(m => (showRetired || m.status !== 'retired')
      && (!s || [m.code, m.name, m.make, m.model, m.place_name, m.serial_number].some(x => x?.toLowerCase().includes(s))))
      .sort((a, b) => Number(b.is_down) - Number(a.is_down) || a.code.localeCompare(b.code))
  }, [machines, q, showRetired])
  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a machine" className={`${fieldCls} pl-8`} />
        </div>
        <label className="flex items-center gap-1.5 text-xs text-slate-500"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} /> Show retired</label>
        {manager && <button onClick={() => setEdit('new')} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"><Plus className="h-4 w-4" /> Add a machine</button>}
      </div>
      {list.length === 0 ? <Empty>{machines.length ? 'No machine matches.' : manager ? 'No machines yet. Add the ones that matter — CNC, saws, compressor, generator, main boards — so faults and checks attach to them.' : 'No machines listed yet.'}</Empty> : (
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {list.map(m => (
            <div key={m.id} className={`${maintCard} p-3.5 ${m.is_down ? 'border-red-300 ring-1 ring-red-200 dark:border-red-800' : ''}`}>
              <button onClick={() => setOpen(m)} className="flex w-full items-start gap-2.5 text-left">
                {m.photos[0] ? <img src={m.photos[0].url} alt="" className="h-12 w-12 flex-none rounded-md object-cover" />
                  : <span className="flex h-12 w-12 flex-none items-center justify-center rounded-md bg-slate-100 text-xl dark:bg-slate-700">{tradeOf(m.trade).emoji}</span>}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-slate-800 dark:text-slate-100">{m.name}</p>
                  <p className="truncate text-xs text-slate-500">{m.code}{m.place_name ? ` · ${m.place_name}` : ''}{m.make ? ` · ${m.make}${m.model ? ` ${m.model}` : ''}` : ''}</p>
                </div>
              </button>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                {m.is_down ? <Pill tone="red" icon={AlertOctagon}>Stopped</Pill> : m.status !== 'in_use' ? <Pill tone="slate">{STATUS[m.status]}</Pill> : <Pill tone="green">Working</Pill>}
                {m.open_jobs > 0 && <span>{m.open_jobs} open</span>}
                <span>{m.faults_12m} fault{m.faults_12m === 1 ? '' : 's'} in 12 months{m.down_hours_12m > 0 ? ` · ${Math.round(m.down_hours_12m)} h stopped` : ''}</span>
                {m.next_check && <span>Check {formatDate(m.next_check)}</span>}
                <span className="ml-auto flex gap-1">
                  <button onClick={() => setReport(m)} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium text-slate-600 hover:border-red-400 hover:text-red-600 dark:border-slate-600 dark:text-slate-300"><Megaphone className="h-3.5 w-3.5" /> Fault</button>
                  {manager && <button onClick={() => setEdit(m)} aria-label={`Edit ${m.name}`} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><Pencil className="h-4 w-4" /></button>}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
      {edit && <MachineEditSheet machine={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {open && <MachineHistorySheet machine={open} onClose={() => setOpen(null)} />}
      {report && <ReportSheet machineId={report.id} propertyId={report.property_id ?? undefined} onClose={() => setReport(null)} />}
    </div>
  )
}

function MachineHistorySheet({ machine: m, onClose }: { machine: MaintMachine; onClose: () => void }) {
  const { data: jobs = [] } = useMaintJobs()
  const mine = jobs.filter(j => j.machine_id === m.id)
  return (
    <Sheet title={`${m.code} · ${m.name}`} sub={[m.place_name, m.location_note, m.make && `${m.make} ${m.model ?? ''}`, m.serial_number && `S/N ${m.serial_number}`].filter(Boolean).join(' · ')} onClose={onClose}>
      {m.notes && <p className="mb-3 whitespace-pre-line text-sm text-slate-600 dark:text-slate-300">{m.notes}</p>}
      {m.photos.length > 0 && <div className="mb-3 flex gap-2 overflow-x-auto">{m.photos.map(p => <a key={p.url} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.name ?? ""} className="h-20 w-20 rounded-md object-cover" /></a>)}</div>}
      <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">History</p>
      {mine.length === 0 ? <p className="text-sm text-slate-500">Nothing reported on it yet.</p> : (
        <ul className="divide-y rounded-lg border dark:divide-slate-700 dark:border-slate-700">
          {mine.map(j => (
            <li key={j.id}>
              <Link to={`/maintenance/${j.id}`} className="block px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{j.title}</p>
                <p className="text-xs text-slate-500">{j.code} · {formatDate(j.reported_at)} · {JOB_STATUS[j.status].label}{j.down_hours ? ` · stopped ${Math.round(j.down_hours)} h` : ''}{j.fix_note ? ` · ${j.fix_note}` : ''}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  )
}

function MachineEditSheet({ machine, onClose }: { machine: MaintMachine | null; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: places = [] } = useMaintPlaces()
  const [f, setF] = useState(() => ({
    name: machine?.name ?? '', trade: (machine?.trade ?? 'electrical') as Trade, property: machine?.property_id ?? '', location: machine?.location_note ?? '',
    make: machine?.make ?? '', model: machine?.model ?? '', serial_number: machine?.serial_number ?? '', status: machine?.status ?? 'in_use',
    notes: machine?.notes ?? '', photos: (machine?.photos ?? []) as DeliveryPhoto[],
  }))
  const [saving, setSaving] = useState(false)
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }))
  async function save() {
    setSaving(true)
    const { error } = await supabase.rpc('maint_save_machine', { p: { ...f, id: machine?.id ?? null, fixed_asset: machine?.fixed_asset_id ?? null } })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast(machine ? 'Machine saved' : 'Machine added', 'success')
    onClose()
  }
  return (
    <Sheet title={machine ? `Edit ${machine.code}` : 'Add a machine'} sub="Anything that gets checked or breaks: machines, the generator, main boards, pumps." onClose={onClose} wide>
      <div className="space-y-3">
        <label className="block"><Label>Name</Label><input value={f.name} onChange={e => set({ name: e.target.value })} placeholder="e.g. CNC router, Generator 60 kVA, Main board — paint room" className={fieldCls} autoFocus /></label>
        <div><Label>Trade that looks after it</Label><TradePicker value={f.trade} onChange={t => set({ trade: t })} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><Label>Place</Label>
            <select value={f.property} onChange={e => set({ property: e.target.value })} className={fieldCls}>
              <option value="">—</option>{places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="block"><Label>Exactly where</Label><input value={f.location} onChange={e => set({ location: e.target.value })} className={fieldCls} /></label>
          <label className="block"><Label hint="(optional)">Make</Label><input value={f.make} onChange={e => set({ make: e.target.value })} className={fieldCls} /></label>
          <label className="block"><Label hint="(optional)">Model</Label><input value={f.model} onChange={e => set({ model: e.target.value })} className={fieldCls} /></label>
          <label className="block"><Label hint="(optional)">Serial number</Label><input value={f.serial_number} onChange={e => set({ serial_number: e.target.value })} className={fieldCls} /></label>
          <label className="block"><Label>Status</Label>
            <select value={f.status} onChange={e => set({ status: e.target.value as MaintMachine['status'] })} className={fieldCls}>
              {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        <label className="block"><Label hint="(power rating, supply, spare parts, who services it)">Notes</Label><textarea value={f.notes} onChange={e => set({ notes: e.target.value })} rows={2} className={fieldCls} /></label>
        <div><Label hint="(and its rating plate)">Photo</Label><PhotoUploader photos={f.photos} onChange={photos => set({ photos })} folder="maintenance" label="Add photo" /></div>
        <button onClick={save} disabled={!f.name.trim() || saving} className="inline-flex w-full items-center justify-center rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </Sheet>
  )
}
