import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import { fieldCls } from '@/lib/formStyles'
import { FileUpload } from '@/components/shared/FileUpload'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { StockNameInput } from '@/components/stock/StockNameInput'
import { useStockMatches, type StockMatch } from '@/lib/stockMatch'
import { useStaffDirectory } from '@/hooks/useLookups'
import { addDays, dayLabel, isoDay } from '@/lib/labour'
import { itemShare, useWorkOrderItems, type WorkOrderItem } from '@/lib/workOrders'
import { useSubcontractedParts } from '@/lib/subcontracts'
import {
  HELD_UP_KINDS, JOB_DAY_BACK, dayShare, fmtDays, refreshJob, useJobDayOptions, useJobDays, useJobMaterials, useJobPartCosts,
  type JobDay, type JobDayOption, type JobDayResult,
} from '@/lib/jobDays'
import type { WorkOrder, WorkOrderCostRow } from '@/types/database'
import {
  AlertTriangle, CalendarCheck, Camera, Check, CheckCircle2, ChevronLeft, ChevronRight, Copy, Link2, Minus, Package, Plus, Send, Trash2, UserPlus, X,
} from 'lucide-react'

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const fmtQty = (n: number | null | undefined) => n == null ? '' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })
const COST_ROLES = ['admin', 'executive', 'operations_manager', 'project_manager', 'finance']
const STORE_ROLES = ['admin', 'executive', 'stock_manager', 'procurement_officer'] // as is_stock_keeper()

type Half = { am: boolean; pm: boolean }
type Person = Half & { name: string; own: boolean; note: string | null }

// ── Record the day (phone first) ─────────────────────────────────────
export function JobDaySheet({ wo, onClose, canGoBack }: { wo: WorkOrder; onClose: () => void; canGoBack: boolean }) {
  const [today] = useState(() => isoDay(new Date()))
  const [date, setDate] = useState(today)
  const oldest = canGoBack ? addDays(today, -60) : addDays(today, -JOB_DAY_BACK)
  const { data: options, isLoading: optLoading } = useJobDayOptions(wo.id, date)
  const { data: days, isLoading: daysLoading } = useJobDays(wo.id)
  const { data: items, isLoading: itemsLoading } = useWorkOrderItems(wo.id)
  const ready = !optLoading && !daysLoading && !itemsLoading && options && days && items

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="flex max-h-[94vh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl bg-white shadow-xl dark:bg-slate-800 sm:rounded-2xl" onClick={e => e.stopPropagation()}>
        <div className="border-b px-4 pb-3 pt-4 dark:border-slate-700">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="font-semibold text-slate-800 dark:text-slate-100">A day on this job</h3>
              <p className="truncate text-xs text-slate-500">{wo.title || wo.scope_of_work}</p>
            </div>
            <button onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
          </div>
          <div className="mt-2 flex items-center gap-1">
            <button onClick={() => setDate(addDays(date, -1))} disabled={date <= oldest} aria-label="Day before" className="rounded-lg border p-2 text-slate-500 disabled:opacity-30 dark:border-slate-600"><ChevronLeft className="h-4 w-4" /></button>
            <span className="flex-1 text-center text-sm font-semibold text-slate-700 dark:text-slate-200">
              {date === today ? 'Today' : date === addDays(today, -1) ? 'Yesterday' : dayLabel(date)}
              {days?.some(d => d.work_date === date) && <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">recorded</span>}
            </span>
            <button onClick={() => setDate(addDays(date, 1))} disabled={date >= today} aria-label="Day after" className="rounded-lg border p-2 text-slate-500 disabled:opacity-30 dark:border-slate-600"><ChevronRight className="h-4 w-4" /></button>
          </div>
        </div>
        {ready ? (
          <DayForm key={date} wo={wo} date={date} options={options} days={days} items={items} onClose={onClose} />
        ) : <p className="p-8 text-center text-sm text-slate-400">Loading…</p>}
      </div>
    </div>
  )
}

function DayForm({ wo, date, options, days, items, onClose }: {
  wo: WorkOrder; date: string; options: JobDayOption[]; days: JobDay[]; items: WorkOrderItem[]; onClose: () => void
}) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const subbed = useSubcontractedParts(wo.id)
  const { data: directory = [] } = useStaffDirectory()
  const saved = days.find(d => d.work_date === date) ?? null
  const lastDay = days.find(d => d.work_date < date && d.job_day_people.length > 0) ?? null

  const [people, setPeople] = useState<Map<string, Person>>(() => {
    const m = new Map<string, Person>()
    for (const o of options) {
      m.set(o.staff_id, { name: o.employee_name, own: o.own, am: !!o.am, pm: !!o.pm, note: noteOf(o) })
    }
    return m
  })
  const savedParts = useMemo(() => new Map((saved?.job_day_parts ?? []).map(p => [p.work_order_item_id, Number(p.quantity)])), [saved])
  const [parts, setParts] = useState<Record<string, string>>(() =>
    Object.fromEntries(items.map(i => [i.id, savedParts.has(i.id) ? String(savedParts.get(i.id)) : ''])))
  const [note, setNote] = useState(saved?.note ?? '')
  const [heldUp, setHeldUp] = useState(saved?.held_up ?? '')
  const [heldKind, setHeldKind] = useState('materials')
  const [showHeld, setShowHeld] = useState(!!saved?.held_up)
  const [photo, setPhoto] = useState<{ url: string; name: string } | null>(saved?.photo ? { url: saved.photo, name: 'Photo' } : null)
  const [adding, setAdding] = useState(false)
  const [saving, setSaving] = useState(false)
  const [skipped, setSkipped] = useState<{ name: string; why: string }[] | null>(null)

  const list = [...people.entries()].map(([id, p]) => ({ id, ...p }))
  const ours = list.filter(p => p.own)
  const casual = list.filter(p => !p.own)
  const on = list.filter(p => p.am || p.pm)
  const personDays = on.reduce((s, p) => s + (Number(p.am) + Number(p.pm)) / 2, 0)

  const setHalf = (id: string, h: Partial<Half>) => setPeople(m => { const n = new Map(m); n.set(id, { ...m.get(id)!, ...h }); return n })
  const toggleAll = (id: string) => { const p = people.get(id)!; const any = p.am || p.pm; setHalf(id, { am: !any, pm: !any }) }

  function copyLast() {
    if (!lastDay) return
    setPeople(m => {
      const n = new Map(m)
      for (const p of lastDay.job_day_people) {
        const cur = n.get(p.staff_id)
        const name = cur?.name ?? directory.find((s: { id: string }) => s.id === p.staff_id)?.employee_name ?? 'Someone'
        n.set(p.staff_id, { name, own: p.own, note: cur?.note ?? null, am: p.am, pm: p.pm })
      }
      return n
    })
  }

  const addOptions = useMemo(() => (directory as { id: string; employee_name: string; employment_type: string | null; trade_tag: string | null }[])
    .filter(s => !people.has(s.id))
    .map(s => ({ id: s.id, label: s.employee_name, sub: `${s.employment_type === 'tier_2_casual' ? 'Casual' : 'Our staff'}${s.trade_tag ? ` · ${s.trade_tag}` : ''}` })), [directory, people])
  function add(id: string | null) {
    if (!id) return
    const s = (directory as { id: string; employee_name: string; employment_type: string | null }[]).find(x => x.id === id)
    if (!s) return
    setPeople(m => new Map(m).set(id, { name: s.employee_name, own: s.employment_type !== 'tier_2_casual', note: null, am: true, pm: true }))
    setAdding(false)
  }

  const openParts = items.filter(i => !subbed.has(i.id))
  const draftItems = items.map(i => {
    const before = Number(i.done_quantity) - (savedParts.get(i.id) ?? 0)
    return { ...i, done_quantity: Math.max(before + (parseFloat(parts[i.id]) || 0), 0) }
  })
  const pctNow = Math.round(Number(wo.current_progress_pct ?? 0))
  const pctNew = items.length ? Math.round(draftItems.reduce((s, i) => s + itemShare(i), 0) / items.length * 100) : pctNow
  const nothing = on.length === 0 && !openParts.some(i => (parseFloat(parts[i.id]) || 0) > 0) && !note.trim() && !heldUp.trim() && !saved

  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('record_job_day', {
      p_wo: wo.id, p_date: date,
      p_people: on.map(p => ({ staff_id: p.id, am: p.am, pm: p.pm })),
      p_parts: openParts.map(i => ({ item_id: i.id, quantity: Math.max(parseFloat(parts[i.id]) || 0, 0) })),
      p_note: note.trim() || null,
      p_held_up: showHeld ? heldUp.trim() || null : null,
      p_held_up_kind: heldKind,
      p_photo: photo?.url ?? null,
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    const r = data as JobDayResult
    refreshJob(qc, wo.id)
    if (r.skipped.length) {
      setSkipped(r.skipped.map(s => ({ name: people.get(s.staff_id)?.name ?? 'Someone', why: s.why })))
      toast(`Saved ${r.saved} — ${r.skipped.length} not added`, 'info')
      return
    }
    toast(`Day saved — ${r.saved} on the job${r.progress != null ? ` · ${Math.round(Number(r.progress))}%` : ''}`, 'success')
    onClose()
  }

  if (skipped) return (
    <div className="space-y-3 p-4">
      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">The day is saved, but these weren't put on it:</p>
      <ul className="space-y-1.5">
        {skipped.map((s, i) => (
          <li key={i} className="flex gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/30 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span><b>{s.name}</b> — {s.why}</span>
          </li>
        ))}
      </ul>
      <button onClick={onClose} className="w-full rounded-xl bg-brand py-3 text-sm font-semibold text-white">Done</button>
    </div>
  )

  return (
    <>
      <div className="flex-1 space-y-4 overflow-y-auto p-4">
        {/* Who was here */}
        <section>
          <div className="mb-2 flex items-center justify-between">
            <h4 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Who was on the job</h4>
            {lastDay && <button onClick={copyLast} className="inline-flex items-center gap-1 text-xs font-medium text-brand"><Copy className="h-3.5 w-3.5" /> Same as {dayLabel(lastDay.work_date)}</button>}
          </div>
          {list.length === 0 && <p className="rounded-lg border border-dashed p-3 text-center text-sm text-slate-500 dark:border-slate-600">Nobody on this job's crew yet. Add who came.</p>}
          {ours.length > 0 && <Group title="Our staff" hint="Put on this site for the day; their salary counts on this job" people={ours} setHalf={setHalf} toggleAll={toggleAll} />}
          {casual.length > 0 && <Group title="Casual workers" people={casual} setHalf={setHalf} toggleAll={toggleAll} />}
          {adding ? (
            <div className="mt-2"><SearchableSelect value={null} onChange={add} options={addOptions} placeholder="Find someone…" /></div>
          ) : (
            <button onClick={() => setAdding(true)} className="mt-2 inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300"><UserPlus className="h-4 w-4" /> Add someone</button>
          )}
        </section>

        {/* What got done */}
        {items.length > 0 && (
          <section>
            <h4 className="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">Done {date === isoDay(new Date()) ? 'today' : 'that day'}</h4>
            <ul className="space-y-2">
              {items.map(i => {
                const before = Number(i.done_quantity) - (savedParts.get(i.id) ?? 0)
                const v = parts[i.id] ?? ''
                const n = parseFloat(v) || 0
                const left = i.quantity == null ? null : Math.max(Number(i.quantity) - before, 0)
                const step = i.quantity == null ? 1 : Math.max(Math.round(Number(i.quantity) / 10), 1)
                const sub = subbed.get(i.id)
                return (
                  <li key={i.id} className="rounded-xl border p-3 dark:border-slate-700">
                    <div className="mb-1.5 flex items-baseline justify-between gap-2">
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{i.description}</p>
                      {i.quantity != null && <span className="shrink-0 text-[11px] tabular-nums text-slate-500">{fmtQty(before)} of {fmtQty(i.quantity)} {i.unit ?? ''} before</span>}
                    </div>
                    {sub ? (
                      <p className="text-xs text-slate-500">Done by {sub.vendor} — <Link to={`/subcontracts/${sub.engagementId}`} className="font-medium text-brand">recorded on the subcontract</Link></p>
                    ) : i.quantity == null ? (
                      <button type="button" onClick={() => setParts(p => ({ ...p, [i.id]: n > 0 ? '' : '1' }))} disabled={before > 0 && n === 0}
                        className={`inline-flex w-full items-center justify-center gap-2 rounded-lg border py-2.5 text-sm font-semibold disabled:opacity-50 ${n > 0 ? 'border-emerald-500 bg-emerald-500 text-white' : 'dark:border-slate-600'}`}>
                        <Check className="h-4 w-4" /> {before > 0 && n === 0 ? 'Done before' : n > 0 ? 'Finished today' : 'Finished today?'}
                      </button>
                    ) : (
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={() => setParts(p => ({ ...p, [i.id]: String(Math.max(n - step, 0) || '') }))} className="rounded-lg border p-2.5 dark:border-slate-600" aria-label="Less"><Minus className="h-4 w-4" /></button>
                        <input inputMode="decimal" value={v} placeholder="0" onChange={e => setParts(p => ({ ...p, [i.id]: e.target.value }))}
                          aria-label={`${i.description} done`}
                          className="w-20 rounded-lg border px-2 py-2 text-center text-base font-semibold outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800" />
                        <button type="button" onClick={() => setParts(p => ({ ...p, [i.id]: String(n + step) }))} className="rounded-lg border p-2.5 dark:border-slate-600" aria-label="More"><Plus className="h-4 w-4" /></button>
                        <span className="text-sm text-slate-500">{i.unit ?? ''}</span>
                        {left != null && left > 0 && <button type="button" onClick={() => setParts(p => ({ ...p, [i.id]: String(left) }))} className="ml-auto rounded-lg px-2 py-1.5 text-xs font-medium text-brand">Rest ({fmtQty(left)})</button>}
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {/* Held up */}
        <section>
          {showHeld ? (
            <div className="rounded-xl border border-amber-300 bg-amber-50/60 p-3 dark:border-amber-700 dark:bg-amber-900/20">
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-sm font-semibold text-amber-800 dark:text-amber-200">What held it up</h4>
                {!saved?.held_up && <button onClick={() => { setShowHeld(false); setHeldUp('') }} className="text-xs text-slate-500">Nothing</button>}
              </div>
              <div className="mb-2 flex flex-wrap gap-1.5">
                {HELD_UP_KINDS.map(k => (
                  <button key={k.key} type="button" onClick={() => setHeldKind(k.key)}
                    className={`rounded-full border px-2.5 py-1 text-xs ${heldKind === k.key ? 'border-amber-500 bg-amber-500 text-white' : 'bg-white dark:border-slate-600 dark:bg-slate-800'}`}>{k.label}</button>
                ))}
              </div>
              <input value={heldUp} onChange={e => setHeldUp(e.target.value)} placeholder="e.g. glass not delivered" className={fieldCls} />
              <p className="mt-1 text-[11px] text-slate-500">Raised on the job so the PM sees it; clear it there when it's sorted.</p>
            </div>
          ) : (
            <button onClick={() => setShowHeld(true)} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300"><AlertTriangle className="h-4 w-4 text-amber-500" /> Something held it up</button>
          )}
        </section>

        <section className="space-y-2">
          <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Anything else about the day? (optional)"
            className="w-full rounded-lg border px-3 py-2 text-base outline-none focus:ring-2 focus:ring-brand sm:text-sm dark:border-slate-600 dark:bg-slate-800" />
          <FileUpload bucket="documents" folder="wo-progress-photos" fileUrl={photo?.url ?? null} fileName={photo?.name ?? null}
            onUpload={(url, name) => setPhoto({ url, name })} onClear={() => setPhoto(null)} accept="image/*" label="Photo (optional)" />
        </section>
      </div>

      <div className="flex items-center gap-3 border-t bg-white px-4 py-3 dark:border-slate-700 dark:bg-slate-800">
        <div className="min-w-0 flex-1 text-xs text-slate-500">
          <p><b className="text-slate-700 dark:text-slate-200">{on.length}</b> on the job · {fmtDays(personDays)}</p>
          {items.length > 0 && <p>{pctNow}% → <b className="text-slate-700 dark:text-slate-200">{pctNew}%</b></p>}
        </div>
        <button onClick={save} disabled={saving || nothing} className="rounded-xl bg-brand px-6 py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : saved ? 'Save changes' : 'Save the day'}</button>
      </div>
    </>
  )
}

function noteOf(o: JobDayOption): string | null {
  if (o.elsewhere) return o.elsewhere
  if (o.on_labour_day) return 'On the PM\u2019s labour day'
  if (o.on_crew) return 'On the crew'
  return null
}

function Group({ title, hint, people, setHalf, toggleAll }: {
  title: string; hint?: string
  people: (Person & { id: string })[]
  setHalf: (id: string, h: Partial<Half>) => void
  toggleAll: (id: string) => void
}) {
  return (
    <div className="mb-2">
      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">{title}{hint && <span className="ml-1 font-normal normal-case tracking-normal">· {hint}</span>}</p>
      <ul className="divide-y rounded-xl border dark:divide-slate-700 dark:border-slate-700">
        {people.map(p => {
          const any = p.am || p.pm
          return (
            <li key={p.id} className="flex items-center gap-2 px-3 py-2">
              <button type="button" onClick={() => toggleAll(p.id)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${any ? 'border-brand bg-brand text-white' : 'border-slate-300 dark:border-slate-600'}`}>{any && <Check className="h-4 w-4" />}</span>
                <span className="min-w-0">
                  <span className="block truncate text-sm text-slate-800 dark:text-slate-100">{p.name}</span>
                  {p.note && <span className={`block truncate text-[11px] ${p.note.startsWith('On site at') || p.note.startsWith('On WO') ? 'text-amber-600' : 'text-slate-400'}`}>{p.note}</span>}
                </span>
              </button>
              <div className="flex shrink-0 overflow-hidden rounded-lg border text-xs dark:border-slate-600">
                <button type="button" onClick={() => setHalf(p.id, { am: !p.am })} className={`px-2.5 py-1.5 ${p.am ? 'bg-brand text-white' : 'text-slate-500'}`}>AM</button>
                <button type="button" onClick={() => setHalf(p.id, { pm: !p.pm })} className={`border-l px-2.5 py-1.5 dark:border-slate-600 ${p.pm ? 'bg-brand text-white' : 'text-slate-500'}`}>PM</button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

// ── Days on this job ─────────────────────────────────────────────────
export function JobDaysCard({ wo, canRecord, onRecord }: { wo: WorkOrder; canRecord: boolean; onRecord: () => void }) {
  const { data: days = [], isLoading } = useJobDays(wo.id)
  const { data: items = [] } = useWorkOrderItems(wo.id)
  const { data: directory = [] } = useStaffDirectory()
  const [all, setAll] = useState(false)
  const name = useMemo(() => new Map((directory as { id: string; employee_name: string }[]).map(s => [s.id, s.employee_name])), [directory])
  const itemById = useMemo(() => new Map(items.map(i => [i.id, i])), [items])
  const open = wo.status !== 'completed' && wo.status !== 'cancelled'
  const personDays = days.reduce((s, d) => s + d.job_day_people.reduce((t, p) => t + (Number(p.am) + Number(p.pm)) / 2, 0), 0)
  const shown = all ? days : days.slice(0, 5)
  return (
    <section className={card}>
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
        <div>
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Days on this job</h2>
          {days.length > 0 && <p className="text-[11px] text-slate-500">{days.length} day{days.length === 1 ? '' : 's'} recorded · {fmtDays(personDays)} of work · last {formatDate(days[0].work_date)}</p>}
        </div>
        {canRecord && open && <button onClick={onRecord} className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white"><CalendarCheck className="h-3.5 w-3.5" /> Record the day</button>}
      </div>
      {isLoading ? <p className="p-4 text-center text-sm text-slate-400">Loading…</p> : days.length === 0 ? (
        <p className="p-4 text-sm text-slate-500">No day recorded yet. At the end of each day on site, tick who came and how much got done — progress, the site's sign-in and this job's labour cost follow.</p>
      ) : (
        <>
          <ul className="divide-y dark:divide-slate-700">
            {shown.map(d => {
              const ours = d.job_day_people.filter(p => p.own)
              const cas = d.job_day_people.filter(p => !p.own)
              return (
                <li key={d.id} className="px-4 py-2.5">
                  <div className="flex items-baseline justify-between gap-2">
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{dayLabel(d.work_date)}</p>
                    <p className="shrink-0 text-[11px] text-slate-400">{d.recorded_by_name}</p>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    {d.job_day_people.length === 0 ? 'Nobody recorded' : [
                      ours.length ? `${ours.length} ours: ${ours.map(p => `${name.get(p.staff_id) ?? '…'}${p.am && p.pm ? '' : ` (${dayShare(p.am, p.pm)})`}`).join(', ')}` : '',
                      cas.length ? `${cas.length} casual` : '',
                    ].filter(Boolean).join(' · ')}
                  </p>
                  {d.job_day_parts.length > 0 && (
                    <p className="text-xs text-slate-500">Done: {d.job_day_parts.map(p => {
                      const i = itemById.get(p.work_order_item_id)
                      return i ? (i.quantity == null ? i.description : `${i.description} ${fmtQty(p.quantity)}${i.unit ? ` ${i.unit}` : ''}`) : ''
                    }).filter(Boolean).join(', ')}</p>
                  )}
                  {d.held_up && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Held up: {d.held_up}</p>}
                  {d.note && <p className="text-xs italic text-slate-500">{d.note}</p>}
                  {d.photo && <a href={d.photo} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-brand"><Camera className="h-3 w-3" /> Photo</a>}
                </li>
              )
            })}
          </ul>
          {days.length > 5 && <button onClick={() => setAll(a => !a)} className="w-full border-t py-2 text-xs font-medium text-brand dark:border-slate-700">{all ? 'Show fewer' : `Show all ${days.length}`}</button>}
        </>
      )}
    </section>
  )
}

// ── Every part done: close it ────────────────────────────────────────
export function FinishBanner({ wo, canUpdate }: { wo: WorkOrder; canUpdate: boolean }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const open = wo.status !== 'completed' && wo.status !== 'cancelled'
  if (!canUpdate || !open || Number(wo.current_progress_pct ?? 0) < 100) return null
  async function finish() {
    setBusy(true)
    const { data, error } = await supabase.rpc('finish_work_order', { p_wo: wo.id, p_status: 'completed', p_note: null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    const ended = Number(data ?? 0)
    toast(`Job closed${ended > 0 ? ` · ${ended} labour request${ended === 1 ? '' : 's'} ended` : ''}`, 'success')
    refreshJob(qc, wo.id)
    qc.invalidateQueries({ queryKey: ['work-order-open-labour', wo.id] })
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 dark:border-emerald-800 dark:bg-emerald-900/20">
      <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
      <p className="min-w-0 flex-1 text-sm text-emerald-800 dark:text-emerald-200"><b>Every part is done.</b> Close the job: its labour requests end and the crew is free for the next one.</p>
      <button onClick={finish} disabled={busy} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Closing…' : 'Close the job'}</button>
    </div>
  )
}

// ── What this job cost ───────────────────────────────────────────────
type CostRow = WorkOrderCostRow & {
  labor_cost_own?: number; labor_days_own?: number; labor_cost_casual_days?: number; labor_days_casual?: number
  labor_cost_recorded?: number; labor_cost_attendance?: number; materials_from_store?: number; materials_bought?: number
}

export function JobCostCard({ wo, cost }: { wo: WorkOrder; cost: CostRow | null | undefined }) {
  const { hasRole } = useAuth()
  const canSee = hasRole(...COST_ROLES)
  const { data: parts = [] } = useJobPartCosts(canSee ? wo.id : null)
  if (!canSee || !cost) return null
  const ownCost = Number(cost.labor_cost_own ?? 0)
  const ownDays = Number(cost.labor_days_own ?? 0)
  const requests = Number(cost.labor_cost_recorded ?? 0) + Number(cost.labor_cost_attendance ?? 0)
  const casualDays = Number(cost.labor_cost_casual_days ?? 0)
  const store = Number(cost.materials_from_store ?? 0)
  const bought = Number(cost.materials_bought ?? 0)
  const total = Number(cost.total_cost ?? 0)
  if (total <= 0) return null
  const myParts = parts.filter(p => p.work_order_id === wo.id && p.done_quantity > 0)
  const rows: { label: string; hint?: string; value: number }[] = [
    { label: 'Our staff', hint: ownDays ? `${fmtDays(ownDays)} at their salary` : undefined, value: ownCost },
    { label: 'Casual labour', hint: 'from its labour requests', value: requests },
    { label: 'Casual days on the job', hint: Number(cost.labor_days_casual ?? 0) ? `${fmtDays(Number(cost.labor_days_casual))} not on a labour request` : undefined, value: casualDays },
    { label: 'Materials from the store', value: store },
    { label: 'Materials bought for it', hint: 'arrived on site for its material requests', value: bought },
  ].filter(r => r.value > 0)
  return (
    <section className={card}>
      <div className="flex items-center justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
        <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">What this job cost</h2>
        <span className="text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(total)}</span>
      </div>
      <div className="px-4 py-3">
        <div className="mb-3 flex h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
          {rows.map((r, i) => <div key={r.label} style={{ width: `${(r.value / total) * 100}%` }} className={`${['bg-brand', 'bg-sky-400', 'bg-sky-300', 'bg-amber-400', 'bg-amber-300'][i]} ${i ? 'border-l-2 border-white dark:border-slate-800' : ''}`} />)}
        </div>
        <dl className="space-y-1 text-sm">
          {rows.map(r => (
            <div key={r.label} className="flex items-baseline justify-between gap-3">
              <dt className="text-slate-600 dark:text-slate-300">{r.label}{r.hint && <span className="ml-1.5 text-[11px] text-slate-400">{r.hint}</span>}</dt>
              <dd className="tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(r.value)}</dd>
            </div>
          ))}
        </dl>
      </div>
      {myParts.length > 0 && (
        <div className="border-t px-4 py-3 dark:border-slate-700">
          <div className="mb-1.5 flex items-baseline justify-between">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">Labour per unit done</h3>
            <Link to="/work-orders/unit-costs" className="text-xs font-medium text-brand">All jobs</Link>
          </div>
          <ul className="space-y-1 text-sm">
            {myParts.map(p => (
              <li key={p.item_id} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-slate-600 dark:text-slate-300">{p.description} <span className="text-[11px] text-slate-400">{fmtQty(p.done_quantity)} {p.unit ?? ''}</span></span>
                <span className="shrink-0 text-right tabular-nums">
                  <b className="text-slate-800 dark:text-slate-100">{p.cost_per_unit != null ? formatCurrency(p.cost_per_unit) : '—'}</b>
                  <span className="text-[11px] text-slate-400">{p.unit ? ` /${p.unit}` : ' each'}</span>
                  {p.sub_rate != null && <span className="block text-[11px] text-slate-500">subcontract ~{formatCurrency(p.sub_rate)}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}

// ── Materials for this job ───────────────────────────────────────────
export function JobMaterialsCard({ wo, canLink }: { wo: WorkOrder; canLink: boolean }) {
  const { hasRole } = useAuth()
  const isKeeper = hasRole(...STORE_ROLES)
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: lines = [], isLoading } = useJobMaterials(wo.id)
  const [mode, setMode] = useState<null | 'store' | 'link'>(null)
  const { data: linked = [] } = useQuery({
    queryKey: ['job-orders', wo.id],
    queryFn: async () => {
      // The job's requests, and requests split across jobs with a line charged to it (611).
      const { data: lineRows, error: lineErr } = await supabase.from('order_items').select('order_id').eq('work_order_id', wo.id)
      if (lineErr) throw lineErr
      const splitIds = [...new Set((lineRows ?? []).map(r => r.order_id as string))]
      let q = supabase.from('orders').select('id, request_code, order_name, status, order_date')
      q = splitIds.length ? q.or(`work_order_id.eq.${wo.id},id.in.(${splitIds.join(',')})`) : q.eq('work_order_id', wo.id)
      const { data, error } = await q.order('order_date', { ascending: false })
      if (error) throw error
      return (data ?? []) as { id: string; request_code: string | null; order_name: string; status: string; order_date: string | null }[]
    },
  })
  const total = lines.reduce((s, l) => s + Number(l.amount ?? 0), 0)
  const open = wo.status !== 'cancelled'

  async function unlink(orderId: string) {
    const { error } = await supabase.rpc('unlink_order_from_job', { p_order: orderId, p_wo: wo.id })
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['job-orders', wo.id] })
    refreshJob(qc, wo.id)
  }

  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
        <div>
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Materials for this job</h2>
          {lines.length > 0 && <p className="text-[11px] text-slate-500">{lines.length} line{lines.length === 1 ? '' : 's'} · {formatCurrency(total)}</p>}
        </div>
        {open && (
          <div className="flex flex-wrap gap-2">
            {isKeeper && <button onClick={() => setMode('store')} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold text-brand dark:border-slate-600"><Package className="h-3.5 w-3.5" /> Give out from the store</button>}
            {canLink && <button onClick={() => setMode('link')} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold text-brand dark:border-slate-600"><Link2 className="h-3.5 w-3.5" /> Link a material request</button>}
            {canLink && <Link to={`/purchase-requests/new?project_id=${wo.project_id}&work_order=${wo.id}`} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold text-brand dark:border-slate-600"><Plus className="h-3.5 w-3.5" /> Raise a request for it</Link>}
          </div>
        )}
      </div>
      {linked.length > 0 && (
        <div className="flex flex-wrap gap-1.5 border-b px-4 py-2 dark:border-slate-700">
          {linked.map(o => (
            <span key={o.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pl-2.5 pr-1 text-xs text-slate-600 dark:bg-slate-700 dark:text-slate-300">
              <Link to={`/purchase-requests/${o.id}`} className="hover:underline">{o.request_code ?? o.order_name}</Link>
              {canLink && <button onClick={() => unlink(o.id)} aria-label={`Unlink ${o.request_code ?? o.order_name}`} className="rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-red-500 dark:hover:bg-slate-600"><X className="h-3 w-3" /></button>}
            </span>
          ))}
        </div>
      )}
      {isLoading ? <p className="p-4 text-center text-sm text-slate-400">Loading…</p> : lines.length === 0 ? (
        <p className="p-4 text-sm text-slate-500">Nothing counted on this job yet. Link the material requests raised for it — what arrives on site for them counts here — or give out stock from the store to the job.</p>
      ) : (
        <ul className="divide-y dark:divide-slate-700">
          {lines.map(l => (
            <li key={`${l.source}-${l.ref_id}-${l.item_name}-${l.work_date}`} className="flex items-center gap-3 px-4 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-slate-800 dark:text-slate-100">{l.item_name ?? 'Item'}</p>
                <p className="text-[11px] text-slate-500">{fmtQty(l.quantity)} {l.unit ?? ''} · {l.source === 'store' ? 'from the store' : `bought · ${l.ref ?? ''}`}{l.work_date ? ` · ${formatDate(l.work_date)}` : ''}</p>
              </div>
              <span className="shrink-0 text-sm tabular-nums text-slate-700 dark:text-slate-200">{formatCurrency(l.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {mode === 'store' && <StoreIssueSheet wo={wo} onClose={() => setMode(null)} />}
      {mode === 'link' && <LinkRequestSheet wo={wo} linkedIds={linked.map(o => o.id)} onClose={() => setMode(null)} />}
    </section>
  )
}

interface IssueLine { id: string; name: string; unit: string; have: number; qty: string }

function StoreIssueSheet({ wo, onClose }: { wo: WorkOrder; onClose: () => void }) {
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
  const ready = lines.length > 0 && lines.every(l => Number(l.qty) > 0 && Number(l.qty) <= l.have)
  async function submit() {
    setSaving(true)
    const { data, error } = await supabase.rpc('issue_stock_to_job', {
      p_wo: wo.id, p_lines: lines.map(l => ({ stock_item_id: l.id, quantity: Number(l.qty) })),
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    for (const k of ['stock-levels', 'stock-items', 'stock-catalog', 'stock-issues']) qc.invalidateQueries({ queryKey: [k] })
    refreshJob(qc, wo.id)
    toast(`${data} item${data === 1 ? '' : 's'} given out to this job`, 'success')
    onClose()
  }
  return (
    <Sheet title="Give out from the store" sub="Costed at the item's average price and counted on this job." onClose={onClose}>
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

function LinkRequestSheet({ wo, linkedIds, onClose }: { wo: WorkOrder; linkedIds: string[]; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [pick, setPick] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const { data: orders = [] } = useQuery({
    queryKey: ['project-open-orders-for-job', wo.project_id],
    queryFn: async () => {
      const { data, error } = await supabase.from('orders').select('id, request_code, order_name, order_date, status, work_order_id')
        .eq('project_id', wo.project_id).is('work_order_id', null).eq('for_stock', false).or('is_archived.is.null,is_archived.eq.false')
        .order('order_date', { ascending: false }).limit(200)
      if (error) throw error
      return (data ?? []) as { id: string; request_code: string | null; order_name: string; order_date: string | null; status: string }[]
    },
  })
  const options = useMemo(() => orders.filter(o => !linkedIds.includes(o.id))
    .map(o => ({ id: o.id, label: `${o.request_code ? `${o.request_code} · ` : ''}${o.order_name}`, sub: `${o.order_date ? formatDate(o.order_date) : ''} · ${o.status}` })), [orders, linkedIds])
  async function link() {
    if (!pick) return
    setSaving(true)
    const { error } = await supabase.rpc('link_order_to_job', { p_order: pick, p_wo: wo.id })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['job-orders', wo.id] })
    qc.invalidateQueries({ queryKey: ['project-open-orders-for-job', wo.project_id] })
    refreshJob(qc, wo.id)
    toast('Linked — what arrives on site for it counts on this job', 'success')
    onClose()
  }
  return (
    <Sheet title="Link a material request" sub="Requests on this project not yet tied to a job." onClose={onClose}>
      <SearchableSelect value={pick} onChange={setPick} options={options} placeholder={options.length ? 'Find the request…' : 'No unlinked requests on this project'} />
      <button onClick={link} disabled={!pick || saving} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50"><Link2 className="h-4 w-4" /> {saving ? 'Linking…' : 'Link to this job'}</button>
    </Sheet>
  )
}

function Sheet({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl dark:bg-slate-800 sm:rounded-2xl" onClick={e => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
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
