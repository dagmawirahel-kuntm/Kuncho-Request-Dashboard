import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { fieldCls } from '@/lib/formStyles'
import { formatDate } from '@/lib/utils'
import { Pill } from '@/components/record/Record'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  birr, hasShop, isOpen, itemsOut, machineLine, maintCard, priceOpen, refreshMaint, useGarageTrips, useKeepsMachines, useMaintJobs, useMaintMachines,
  type GarageItem, type GarageTrip, type MachineCondition, type MaintJob, type MaintMachine, type Shop,
} from '@/lib/maintenance'
import type { DeliveryPhoto } from '@/types/database'
import { Empty, Label, Sheet } from './MaintParts'
import { ConditionPicker } from './MaintTools'
import { Money, ShopPicker, WhoPaid } from './MaintPayParts'
import { CheckCircle2, Phone, Plus, Send, Trash2, Undo2, Wrench } from 'lucide-react'

const localDay = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const primary = 'inline-flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50'
const small = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'
const daysAway = (d: string) => Math.max(0, Math.round((new Date(`${localDay()}T00:00:00`).getTime() - new Date(`${d}T00:00:00`).getTime()) / 86_400_000))

// ── The garage tab ───────────────────────────────────────────────────
export function GarageTab() {
  const { data: trips = [], isLoading } = useGarageTrips()
  const { data: keeps = false } = useKeepsMachines()
  const [sending, setSending] = useState(false)
  const away = trips.filter(t => itemsOut(t).length > 0)
  const done = trips.filter(t => itemsOut(t).length === 0)
  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500">Tools and machines sent out for repair. When the garage gives its price, the payment request goes to finance by itself.</p>
        {keeps && <button onClick={() => setSending(true)} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-2 text-sm font-medium text-white"><Plus className="h-4 w-4" /> Send to a garage</button>}
      </div>
      {away.length === 0 ? <Empty><CheckCircle2 className="h-4 w-4 text-emerald-500" /> Nothing is at a garage.</Empty>
        : <div className="space-y-3">{away.map(t => <TripCard key={t.id} trip={t} keeps={keeps} />)}</div>}
      {done.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Back</h2>
          <div className="space-y-3">{done.slice(0, 40).map(t => <TripCard key={t.id} trip={t} keeps={keeps} />)}</div>
        </section>
      )}
      {sending && <SendSheet onClose={() => setSending(false)} />}
    </div>
  )
}

function TripCard({ trip: t, keeps }: { trip: GarageTrip; keeps: boolean }) {
  const [open, setOpen] = useState<'price' | 'back' | 'cancel' | null>(null)
  const out = itemsOut(t)
  const late = out.length > 0 && !!t.due_back && t.due_back < localDay()
  const days = daysAway(t.sent_on)
  const unpriced = t.items.some(i => !i.priced)
  const canPrice = keeps && t.items.some(priceOpen)
  const refused = t.items.find(i => i.pay_state === 'rejected')
  // One line for each bill: usually one, more when a price came after an approval.
  const bills = [...new Map(t.items.filter(i => i.expense_id).map(i => [i.expense_id!, i])).values()]
    .map(b => { const on = t.items.filter(i => i.expense_id === b.expense_id); return { ...b, sum: on.every(i => i.price != null) ? on.reduce((s, i) => s + Number(i.price), 0) : null } })
  return (
    <div className={`${maintCard} p-4 ${late ? 'border-red-300 dark:border-red-800' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-slate-800 dark:text-slate-100">{t.garage}</p>
          <p className="text-xs text-slate-500">{t.code} · sent {formatDate(t.sent_on)}{t.sent_by ? ` by ${t.sent_by}` : ''}{t.note ? ` · ${t.note}` : ''}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {t.phone && out.length > 0 && <a href={`tel:${t.phone}`} className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"><Phone className="h-3.5 w-3.5" /> {t.phone}</a>}
          {out.length > 0 && <Pill tone={late ? 'red' : 'blue'}>{late ? `Late, was due ${formatDate(t.due_back!)}` : days === 0 ? 'Went today' : `Away ${days} day${days === 1 ? '' : 's'}${t.due_back ? `, due ${formatDate(t.due_back)}` : ''}`}</Pill>}
        </div>
      </div>
      <ul className="mt-3 divide-y rounded-lg border text-sm dark:divide-slate-700 dark:border-slate-700">
        {t.items.map(i => (
          <li key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2">
            <Link to={`/maintenance/${i.job_id}`} className="min-w-0 flex-1 hover:underline">
              <span className="block font-medium text-slate-800 dark:text-slate-100">{i.name} <span className="font-normal text-slate-500">{i.code}</span></span>
              <span className="block text-xs text-slate-500">{i.job_code} · {i.work}{i.back_note ? ` · ${i.back_note}` : ''}</span>
            </Link>
            {i.back_on && <Pill tone={i.fixed ? 'green' : 'amber'}>{i.fixed ? 'Fixed' : 'Not fixed'}, back {formatDate(i.back_on)}</Pill>}
            <span className="tabular-nums text-slate-700 dark:text-slate-200">{!i.priced ? <span className="text-xs text-amber-700 dark:text-amber-400">No price yet</span> : i.price == null ? '' : Number(i.price) === 0 ? 'No charge' : birr(Number(i.price))}</span>
          </li>
        ))}
      </ul>
      {bills.length > 0 && (
        <div className="mt-2 space-y-1">
          {bills.map(b => (
            <div key={b.expense_id} className="flex flex-wrap items-center justify-between gap-2 px-1 text-sm">
              <span className="text-slate-600 dark:text-slate-300">Payment request {b.expense_code ?? ''}{b.paid_back ? ', paid back to staff' : ''}</span>
              <Money amount={b.sum} state={b.pay_state} to={b.expense_id} />
            </div>
          ))}
        </div>
      )}
      {refused && <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-900/20 dark:text-red-300">Finance did not approve it{refused.reason ? `: ${refused.reason}` : ''}. Correct the price to send it again.</p>}
      {keeps && (out.length > 0 || canPrice) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {out.length > 0 && <button onClick={() => setOpen('back')} className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white"><Undo2 className="h-4 w-4" /> It's back</button>}
          {canPrice && <button onClick={() => setOpen('price')} className={small}>{unpriced ? 'Enter the price' : refused ? 'Correct and send again' : 'Change the price'}</button>}
          {out.length === t.items.length && t.items.every(priceOpen) && <button onClick={() => setOpen('cancel')} className="ml-auto text-xs font-medium text-slate-500 hover:text-red-600">It didn't go</button>}
        </div>
      )}
      {open === 'price' && <PriceSheet trip={t} onClose={() => setOpen(null)} />}
      {open === 'back' && <BackSheet trip={t} onClose={() => setOpen(null)} />}
      {open === 'cancel' && <CancelSheet trip={t} onClose={() => setOpen(null)} />}
    </div>
  )
}

// ── Send ─────────────────────────────────────────────────────────────
interface Line { machine: string; job: string | null; work: string; price: number | undefined }

/** One or more tools to one garage. From a repair, that machine is already on it. */
export function SendSheet({ job, machine, onClose }: { job?: MaintJob; machine?: MaintMachine; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: machines = [] } = useMaintMachines()
  const { data: jobs = [] } = useMaintJobs()
  // Newest open repair of a machine: what is wrong is already written there.
  const openJob = useMemo(() => { const m = new Map<string, MaintJob>(); for (const j of jobs) if (j.machine_id && isOpen(j.status) && !m.has(j.machine_id)) m.set(j.machine_id, j); return m }, [jobs])
  const lineFor = (id: string): Line => { const j = openJob.get(id); return { machine: id, job: j?.id ?? null, work: j?.title ?? '', price: undefined } }
  const [lines, setLines] = useState<Line[]>(() => job?.machine_id ? [{ machine: job.machine_id, job: job.id, work: job.title, price: undefined }] : machine ? [lineFor(machine.id)] : [])
  const [shop, setShop] = useState<Shop>({ vendor_id: null, name: '' })
  const [sent, setSent] = useState(localDay)
  const [due, setDue] = useState('')
  const [note, setNote] = useState('')
  const [mine, setMine] = useState(false)
  const [saving, setSaving] = useState(false)
  const byId = useMemo(() => new Map(machines.map(m => [m.id, m])), [machines])
  const free = useMemo(() => machines.filter(m => m.status !== 'retired' && !m.garage_trip_id && !lines.some(l => l.machine === m.id))
    .sort((a, b) => Number(b.open_jobs > 0) - Number(a.open_jobs > 0) || a.name.localeCompare(b.name))
    .map(m => ({ id: m.id, label: `${m.name} · ${m.code}`, sub: [openJob.get(m.id)?.title, machineLine(m), m.holder_name && `with ${m.holder_name}`].filter(Boolean).join(' · ') || undefined })), [machines, lines, openJob])
  const patch = (id: string, p: Partial<Line>) => setLines(ls => ls.map(l => l.machine === id ? { ...l, ...p } : l))
  const total = lines.reduce((s, l) => s + (l.price ?? 0), 0)
  const ready = lines.length > 0 && lines.every(l => l.work.trim()) && hasShop(shop) && !!sent

  async function send() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_garage_send', {
      p: { vendor_id: shop.vendor_id, garage: shop.name.trim() || null, sent_on: sent, due_back: due || null, note: note.trim() || null, paid_by_me: total > 0 && mine,
        items: lines.map(l => ({ machine_id: l.machine, job_id: l.job, work: l.work.trim(), price: l.price ?? null })) },
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc, job?.id)
    toast((data as { expense_id: string | null }).expense_id ? 'Sent, and the payment request is with finance' : 'Sent. Enter the price when the garage gives it', 'success')
    onClose()
  }

  return (
    <Sheet title="Send to a garage" sub="Everything going to the same garage goes on one trip and one bill." onClose={onClose} wide>
      <div className="space-y-3">
        <div><Label>Which garage?</Label><ShopPicker value={shop} onChange={setShop} placeholder="Pick a garage or repair person" /></div>
        <div className="space-y-2">
          <Label>What is going?</Label>
          {lines.map(l => {
            const m = byId.get(l.machine)
            return (
              <div key={l.machine} className="space-y-2 rounded-lg border p-2.5 dark:border-slate-700">
                <div className="flex items-center justify-between gap-2">
                  <p className="min-w-0 truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{m?.name ?? '…'} <span className="font-normal text-slate-500">{m ? [m.code, machineLine(m)].filter(Boolean).join(' · ') : ''}</span></p>
                  {(lines.length > 1 || (!job && !machine)) && <button type="button" onClick={() => setLines(ls => ls.filter(x => x.machine !== l.machine))} aria-label={`Remove ${m?.name ?? 'tool'}`} className="rounded p-1.5 text-slate-400 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>}
                </div>
                <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
                  <input value={l.work} onChange={e => patch(l.machine, { work: e.target.value })} placeholder="What is wrong, what to do" aria-label={`What is wrong with ${m?.name ?? 'it'}`} className={fieldCls} />
                  <FormattedNumberInput value={l.price} onChange={v => patch(l.machine, { price: v })} placeholder="Price, if known" className={fieldCls} />
                </div>
              </div>
            )
          })}
          <SearchableSelect value={null} onChange={id => id && setLines(ls => [...ls, lineFor(id)])} options={free} placeholder={lines.length ? 'Add another tool or machine' : 'Pick a tool or machine'} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><Label>Went on</Label><input type="date" value={sent} max={localDay()} onChange={e => setSent(e.target.value)} className={fieldCls} /></label>
          <label className="block"><Label hint="(optional)">Back by</Label><input type="date" value={due} min={sent} onChange={e => setDue(e.target.value)} className={fieldCls} /></label>
        </div>
        <label className="block"><Label hint="(optional)">Note</Label><input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Charger went with it" className={fieldCls} /></label>
        {total > 0 && <WhoPaid mine={mine} onChange={setMine} shop="garage" />}
        <p className="text-xs text-slate-500">{total > 0 ? `A payment request for ${birr(total)} goes to finance when you send it.` : 'No price yet? Send it anyway. The payment request is made when you enter the price.'}</p>
        <button onClick={send} disabled={!ready || saving} className={primary}><Send className="h-4 w-4" /> {saving ? 'Sending…' : `Send${lines.length > 1 ? ` ${lines.length} things` : ''} to the garage`}</button>
      </div>
    </Sheet>
  )
}

// ── Price ────────────────────────────────────────────────────────────
function PriceSheet({ trip: t, onClose }: { trip: GarageTrip; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const items = t.items.filter(priceOpen)
  const [prices, setPrices] = useState<Record<string, number | undefined>>(() => Object.fromEntries(items.map(i => [i.id, i.price == null ? undefined : Number(i.price)])))
  const [mine, setMine] = useState(items.some(i => i.paid_back))
  const [photos, setPhotos] = useState<DeliveryPhoto[]>([])
  const [saving, setSaving] = useState(false)
  const total = Object.values(prices).reduce<number>((s, p) => s + (p ?? 0), 0)
  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_garage_price', {
      p_trip: t.id, p_items: items.filter(i => prices[i.id] != null).map(i => ({ id: i.id, price: prices[i.id] })), p_mine: mine, p_receipt: photos[0] ?? null,
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast(data ? 'The payment request is with finance' : 'Saved. Nothing to pay', 'success')
    onClose()
  }
  return (
    <Sheet title="What does the garage charge?" sub={`${t.garage} · ${t.code}`} onClose={onClose}>
      <div className="space-y-3">
        {items.map(i => (
          <div key={i.id} className="grid grid-cols-[1fr_9rem] items-center gap-2">
            <label htmlFor={`p-${i.id}`} className="min-w-0 text-sm text-slate-700 dark:text-slate-200"><span className="block truncate font-medium">{i.name}</span><span className="block truncate text-xs text-slate-500">{i.code} · {i.work}</span></label>
            <FormattedNumberInput id={`p-${i.id}`} value={prices[i.id]} onChange={v => setPrices(p => ({ ...p, [i.id]: v }))} placeholder="Not said yet" className={fieldCls} />
          </div>
        ))}
        <p className="flex justify-between border-t pt-2 text-sm font-semibold text-slate-800 dark:border-slate-700 dark:text-slate-100"><span>Payment request</span><span className="tabular-nums">{birr(total)}</span></p>
        <WhoPaid mine={mine} onChange={setMine} shop="garage" />
        <div><Label hint="(if they gave one)">Photo of the bill</Label><PhotoUploader photos={photos} onChange={p => setPhotos(p.slice(-1))} folder="maintenance" label="Add photo" /></div>
        <button onClick={save} disabled={saving || !items.some(i => prices[i.id] != null)} className={primary}><Send className="h-4 w-4" /> {saving ? 'Sending…' : 'Send to finance'}</button>
      </div>
    </Sheet>
  )
}

// ── Back ─────────────────────────────────────────────────────────────
interface Result { here: boolean; fixed: boolean | null; condition: MachineCondition | ''; note: string; price: number | undefined }

export function BackSheet({ trip: t, only, onClose }: { trip: GarageTrip; only?: string; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const out = itemsOut(t)
  const [res, setRes] = useState<Record<string, Result>>(() => Object.fromEntries(out.map(i => [i.id, { here: !only || i.id === only, fixed: null, condition: '', note: '', price: i.price == null ? undefined : Number(i.price) }])))
  const [on, setOn] = useState(localDay)
  const [mine, setMine] = useState(false)
  const [photos, setPhotos] = useState<DeliveryPhoto[]>([])
  const [saving, setSaving] = useState(false)
  const set = (id: string, p: Partial<Result>) => setRes(r => ({ ...r, [id]: { ...r[id], ...p } }))
  const here = out.filter(i => res[i.id].here)
  const ok = (i: GarageItem) => { const r = res[i.id]; return r.fixed !== null && (r.fixed || !!r.note.trim()) && (i.pay_state !== null || r.price != null) }
  // Only a price given now needs to be asked about; a bill already made keeps who is paid.
  const newBill = here.some(i => i.pay_state === null && (res[i.id].price ?? 0) > 0)
  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_garage_back', {
      p_trip: t.id, p_on: on, p_mine: newBill && !t.items.some(i => i.pay_state === 'waiting') ? mine : null, p_receipt: photos[0] ?? null,
      p_items: here.map(i => { const r = res[i.id]; return { id: i.id, fixed: r.fixed, condition: r.condition || null, note: r.note.trim() || null, price: priceOpen(i) ? r.price ?? null : null } }),
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    for (const k of ['maint-job', 'maint-job-payments']) void qc.invalidateQueries({ queryKey: [k] })
    toast(newBill && data ? 'Back, and the payment request is with finance' : 'Back', 'success')
    onClose()
  }
  return (
    <Sheet title="Back from the garage" sub={`${t.garage} · ${t.code}. What works again closes its repair.`} onClose={onClose} wide>
      <div className="space-y-3">
        {out.map(i => {
          const r = res[i.id]
          return (
            <div key={i.id} className="space-y-2.5 rounded-lg border p-3 dark:border-slate-700">
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                <input type="checkbox" checked={r.here} onChange={e => set(i.id, { here: e.target.checked })} /> {i.name} <span className="font-normal text-slate-500">{i.code} · {i.work}</span>
              </label>
              {r.here && <>
                <div className="grid grid-cols-2 gap-1.5">
                  <button type="button" aria-pressed={r.fixed === true} onClick={() => set(i.id, { fixed: true })} className={`rounded-lg border px-3 py-2 text-sm font-medium ${r.fixed === true ? 'border-emerald-600 bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>It works now</button>
                  <button type="button" aria-pressed={r.fixed === false} onClick={() => set(i.id, { fixed: false })} className={`rounded-lg border px-3 py-2 text-sm font-medium ${r.fixed === false ? 'border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>Still not right</button>
                </div>
                <div className="grid gap-2 sm:grid-cols-[1fr_9rem]">
                  <input value={r.note} onChange={e => set(i.id, { note: e.target.value })} placeholder={r.fixed === false ? 'What is still wrong?' : 'What they did (optional)'} aria-label={`Note on ${i.name}`} className={fieldCls} />
                  {priceOpen(i) ? <FormattedNumberInput value={r.price} onChange={v => set(i.id, { price: v })} placeholder="Price, 0 if free" className={fieldCls} />
                    : <p className="self-center text-right text-sm tabular-nums text-slate-600 dark:text-slate-300">{i.price != null ? birr(Number(i.price)) : ''}</p>}
                </div>
                <div><Label hint="(optional)">Condition now</Label><ConditionPicker value={r.condition} onChange={c => set(i.id, { condition: c })} /></div>
              </>}
            </div>
          )
        })}
        <label className="block max-w-[12rem]"><Label>Came back on</Label><input type="date" value={on} min={t.sent_on} max={localDay()} onChange={e => setOn(e.target.value)} className={fieldCls} /></label>
        {newBill && !t.items.some(i => i.pay_state === 'waiting') && <WhoPaid mine={mine} onChange={setMine} shop="garage" />}
        {here.some(priceOpen) && <div><Label hint="(if they gave one)">Photo of the bill</Label><PhotoUploader photos={photos} onChange={p => setPhotos(p.slice(-1))} folder="maintenance" label="Add photo" /></div>}
        <button onClick={save} disabled={saving || !here.length || !here.every(ok)} className={primary}><Wrench className="h-4 w-4" /> {saving ? 'Saving…' : 'Take back'}</button>
      </div>
    </Sheet>
  )
}

function CancelSheet({ trip: t, onClose }: { trip: GarageTrip; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  async function go() {
    setSaving(true)
    const { error } = await supabase.rpc('maint_garage_cancel', { p_trip: t.id, p_reason: reason.trim() })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast('Trip cancelled', 'success')
    onClose()
  }
  return (
    <Sheet title="It didn't go?" sub={`${t.code} is removed, its payment request is taken back, and the repairs stay open.`} onClose={onClose}>
      <label className="block"><Label>Why</Label><input value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Fixed here instead" className={fieldCls} autoFocus /></label>
      <button onClick={go} disabled={!reason.trim() || saving} className={`mt-3 ${primary}`}>{saving ? 'Saving…' : 'Cancel the trip'}</button>
    </Sheet>
  )
}
