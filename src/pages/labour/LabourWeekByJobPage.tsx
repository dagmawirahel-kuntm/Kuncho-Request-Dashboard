// The PM's week, grouped by work order (614). Piece and fixed-price jobs sit
// under the work order they are for, with what was measured before this week
// and in it (from the day sheet, which stays where it is entered), this
// week's price, and its pay. The PM can change a price with a reason, put a
// job under a work order, and see the week's checks and pay per person.
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { addDays, fmtMoney, isoDay, useLabourSites } from '@/lib/labour'
import { mondayOf, thisMonday } from '@/lib/weekSummary'

type Basis = 'per_volume' | 'fixed_price' | 'per_day'
interface WeekLine {
  req: string
  staff_id: string | null
  who: string
  crew: boolean
  work_order_id: string | null
  site_general: boolean
  work: string
  work_type: string | null
  basis: Basis
  unit: string | null
  price: number | null
  open: boolean
  before: number | null
  this_week: number | null
  usual: number | null
  days: Record<string, number> | null
  pay: number
  confirmed: boolean
  price_change: { old: number | null; new: number; reason: string; note: string | null } | null
}
interface DayWorker { staff_id: string; who: string; days: Record<string, number>; total: number; pay: number; confirmed: boolean }
interface WeekWO { id: string; code: string | null; title: string; status: string }
interface Week { monday: string; sunday: string; lines: WeekLine[]; work_orders: WeekWO[]; day_workers: DayWorker[]; see_cost: boolean }

const REASONS = ['Height', 'Hard surface', 'Rush', 'Smaller pieces', 'Other']
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const btnLine = 'inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-slate-400 disabled:opacity-40 dark:border-slate-600 dark:text-slate-200'
const btnDark = 'inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40'
const n2 = (v: number) => v.toLocaleString('en-US', { maximumFractionDigits: 2 })
const qtyLabel = (l: Pick<WeekLine, 'basis' | 'unit'>, v: number | null) =>
  v == null || v === 0 ? '—' : l.basis === 'fixed_price' ? `${n2(v)}%` : `${n2(v)} ${l.unit ?? ''}`.trim()
const priceLabel = (l: Pick<WeekLine, 'basis' | 'unit'>, p: number | null) =>
  p == null ? '—' : l.basis === 'per_volume' ? `${n2(p)}/${l.unit ?? 'unit'}` : l.basis === 'fixed_price' ? `${n2(p)} for the job` : `${n2(p)} a day`
const fmtDay = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
// Much more than this job's usual week: worth a second look before pay.
const isBig = (l: WeekLine) => l.usual != null && l.this_week != null && l.usual > 0 && l.this_week > l.usual * 1.5

export default function LabourWeekByJobPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [params, setParams] = useSearchParams()
  const { sites, isLoading: loadingSites } = useLabourSites()
  const site = params.get('project') ?? sites[0]?.id ?? null
  const monday = mondayOf(params.get('week') ?? thisMonday())
  const setQ = (k: string, v: string | null) => setParams(p => { const x = new URLSearchParams(p); if (v) x.set(k, v); else x.delete(k); return x }, { replace: true })

  const { data: week, isLoading, error } = useQuery({
    queryKey: ['pm-labour-week', site, monday],
    enabled: !!site,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('pm_labour_week', { p_project: site, p_monday: monday })
      if (error) throw error
      const w = data as Week
      const num = (v: unknown) => (v == null ? null : Number(v))
      return {
        ...w,
        lines: w.lines.map(l => ({ ...l, price: num(l.price), before: num(l.before), this_week: num(l.this_week), usual: num(l.usual), pay: Number(l.pay ?? 0) })),
        day_workers: w.day_workers.map(d => ({ ...d, total: Number(d.total), pay: Number(d.pay) })),
      } as Week
    },
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['pm-labour-week'] })

  const [editing, setEditing] = useState<string | null>(null)
  const [price, setPrice] = useState('')
  const [reason, setReason] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [picks, setPicks] = useState<Record<string, string | null>>({})
  const [showQuiet, setShowQuiet] = useState(false)
  const [addWo, setAddWo] = useState<string | null>(null)

  const lines = week?.lines ?? []
  const wos = week?.work_orders ?? []
  const woById = useMemo(() => new Map(wos.map(w => [w.id, w])), [wos])
  const active = (l: WeekLine) => showQuiet || (l.this_week ?? 0) > 0 || l.pay > 0 || !!l.price_change
  const groups = useMemo(() => {
    const m = new Map<string, WeekLine[]>()
    for (const l of lines) if (l.work_order_id && active(l)) m.set(l.work_order_id, [...(m.get(l.work_order_id) ?? []), l])
    return [...m.entries()]
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, showQuiet])
  const loose = lines.filter(l => !l.work_order_id && !l.site_general && l.open)
  const quietCount = lines.filter(l => l.work_order_id && !active(l)).length
  const changed = lines.filter(l => l.price_change)
  const big = lines.filter(isBig)
  const byPerson = useMemo(() => {
    const m = new Map<string, number>()
    for (const l of lines) if (l.pay) m.set(l.who, (m.get(l.who) ?? 0) + l.pay)
    for (const d of week?.day_workers ?? []) if (d.pay) m.set(d.who, (m.get(d.who) ?? 0) + d.pay)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [lines, week])
  const total = byPerson.reduce((s, [, v]) => s + v, 0)
  const notOnSheet = wos.filter(w => !groups.some(([id]) => id === w.id))
  const dayLink = (d: string) => `/labour/day?project=${site}&date=${d}`
  const lastDay = week ? (week.sunday < isoDay(new Date()) ? week.sunday : isoDay(new Date())) : monday

  function startPrice(l: WeekLine) {
    setEditing(l.req); setPrice(l.price != null ? String(l.price) : ''); setReason(null); setNote('')
  }
  async function savePrice(l: WeekLine) {
    const p = Number(price)
    if (!(p > 0)) { toast('Give the new price', 'error'); return }
    if (!reason) { toast('Pick why the price is different', 'error'); return }
    setBusy(l.req)
    const { data, error } = await supabase.rpc('set_labour_price', { p_req: l.req, p_price: p, p_reason: reason, p_note: note.trim() || null, p_week: monday })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { changed: boolean; earlier_unpaid_days?: number }
    setEditing(null)
    if (!r.changed) { toast('Same price as before: nothing changed', 'success'); return }
    toast(r.earlier_unpaid_days ? `Price changed. ${r.earlier_unpaid_days} earlier unpaid day(s) will be paid at it too.` : 'Price changed', 'success')
    refresh()
  }
  async function putUnder(l: WeekLine) {
    const wo = picks[l.req]
    if (!wo) return
    setBusy(l.req)
    const { error } = await supabase.rpc('link_request_to_job', { p_kind: 'labour', p_id: l.req, p_wo: wo })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    toast('Put under the work order', 'success')
    refresh(); qc.invalidateQueries({ queryKey: ['job-tidy-up'] })
  }
  async function siteGeneral(l: WeekLine) {
    setBusy(l.req)
    const { error } = await supabase.rpc('skip_request_job', { p_kind: 'labour', p_id: l.req, p_reason: 'general' })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    refresh(); qc.invalidateQueries({ queryKey: ['job-tidy-up'] })
  }

  const seeCost = week?.see_cost ?? false
  const pieceTable = (rows: WeekLine[]) => (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 dark:bg-slate-900/40">
          <tr>
            <th scope="col" className="px-4 py-2 text-left font-semibold">Worker</th>
            <th scope="col" className="px-3 py-2 text-left font-semibold">Work</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Before</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">This week</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">Price</th>
            {seeCost && <th scope="col" className="px-4 py-2 text-right font-semibold">Pay</th>}
          </tr>
        </thead>
        <tbody className="divide-y dark:divide-slate-700">
          {rows.map(l => (
            <PieceRow key={`${l.req}:${l.staff_id ?? ''}`} l={l} seeCost={seeCost} dayLink={dayLink(lastDay)}
              editing={editing === l.req} busy={busy === l.req} price={price} reason={reason} note={note}
              onEdit={() => startPrice(l)} onCancel={() => setEditing(null)} onSave={() => savePrice(l)}
              setPrice={setPrice} setReason={setReason} setNote={setNote} />
          ))}
        </tbody>
      </table>
    </div>
  )

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <Link to="/labour" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-700"><ArrowLeft className="h-4 w-4" /> Labour</Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">My week by work order</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">What was measured this week, under the work order it was for. Measurements come from the day sheet; the price is this week's price, and if it changed, say why.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="w-64"><SearchableSelect value={site} onChange={v => setQ('project', v)} options={sites.map(s => ({ id: s.id, label: s.project_name.trim() }))} placeholder={loadingSites ? 'Loading sites…' : 'Which site?'} /></div>
          <div className="flex items-center rounded-lg border bg-white dark:border-slate-600 dark:bg-slate-800">
            <button onClick={() => setQ('week', addDays(monday, -7))} className="p-2 text-slate-500 hover:text-slate-800" aria-label="Week before"><ChevronLeft className="h-4 w-4" /></button>
            <span className="px-1 text-sm font-medium tabular-nums">{fmtDay(monday)} – {fmtDay(addDays(monday, 6))}</span>
            <button onClick={() => setQ('week', addDays(monday, 7))} disabled={monday >= thisMonday()} className="p-2 text-slate-500 hover:text-slate-800 disabled:opacity-30" aria-label="Week after"><ChevronRight className="h-4 w-4" /></button>
          </div>
        </div>
      </div>

      {!site ? <p className="text-sm text-slate-500">You aren't the manager or foreman of any site.</p>
        : isLoading ? <p className="py-10 text-center text-sm text-slate-400">Loading the week…</p>
        : error ? <p className="text-sm text-rose-600">{(error as Error).message}</p>
        : week && (
        <div className="flex flex-wrap items-start gap-4">
          <div className="min-w-0 flex-[999_1_640px] space-y-4">
            {groups.length === 0 && loose.length === 0 && (week.day_workers.length === 0) && (
              <p className={`${card} p-6 text-sm text-slate-500`}>Nothing recorded this week yet. Measurements are entered on the <Link to={dayLink(lastDay)} className="text-brand underline">day sheet</Link>.</p>
            )}
            {groups.map(([woId, rows]) => {
              const wo = woById.get(woId)
              const weekPay = rows.reduce((s, l) => s + l.pay, 0)
              const sofar = new Map<string, { qty: number; unit: string | null; basis: Basis }>()
              for (const l of rows) if (l.basis !== 'per_day') {
                const k = l.work_type ?? l.work
                const x = sofar.get(k) ?? { qty: 0, unit: l.unit, basis: l.basis }
                x.qty += (l.before ?? 0) + (l.this_week ?? 0); sofar.set(k, x)
              }
              return (
                <section key={woId} className={`${card} overflow-hidden`}>
                  <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
                    <span className="font-mono text-xs text-slate-500">{wo?.code ?? 'Work order'}</span>
                    <Link to={`/work-orders/${woId}`} className="font-semibold text-slate-800 hover:underline dark:text-slate-100">{wo?.title ?? 'Closed work order'}</Link>
                    {wo && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">{wo.status === 'in_progress' ? 'In progress' : 'Not started'}</span>}
                    {seeCost && <span className="ml-auto text-sm text-slate-500">This week <b className="text-slate-800 dark:text-slate-100">{fmtMoney(weekPay)}</b></span>}
                  </div>
                  {pieceTable(rows.filter(l => l.basis !== 'per_day'))}
                  {rows.some(l => l.basis === 'per_day') && <DayTable rows={rows.filter(l => l.basis === 'per_day').map(l => ({ staff_id: l.staff_id ?? l.req, who: l.who, days: l.days ?? {}, total: Object.values(l.days ?? {}).reduce((s, v) => s + Number(v), 0), pay: l.pay, confirmed: l.confirmed }))} monday={monday} seeCost={seeCost} />}
                  <div className="flex flex-wrap items-center gap-2 border-t bg-slate-50 px-4 py-2.5 dark:border-slate-700 dark:bg-slate-900/30">
                    <Link to={`/labour/new?project=${site}&work_order=${woId}`} className={btnLine}><Plus className="h-3.5 w-3.5" /> Labour for this work order</Link>
                    <span className="ml-auto text-[11px] text-slate-500">Measured so far: {[...sofar.entries()].map(([k, v]) => `${k.toLowerCase()} ${qtyLabel(v, v.qty)}`).join(' · ') || '—'}</span>
                  </div>
                </section>
              )
            })}

            {(quietCount > 0 || notOnSheet.length > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                {quietCount > 0 && <button onClick={() => setShowQuiet(v => !v)} className={btnLine}>{showQuiet ? 'Hide' : 'Show'} {quietCount} job{quietCount === 1 ? '' : 's'} with nothing this week</button>}
                {notOnSheet.length > 0 && (
                  <div className="flex min-w-[18rem] flex-1 items-center gap-2 rounded-xl border border-dashed border-slate-300 px-3 py-2 dark:border-slate-600">
                    <span className="text-sm text-slate-600 dark:text-slate-300">+ Add a work order to this week</span>
                    <div className="min-w-[14rem] flex-1"><SearchableSelect value={addWo} onChange={setAddWo} options={notOnSheet.map(w => ({ id: w.id, label: `${w.code ? `${w.code} · ` : ''}${w.title}` }))} placeholder="One of this site's open work orders…" /></div>
                    <Link to={addWo ? `/labour/new?project=${site}&work_order=${addWo}` : '#'} aria-disabled={!addWo} className={`${btnDark} ${addWo ? '' : 'pointer-events-none opacity-40'}`}>Add labour to it</Link>
                  </div>
                )}
              </div>
            )}

            {loose.length > 0 && (
              <section className="rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-700 dark:bg-amber-900/20">
                <h2 className="text-sm font-semibold text-amber-900 dark:text-amber-100">Not under a work order yet · {loose.length}</h2>
                <p className="mb-3 text-xs text-amber-800 dark:text-amber-200">Pick one, so its cost lands on the right job.</p>
                <ul className="space-y-2">
                  {loose.map(l => (
                    <li key={`${l.req}:${l.staff_id ?? ''}`} className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200 bg-white px-3 py-2 dark:border-amber-800 dark:bg-slate-800">
                      <div className="min-w-[14rem] flex-1">
                        <Link to={`/labour/${l.req}`} className="text-sm font-medium text-slate-800 hover:underline dark:text-slate-100">{l.work_type ?? l.work}</Link>
                        <p className="text-[11px] text-slate-500">{l.who} · {priceLabel(l, l.price)}{l.this_week ? ` · ${qtyLabel(l, l.this_week)} this week` : ''}{seeCost && l.pay ? ` · ${fmtMoney(l.pay)}` : ''}</p>
                      </div>
                      <div className="w-64"><SearchableSelect value={picks[l.req] ?? null} onChange={v => setPicks(p => ({ ...p, [l.req]: v }))} options={wos.map(w => ({ id: w.id, label: `${w.code ? `${w.code} · ` : ''}${w.title}` }))} placeholder="Which work order…" /></div>
                      <button onClick={() => putUnder(l)} disabled={!picks[l.req] || busy === l.req} className={btnDark}>Put it there</button>
                      <button onClick={() => siteGeneral(l)} disabled={busy === l.req} className={btnLine} title="Not for any one work order">Site general</button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {week.day_workers.length > 0 && (
              <section className={`${card} overflow-hidden`}>
                <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
                  <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Day workers on the site</h2>
                  <span className="text-[11px] text-slate-500">From the day sheet, by project (not yet by work order)</span>
                  <Link to={dayLink(lastDay)} className="ml-auto text-xs text-brand hover:underline">Open the day sheet</Link>
                </div>
                <DayTable rows={week.day_workers} monday={monday} seeCost={seeCost} />
              </section>
            )}
          </div>

          <aside className="w-full flex-[1_1_280px] space-y-4 lg:max-w-xs">
            <div className={`${card} space-y-2.5 p-4`}>
              <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Before pay</h2>
              <Check ok={changed.length === 0} text={changed.length ? `${changed.length} price${changed.length === 1 ? '' : 's'} changed this week, reason given: ${changed.map(l => `${(l.work_type ?? l.work).toLowerCase()} ${n2(l.price_change!.old ?? 0)} → ${n2(l.price_change!.new)} (${l.price_change!.reason})`).join('; ')}` : 'No price changed this week'} tone="green" />
              {big.length > 0 && <Check ok={false} text={`${big.length} bigger than usual: ${big.map(l => `${(l.work_type ?? l.work).toLowerCase()} ${qtyLabel(l, l.this_week)} (usually ~${qtyLabel(l, l.usual)})`).join('; ')}. Check before pay.`} tone="amber" />}
              {loose.length > 0 && <Check ok={false} text={`${loose.length} job${loose.length === 1 ? '' : 's'} not under a work order`} tone="amber" />}
              {big.length === 0 && loose.length === 0 && <Check ok text="Everything is under a work order" tone="green" />}
            </div>
            {seeCost && byPerson.length > 0 && (
              <div className={`${card} overflow-hidden`}>
                <div className="px-4 pb-1 pt-3 text-sm font-semibold text-slate-700 dark:text-slate-200">This week, by person</div>
                <table className="w-full text-sm">
                  <tbody className="divide-y dark:divide-slate-700">
                    {byPerson.map(([who, v]) => (
                      <tr key={who}><th scope="row" className="px-4 py-1.5 text-left font-normal text-slate-700 dark:text-slate-200">{who}</th><td className="whitespace-nowrap px-4 py-1.5 text-right tabular-nums">{fmtMoney(v)}</td></tr>
                    ))}
                  </tbody>
                  <tfoot><tr className="border-t-2 dark:border-slate-600"><th scope="row" className="px-4 py-2 text-left font-bold">Total</th><td className="whitespace-nowrap px-4 py-2 text-right font-bold tabular-nums">{fmtMoney(total)}</td></tr></tfoot>
                </table>
                <p className="border-t px-4 py-2 text-[11px] text-slate-500 dark:border-slate-700">Paid through <Link to="/labour/pay" className="underline">Send the pay</Link> as usual, one pay per person; each job's cost stays on its own work order.</p>
              </div>
            )}
          </aside>
        </div>
      )}
    </div>
  )
}

function Check({ ok, text, tone }: { ok: boolean; text: string; tone: 'green' | 'amber' }) {
  return (
    <div className="flex items-start gap-2 text-[13px] text-slate-700 dark:text-slate-200">
      <span className={`mt-1.5 h-2 w-2 flex-none rounded-full ${ok || tone === 'green' ? 'bg-emerald-500' : 'bg-amber-500'}`} />
      <span>{text}</span>
    </div>
  )
}

function PieceRow({ l, seeCost, dayLink, editing, busy, price, reason, note, onEdit, onCancel, onSave, setPrice, setReason, setNote }: {
  l: WeekLine; seeCost: boolean; dayLink: string; editing: boolean; busy: boolean
  price: string; reason: string | null; note: string
  onEdit: () => void; onCancel: () => void; onSave: () => void
  setPrice: (v: string) => void; setReason: (v: string) => void; setNote: (v: string) => void
}) {
  const canChange = l.open && l.basis !== 'per_day'
  const big = isBig(l)
  return (
    <>
      <tr className={editing ? 'bg-amber-50/60 dark:bg-amber-900/10' : ''}>
        <th scope="row" className="px-4 py-2 text-left font-medium text-slate-800 dark:text-slate-100">{l.who}{!l.open && <span className="ml-1 text-[11px] font-normal text-slate-400">· closed</span>}</th>
        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
          <Link to={`/labour/${l.req}`} className="hover:underline">{l.work_type ?? l.work}</Link>
          {l.unit && l.basis === 'per_volume' && <span className="text-slate-400"> ({l.unit})</span>}
          {l.basis === 'fixed_price' && <span className="text-slate-400"> (fixed price)</span>}
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-slate-500">{qtyLabel(l, l.before)}</td>
        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
          <Link to={dayLink} title="Measurements are entered on the day sheet" className={`inline-block min-w-[4.5rem] rounded-md border px-2 py-1 ${big ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/30' : 'border-slate-200 dark:border-slate-600'}`}>{qtyLabel(l, l.this_week)}</Link>
          {big && <span className="block text-[11px] text-amber-700 dark:text-amber-300">usually ~{qtyLabel(l, l.usual)} a week</span>}
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
          {canChange
            ? <button onClick={onEdit} className={`rounded-md border px-2 py-1 ${l.price_change ? 'border-amber-400 bg-amber-50 dark:bg-amber-900/30' : 'border-slate-200 hover:border-slate-400 dark:border-slate-600'}`} title="Change this week's price">{priceLabel(l, l.price)}</button>
            : <span>{priceLabel(l, l.price)}</span>}
          {l.price_change && <span className="block text-[11px] text-amber-700 dark:text-amber-300">was {n2(l.price_change.old ?? 0)} · {l.price_change.reason}</span>}
        </td>
        {seeCost && <td className="whitespace-nowrap px-4 py-2 text-right font-semibold tabular-nums">{l.pay ? fmtMoney(l.pay) : '—'}{l.confirmed && <span className="block text-[11px] font-normal text-emerald-700">confirmed</span>}</td>}
      </tr>
      {editing && (
        <tr className="bg-amber-50/60 dark:bg-amber-900/10">
          <td colSpan={seeCost ? 6 : 5} className="px-4 pb-3">
            <div className="flex flex-wrap items-end gap-3 rounded-lg border border-amber-300 bg-white p-3 dark:border-amber-700 dark:bg-slate-800">
              <label className="text-xs text-slate-500">New price {l.basis === 'per_volume' ? `per ${l.unit ?? 'unit'}` : 'for the job'}
                <input type="number" min="0" step="any" value={price} onChange={e => setPrice(e.target.value)} className="mt-1 block w-28 rounded-lg border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900" />
              </label>
              <div className="text-xs text-slate-500">Why is it different?
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {REASONS.map(r => <button key={r} type="button" onClick={() => setReason(r)} className={`rounded-full border px-3 py-1 text-xs ${reason === r ? 'border-slate-900 bg-slate-900 text-white dark:border-white dark:bg-white dark:text-slate-900' : 'text-slate-700 dark:border-slate-600 dark:text-slate-200'}`}>{r}</button>)}
                </div>
              </div>
              <label className="min-w-[12rem] flex-1 text-xs text-slate-500">A few words (optional)
                <input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. staircase wall, needs scaffolding" className="mt-1 block w-full rounded-lg border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900" />
              </label>
              <button onClick={onSave} disabled={busy} className="rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">Save the price</button>
              <button onClick={onCancel} className="rounded-lg border px-3 py-2 text-xs dark:border-slate-600">Cancel</button>
              <p className="w-full text-[11px] text-slate-500">No approval needed. The reason is kept with this week and shows on the work order's history. Weeks already paid keep their price.</p>
            </div>
          </td>
        </tr>
      )}
    </>
  )
}

function DayTable({ rows, monday, seeCost }: { rows: DayWorker[]; monday: string; seeCost: boolean }) {
  const dates = DAYS.map((_, i) => addDays(monday, i))
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500 dark:bg-slate-900/40">
          <tr>
            <th scope="col" className="px-4 py-2 text-left font-semibold">Worker</th>
            {DAYS.map(d => <th key={d} scope="col" className="px-1.5 py-2 text-center font-semibold">{d}</th>)}
            <th scope="col" className="px-3 py-2 text-right font-semibold">Days</th>
            {seeCost && <th scope="col" className="px-4 py-2 text-right font-semibold">Pay</th>}
          </tr>
        </thead>
        <tbody className="divide-y dark:divide-slate-700">
          {rows.map(r => (
            <tr key={r.staff_id}>
              <th scope="row" className="px-4 py-1.5 text-left font-medium text-slate-800 dark:text-slate-100">{r.who}</th>
              {dates.map(d => { const v = Number(r.days?.[d] ?? 0); return <td key={d} className={`px-1.5 py-1.5 text-center tabular-nums ${v ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-300'}`}>{v === 0 ? '–' : v === 0.5 ? '½' : n2(v)}</td> })}
              <td className="px-3 py-1.5 text-right tabular-nums">{n2(r.total)}</td>
              {seeCost && <td className="px-4 py-1.5 text-right font-semibold tabular-nums">{fmtMoney(r.pay)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
