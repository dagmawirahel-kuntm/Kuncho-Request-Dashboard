import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { fieldCls } from '@/lib/formStyles'
import { formatCurrency, formatDate } from '@/lib/utils'
import { FactList, Pill } from '@/components/record/Record'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import {
  CONDITION, JOB_STATUS, machineLine, maintCard, refreshMaint, tradeOf, useKeepsMachines, useMachinePurchase, useMaintJobs, useMaintMachines, useMaintPlaces, useToolLoans,
  type MachineCondition, type MaintMachine, type Trade,
} from '@/lib/maintenance'
import type { DeliveryPhoto } from '@/types/database'
import { Empty, Label, ReportSheet, Sheet, TradePicker } from './MaintParts'
import { SendSheet } from './MaintGarage'
import { ConditionPicker, GiveToolSheet, ReturnToolSheet } from './MaintTools'
import { AlertOctagon, HandHelping, Megaphone, Pencil, Plus, Search, Undo2, Wrench } from 'lucide-react'

const STATUS: Record<MaintMachine['status'], string> = { in_use: 'In use', stored: 'Stored', retired: 'Retired' }
type Show = 'machines' | 'tools' | 'repair' | 'garage' | 'out' | 'check'

export function MachinesTab() {
  const { data: machines = [], isLoading } = useMaintMachines()
  const { data: keeps = false } = useKeepsMachines()
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [showRetired, setShowRetired] = useState(false)
  const [edit, setEdit] = useState<MaintMachine | 'new' | null>(null)
  const [report, setReport] = useState<MaintMachine | null>(null)
  const [give, setGive] = useState<MaintMachine | null>(null)
  const [back, setBack] = useState<MaintMachine | null>(null)
  const [send, setSend] = useState<MaintMachine | null>(null)
  const show = (params.get('show') as Show) || 'machines'
  const setParam = (k: string, v: string | null) => setParams(p => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  const open = machines.find(m => m.id === params.get('m')) ?? null

  const live = useMemo(() => machines.filter(m => showRetired || m.status !== 'retired'), [machines, showRetired])
  const is: Record<Show, (m: MaintMachine) => boolean> = {
    machines: m => !m.is_tool, tools: m => m.is_tool, repair: m => m.open_jobs > 0, garage: m => !!m.garage_trip_id, out: m => !!m.holder_staff_id, check: m => !!m.to_check,
  }
  const chips: { key: Show; label: string }[] = [
    { key: 'machines', label: 'Machines' }, { key: 'tools', label: 'Hand tools' }, { key: 'repair', label: 'To repair' }, { key: 'garage', label: 'At a garage' },
    { key: 'out', label: 'Given out' }, { key: 'check', label: 'Details to check' },
  ]
  // A search looks through everything, whichever chip is on.
  const s = q.trim().toLowerCase()
  const list = live.filter(m => s
    ? [m.code, m.name, m.kind, m.make, m.model, m.place_name, m.serial_number, m.holder_name, m.garage_name].some(x => x?.toLowerCase().includes(s))
    : is[show](m))
  const groups = (() => {
    const by = new Map<string, MaintMachine[]>()
    for (const m of list) { const k = m.kind ?? 'Other'; by.set(k, [...(by.get(k) ?? []), m]) }
    return [...by.entries()].sort((a, b) => Number(b[0] === 'Workshop machine') - Number(a[0] === 'Workshop machine') || a[0].localeCompare(b[0]))
  })()

  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find by name, code, serial or who has it" className={`${fieldCls} pl-8`} />
        </div>
        {keeps && <button onClick={() => setEdit('new')} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"><Plus className="h-4 w-4" /> Add</button>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {chips.map(c => {
          const n = live.filter(is[c.key]).length
          return (
            <button key={c.key} onClick={() => { setQ(''); setParam('show', c.key) }}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${!s && show === c.key ? 'border-brand bg-brand text-white' : 'bg-white text-slate-600 hover:border-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
              {c.label} <span className="tabular-nums opacity-70">{n}</span>
            </button>
          )
        })}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-500"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} /> Show retired</label>
      </div>

      {list.length === 0 ? <Empty>{s ? 'Nothing matches.' : show === 'out' ? 'No tool is given out.' : show === 'garage' ? 'Nothing is at a garage.' : show === 'repair' ? 'Nothing waiting for a repair.' : show === 'check' ? 'Every machine has its details.' : 'Nothing listed yet.'}</Empty>
        : groups.map(([kind, items]) => (
          <section key={kind}>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{kind} <span className="font-normal tabular-nums">{items.length}</span></h3>
            <ul className={`${maintCard} divide-y overflow-hidden dark:divide-slate-700`}>
              {items.map(m => (
                <li key={m.id} className="flex items-center gap-2 pr-2.5">
                  <button onClick={() => setParam('m', m.id)} className="flex min-w-0 flex-1 items-center gap-2.5 py-2.5 pl-3 text-left hover:bg-slate-50 dark:hover:bg-slate-700/40">
                    {m.photos[0] ? <img src={m.photos[0].url} alt="" className="h-10 w-10 flex-none rounded-md object-cover" />
                      : <span className="flex h-10 w-10 flex-none items-center justify-center rounded-md bg-slate-100 text-lg dark:bg-slate-700">{tradeOf(m.trade).emoji}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{m.name}</span>
                      <span className="block truncate text-xs text-slate-500">{[m.code, machineLine(m)].filter(Boolean).join(' · ')}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-1.5 empty:hidden">
                        {m.is_down ? <Pill tone="red" icon={AlertOctagon}>Stopped</Pill> : m.open_jobs > 0 && !m.garage_trip_id && <Pill tone="amber">To repair</Pill>}
                        {m.status !== 'in_use' && <Pill tone="slate">{STATUS[m.status]}</Pill>}
                        {m.garage_name && <Pill tone={garageLate(m) ? 'red' : 'blue'} icon={Wrench}>At {m.garage_name}{garageLate(m) ? ' · late' : ''}</Pill>}
                        {m.holder_name && <Pill tone={late(m) ? 'red' : 'blue'}>With {m.holder_name}{late(m) ? ' · late' : ''}</Pill>}
                        {show === 'check' && m.to_check && <span className="text-xs text-amber-700 dark:text-amber-400">{m.to_check}</span>}
                      </span>
                    </span>
                  </button>
                  {m.garage_trip_id ? <Link to="/maintenance?tab=garage" className={rowBtn}><Wrench className="h-3.5 w-3.5" /> Trip</Link> : m.is_tool && keeps && m.status !== 'retired' ? (
                    m.holder_staff_id
                      ? <button onClick={() => setBack(m)} className={rowBtn}><Undo2 className="h-3.5 w-3.5" /> Return</button>
                      : <button onClick={() => setGive(m)} className={rowBtn}><HandHelping className="h-3.5 w-3.5" /> Give</button>
                  ) : <button onClick={() => setReport(m)} className={rowBtn}><Megaphone className="h-3.5 w-3.5" /> Fault</button>}
                </li>
              ))}
            </ul>
          </section>
        ))}
      {open && !edit && !report && !give && !back && !send && (
        <MachineSheet machine={open} keeps={keeps} onClose={() => setParam('m', null)} onEdit={() => setEdit(open)} onReport={() => setReport(open)} onGive={() => setGive(open)} onReturn={() => setBack(open)} onGarage={() => setSend(open)} />
      )}
      {edit && <MachineEditSheet machine={edit === 'new' ? null : edit} tool={show === 'tools'} onClose={() => setEdit(null)} />}
      {report && <ReportSheet machineId={report.id} propertyId={report.property_id ?? undefined} onClose={() => setReport(null)} />}
      {give && <GiveToolSheet machine={give} onClose={() => setGive(null)} />}
      {send && <SendSheet machine={send} onClose={() => setSend(null)} />}
      {back && <ReturnToolSheet machine={back} onClose={() => setBack(null)} />}
    </div>
  )
}

const rowBtn = 'inline-flex flex-none items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300'
const late = (m: MaintMachine) => !!m.held_due && m.held_due < new Date().toISOString().slice(0, 10)

const garageLate = (m: MaintMachine) => !!m.garage_due && m.garage_due < new Date().toISOString().slice(0, 10)

function MachineSheet({ machine: m, keeps, onClose, onEdit, onReport, onGive, onReturn, onGarage }: {
  machine: MaintMachine; keeps: boolean; onClose: () => void; onEdit: () => void; onReport: () => void; onGive: () => void; onReturn: () => void; onGarage: () => void
}) {
  const { data: jobs = [] } = useMaintJobs()
  const { data: loans = [] } = useToolLoans(m.is_tool ? m.id : undefined)
  const { data: bought } = useMachinePurchase(m.id)
  const { data: people = [] } = useStaffDirectory()
  const nameOf = (id: string) => people.find(p => p.id === id)?.employee_name ?? 'Someone'
  const mine = jobs.filter(j => j.machine_id === m.id)
  const facts = [
    { label: 'Make and model', value: [m.make, m.model].filter(Boolean).join(' ') || '—' },
    { label: 'Serial number', value: m.serial_number ?? '—' },
    ...(m.spec ? [{ label: 'Power or size', value: m.spec }] : []),
    { label: 'Condition', value: m.condition ? CONDITION[m.condition].label : '—' },
    { label: 'Where', value: m.garage_name ? `At ${m.garage_name} since ${formatDate(m.garage_since!)}` : m.holder_name ? `With ${m.holder_name}${m.held_project_name ? `, ${m.held_project_name}` : ''}` : [m.place_name, m.location_note].filter(Boolean).join(' · ') || '—' },
    ...(m.garage_due ? [{ label: 'Back by', value: formatDate(m.garage_due), tone: garageLate(m) ? 'red' as const : undefined }] : []),
    ...(m.held_due ? [{ label: 'Back by', value: formatDate(m.held_due), tone: late(m) ? 'red' as const : undefined }] : []),
    ...(m.purchase_date || bought ? [{ label: 'Bought', value: formatDate(m.purchase_date ?? bought!.received_on), hint: bought ? `${bought.supplier ?? ''} · ${bought.bundle_code}` : undefined }] : []),
    ...(bought?.unit_price != null ? [{ label: 'Price before VAT', value: formatCurrency(bought.unit_price) }] : []),
    ...(m.next_check ? [{ label: 'Next check', value: formatDate(m.next_check) }] : []),
  ]
  const btn = 'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-2.5 text-sm font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200'
  return (
    <Sheet title={m.name} sub={`${m.code}${m.kind && m.kind !== m.name ? ` · ${m.kind}` : ''}`} onClose={onClose}>
      <div className="space-y-4">
        {m.to_check && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200"><b>To check:</b> {m.to_check}</p>}
        <div className="flex flex-wrap gap-2">
          {m.is_tool && keeps && m.status !== 'retired' && !m.garage_trip_id && (m.holder_staff_id
            ? <button onClick={onReturn} className={btn}><Undo2 className="h-4 w-4" /> Return</button>
            : <button onClick={onGive} className={btn}><HandHelping className="h-4 w-4" /> Give out</button>)}
          <button onClick={onReport} className={btn}><Megaphone className="h-4 w-4" /> Fault</button>
          {m.garage_trip_id ? <Link to="/maintenance?tab=garage" className={btn}><Wrench className="h-4 w-4" /> Garage trip</Link>
            : keeps && m.status !== 'retired' && <button onClick={onGarage} className={btn}><Wrench className="h-4 w-4" /> Garage</button>}
          {keeps && <button onClick={onEdit} className={btn}><Pencil className="h-4 w-4" /> Edit</button>}
        </div>
        {m.photos.length > 0 && <div className="flex gap-2 overflow-x-auto">{m.photos.map(p => <a key={p.url} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.name ?? ''} className="h-20 w-20 rounded-md object-cover" /></a>)}</div>}
        <FactList facts={facts} />
        {m.notes && <p className="whitespace-pre-line text-xs text-slate-500">{m.notes}</p>}
        <div>
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Repairs{m.down_hours_12m > 0 ? ` · stopped ${Math.round(m.down_hours_12m)} h in 12 months` : ''}</p>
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
        </div>
        {m.is_tool && (
          <div>
            <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">Who had it</p>
            {loans.length === 0 ? <p className="text-sm text-slate-500">Not given to anyone yet.</p> : (
              <ul className="divide-y rounded-lg border text-sm dark:divide-slate-700 dark:border-slate-700">
                {loans.map(l => (
                  <li key={l.id} className="px-3 py-2">
                    <p className="font-medium text-slate-800 dark:text-slate-100">{nameOf(l.staff_id)}</p>
                    <p className="text-xs text-slate-500">{formatDate(l.given_at)} to {l.returned_at ? formatDate(l.returned_at) : 'now'}{l.condition_in ? ` · came back ${CONDITION[l.condition_in].label.toLowerCase()}` : ''}{l.return_note ? ` · ${l.return_note}` : ''}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Sheet>
  )
}

function MachineEditSheet({ machine, tool, onClose }: { machine: MaintMachine | null; tool: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: places = [] } = useMaintPlaces()
  const { data: all = [] } = useMaintMachines()
  const kinds = [...new Set(all.map(m => m.kind).filter((k): k is string => !!k))].sort()
  const [f, setF] = useState(() => ({
    name: machine?.name ?? '', trade: (machine?.trade ?? 'electrical') as Trade, property: machine?.property_id ?? '', location: machine?.location_note ?? '',
    make: machine?.make ?? '', model: machine?.model ?? '', serial_number: machine?.serial_number ?? '', status: machine?.status ?? 'in_use',
    notes: machine?.notes ?? '', photos: (machine?.photos ?? []) as DeliveryPhoto[],
    is_tool: machine?.is_tool ?? tool, kind: machine?.kind ?? '', spec: machine?.spec ?? '', condition: (machine?.condition ?? '') as MachineCondition | '',
    purchase_date: machine?.purchase_date ?? '', to_check: machine?.to_check ?? '',
  }))
  const [saving, setSaving] = useState(false)
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }))
  async function save() {
    setSaving(true)
    const { error } = await supabase.rpc('maint_save_machine', { p: { ...f, id: machine?.id ?? null } })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast(machine ? 'Saved' : 'Added to the list', 'success')
    onClose()
  }
  return (
    <Sheet title={machine ? `Edit ${machine.code}` : 'Add a machine or tool'} onClose={onClose} wide>
      <div className="space-y-3">
        {machine?.to_check && f.to_check && (
          <div className="flex items-start justify-between gap-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
            <span><b>To check:</b> {f.to_check}</span>
            <button type="button" onClick={() => set({ to_check: '' })} className="flex-none font-semibold underline">Checked</button>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2">
          {([[false, 'Machine', 'Stays in one place'], [true, 'Hand tool', 'Given out to people']] as const).map(([v, l, h]) => (
            <button key={l} type="button" onClick={() => set({ is_tool: v })}
              className={`rounded-lg border px-3 py-2 text-left text-sm font-medium ${f.is_tool === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
              {l}<span className="block text-xs font-normal text-slate-500">{h}</span>
            </button>
          ))}
        </div>
        <label className="block"><Label>Name</Label><input value={f.name} onChange={e => set({ name: e.target.value })} placeholder="e.g. CNC router, Generator 60 kVA, Main board — paint room" className={fieldCls} autoFocus /></label>
        <label className="block"><Label hint="(what it is listed under)">Kind</Label><input value={f.kind} onChange={e => set({ kind: e.target.value })} list="machine-kinds" placeholder="e.g. Drill, Compressor" className={fieldCls} /><datalist id="machine-kinds">{kinds.map(k => <option key={k} value={k} />)}</datalist></label>
        <div><Label>Condition</Label><ConditionPicker value={f.condition} onChange={c => set({ condition: c })} /></div>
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
          <label className="block"><Label hint="(optional)">Power or size</Label><input value={f.spec} onChange={e => set({ spec: e.target.value })} placeholder="e.g. 1100 W, 18 V" className={fieldCls} /></label>
          <label className="block"><Label hint="(optional)">Bought on</Label><input type="date" value={f.purchase_date} onChange={e => set({ purchase_date: e.target.value })} className={fieldCls} /></label>
          <label className="block"><Label>Status</Label>
            <select value={f.status} onChange={e => set({ status: e.target.value as MaintMachine['status'] })} className={fieldCls}>
              {Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
        </div>
        <label className="block"><Label hint="(spare parts, who services it)">Notes</Label><textarea value={f.notes} onChange={e => set({ notes: e.target.value })} rows={2} className={fieldCls} /></label>
        <div><Label hint="(and its rating plate)">Photo</Label><PhotoUploader photos={f.photos} onChange={photos => set({ photos })} folder="maintenance" label="Add photo" /></div>
        <button onClick={save} disabled={!f.name.trim() || saving} className="inline-flex w-full items-center justify-center rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </Sheet>
  )
}
