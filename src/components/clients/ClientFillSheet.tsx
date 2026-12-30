import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { CLIENT_TYPES, fillProblem, hasRealType, type FillField } from '@/lib/clientTable'
import type { ClientRelationshipRow } from '@/types/database'

const FIELDS: { key: Exclude<FillField, 'business_type'>; label: string; add: string; type: string }[] = [
  { key: 'phone_number', label: 'Phone', add: 'Add phone', type: 'tel' },
  { key: 'tin', label: 'TIN', add: 'Add TIN', type: 'text' },
  { key: 'email', label: 'Email', add: 'Add email', type: 'email' },
]
const cell = 'min-h-10 w-full rounded-md border border-transparent bg-transparent px-2 text-sm text-slate-800 outline-none hover:border-slate-300 focus:border-slate-400 focus:bg-white focus:ring-2 focus:ring-brand disabled:hover:border-transparent dark:text-slate-100 dark:hover:border-slate-600 dark:focus:bg-slate-900 max-sm:border-slate-200 dark:max-sm:border-slate-600'

/** Type the missing phones, TINs, emails and types row by row; each cell saves as you leave it. */
export function ClientFillSheet({ rows, total, canChangeTin, single = false }: {
  rows: ClientRelationshipRow[]; total: ClientRelationshipRow[]; canChangeTin: boolean
  /** One client on their own page: no counts. */
  single?: boolean
}) {
  const qc = useQueryClient()
  const [all, setAll] = useState(false)
  // Who matters most first. None of the fields typed here change the order,
  // so a row stays put while it is being filled.
  const list = useMemo(() => [...rows].sort((a, b) =>
    Number(b.outstanding) - Number(a.outstanding) || b.projects_open - a.projects_open
    || Number(b.invoiced) - Number(a.invoiced) || a.client_name.localeCompare(b.client_name)), [rows])
  const shown = all ? list : list.slice(0, 20)

  const done: [string, number][] = [
    ...FIELDS.map(f => [f.label, total.filter(r => r[f.key]).length] as [string, number]),
    ['Type', total.filter(r => hasRealType(r.business_type)).length],
  ]

  /** Returns what went wrong, or null once it is saved. */
  async function save(r: ClientRelationshipRow, field: FillField, value: string | null): Promise<string | null> {
    const { data, error } = await supabase.from('clients').update({ [field]: value }).eq('id', r.client_id).select('id')
    if (error) return error.message
    if (!data?.length) return 'You cannot change this client'
    qc.setQueriesData<(ClientRelationshipRow & { warm: number })[]>({ queryKey: ['client-relationships'] },
      old => old?.map(x => (x.client_id === r.client_id ? { ...x, [field]: value } : x)))
    for (const k of ['client', 'client-relationship']) qc.invalidateQueries({ queryKey: [k, r.client_id] })
    for (const k of ['clients', 'clients-lookup', 'hub-clients']) qc.invalidateQueries({ queryKey: [k] })
    return null
  }

  return (
    <div>
      {!single && <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-3 @2xl:grid-cols-4">
        {done.map(([label, n]) => (
          <div key={label}>
            <dt className="text-[13px] text-slate-500 dark:text-slate-400">{label}</dt>
            <dd className="text-lg font-bold tabular-nums text-slate-800 dark:text-slate-100">{n} of {total.length}</dd>
            <div className="mt-1 h-1.5 bg-slate-200 dark:bg-slate-700"><div className="h-full bg-brand" style={{ width: `${total.length ? (n / total.length) * 100 : 0}%` }} /></div>
          </div>
        ))}
      </dl>}
      <div className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="hidden grid-cols-[1.5fr_1fr_1fr_1.3fr_1fr] gap-1 border-b px-3 py-2.5 text-[13px] font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-400 @3xl:grid">
          <span className="px-1">Client</span>{FIELDS.map(f => <span key={f.key} className="px-2">{f.label}</span>)}<span className="px-2">Type</span>
        </div>
        <div className="divide-y dark:divide-slate-700">
          {shown.map(r => (
            <div key={r.client_id} className="grid grid-cols-2 items-start gap-1 px-3 py-2 @3xl:grid-cols-[1.5fr_1fr_1fr_1.3fr_1fr] @3xl:py-1">
              <p className="col-span-2 break-words px-1 py-1 text-sm font-semibold text-slate-800 dark:text-slate-100 @3xl:col-span-1 @3xl:py-2.5">{r.client_name}</p>
              {FIELDS.map(f => (
                <TextCell key={f.key} field={f.key} type={f.type} add={f.add} label={`${f.label}, ${r.client_name}`} value={r[f.key] ?? ''}
                  locked={f.key === 'tin' && !!r.tin && !canChangeTin} onSave={v => save(r, f.key, v)} />
              ))}
              <TypeCell label={`Type, ${r.client_name}`} value={r.business_type} onSave={v => save(r, 'business_type', v)} />
            </div>
          ))}
        </div>
        {list.length > 20 && (
          <button type="button" onClick={() => setAll(a => !a)}
            className="min-h-11 w-full border-t text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700/40">
            {all ? 'Show fewer' : `Show all ${list.length}`}
          </button>
        )}
      </div>
      <p className="mt-2 text-[13px] text-slate-500 dark:text-slate-400">
        Each box saves when you leave it. Setting a client to Government also sets what they keep back when they pay, unless finance chose that already.
      </p>
    </div>
  )
}

function TextCell({ field, type, add, label, value, locked, onSave }: {
  field: FillField; type: string; add: string; label: string; value: string; locked: boolean; onSave: (v: string | null) => Promise<string | null>
}) {
  const { toast } = useToast()
  const [draft, setDraft] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function leave() {
    if (draft == null) return
    const v = draft.trim()
    if (v === value) { setDraft(null); setProblem(null); return }
    const wrong = fillProblem(field, v)
    if (wrong) { setProblem(wrong); return }
    setBusy(true)
    const err = await onSave(v || null)
    setBusy(false)
    if (err) { setProblem(err); return }
    setDraft(null); setProblem(null)
    toast('Saved', 'success')
  }

  return (
    <div>
      <input type={type} inputMode={field === 'tin' ? 'numeric' : undefined} aria-label={label} aria-invalid={!!problem} placeholder={add}
        value={draft ?? value} disabled={locked || busy} title={locked ? 'Finance changes a TIN once it is on record' : undefined}
        onChange={e => { setDraft(e.target.value); setProblem(null) }} onBlur={() => void leave()}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(null); setProblem(null) } }}
        className={`${cell} placeholder:text-orange-700 dark:placeholder:text-orange-400 ${problem ? 'border-red-500! ' : ''}`} />
      {problem && <p role="alert" className="px-2 pb-1 text-[13px] text-red-600 dark:text-red-400">{problem}</p>}
    </div>
  )
}

function TypeCell({ label, value, onSave }: { label: string; value: string | null; onSave: (v: string | null) => Promise<string | null> }) {
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  const real = hasRealType(value)
  return (
    <select aria-label={label} disabled={busy} value={real ? value! : ''}
      onChange={async e => {
        const v = e.target.value
        if (!v) return
        setBusy(true)
        const err = await onSave(v)
        setBusy(false)
        toast(err ?? 'Saved', err ? 'error' : 'success')
      }}
      className={`${cell} ${real ? '' : 'text-orange-700 dark:text-orange-400'}`}>
      {!real && <option value="">Choose type</option>}
      {[...new Set([...(real ? [value!] : []), ...CLIENT_TYPES])].map(t => <option key={t}>{t}</option>)}
    </select>
  )
}
