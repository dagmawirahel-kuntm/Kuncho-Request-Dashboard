import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, Check, MapPin, PackageCheck, Phone, Plus, Truck, X } from 'lucide-react'
import { useToast } from '@/contexts/ToastContext'
import { Pill } from '@/components/record/Record'
import {
  addCollectionToDay, closeDay, etb, groupStops, removeTripFromDay, useDriverDays, useDriverDaysRefresh, useUnrecorded,
  type CloseArea, type DayStop, type DriverDay,
} from '@/lib/driverDays'

const card = 'rounded-2xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800'
const inputCls = 'w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
const dayWords = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })

/**
 * A buyer's hired driver for the day (575). Pickups recorded with the
 * driver and no fare land here; the evening close prices the day the way
 * drivers charge — pickups close together are one trip, each further area
 * an agreed extra — next to the usual price, and sends one payment request
 * per order, grouped so finance pays the driver once.
 */
export default function DriverDayPage() {
  const { data: days = [], isLoading } = useDriverDays()
  const { data: unrecorded = [] } = useUnrecorded()
  const open = days.filter(d => d.status === 'open')
  const closed = days.filter(d => d.status === 'closed')

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-12">
      <header>
        <Link to="/transportation" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Transport</Link>
        <h1 className="mt-1 flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Truck className="h-5 w-5 text-brand" /> My driver's day</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Pick the driver when you record a collection and leave the fare empty: every pickup he carries today gathers here. In the evening, price the day once.
        </p>
      </header>

      {unrecorded.length > 0 && <Unrecorded rows={unrecorded} days={open} />}

      {isLoading ? <div className={`${card} h-40 animate-pulse`} />
        : days.length === 0 ? (
          <div className={`${card} px-6 py-10 text-center text-sm text-slate-500`}>
            No driver's day yet. At your next collection choose <b>Hired truck</b>, pick the driver, and leave the fare empty.
          </div>
        ) : (
          <>
            {open.map(d => <OpenDay key={d.id} d={d} />)}
            {closed.map(d => <ClosedDay key={d.id} d={d} />)}
          </>
        )}
    </div>
  )
}

function DriverHead({ d }: { d: DriverDay }) {
  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-slate-800 dark:text-slate-100">{d.driver.name}</div>
        <div className="text-xs text-slate-500">{[dayWords(d.day), d.code, d.driver.plate].filter(Boolean).join(' · ')}</div>
      </div>
      {d.driver.phone && <a href={`tel:${d.driver.phone}`} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300"><Phone className="h-3.5 w-3.5" />{d.driver.phone}</a>}
      {d.status === 'closed' ? <Pill tone="green" icon={Check}>Closed · {etb(d.total)}</Pill> : <Pill tone="violet">Open</Pill>}
    </div>
  )
}

type Group = { name: string; amount: string; note: string }

function OpenDay({ d }: { d: DriverDay }) {
  const { toast } = useToast()
  const refresh = useDriverDaysRefresh()
  const stops = d.stops
  // Pickups within 1.5 km share an area to start with; the buyer can move them.
  const initial = useMemo(() => groupStops(stops), [stops])
  const [moved, setMoved] = useState<Record<string, number>>({})
  const groupOf = (s: DayStop, i: number) => moved[s.trip_id] ?? initial[i]
  const count = Math.max(0, ...stops.map((s, i) => groupOf(s, i) + 1))
  const [edits, setEdits] = useState<Record<number, Partial<Group>>>({})
  const [first, setFirst] = useState(0)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const groups = Array.from({ length: count }, (_, g) => {
    const members = stops.filter((s, i) => groupOf(s, i) === g)
    const lead = members.find(m => m.lat != null) ?? members[0]
    const isFirst = g === first
    const usual = lead ? (isFirst ? lead.first_usual : lead.extra_usual) : null
    const name = edits[g]?.name ?? (lead?.place || lead?.vendor || `Area ${g + 1}`)
    const amount = edits[g]?.amount ?? ''
    return { g, members, lead, usual, name, amount, note: edits[g]?.note ?? '', isFirst, basis: lead?.basis ?? null }
  }).filter(x => x.members.length > 0)
  const total = groups.reduce((n, x) => n + (Number(x.amount.replace(/,/g, '')) || 0), 0)
  const missing = groups.some(x => !(Number(x.amount.replace(/,/g, '')) >= 0) || x.amount.trim() === '')
  const firstOk = groups.some(x => x.isFirst)
  const setEdit = (g: number, patch: Partial<Group>) => setEdits(e => ({ ...e, [g]: { ...e[g], ...patch } }))

  async function close() {
    if (missing) { toast('Enter the price for every area (0 for none)', 'error'); return }
    if (!firstOk) { toast('Mark which area is the trip itself', 'error'); return }
    setBusy(true)
    try {
      const areas: CloseArea[] = groups.map(x => ({
        area_name: x.name, kind: x.isFirst ? 'first' : 'extra', amount: Number(x.amount.replace(/,/g, '')), note: x.note.trim() || undefined,
        lat: x.lead?.lat ?? null, lng: x.lead?.lng ?? null, trips: x.members.map(m => m.trip_id),
      }))
      const r = await closeDay(d.id, areas, note)
      toast(`Closed: ${etb(r.total)} for ${d.driver.name}${r.requests > 1 ? `, one payment for ${r.requests} pickups` : ''}${r.flagged ? ` · ${r.flagged} above the usual price — finance will see it` : ''}`, 'success')
      refresh()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally { setBusy(false) }
  }

  async function takeOff(s: DayStop) {
    try { await removeTripFromDay(s.trip_id); toast(`${s.bundle_code ?? 'Pickup'} taken off ${d.driver.name}'s day`, 'success'); refresh() }
    catch (e) { toast((e as Error).message, 'error') }
  }

  return (
    <section className={card}>
      <DriverHead d={d} />
      {stops.length === 0 ? <p className="px-4 py-6 text-center text-sm text-slate-400">No pickups on this day yet.</p> : (
        <div className="space-y-3 p-4">
          {groups.map(x => {
            const amt = Number(x.amount.replace(/,/g, ''))
            const high = x.usual != null && x.usual > 0 && amt > x.usual * 1.3
            return (
              <div key={x.g} className={`rounded-xl border p-3 ${x.isFirst ? 'border-brand/50 bg-brand/5' : 'dark:border-slate-700'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <MapPin className="h-4 w-4 shrink-0 text-brand" />
                  <input className="min-w-0 flex-1 rounded-md border-0 bg-transparent px-1 py-0.5 text-sm font-semibold text-slate-800 outline-none focus:ring-2 focus:ring-brand dark:text-slate-100"
                    value={x.name} onChange={e => setEdit(x.g, { name: e.target.value })} aria-label="Area name" />
                  <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                    <input type="radio" name={`first-${d.id}`} checked={x.isFirst} onChange={() => setFirst(x.g)} className="accent-brand" />
                    The trip
                  </label>
                  {!x.isFirst && <span className="text-[11px] text-slate-500">extra area</span>}
                </div>
                <ul className="mt-2 space-y-1">
                  {x.members.map(m => (
                    <li key={m.trip_id} className="flex flex-wrap items-center gap-2 text-sm">
                      <PackageCheck className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                      <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">
                        {m.vendor ?? 'Vendor'}{m.bundle_code ? ` · ${m.bundle_code}` : ''}{m.project ? <span className="text-xs text-slate-400"> · {m.project}</span> : null}
                      </span>
                      {count > 1 || groups.length > 1 ? (
                        <select className="rounded-md border px-1.5 py-1 text-xs dark:border-slate-600 dark:bg-slate-900" aria-label="Area"
                          value={groupOf(m, stops.indexOf(m))}
                          onChange={e => setMoved(mv => ({ ...mv, [m.trip_id]: Number(e.target.value) }))}>
                          {groups.map(o => <option key={o.g} value={o.g}>{o.name}</option>)}
                          <option value={count}>A new area</option>
                        </select>
                      ) : (
                        <button type="button" onClick={() => setMoved(mv => ({ ...mv, [m.trip_id]: count }))} className="text-[11px] text-slate-400 hover:text-brand">
                          <Plus className="inline h-3 w-3" /> another area
                        </button>
                      )}
                      <button type="button" onClick={() => takeOff(m)} title="He didn't carry this one" aria-label="Take off this day" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600 dark:hover:bg-slate-700"><X className="h-3.5 w-3.5" /></button>
                    </li>
                  ))}
                </ul>
                <div className="mt-2 grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
                  <label className="text-[11px] text-slate-500">{x.isFirst ? 'Trip price (ETB)' : 'Extra for this area (ETB)'}
                    <input className={`${inputCls} mt-0.5 text-right tabular-nums`} inputMode="decimal" value={x.amount}
                      onChange={e => setEdit(x.g, { amount: e.target.value })} placeholder={x.usual ? String(x.usual) : '0'} />
                  </label>
                  <label className="text-[11px] text-slate-500">Note {high ? '(why above the usual?)' : '(optional)'}
                    <input className={`${inputCls} mt-0.5`} value={x.note} onChange={e => setEdit(x.g, { note: e.target.value })}
                      placeholder={x.isFirst ? 'e.g. heavy load' : 'e.g. asked extra for the second stop'} />
                  </label>
                </div>
                <p className={`mt-1 text-[11px] ${high ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-slate-400'}`}>
                  {high && <AlertTriangle className="mr-1 inline h-3 w-3" />}
                  {x.usual ? `Usual ${x.isFirst ? 'trip' : 'extra'} here: about ${etb(x.usual)}${x.basis ? ` (${x.basis}${x.isFirst ? '' : '; half a trip until there are extras to learn from'})` : ''}` : 'No usual price yet'}
                  {high ? ' — this is well above it; it will be flagged, not blocked.' : ''}
                </p>
              </div>
            )
          })}
          <label className="block text-[11px] text-slate-500">Note for the day (optional)
            <input className={`${inputCls} mt-0.5`} value={note} onChange={e => setNote(e.target.value)} placeholder="Anything finance should know" />
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3 dark:border-slate-700">
            <div className="text-sm text-slate-600 dark:text-slate-300">
              {stops.length} pickup{stops.length === 1 ? '' : 's'} · {groups.length} area{groups.length === 1 ? '' : 's'} · <b className="tabular-nums text-slate-800 dark:text-slate-100">{etb(total)}</b>
            </div>
            <button onClick={close} disabled={busy || missing || !firstOk}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand/90 disabled:opacity-50">
              <Check className="h-4 w-4" />{busy ? 'Closing…' : 'Close the day and request payment'}
            </button>
          </div>
          <p className="text-[11px] text-slate-400">Each order carries its area's share, on its own project. Finance pays {d.driver.name} once for the day.</p>
        </div>
      )}
    </section>
  )
}

function ClosedDay({ d }: { d: DriverDay }) {
  return (
    <section className={card}>
      <DriverHead d={d} />
      <ul className="divide-y text-sm dark:divide-slate-700/60">
        {d.areas.map(a => (
          <li key={a.seq} className="flex flex-wrap items-center gap-2 px-4 py-2">
            <span className="min-w-0 flex-1 text-slate-700 dark:text-slate-200">{a.area_name} <span className="text-xs text-slate-400">· {a.kind === 'first' ? 'the trip' : 'extra area'}{a.note ? ` · ${a.note}` : ''}</span></span>
            {a.flagged && <Pill tone="amber" icon={AlertTriangle}>Above usual{a.usual ? ` (${etb(a.usual)})` : ''}</Pill>}
            <span className="font-semibold tabular-nums">{etb(a.amount)}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-x-3 gap-y-1 border-t px-4 py-2 text-xs text-slate-500 dark:border-slate-700">
        {d.stops.map(s => s.expense_id
          ? <Link key={s.trip_id} to={`/expenses/${s.expense_id}`} className="text-brand hover:underline">{s.bundle_code ?? s.vendor} · {etb(s.amount)}</Link>
          : <span key={s.trip_id}>{s.bundle_code ?? s.vendor} · {etb(s.amount)}</span>)}
      </div>
    </section>
  )
}

function Unrecorded({ rows, days }: { rows: { grn_id: string; bundle_code: string | null; vendor: string | null; project: string | null }[]; days: DriverDay[] }) {
  const { toast } = useToast()
  const refresh = useDriverDaysRefresh()
  const [busy, setBusy] = useState<string | null>(null)
  async function add(day: DriverDay, grn: string) {
    setBusy(grn)
    try { await addCollectionToDay(day.id, grn); toast(`Added to ${day.driver.name}'s day`, 'success'); refresh() }
    catch (e) { toast((e as Error).message, 'error') }
    finally { setBusy(null) }
  }
  return (
    <section className="rounded-2xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-800/40 dark:bg-amber-900/10">
      <h2 className="flex items-center gap-1.5 text-sm font-semibold text-amber-900 dark:text-amber-200"><AlertTriangle className="h-4 w-4" /> Collected today, no truck recorded</h2>
      <p className="mt-0.5 text-xs text-amber-800/80 dark:text-amber-300/80">If a driver of yours carried it, add it to his day so he's paid for it.</p>
      <ul className="mt-2 space-y-1.5">
        {rows.map(r => (
          <li key={r.grn_id} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">{r.vendor ?? 'Vendor'}{r.bundle_code ? ` · ${r.bundle_code}` : ''}{r.project ? ` · ${r.project}` : ''}</span>
            {days.length === 0 ? <span className="text-xs text-slate-500">No driver's day open</span>
              : days.map(d => (
                <button key={d.id} type="button" disabled={busy === r.grn_id} onClick={() => add(d, r.grn_id)}
                  className="rounded-md border border-amber-300 bg-white px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-700 dark:bg-slate-800 dark:text-amber-300">
                  Carried by {d.driver.name}
                </button>
              ))}
          </li>
        ))}
      </ul>
    </section>
  )
}
