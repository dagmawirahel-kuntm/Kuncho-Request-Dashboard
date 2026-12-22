// Control panel (615), for admin and operations: the choices people made in
// the weekly tidy-up and the week sheet, labour price changes and closed
// labour requests, each with Undo; and the list of kinds of work.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { requestHref, type RequestKind } from '@/lib/jobRequests'
import type { WorkBasis, WorkType } from '@/lib/labourWork'

interface Choice { type: 'skip' | 'link'; id: string; kind: RequestKind; request_id: string; what: string | null; project: string | null; choice: string; by: string | null; at: string; undone_at?: string | null; can_undo: boolean }
interface PriceChange { id: string; request_id: string; what: string | null; project: string | null; basis: WorkBasis; unit: string | null; old: number | null; new: number; reason: string; note: string | null; by: string | null; at: string; undone_at: string | null; can_undo: boolean }
interface Closed { id: string; what: string | null; project: string | null; reason: string | null; by: string | null; at: string; work_order: string | null; can_undo: boolean }
interface Feed { choices: Choice[]; prices: PriceChange[]; closed: Closed[] }

type Tab = 'choices' | 'prices' | 'closed' | 'types'
const TABS: { id: Tab; label: string }[] = [
  { id: 'choices', label: 'Tidy-up choices' }, { id: 'prices', label: 'Price changes' },
  { id: 'closed', label: 'Closed labour' }, { id: 'types', label: 'Work types' },
]
const KIND: Record<RequestKind, string> = { purchase: 'Purchase', labour: 'Labour', transport: 'Transport' }
const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const btnUndo = 'inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 disabled:opacity-40 dark:border-slate-600 dark:text-slate-200'
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const n2 = (v: number | null) => (v == null ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }))

export default function ControlPanelPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [tab, setTab] = useState<Tab>('choices')
  const [days, setDays] = useState(60)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)

  const { data: feed, isLoading, error } = useQuery({
    queryKey: ['control-panel', days],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('control_panel_feed', { p_days: days })
      if (error) throw error
      return data as Feed
    },
  })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['control-panel'] })
    qc.invalidateQueries({ queryKey: ['job-tidy-up'] })
    qc.invalidateQueries({ queryKey: ['pm-labour-week'] })
    qc.invalidateQueries({ queryKey: ['labour-requests'] })
  }
  async function run(key: string, fn: () => PromiseLike<{ data: unknown; error: { message: string } | null }>, done: string) {
    setBusy(key)
    const { data, error } = await fn()
    setBusy(null); setConfirm(null)
    if (error) { toast(error.message, 'error'); return null }
    toast(done, 'success'); refresh()
    return data
  }

  const count = (t: Tab) => t === 'choices' ? feed?.choices.filter(c => c.can_undo).length : t === 'prices' ? feed?.prices.filter(p => p.can_undo).length : t === 'closed' ? feed?.closed.length : undefined

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">Control panel</h1>
          <p className="mt-1 text-sm text-slate-500">What people chose in the tidy-up and the week sheet, price changes and closed labour, with Undo. And the list of kinds of work.</p>
        </div>
        {tab !== 'types' && (
          <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300">Last
            <select value={days} onChange={e => setDays(Number(e.target.value))} className="rounded-lg border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800">
              {[7, 30, 60, 120].map(d => <option key={d} value={d}>{d} days</option>)}
            </select>
          </label>
        )}
      </div>

      <div role="tablist" className="flex flex-wrap gap-1 border-b dark:border-slate-700">
        {TABS.map(t => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium ${tab === t.id ? 'border-brand text-slate-900 dark:text-white' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
            {t.label}{count(t.id) ? <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 text-[11px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">{count(t.id)}</span> : null}
          </button>
        ))}
      </div>

      {tab === 'types' ? <WorkTypesTab /> : isLoading ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p>
        : error ? <p className="text-sm text-rose-600">{(error as Error).message}</p>
        : feed && (
        <section className={`${card} overflow-hidden`}>
          {tab === 'choices' && (
            <List empty="No tidy-up choices in this time." rows={feed.choices.map(c => ({
              key: `${c.type}:${c.id}`,
              title: <Link to={requestHref(c.kind, c.request_id)} className="hover:underline">{c.what ?? KIND[c.kind]}</Link>,
              sub: `${KIND[c.kind]}${c.project ? ` · ${c.project.trim()}` : ''}`,
              what: c.choice, who: c.by, at: c.at, undone: c.undone_at,
              action: c.can_undo && !c.undone_at ? (
                <button disabled={busy === c.id} className={btnUndo}
                  onClick={() => run(c.id, () => c.type === 'skip'
                    ? supabase.rpc('undo_request_skip', { p_kind: c.kind, p_id: c.request_id })
                    : supabase.rpc('undo_request_link', { p_log: c.id }), 'Undone')}>
                  <RotateCcw className="h-3.5 w-3.5" /> Undo
                </button>) : c.type === 'link' && !c.undone_at ? <span className="text-[11px] text-slate-400">moved again later</span> : null,
            }))} />
          )}
          {tab === 'prices' && (
            <List empty="No price changes in this time." rows={feed.prices.map(p => ({
              key: p.id,
              title: <Link to={`/labour/${p.request_id}`} className="hover:underline">{p.what ?? 'Labour'}</Link>,
              sub: p.project?.trim() ?? '',
              what: <>{n2(p.old)} → <b>{n2(p.new)}</b>{p.basis === 'per_volume' ? `/${p.unit ?? 'unit'}` : ' for the job'} · {p.reason}{p.note ? <span className="text-slate-500"> · “{p.note}”</span> : null}</>,
              who: p.by, at: p.at, undone: p.undone_at,
              action: p.can_undo ? (
                <button disabled={busy === p.id} className={btnUndo}
                  onClick={async () => {
                    const r = await run(p.id, () => supabase.rpc('undo_labour_price_change', { p_change: p.id }), `Price back to ${n2(p.old)}`) as { unpaid_days?: number } | null
                    if (r?.unpaid_days) toast(`${r.unpaid_days} unpaid day(s) on it will be paid at ${n2(p.old)}`, 'success')
                  }}>
                  <RotateCcw className="h-3.5 w-3.5" /> Back to {n2(p.old)}
                </button>) : !p.undone_at ? <span className="text-[11px] text-slate-400">changed again later</span> : null,
            }))} />
          )}
          {tab === 'closed' && (
            <List empty="No labour requests closed in this time." rows={feed.closed.map(c => ({
              key: c.id,
              title: <Link to={`/labour/${c.id}`} className="hover:underline">{c.what ?? 'Labour'}</Link>,
              sub: `${c.project?.trim() ?? ''}${c.work_order ? ` · ${c.work_order}` : ''}`,
              what: <>Closed{c.reason ? `: ${c.reason}` : ''}</>, who: c.by, at: c.at, undone: null,
              action: confirm === c.id ? (
                <button disabled={busy === c.id} className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 dark:border-rose-700 dark:bg-rose-900/30 dark:text-rose-200"
                  onClick={async () => {
                    const r = await run(c.id, () => supabase.rpc('reopen_labor_requisition', { p_id: c.id }), 'Reopened') as { workers_back?: number } | null
                    if (r) toast(r.workers_back ? `${r.workers_back} worker(s) back on it. Add them to the work order's crew again if needed.` : 'No workers came back with it: add them on the request.', 'success')
                  }}>Yes, reopen it</button>
              ) : <button onClick={() => setConfirm(c.id)} className={btnUndo}><RotateCcw className="h-3.5 w-3.5" /> Reopen</button>,
            }))} />
          )}
        </section>
      )}
    </div>
  )
}

function List({ rows, empty }: { rows: { key: string; title: React.ReactNode; sub: string; what: React.ReactNode; who: string | null; at: string; undone: string | null | undefined; action: React.ReactNode }[]; empty: string }) {
  if (!rows.length) return <p className="p-6 text-sm text-slate-500">{empty}</p>
  return (
    <ul className="divide-y dark:divide-slate-700">
      {rows.map(r => (
        <li key={r.key} className={`grid grid-cols-1 items-center gap-2 px-4 py-2.5 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.2fr)_10rem_9rem] ${r.undone ? 'opacity-50' : ''}`}>
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{r.title}</div>
            <p className="truncate text-[11px] text-slate-500">{r.sub}</p>
          </div>
          <div className="text-sm text-slate-700 dark:text-slate-200">{r.what}{r.undone && <span className="ml-1 text-[11px] text-slate-500">(undone {when(r.undone)})</span>}</div>
          <div className="text-[11px] text-slate-500">{r.who ?? '—'}<br />{when(r.at)}</div>
          <div className="flex md:justify-end">{r.action}</div>
        </li>
      ))}
    </ul>
  )
}

const BASIS_LABEL: Record<WorkBasis, string> = { per_volume: 'Per quantity', fixed_price: 'Fixed price', per_day: 'Per day' }

function WorkTypesTab() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: types = [], isLoading } = useQuery({
    queryKey: ['labour-work-types-all'],
    queryFn: async () => {
      const { data, error } = await supabase.from('labour_work_types').select('id, name, unit, basis, name_am, active, sort_order').order('sort_order').order('name')
      if (error) throw error
      return (data ?? []) as (WorkType & { active: boolean; sort_order: number })[]
    },
  })
  const { data: uses = {} } = useQuery({
    queryKey: ['labour-work-type-uses'],
    queryFn: async () => {
      const { data, error } = await supabase.from('labor_requisitions').select('work_type_id').not('work_type_id', 'is', null)
      if (error) throw error
      const m: Record<string, number> = {}
      for (const r of (data ?? []) as { work_type_id: string }[]) m[r.work_type_id] = (m[r.work_type_id] ?? 0) + 1
      return m
    },
  })
  const [draft, setDraft] = useState({ name: '', unit: 'm²', basis: 'per_volume' as WorkBasis, name_am: '' })
  const refresh = () => { qc.invalidateQueries({ queryKey: ['labour-work-types-all'] }); qc.invalidateQueries({ queryKey: ['labour-work-types'] }) }

  async function save(id: string, patch: Partial<WorkType & { active: boolean }>) {
    const { error } = await supabase.from('labour_work_types').update(patch).eq('id', id)
    if (error) { toast(error.message.includes('duplicate') ? 'There is already a work type with that name' : error.message, 'error'); return }
    refresh()
  }
  async function add() {
    if (!draft.name.trim()) { toast('Give it a name', 'error'); return }
    const { error } = await supabase.from('labour_work_types').insert({
      name: draft.name.trim(), unit: draft.basis === 'per_volume' ? draft.unit.trim() || null : null, basis: draft.basis,
      name_am: draft.name_am.trim() || null, sort_order: (types.at(-1)?.sort_order ?? 0) + 10,
    })
    if (error) { toast(error.message.includes('duplicate') ? 'There is already a work type with that name' : error.message, 'error'); return }
    setDraft({ name: '', unit: 'm²', basis: 'per_volume', name_am: '' })
    toast('Work type added', 'success'); refresh()
  }
  const input = 'w-full rounded-md border border-transparent bg-transparent px-2 py-1 text-sm hover:border-slate-200 focus:border-slate-400 focus:bg-white dark:hover:border-slate-600 dark:focus:bg-slate-900'

  if (isLoading) return <p className="py-10 text-center text-sm text-slate-400">Loading…</p>
  return (
    <section className={`${card} overflow-hidden`}>
      <p className="border-b px-4 py-2.5 text-[11px] text-slate-500 dark:border-slate-700">Click a name, unit or Amharic name to change it; it saves when you leave the box. A hidden type stays on old requests but isn't offered for new ones.</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 dark:bg-slate-900/40">
            <tr>
              <th scope="col" className="px-4 py-2 text-left font-semibold">Work type</th>
              <th scope="col" className="px-2 py-2 text-left font-semibold">Amharic name</th>
              <th scope="col" className="px-2 py-2 text-left font-semibold">Paid</th>
              <th scope="col" className="px-2 py-2 text-left font-semibold">Unit</th>
              <th scope="col" className="px-2 py-2 text-right font-semibold">Requests</th>
              <th scope="col" className="px-4 py-2 text-right font-semibold">Shown</th>
            </tr>
          </thead>
          <tbody className="divide-y dark:divide-slate-700">
            {types.map(t => (
              <tr key={t.id} className={t.active ? '' : 'opacity-50'}>
                <th scope="row" className="px-2 py-1 text-left font-medium"><input aria-label="Work type name" defaultValue={t.name} onBlur={e => e.target.value.trim() && e.target.value.trim() !== t.name && save(t.id, { name: e.target.value.trim() })} className={input} /></th>
                <td className="px-2 py-1"><input aria-label="Amharic name" defaultValue={t.name_am ?? ''} placeholder="—" onBlur={e => (e.target.value.trim() || null) !== t.name_am && save(t.id, { name_am: e.target.value.trim() || null })} className={input} /></td>
                <td className="px-2 py-1">
                  <select aria-label="Paid" value={t.basis} onChange={e => save(t.id, { basis: e.target.value as WorkBasis })} className="rounded-md border bg-transparent px-2 py-1 text-sm dark:border-slate-600">
                    {(Object.keys(BASIS_LABEL) as WorkBasis[]).map(b => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}
                  </select>
                </td>
                <td className="px-2 py-1">{t.basis === 'per_volume'
                  ? <input aria-label="Unit" defaultValue={t.unit ?? ''} onBlur={e => (e.target.value.trim() || null) !== t.unit && save(t.id, { unit: e.target.value.trim() || null })} className={`${input} w-20`} />
                  : <span className="px-2 text-slate-400">—</span>}</td>
                <td className="px-2 py-1 text-right tabular-nums text-slate-500">{uses[t.id] ?? 0}</td>
                <td className="px-4 py-1 text-right"><input type="checkbox" aria-label={`Show ${t.name} for new requests`} checked={t.active} onChange={e => save(t.id, { active: e.target.checked })} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 bg-slate-50 dark:border-slate-600 dark:bg-slate-900/30">
              <td className="px-2 py-2"><input value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} placeholder="New work type…" aria-label="New work type" className="w-full rounded-md border px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-900" /></td>
              <td className="px-2 py-2"><input value={draft.name_am} onChange={e => setDraft(d => ({ ...d, name_am: e.target.value }))} placeholder="Amharic (optional)" aria-label="New Amharic name" className="w-full rounded-md border px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-900" /></td>
              <td className="px-2 py-2">
                <select value={draft.basis} onChange={e => setDraft(d => ({ ...d, basis: e.target.value as WorkBasis }))} aria-label="New paid as" className="rounded-md border px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-900">
                  {(Object.keys(BASIS_LABEL) as WorkBasis[]).map(b => <option key={b} value={b}>{BASIS_LABEL[b]}</option>)}
                </select>
              </td>
              <td className="px-2 py-2">{draft.basis === 'per_volume' && <input value={draft.unit} onChange={e => setDraft(d => ({ ...d, unit: e.target.value }))} aria-label="New unit" className="w-20 rounded-md border px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-900" />}</td>
              <td colSpan={2} className="px-4 py-2 text-right"><button onClick={add} className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white">Add</button></td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  )
}
