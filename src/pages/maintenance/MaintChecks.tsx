import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { fieldCls } from '@/lib/formStyles'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import {
  everyLabel, maintCard, refreshMaint, tradeOf, useMaintCheckRuns, useMaintChecks, useMaintMachines, useMaintPlaces,
  type MaintCheck, type Trade,
} from '@/lib/maintenance'
import { Empty, Label, Sheet, TradePicker } from './MaintParts'
import { AlertOctagon, Check, ClipboardCheck, History, Pencil, Plus, Trash2, X } from 'lucide-react'

// Starting lists, so a check isn't typed from nothing. Edit them freely.
const STARTERS: { title: string; trade: Trade; every_n: number; every_unit: 'day' | 'week' | 'month'; items: string[] }[] = [
  { title: 'Weekly: boards, earthing and leads', trade: 'electrical', every_n: 1, every_unit: 'week', items: [
    'Main board: no heat, smell or burn marks', 'Breakers and RCD trip-test (test button)', 'Earthing link tight and not rusted',
    'Extension leads and plugs not cut or taped', 'Lights working; no bare wires', 'Emergency stop buttons on machines work'] },
  { title: 'Monthly: generator', trade: 'electrical', every_n: 1, every_unit: 'month', items: [
    'Run it 15 minutes on load', 'Oil and coolant level', 'Battery terminals clean and tight', 'Fuel level and no leaks', 'Change-over switch works'] },
  { title: 'Monthly: machine electrics (CNC, saws, compressor)', trade: 'electrical', every_n: 1, every_unit: 'month', items: [
    'Supply cable not damaged', 'Motor not overheating; no burning smell', 'Switches and stops work', 'Dust cleaned from motors and panels'] },
  { title: 'Weekly: compressor', trade: 'mechanical', every_n: 1, every_unit: 'week', items: [
    'Drain water from the tank', 'No air leaks on hoses and fittings', 'Belt tension and guard in place', 'Pressure switch cuts out at the set pressure'] },
]

export function ChecksTab({ manager }: { manager: boolean }) {
  const { data: checks = [], isLoading } = useMaintChecks()
  const [edit, setEdit] = useState<MaintCheck | 'new' | null>(null)
  const [run, setRun] = useState<MaintCheck | null>(null)
  const [history, setHistory] = useState<MaintCheck | null>(null)
  const active = checks.filter(c => c.active)
  const paused = checks.filter(c => !c.active)
  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500">Short lists that repeat. Ticking one off moves it to its next date; anything not ok becomes a repair job.</p>
        {manager && <button onClick={() => setEdit('new')} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"><Plus className="h-4 w-4" /> New check</button>}
      </div>
      {active.length === 0 ? <Empty>{manager ? 'No planned checks yet. Add one — there are ready lists for boards, the generator and machines.' : 'No planned checks yet.'}</Empty> : (
        <ul className={`${maintCard} divide-y dark:divide-slate-700`}>
          {active.map(c => {
            const late = c.days_to_due < 0, due = c.days_to_due <= 0
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="text-lg" title={tradeOf(c.trade).label}>{tradeOf(c.trade).emoji}</span>
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-800 dark:text-slate-100">{c.title}</p>
                  <p className="text-xs text-slate-500">
                    {everyLabel(c.every_n, c.every_unit)} · {c.items.length} thing{c.items.length === 1 ? "" : "s"}{c.place_name ? ` · ${c.place_name}` : ''}{c.machine_name ? ` · ${c.machine_code} ${c.machine_name}` : ''}
                    {' · '}{c.assigned_name ?? 'the trade’s people'}
                  </p>
                  {c.last_run_date && <p className="text-[11px] text-slate-400">Last done {formatDate(c.last_run_date)}{c.last_done_by ? ` by ${c.last_done_by}` : ''}{c.last_failed ? ` · ${c.last_failed} not ok` : ' · all ok'}</p>}
                </div>
                <div className="flex items-center gap-2">
                  {late ? <Pill tone="red">{-c.days_to_due} day{c.days_to_due === -1 ? '' : 's'} late</Pill>
                    : due ? <Pill tone="amber">Due today</Pill>
                    : <span className="text-xs text-slate-500">Next {formatDate(c.next_due)}</span>}
                  <button onClick={() => setRun(c)} className={`rounded-md px-3 py-1.5 text-xs font-semibold ${due ? 'bg-brand text-white' : 'border text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{due ? 'Do it' : 'Do it now'}</button>
                  {c.last_run_date && <button onClick={() => setHistory(c)} aria-label="History" title="Past runs" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><History className="h-4 w-4" /></button>}
                  {manager && <button onClick={() => setEdit(c)} aria-label="Edit" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><Pencil className="h-4 w-4" /></button>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {manager && paused.length > 0 && (
        <details className="text-sm text-slate-500"><summary className="cursor-pointer">{paused.length} paused</summary>
          <ul className="mt-2 space-y-1">{paused.map(c => <li key={c.id}><button onClick={() => setEdit(c)} className="hover:underline">{c.title}</button></li>)}</ul>
        </details>
      )}
      {edit && <CheckEditSheet check={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {run && <CheckRunSheet check={run} onClose={() => setRun(null)} />}
      {history && <CheckHistorySheet check={history} onClose={() => setHistory(null)} />}
    </div>
  )
}

type Answer = { ok: boolean | null; note: string; stops: boolean }

export function CheckRunSheet({ check, onClose }: { check: MaintCheck; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [answers, setAnswers] = useState<Answer[]>(() => check.items.map(() => ({ ok: null, note: '', stops: false })))
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const set = (i: number, a: Partial<Answer>) => setAnswers(xs => xs.map((x, j) => j === i ? { ...x, ...a } : x))
  const ready = answers.every(a => a.ok === true || (a.ok === false && a.note.trim()))
  const bad = answers.filter(a => a.ok === false).length

  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_record_check', {
      p_check: check.id, p_note: note.trim() || null,
      p_results: check.items.map((item, i) => ({ item, ok: answers[i].ok, note: answers[i].note.trim() || undefined, stops: answers[i].stops || undefined })),
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    qc.invalidateQueries({ queryKey: ['maint-check-runs', check.id] })
    const r = data as { jobs: number; next_due: string }
    toast(r.jobs ? `Done. ${r.jobs} repair job${r.jobs === 1 ? '' : 's'} added; next check ${formatDate(r.next_due)}` : `All ok. Next check ${formatDate(r.next_due)}`, 'success')
    onClose()
  }

  return (
    <Sheet title={check.title} sub={`${check.place_name ?? ''}${check.machine_name ? ` · ${check.machine_name}` : ''} — tick each line`} onClose={onClose}>
      <button onClick={() => setAnswers(xs => xs.map(x => x.ok === null ? { ...x, ok: true } : x))} className="mb-2 text-xs font-medium text-blue-600 hover:underline">The rest are all ok</button>
      <ul className="space-y-2">
        {check.items.map((item, i) => {
          const a = answers[i]
          return (
            <li key={i} className={`rounded-lg border p-2.5 dark:border-slate-700 ${a.ok === false ? 'border-red-300 bg-red-50/50 dark:border-red-800 dark:bg-red-900/10' : ''}`}>
              <div className="flex items-center gap-2">
                <p className="min-w-0 flex-1 text-sm text-slate-800 dark:text-slate-100">{item}</p>
                <button onClick={() => set(i, { ok: true })} aria-label={`${item}: ok`} className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${a.ok === true ? 'bg-emerald-600 text-white' : 'border text-slate-500 dark:border-slate-600'}`}><Check className="h-3.5 w-3.5" /></button>
                <button onClick={() => set(i, { ok: false })} aria-label={`${item}: not ok`} className={`rounded-md px-2.5 py-1.5 text-xs font-semibold ${a.ok === false ? 'bg-red-600 text-white' : 'border text-slate-500 dark:border-slate-600'}`}><X className="h-3.5 w-3.5" /></button>
              </div>
              {a.ok === false && (
                <div className="mt-2 space-y-1.5">
                  <input value={a.note} onChange={e => set(i, { note: e.target.value })} placeholder="What's wrong?" className={fieldCls} autoFocus />
                  <label className="flex items-center gap-2 text-xs text-red-700 dark:text-red-300">
                    <input type="checkbox" checked={a.stops} onChange={e => set(i, { stops: e.target.checked })} /> <AlertOctagon className="h-3.5 w-3.5" /> It stops work (urgent)
                  </label>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      <label className="mt-3 block"><Label hint="(optional)">Note</Label><input value={note} onChange={e => setNote(e.target.value)} className={fieldCls} /></label>
      <button onClick={save} disabled={!ready || saving} className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">
        <ClipboardCheck className="h-4 w-4" /> {saving ? 'Saving…' : bad ? `Save — ${bad} repair job${bad === 1 ? '' : 's'}` : 'Save — all ok'}
      </button>
    </Sheet>
  )
}

function CheckHistorySheet({ check, onClose }: { check: MaintCheck; onClose: () => void }) {
  const { data: runs = [], isLoading } = useMaintCheckRuns(check.id)
  const { data: directory = [] } = useStaffDirectory()
  const name = (id: string | null) => directory.find(d => d.id === id)?.employee_name ?? '—'
  return (
    <Sheet title={check.title} sub="The last 12 times it was done" onClose={onClose}>
      {isLoading ? <p className="py-6 text-center text-sm text-slate-400">Loading…</p> : (
        <ul className="space-y-2">
          {runs.map(r => {
            const bad = r.results.filter(x => !x.ok)
            return (
              <li key={r.id} className="rounded-lg border px-3 py-2 text-sm dark:border-slate-700">
                <p className="font-medium text-slate-700 dark:text-slate-200">{formatDate(r.run_date)} · {name(r.done_by_staff_id)} · {bad.length ? <span className="text-red-600">{bad.length} not ok</span> : <span className="text-emerald-600">all ok</span>}</p>
                {bad.map((b, i) => <p key={i} className="text-xs text-red-700 dark:text-red-300">✗ {b.item}{b.note ? `: ${b.note}` : ''}</p>)}
                {r.note && <p className="text-xs text-slate-500">{r.note}</p>}
              </li>
            )
          })}
        </ul>
      )}
    </Sheet>
  )
}

function CheckEditSheet({ check, onClose }: { check: MaintCheck | null; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: places = [] } = useMaintPlaces()
  const { data: machines = [] } = useMaintMachines()
  const { data: directory = [] } = useStaffDirectory()
  const [today] = useState(() => new Date().toISOString().slice(0, 10))
  const [f, setF] = useState(() => ({
    title: check?.title ?? '', trade: (check?.trade ?? 'electrical') as Trade, property: check?.property_id ?? '', machine: check?.machine_id ?? '',
    every_n: String(check?.every_n ?? 1), every_unit: check?.every_unit ?? 'week', staff: check?.assigned_staff_id ?? '',
    next_due: check?.next_due ?? today, active: check?.active ?? true, items: check?.items ?? [''],
  }))
  const [saving, setSaving] = useState(false)
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }))
  const items = f.items.map(s => s.trim()).filter(Boolean)
  const ready = f.title.trim() && items.length > 0 && Number(f.every_n) >= 1

  async function save() {
    setSaving(true)
    const { error } = await supabase.rpc('maint_save_check', { p: { ...f, id: check?.id ?? null, items, every_n: Number(f.every_n) } })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast(check ? 'Check saved' : 'Check added', 'success')
    onClose()
  }

  return (
    <Sheet title={check ? 'Edit the check' : 'New planned check'} onClose={onClose} wide>
      {!check && (
        <div className="mb-3">
          <Label>Start from a ready list</Label>
          <div className="flex flex-wrap gap-1.5">
            {STARTERS.map(s => (
              <button key={s.title} type="button" onClick={() => set({ title: s.title, trade: s.trade, every_n: String(s.every_n), every_unit: s.every_unit, items: [...s.items] })}
                className="rounded-full border px-2.5 py-1 text-xs text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300">{tradeOf(s.trade).emoji} {s.title}</button>
            ))}
          </div>
        </div>
      )}
      <div className="space-y-3">
        <label className="block"><Label>Name</Label><input value={f.title} onChange={e => set({ title: e.target.value })} className={fieldCls} /></label>
        <div><Label>Trade</Label><TradePicker value={f.trade} onChange={t => set({ trade: t })} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block"><Label>Place</Label>
            <select value={f.property} onChange={e => set({ property: e.target.value })} className={fieldCls}>
              <option value="">Any / not one place</option>{places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label className="block"><Label hint="(optional)">Machine</Label>
            <select value={f.machine} onChange={e => set({ machine: e.target.value })} className={fieldCls}>
              <option value="">Not one machine</option>{machines.filter(m => m.status !== 'retired').map(m => <option key={m.id} value={m.id}>{m.code} · {m.name}</option>)}
            </select>
          </label>
          <div><Label>How often</Label>
            <div className="flex gap-2">
              <span className="self-center text-sm text-slate-500">Every</span>
              <input inputMode="numeric" value={f.every_n} onChange={e => set({ every_n: e.target.value.replace(/\D/g, '') })} className={`${fieldCls} w-16`} aria-label="Every how many" />
              <select value={f.every_unit} onChange={e => set({ every_unit: e.target.value as 'day' | 'week' | 'month' })} className={fieldCls} aria-label="Days, weeks or months">
                <option value="day">day(s)</option><option value="week">week(s)</option><option value="month">month(s)</option>
              </select>
            </div>
          </div>
          <label className="block"><Label>Next due</Label><input type="date" value={f.next_due} onChange={e => set({ next_due: e.target.value })} className={fieldCls} /></label>
          <label className="block sm:col-span-2"><Label hint="(empty: anyone of the trade)">Who does it</Label>
            <select value={f.staff} onChange={e => set({ staff: e.target.value })} className={fieldCls}>
              <option value="">The trade’s people</option>{directory.map(d => <option key={d.id} value={d.id}>{d.employee_name}{d.role ? ` · ${d.role}` : ''}</option>)}
            </select>
          </label>
        </div>
        <div>
          <Label>Things to check</Label>
          <ul className="space-y-1.5">
            {f.items.map((it, i) => (
              <li key={i} className="flex gap-1.5">
                <input value={it} onChange={e => set({ items: f.items.map((x, j) => j === i ? e.target.value : x) })} placeholder="e.g. Earthing link tight" className={fieldCls} aria-label={`Line ${i + 1}`} />
                <button onClick={() => set({ items: f.items.filter((_, j) => j !== i) })} aria-label="Remove line" className="rounded p-2 text-slate-400 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
          <button onClick={() => set({ items: [...f.items, ''] })} className="mt-1.5 text-xs font-medium text-blue-600 hover:underline">+ Add a line</button>
        </div>
        {check && <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300"><input type="checkbox" checked={f.active} onChange={e => set({ active: e.target.checked })} /> In use (untick to pause it)</label>}
        <button onClick={save} disabled={!ready || saving} className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </Sheet>
  )
}
