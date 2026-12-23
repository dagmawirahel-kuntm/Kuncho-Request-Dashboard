import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { StockNameInput } from '@/components/stock/StockNameInput'
import { FALLBACK_UNITS, canonicalUnit, useStockMatches, useStockUnits, type StockUnit } from '@/lib/stockMatch'
import { fieldCls } from '@/lib/formStyles'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import { isOpen, maintCard, refreshMaint, useMaintJobRequests, useMaintJobs, type MaintJob, type RequestLineState } from '@/lib/maintenance'
import { Label, Sheet } from './MaintParts'
import { Link2, Plus, Send, ShoppingCart, Trash2 } from 'lucide-react'

interface Line { key: number; name: string; quantity: string; unit: string; spec: string; stock_item_id: string | null; have: number }
let nextKey = 1
const blank = (): Line => ({ key: nextKey++, name: '', quantity: '1', unit: 'pcs', spec: '', stock_item_id: null, have: 0 })
const TONE: Record<RequestLineState, 'slate' | 'blue' | 'green' | 'amber'> = { waiting: 'amber', moving: 'blue', done: 'green', cancelled: 'slate' }

/** Ask for parts: a normal purchase request, tied to the repair. Without a job it starts with "which repair?". */
export function RequestPartsSheet({ job, onClose }: { job?: MaintJob; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: jobs = [] } = useMaintJobs()
  const { data: units = FALLBACK_UNITS } = useStockUnits()
  const [jobId, setJobId] = useState(job?.id ?? '')
  const [lines, setLines] = useState<Line[]>(() => [blank()])
  const [needed, setNeeded] = useState('')
  const [urgent, setUrgent] = useState(!!job?.is_down)
  const [note, setNote] = useState('')
  const [wait, setWait] = useState(false)
  const [saving, setSaving] = useState(false)
  const filled = lines.filter(l => l.name.trim())
  const ready = filled.length > 0 && filled.every(l => Number(l.quantity) > 0)
  const patch = (key: number, p: Partial<Line>) => setLines(ls => ls.map(l => l.key === key ? { ...l, ...p } : l))

  async function send() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_request_materials', {
      p_job: jobId || null, p_needed_by: needed || null, p_urgent: urgent, p_note: note.trim() || null, p_wait: !!jobId && wait,
      p_lines: filled.map(l => ({ name: l.name.trim(), quantity: Number(l.quantity), unit: l.unit, spec: l.spec.trim() || null, stock_item_id: l.stock_item_id })),
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, jobId || undefined)
    qc.invalidateQueries({ queryKey: ['orders'] })
    toast(`${(data as { code: string }).code} sent to purchasing`, 'success')
    onClose()
  }

  return (
    <Sheet title="Request parts" sub={job ? `For ${job.code}${job.machine_name ? ` · ${job.machine_name}` : ''}. Goes to purchasing as a purchase request.` : 'Goes to purchasing as a purchase request.'} onClose={onClose} wide>
      <div className="space-y-3">
        {!job && (
          <label className="block"><Label>For which repair?</Label>
            <select value={jobId} onChange={e => setJobId(e.target.value)} className={fieldCls}>
              <option value="">No repair, general maintenance</option>
              {jobs.filter(j => isOpen(j.status)).map(j => <option key={j.id} value={j.id}>{j.code} · {j.machine_name ? `${j.machine_name}: ` : ''}{j.title}</option>)}
            </select>
          </label>
        )}
        <div className="space-y-2">
          {lines.map((l, i) => (
            <LineRow key={l.key} line={l} units={units} first={i === 0} onPatch={p => patch(l.key, p)} onRemove={lines.length > 1 ? () => setLines(ls => ls.filter(x => x.key !== l.key)) : undefined} />
          ))}
          <button type="button" onClick={() => setLines(ls => [...ls, blank()])} className="inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-sm font-medium text-brand"><Plus className="h-4 w-4" /> Another item</button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><Label hint="(optional)">Needed by</Label><input type="date" value={needed} onChange={e => setNeeded(e.target.value)} className={fieldCls} /></label>
          <div><Label>How urgent</Label>
            <div className="grid grid-cols-2 gap-1.5">
              {[false, true].map(u => (
                <button key={String(u)} type="button" onClick={() => setUrgent(u)}
                  className={`rounded-md border px-2 py-2 text-sm font-medium ${urgent === u ? (u ? 'border-red-500 bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' : 'border-brand bg-brand/10 text-brand') : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{u ? 'Urgent' : 'Normal'}</button>
              ))}
            </div>
          </div>
        </div>
        <label className="block"><Label hint="(which shop, what it fits)">Note for the purchaser</Label><textarea value={note} onChange={e => setNote(e.target.value)} rows={2} className={fieldCls} /></label>
        {jobId && (
          <label className="flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm text-slate-700 dark:border-slate-600 dark:text-slate-200">
            <input type="checkbox" checked={wait} onChange={e => setWait(e.target.checked)} /> Can't carry on until these come
          </label>
        )}
        <button onClick={send} disabled={!ready || saving} className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50"><Send className="h-4 w-4" /> {saving ? 'Sending…' : 'Send request'}</button>
      </div>
    </Sheet>
  )
}

function LineRow({ line: l, units, first, onPatch, onRemove }: { line: Line; units: StockUnit[]; first: boolean; onPatch: (p: Partial<Line>) => void; onRemove?: () => void }) {
  const { data: matches = [], isFetching } = useStockMatches(l.name, { enabled: !l.stock_item_id, limit: 6 })
  return (
    <div className="space-y-2 rounded-lg border p-2.5 dark:border-slate-700">
      <div className="flex items-center gap-1.5">
        <StockNameInput value={l.name} onChange={v => onPatch({ name: v, stock_item_id: null, have: 0 })} matches={matches} loading={isFetching}
          onPick={m => onPatch({ name: m.item_name, stock_item_id: m.id, unit: canonicalUnit(units, m.unit) ?? l.unit, have: Number(m.qty_on_hand ?? 0) })}
          placeholder={first ? 'e.g. Carbon brush, 32 A contactor' : 'Item'} className={fieldCls} />
        {onRemove && <button type="button" onClick={onRemove} aria-label="Remove this item" className="rounded p-1.5 text-slate-400 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>}
      </div>
      <div className="grid grid-cols-[4.5rem_6rem_1fr] gap-1.5">
        <input inputMode="decimal" value={l.quantity} onChange={e => onPatch({ quantity: e.target.value })} aria-label="Quantity" className={fieldCls} />
        <select value={l.unit} onChange={e => onPatch({ unit: e.target.value })} aria-label="Unit" className={fieldCls}>
          {!units.some(u => u.code === l.unit) && <option value={l.unit}>{l.unit}</option>}
          {units.map(u => <option key={u.code} value={u.code}>{u.label}</option>)}
        </select>
        <input value={l.spec} onChange={e => onPatch({ spec: e.target.value })} placeholder="Size, model" aria-label="Size or model" className={fieldCls} />
      </div>
      {l.stock_item_id && l.have > 0 && <p className="text-xs text-emerald-700 dark:text-emerald-400">{l.have} in the store: it comes from there first.</p>}
    </div>
  )
}

/** The requests made for a job, and where each item stands. */
export function JobPartsCard({ job, canWork }: { job: MaintJob; canWork: boolean }) {
  const { data: rows = [] } = useMaintJobRequests(job.id)
  const [asking, setAsking] = useState(false)
  const [attaching, setAttaching] = useState(false)
  const open = isOpen(job.status)
  if (rows.length === 0 && !(canWork && open)) return null
  const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold'
  return (
    <div className={`${maintCard} p-4`}>
      <p className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><ShoppingCart className="h-4 w-4 text-slate-400" /> Parts requested</p>
      {rows.length === 0 ? <p className="mb-3 text-sm text-slate-500">Nothing requested yet.</p> : (
        <ul className="mb-3 space-y-2">
          {rows.map(r => (
            <li key={r.id} className="rounded-lg border dark:border-slate-700">
              <Link to={`/purchase-requests/${r.id}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                <span className="text-sm font-semibold text-brand">{r.code}</span>
                <Pill tone={TONE[r.state]}>{r.state_label}</Pill>
                {r.amount != null && r.amount > 0 && <span className="ml-auto text-sm tabular-nums text-slate-700 dark:text-slate-200">{r.amount_is_estimate ? 'about ' : ''}ETB {Math.round(r.amount).toLocaleString('en-US')}</span>}
                <span className="w-full text-xs text-slate-500">{formatDate(r.created_at)}{r.by_name ? ` · ${r.by_name}` : ''}{r.needed_by ? ` · needed by ${formatDate(r.needed_by)}` : ''}</span>
              </Link>
              <ul className="border-t px-3 py-1.5 text-sm dark:border-slate-700">
                {r.items.map((i, n) => (
                  <li key={n} className="flex items-baseline gap-2 py-0.5">
                    <span className={`min-w-0 flex-1 text-slate-700 dark:text-slate-200 ${i.state === 'cancelled' ? 'line-through opacity-60' : ''}`}>{i.name} <span className="text-xs text-slate-500">{i.quantity != null ? `${Number(i.quantity)} ${i.unit ?? ''}` : ''}</span></span>
                    <span className={`flex-none text-xs ${i.state === 'done' ? 'text-emerald-700 dark:text-emerald-400' : i.state === 'waiting' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500'}`}>{i.label}</span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {canWork && open && (
        <div className="flex flex-wrap gap-2">
          <button onClick={() => setAsking(true)} className={`${btn} bg-brand text-white`}><Plus className="h-4 w-4" /> Request parts</button>
          <button onClick={() => setAttaching(true)} className={`${btn} border text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700`}><Link2 className="h-4 w-4" /> Add one already made</button>
        </div>
      )}
      {asking && <RequestPartsSheet job={job} onClose={() => setAsking(false)} />}
      {attaching && <AttachSheet job={job} onClose={() => setAttaching(false)} />}
    </div>
  )
}

function AttachSheet({ job, onClose }: { job: MaintJob; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['maint-loose-requests'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_loose_requests')
      if (error) throw error
      return (data ?? []) as { id: string; code: string; name: string | null; created_at: string; items: string | null }[]
    },
  })
  const list = useMemo(() => {
    const s = q.trim().toLowerCase()
    return s ? rows.filter(r => `${r.code} ${r.name ?? ''} ${r.items ?? ''}`.toLowerCase().includes(s)) : rows
  }, [rows, q])
  async function attach(id: string, code: string) {
    setBusy(true)
    const { error } = await supabase.rpc('maint_attach_request', { p_order: id, p_job: job.id })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, job.id)
    toast(`${code} is now on ${job.code}`, 'success')
    onClose()
  }
  return (
    <Sheet title="Add a request already made" sub={`It shows on ${job.code}, and its cost counts there.`} onClose={onClose}>
      <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find by code or item" className={fieldCls} />
      <ul className="mt-2 divide-y dark:divide-slate-700">
        {list.map(r => (
          <li key={r.id}>
            <button disabled={busy} onClick={() => attach(r.id, r.code)} className="w-full py-2.5 text-left hover:bg-slate-50 disabled:opacity-50 dark:hover:bg-slate-700/40">
              <span className="block text-sm font-medium text-slate-800 dark:text-slate-100">{r.name?.trim() || r.items}</span>
              <span className="block truncate text-xs text-slate-500">{r.code} · {formatDate(r.created_at)}{r.items ? ` · ${r.items}` : ''}</span>
            </button>
          </li>
        ))}
      </ul>
      {!isLoading && list.length === 0 && <p className="py-6 text-center text-sm text-slate-500">No maintenance request without a job.</p>}
    </Sheet>
  )
}
