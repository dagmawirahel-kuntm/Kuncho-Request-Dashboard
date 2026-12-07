import { useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { smsHref, telegramHref, type DispatchRow } from '@/lib/dispatch'
import {
  birr, classLabel, COUNTER_AUTO, OFFER_STATUS, offerMessage, offerUrl, priceWord, ROUND_MINUTES,
  useCandidates, useDispatchQuote, useOffers, useOffersRefresh, type Candidate, type Offer,
} from '@/lib/hiredDispatch'
import { HIRED_CLASS_LABEL } from '@/lib/transport'
import { Check, Copy, MapPin, MessageSquare, PhoneOff, Repeat, Send, Star, Timer, X } from 'lucide-react'

/** Ticks every 30 s, for "sent 4 min ago" and the next-round nudge. */
function useNow() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t) }, [])
  return now
}

const ago = (iso: string, now: number) => {
  const m = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000))
  return m < 60 ? `${m} min` : `${Math.round(m / 60)} h`
}

/**
 * Find a hired driver for a job (565): the fare comes from the estimator,
 * the drivers are ranked, and the top three are offered the trip by link.
 * The first to accept gets it; a driver may ask once for up to 20% more and
 * get it at once — anything above that waits for an answer here.
 */
export function FindDriverDialog({ r, onClose }: { r: DispatchRow; onClose: () => void }) {
  const { toast } = useToast()
  const refresh = useOffersRefresh()
  const now = useNow()
  const [cls, setCls] = useState<string | null>(r.vehicle_class)
  const { data: quote } = useDispatchQuote(r.id, cls)
  const { data: candidates = [], isLoading, error: rankError } = useCandidates(r.id, cls)
  const { data: offers = [] } = useOffers(r.id)
  const [fareInput, setFareInput] = useState<string | null>(null)
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const [busy, setBusy] = useState(false)
  const route = `${r.pickup ?? r.vendor_name ?? '?'} → ${r.dropoff ?? '?'}`

  const suggested = r.quoted_fare ?? quote?.estimate ?? null
  const fareText = fareInput ?? (suggested != null ? String(Math.round(suggested)) : '')
  const fare = Number(fareText) || 0

  // the next three who haven't been asked, aren't on another trip, and can be reached
  const defaultPick = useMemo(() => {
    const fresh = candidates.filter(c => !c.already_offered && !c.busy)
    const reachable = fresh.filter(c => c.phone)
    return new Set([...reachable, ...fresh.filter(c => !c.phone)].slice(0, 3).map(c => c.driver_id))
  }, [candidates])
  const chosen = picked ?? defaultPick

  const waiting = offers.filter(o => o.status === 'offered')
  const lastSent = offers.reduce<string | null>((m, o) => (!m || o.sent_at > m ? o.sent_at : m), null)
  const roundOpen = waiting.length > 0 && lastSent != null && now - new Date(lastSent).getTime() < ROUND_MINUTES * 60_000

  function toggle(id: string) {
    const next = new Set(chosen)
    if (next.has(id)) next.delete(id)
    else if (next.size < 5) next.add(id)
    else toast('Five drivers at a time at most', 'error')
    setPicked(next)
  }

  async function send() {
    if (fare <= 0) { toast('Set the fare', 'error'); return }
    if (chosen.size === 0) { toast('Pick at least one driver', 'error'); return }
    setBusy(true)
    const { error } = await supabase.rpc('dispatch_send_offers', { p_job: r.id, p_fare: fare, p_drivers: [...chosen], p_class: cls })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    setPicked(null)
    refresh()
    toast(`Offered to ${chosen.size} driver${chosen.size === 1 ? '' : 's'} — now send each one the link`, 'success')
  }

  async function decide(o: Offer, accept: boolean) {
    setBusy(true)
    const { data, error } = await supabase.rpc('dispatch_counter_decide', { p_offer: o.id, p_accept: accept })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    refresh()
    const res = (data as { result?: string } | null)?.result
    toast(res === 'accepted' ? `${o.transport_drivers?.full_name} gets the trip at ${birr(o.counter_fare)} ETB` : res === 'taken' ? 'Someone else already took it' : 'Price refused', 'success')
    if (res === 'accepted') onClose()
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-t-2xl bg-white shadow-xl dark:bg-slate-800 sm:rounded-2xl" onClick={e => e.stopPropagation()}>
        <header className="flex shrink-0 items-start justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
          <div className="min-w-0">
            <p className="font-semibold text-slate-800 dark:text-slate-100">Find a driver</p>
            <p className="truncate text-xs text-slate-500">{r.request_name} · {route}</p>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
          {/* the fare */}
          <section className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Vehicle</span>
              <select value={cls ?? ''} onChange={e => { setCls(e.target.value || null); setFareInput(null); setPicked(null) }}
                className="mt-1 w-full rounded-md border px-2.5 py-2 text-sm dark:border-slate-600 dark:bg-slate-900">
                <option value="">Any size</option>
                {Object.entries(HIRED_CLASS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">Fare (ETB)</span>
              <input inputMode="numeric" value={fareText} onChange={e => setFareInput(e.target.value.replace(/[^\d]/g, ''))}
                className="mt-1 w-full rounded-md border px-2.5 py-2 text-sm font-semibold tabular-nums dark:border-slate-600 dark:bg-slate-900" />
            </label>
            <p className="col-span-2 -mt-1 text-[11px] text-slate-500">
              {quote?.estimate != null
                ? <>Going rate {birr(quote.low)}–{birr(quote.high)} ETB for a {classLabel(quote.class)}{quote.km ? `, ${quote.km} km` : ''} ({quote.jobs ?? 0} past trips, {quote.confidence ?? 'rough'} guess).</>
                : 'No going rate for this route yet — set the fare yourself.'}
              {' '}Drivers can ask once for up to {Math.round((COUNTER_AUTO - 1) * 100)}% more ({birr(fare * COUNTER_AUTO)}) and get it at once; more than that comes to you.
            </p>
          </section>

          {/* offers sent */}
          {offers.length > 0 && (
            <section>
              <h3 className="mb-1.5 flex items-center justify-between text-xs font-semibold uppercase tracking-wide text-slate-500">
                <span>Offered</span>
                {roundOpen && lastSent && <span className="inline-flex items-center gap-1 font-normal normal-case text-slate-400"><Timer className="h-3 w-3" /> sent {ago(lastSent, now)} ago — give them {ROUND_MINUTES} min</span>}
              </h3>
              <ul className="space-y-1.5">
                {offers.map(o => <OfferRow key={o.id} o={o} route={route} now={now} busy={busy} onDecide={decide} />)}
              </ul>
              {!roundOpen && offers.every(o => o.status !== 'accepted') && (
                <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">
                  {waiting.length > 0 ? `${ROUND_MINUTES} minutes have passed — offer it to the next drivers below.` : 'No one has taken it — offer it to the next drivers below.'}
                  {waiting.length > 0 && ' The ones still waiting can still accept; the first one wins.'}
                </p>
              )}
            </section>
          )}

          {/* who to offer it to */}
          <section>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{offers.length ? 'Offer to the next drivers' : 'Offer to'}</h3>
            {isLoading ? <p className="py-6 text-center text-sm text-slate-400">Ranking drivers…</p>
              : rankError ? <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">Couldn’t rank the drivers: {(rankError as Error).message}</p>
              : candidates.length === 0 ? <p className="py-6 text-center text-sm text-slate-400">No active driver with a {classLabel(cls)}. Try “Any size”.</p>
              : (
                <ul className="divide-y rounded-xl border dark:divide-slate-700 dark:border-slate-700">
                  {candidates.map(c => <CandidateRow key={c.driver_id} c={c} on={chosen.has(c.driver_id)} onToggle={() => toggle(c.driver_id)} />)}
                </ul>
              )}
          </section>
        </div>

        <footer className="shrink-0 border-t px-4 py-3 dark:border-slate-700">
          <button onClick={send} disabled={busy || chosen.size === 0 || fare <= 0}
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">
            <Send className="h-4 w-4" /> {busy ? 'Sending…' : `Offer ${birr(fare)} ETB to ${chosen.size} driver${chosen.size === 1 ? '' : 's'}`}
          </button>
          <p className="mt-1.5 text-center text-[11px] text-slate-400">Then send each one their link below by SMS or Telegram. The first to accept takes it.</p>
        </footer>
      </div>
    </div>
  )
}

const TIER_TONE: Record<Candidate['tier'], string> = {
  A: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  B: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300',
  C: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
}

function CandidateRow({ c, on, onToggle }: { c: Candidate; on: boolean; onToggle: () => void }) {
  const price = priceWord(c.price_ratio)
  const disabled = c.already_offered
  return (
    <li>
      <button type="button" onClick={onToggle} disabled={disabled}
        className={`flex w-full items-center gap-3 px-3 py-2 text-left text-sm ${disabled ? 'opacity-50' : 'hover:bg-slate-50 dark:hover:bg-slate-700/40'}`}>
        <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border ${on ? 'border-brand bg-brand text-white' : 'dark:border-slate-500'}`}>
          {on && <Check className="h-3.5 w-3.5" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className={`rounded px-1.5 text-[10px] font-bold ${TIER_TONE[c.tier]}`} title="A: well rated, fair price, takes trips, close by. C: new or rarely takes them.">{c.tier}</span>
            <span className="truncate font-medium text-slate-800 dark:text-slate-100">{c.name}</span>
            {c.plate && <span className="shrink-0 text-xs text-slate-400">{c.plate}</span>}
          </span>
          <span className="mt-0.5 flex flex-wrap gap-x-2 text-[11px] text-slate-500">
            <span>{c.trips} trip{c.trips === 1 ? '' : 's'}</span>
            {c.rating != null && <span className="inline-flex items-center gap-0.5"><Star className="h-3 w-3 fill-amber-400 text-amber-400" />{c.rating} ({c.ratings})</span>}
            {c.vendor_regular && <span className="inline-flex items-center gap-0.5 font-semibold text-sky-700 dark:text-sky-300"><Repeat className="h-3 w-3" />vendor’s regular{c.vendor_trips ? ` · ${c.vendor_trips} trips` : ''}</span>}
            {c.base_name
              ? <span className={`inline-flex items-center gap-0.5 ${c.base_km != null && c.base_km <= 3 ? 'font-semibold text-emerald-700 dark:text-emerald-400' : ''}`}><MapPin className="h-3 w-3" />waits at {c.base_name}{c.base_km != null ? ` · ${c.base_km} km` : ''}</span>
              : <span className="text-slate-400">no stand</span>}
            {price && <span className={price.tone}>{price.label}</span>}
            {c.offers >= 2 && <span>took {c.accepted} of {c.offers} offers</span>}
            {c.busy && <span className="font-semibold text-amber-600">on another trip</span>}
            {c.already_offered && <span>already offered</span>}
          </span>
        </span>
        {c.phone ? <span className="shrink-0 text-xs tabular-nums text-slate-500">{c.phone}</span>
          : <span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-amber-600" title="Send by Telegram or copy the link — or add the phone on the Drivers page"><PhoneOff className="h-3 w-3" /> no phone</span>}
      </button>
    </li>
  )
}

function OfferRow({ o, route, now, busy, onDecide }: { o: Offer; route: string; now: number; busy: boolean; onDecide: (o: Offer, accept: boolean) => void }) {
  const { toast } = useToast()
  const d = o.transport_drivers
  const s = OFFER_STATUS[o.status]
  const msg = offerMessage(d?.full_name ?? null, route, Number(o.fare), o.token)
  return (
    <li className="rounded-lg border px-2.5 py-2 text-sm dark:border-slate-700">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-slate-700 dark:text-slate-200">{d?.full_name ?? 'Driver'}</span>
        <span className="text-xs tabular-nums text-slate-500">{birr(o.fare)}{o.counter_fare && o.status !== 'countered' ? ` → ${birr(o.counter_fare)}` : ''}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${s.tone}`}>{s.label}</span>
      </div>
      <p className="mt-0.5 text-[11px] text-slate-400">
        Round {o.round} · sent {ago(o.sent_at, now)} ago{o.seen_at ? ` · opened ${ago(o.seen_at, now)} ago` : ' · not opened yet'}
      </p>
      {o.status === 'countered' && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
          <span className="flex-1">Asks <b>{birr(o.counter_fare)} ETB</b> ({Math.round((Number(o.counter_fare) / Number(o.fare) - 1) * 100)}% over)</span>
          <button disabled={busy} onClick={() => onDecide(o, true)} className="rounded-md bg-emerald-600 px-2.5 py-1 font-semibold text-white">Give it to him</button>
          <button disabled={busy} onClick={() => onDecide(o, false)} className="rounded-md border border-amber-300 px-2.5 py-1 font-semibold dark:border-amber-700">Refuse</button>
        </div>
      )}
      {o.status === 'offered' && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {d?.phone && <a href={smsHref(d.phone, msg)} className="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-1 text-xs font-semibold text-white"><MessageSquare className="h-3 w-3" /> SMS</a>}
          <a href={telegramHref(offerUrl(o.token), msg)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md bg-sky-600 px-2 py-1 text-xs font-semibold text-white"><Send className="h-3 w-3" /> Telegram</a>
          <button onClick={() => { navigator.clipboard?.writeText(msg); toast('Offer copied', 'success') }} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs dark:border-slate-600"><Copy className="h-3 w-3" /> Copy</button>
          <a href={offerUrl(o.token)} target="_blank" rel="noreferrer" className="px-1 py-1 text-xs text-brand hover:underline">See his page</a>
        </div>
      )}
    </li>
  )
}
