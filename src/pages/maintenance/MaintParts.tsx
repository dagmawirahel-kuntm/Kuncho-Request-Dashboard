import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { fieldCls } from '@/lib/formStyles'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import {
  JOB_STATUS, PRIORITY, TRADES, hoursWord, isOpen, refreshMaint, tradeOf, useMaintMachines, useMaintPlaces,
  type MaintJob, type Trade,
} from '@/lib/maintenance'
import type { DeliveryPhoto } from '@/types/database'
import { AlertOctagon, CalendarClock, Clock, Send, User, X } from 'lucide-react'

/** A bottom sheet on a phone, a dialog on a desktop. */
export function Sheet({ title, sub, onClose, children, wide = false }: { title: string; sub?: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className={`max-h-[92vh] w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl dark:bg-slate-800 sm:rounded-2xl`} onClick={e => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">{title}</h3>
            {sub && <p className="text-xs text-slate-500">{sub}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function Label({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
      {children}{hint && <span className="ml-1 font-normal text-slate-400">{hint}</span>}
    </span>
  )
}

export function TradePicker({ value, onChange }: { value: Trade; onChange: (t: Trade) => void }) {
  return (
    <div className="grid grid-cols-3 gap-1.5">
      {TRADES.map(t => (
        <button key={t.value} type="button" onClick={() => onChange(t.value)} title={t.hint}
          className={`rounded-lg border px-2 py-2 text-xs font-medium transition ${value === t.value ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 hover:border-slate-400 dark:border-slate-600 dark:text-slate-300'}`}>
          <span className="mr-1">{t.emoji}</span>{t.label}
        </button>
      ))}
    </div>
  )
}

// ── Report a fault (anyone, phone first) ─────────────────────────────
export function ReportSheet({ onClose, machineId, propertyId }: { onClose: () => void; machineId?: string; propertyId?: string }) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const { toast } = useToast()
  const { data: places = [] } = useMaintPlaces()
  const { data: machines = [] } = useMaintMachines()
  const preset = machines.find(m => m.id === machineId)
  const [trade, setTrade] = useState<Trade>(preset?.trade ?? 'electrical')
  const [title, setTitle] = useState('')
  const [place, setPlace] = useState(propertyId ?? preset?.property_id ?? '')
  const [machine, setMachine] = useState(machineId ?? '')
  const [where, setWhere] = useState('')
  const [details, setDetails] = useState('')
  const [stops, setStops] = useState<boolean | null>(null)
  const [photos, setPhotos] = useState<DeliveryPhoto[]>([])
  const [saving, setSaving] = useState(false)
  const placeMachines = useMemo(() => machines.filter(m => m.status !== 'retired' && (!place || m.property_id === place || !m.property_id)), [machines, place])
  const ready = title.trim().length > 2 && stops !== null

  async function send() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_report', {
      p_title: title.trim(), p_trade: trade, p_property: place || null, p_machine: machine || null,
      p_location: where.trim() || null, p_details: details.trim() || null, p_stops_work: !!stops, p_photos: photos,
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast(stops ? 'Reported as urgent: the trade’s person and the managers have been told' : 'Reported: it’s on the list for the trade’s person', 'success')
    onClose()
    if (data) nav(`/maintenance/${data}`)
  }

  return (
    <Sheet title="Report a fault" sub="Something broken or not safe in a workshop or office. It goes straight to the person for that trade." onClose={onClose}>
      <div className="space-y-3">
        <div><Label>What kind of problem?</Label><TradePicker value={trade} onChange={setTrade} /></div>
        <label className="block"><Label>What is wrong?</Label>
          <input value={title} onChange={e => setTitle(e.target.value)} placeholder={trade === 'electrical' ? 'e.g. No power to the CNC, lights off in the paint room' : 'Say it in a few words'} className={fieldCls} autoFocus />
        </label>
        <div>
          <Label>Does it stop work?</Label>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setStops(true)}
              className={`rounded-lg border px-3 py-2.5 text-sm font-medium ${stops === true ? 'border-red-500 bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
              <AlertOctagon className="-mt-0.5 mr-1 inline h-4 w-4" /> Yes, work has stopped
            </button>
            <button type="button" onClick={() => setStops(false)}
              className={`rounded-lg border px-3 py-2.5 text-sm font-medium ${stops === false ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
              No, we can carry on
            </button>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><Label>Where</Label>
            <select value={place} onChange={e => { setPlace(e.target.value); setMachine('') }} className={fieldCls}>
              <option value="">Somewhere else / not a workshop</option>
              {places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="block"><Label hint="(if it's a machine)">Machine</Label>
            <select value={machine} onChange={e => setMachine(e.target.value)} className={fieldCls}>
              <option value="">Not a machine</option>
              {placeMachines.map(m => <option key={m.id} value={m.id}>{m.code} · {m.name}{m.make ? ` (${m.make})` : ''}</option>)}
            </select>
          </label>
        </div>
        <label className="block"><Label hint="(which room, which wall)">Exactly where</Label>
          <input value={where} onChange={e => setWhere(e.target.value)} placeholder="e.g. Back bay, next to the spray booth" className={fieldCls} />
        </label>
        <label className="block"><Label hint="(optional)">More detail</Label>
          <textarea value={details} onChange={e => setDetails(e.target.value)} rows={2} placeholder="What happened, since when, any smell or sparks" className={fieldCls} />
        </label>
        <div><Label hint="(helps the electrician come ready)">Photo</Label><PhotoUploader photos={photos} onChange={setPhotos} folder="maintenance" label="Add photo" /></div>
        <button onClick={send} disabled={!ready || saving}
          className={`inline-flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold text-white disabled:opacity-50 ${stops ? 'bg-red-600' : 'bg-brand'}`}>
          <Send className="h-4 w-4" /> {saving ? 'Sending…' : stops ? 'Report — urgent' : 'Report'}
        </button>
        {stops === null && title.trim().length > 2 && <p className="text-center text-xs text-amber-600">Say whether it stops work, so it's put in the right order.</p>}
      </div>
    </Sheet>
  )
}

// ── One job on a list ────────────────────────────────────────────────
export function JobCard({ j, cost }: { j: MaintJob; cost?: number | null }) {
  const st = JOB_STATUS[j.status]
  const t = tradeOf(j.trade)
  const open = isOpen(j.status)
  return (
    <Link to={`/maintenance/${j.id}`}
      className={`block rounded-xl border bg-white p-3.5 transition-colors hover:border-brand dark:bg-slate-800 ${j.is_down ? 'border-red-300 ring-1 ring-red-200 dark:border-red-800 dark:ring-red-900/40' : j.priority === 'high' && open ? 'border-amber-300 dark:border-amber-700' : 'dark:border-slate-700'}`}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 text-lg leading-none" title={t.label}>{t.emoji}</span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold leading-snug text-slate-800 dark:text-slate-100">{j.title}</p>
          <p className="truncate text-xs text-slate-500">
            {j.code}{j.machine_name ? ` · ${j.machine_code} ${j.machine_name}` : ''}{j.place_name ? ` · ${j.place_name}` : ''}{j.location_note ? ` · ${j.location_note}` : ''}
          </p>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500">
        {j.is_down ? <Pill tone="red" icon={AlertOctagon}>Stopped {hoursWord(j.down_hours)}</Pill>
          : j.priority !== 'normal' && open ? <Pill tone={PRIORITY[j.priority].tone}>{PRIORITY[j.priority].label}</Pill> : null}
        <Pill tone={st.tone}>{st.label}</Pill>
        {j.kind === 'check' && <Pill tone="violet">From a check</Pill>}
        {j.kind === 'improvement' && <Pill tone="blue">Planned work</Pill>}
        <span className="inline-flex items-center gap-1"><User className="h-3 w-3" />{j.assigned_name ?? <span className="text-amber-600">Nobody yet</span>}</span>
        {j.due_date && open && <span className={`inline-flex items-center gap-1 ${j.overdue ? 'font-medium text-red-600' : ''}`}><CalendarClock className="h-3 w-3" />{formatDate(j.due_date)}</span>}
        {j.hours > 0 && <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" />{Number(j.hours)} h</span>}
        {j.status === 'on_hold' && j.hold_reason && <span className="truncate text-amber-700 dark:text-amber-400">Waiting: {j.hold_reason}</span>}
        {cost != null && cost > 0 && <span className="ml-auto tabular-nums text-slate-600 dark:text-slate-300">ETB {cost.toLocaleString('en-US', { maximumFractionDigits: 0 })}</span>}
      </div>
    </Link>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="flex items-center justify-center gap-2 rounded-xl border border-dashed py-10 text-center text-sm text-slate-500 dark:border-slate-700">{children}</p>
}
