import { useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { mapHref } from '@/lib/dispatch'
import { CheckCircle2, KeyRound, MapPin, Navigation, Package, Phone, Truck, XCircle } from 'lucide-react'

interface Place { name: string | null; address: string | null; phone: string | null; contact: string | null; lat: number | null; lng: number | null; vendor?: string | null }
interface Sheet {
  job: string | null; status: string; date: string | null; po: string | null
  driver: string | null; plate: string | null
  pickup: Place; dropoff: Place
  items: { name: string; qty: number; unit: string | null }[]
  office: { name: string | null; phone: string | null }
  // hired trips booked through offers (565)
  hired?: boolean
  fare?: number | null
  payout?: string | null
  needs_code?: boolean
  code_locked?: boolean
  steps?: Partial<Record<Step | 'handover', string>>
}

type Step = 'arrived_pickup' | 'loaded' | 'on_the_way' | 'arrived_dropoff'
const STEPS: { key: Step; label: string }[] = [
  { key: 'arrived_pickup', label: 'I am at the pickup · መጫኛ ደርሻለሁ' },
  { key: 'loaded', label: 'Loaded · ጭኛለሁ' },
  { key: 'on_the_way', label: 'On the way · በመንገድ ላይ' },
  { key: 'arrived_dropoff', label: 'I am at the drop-off · ማውረጃ ደርሻለሁ' },
]

/** Where the phone is, if it says within 8 seconds; the step is saved either way. */
function here(): Promise<{ lat: number; lng: number; acc: number } | null> {
  return new Promise(resolve => {
    if (!navigator.geolocation) { resolve(null); return }
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy) }),
      () => resolve(null), { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 })
  })
}
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

/**
 * The driver's trip sheet (530): opened from the link logistics sends by
 * SMS or Telegram, no sign-in — where to go, what to carry, whom to call.
 * A hired driver who took the trip through an offer (565) also tells each
 * step here, with the phone's location when it allows, and closes the trip
 * with the four-digit code the receiver gives him once the goods are off.
 */
export default function TripSheetPage() {
  const { token } = useParams<{ token: string }>()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['trip-sheet', token],
    enabled: !!token,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('driver_trip_sheet', { p_token: token! })
      if (error) throw error
      return (data ?? null) as Sheet | null
    },
  })

  if (isLoading) return <div className="min-h-screen bg-slate-100 py-20 text-center text-sm text-slate-500">Loading… / በመጫን ላይ…</div>
  if (isError || !data) {
    return (
      <div className="min-h-screen bg-slate-100 px-4 py-10">
        <div className="mx-auto flex max-w-md items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-900">
          <XCircle className="mt-0.5 h-6 w-6 shrink-0" />
          <div>
            <p className="font-bold">This trip is not open any more</p>
            <p className="text-sm">ይህ ጉዞ ተዘግቷል ወይም አገናኙ ትክክል አይደለም። Call the person who sent it.</p>
          </div>
        </div>
      </div>
    )
  }

  const day = data.date ? new Date(`${data.date}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) : null
  return (
    <div className="min-h-screen bg-slate-100 px-4 py-5 text-slate-800">
      <div className="mx-auto max-w-md space-y-3">
        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400"><Truck className="h-4 w-4" /> Trip sheet · የጉዞ ዝርዝር</p>
          <h1 className="mt-1 text-lg font-bold">{data.job ?? 'Trip'}</h1>
          <p className="text-sm text-slate-500">{[day, data.po, data.driver, data.plate].filter(Boolean).join(' · ')}</p>
          {data.hired && data.fare != null && (
            <p className="mt-2 text-sm">
              <span className="text-2xl font-bold tabular-nums">{Number(data.fare).toLocaleString('en-US')}</span> <span className="text-slate-500">ETB</span>
              <span className="block text-xs text-slate-500">Paid once you enter the receiver's code{data.payout ? ` · ${data.payout}` : ' · at the gate'} · ኮዱን ሲያስገቡ ይከፈልዎታል</span>
            </p>
          )}
          {data.status === 'completed' && <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-700">Delivered — thank you · ደርሷል{data.hired ? '. The cashier can now pay you · ገንዘብ ቤቱ አሁን ይከፍልዎታል' : ''}</p>}
        </div>

        <PlaceCard step="1" title="Pick up · መጫኛ" place={data.pickup} />
        <PlaceCard step="2" title="Deliver to · ማውረጃ" place={data.dropoff} />

        {data.items.length > 0 && (
          <div className="rounded-2xl bg-white p-4 shadow-sm">
            <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><Package className="h-4 w-4 text-slate-400" /> What to carry · የሚጫነው</p>
            <ul className="divide-y text-sm">
              {data.items.map((i, k) => (
                <li key={k} className="flex justify-between gap-3 py-1.5">
                  <span>{i.name}</span>
                  <span className="shrink-0 font-semibold tabular-nums">{Number(i.qty).toLocaleString('en-US', { maximumFractionDigits: 3 })} {i.unit ?? ''}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {data.hired && data.status !== 'completed' && token && <TripSteps token={token} data={data} />}

        {data.office.phone && (
          <a href={`tel:${data.office.phone}`} className="flex items-center justify-center gap-2 rounded-2xl bg-slate-800 px-4 py-3 text-base font-semibold text-white">
            <Phone className="h-5 w-5" /> Call our office{data.office.name ? ` — ${data.office.name}` : ''}
          </a>
        )}
        <p className="pb-6 text-center text-xs text-slate-400">Any problem on the way, call us. ችግር ካለ ይደውሉልን።</p>
      </div>
    </div>
  )
}

function PlaceCard({ step, title, place }: { step: string; title: string; place: Place }) {
  const map = mapHref(place.lat, place.lng, place.address ?? place.name)
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-brand text-[11px] text-white">{step}</span> {title}
      </p>
      <p className="mt-1 text-base font-bold">{place.name ?? '—'}</p>
      {place.vendor && place.vendor !== place.name && <p className="text-sm text-slate-600">{place.vendor}</p>}
      {place.address && <p className="flex items-start gap-1 text-sm text-slate-500"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />{place.address}</p>}
      <div className="mt-3 grid grid-cols-2 gap-2">
        {map ? (
          <a href={map} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-1.5 rounded-xl border px-3 py-2.5 text-sm font-semibold text-brand">
            <Navigation className="h-4 w-4" /> Map
          </a>
        ) : <span />}
        {place.phone ? (
          <a href={`tel:${place.phone}`} className="flex items-center justify-center gap-1.5 rounded-xl bg-brand px-3 py-2.5 text-sm font-semibold text-white">
            <Phone className="h-4 w-4" /> Call{place.contact ? ` ${place.contact.split(' ')[0]}` : ''}
          </a>
        ) : <span />}
      </div>
    </div>
  )
}

/** The driver's own buttons: each step, then the receiver's handover code. */
function TripSteps({ token, data }: { token: string; data: Sheet }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [msg, setMsg] = useState<{ tone: 'red' | 'green'; text: string } | null>(null)
  const steps = data.steps ?? {}
  const next = STEPS.find(s => !steps[s.key])?.key

  async function step(key: Step) {
    setBusy(key); setMsg(null)
    const at = await here()
    const { error } = await supabase.rpc('driver_trip_step', { p_token: token, p_step: key, p_lat: at?.lat ?? null, p_lng: at?.lng ?? null, p_accuracy: at?.acc ?? null })
    setBusy(null)
    if (error) { setMsg({ tone: 'red', text: error.message }); return }
    qc.invalidateQueries({ queryKey: ['trip-sheet', token] })
  }

  async function handover() {
    if (!/^\d{4}$/.test(code)) { setMsg({ tone: 'red', text: 'The code has 4 numbers · ኮዱ 4 ቁጥር ነው' }); return }
    setBusy('code'); setMsg(null)
    const at = await here()
    const { data: res, error } = await supabase.rpc('driver_trip_handover', { p_token: token, p_code: code, p_lat: at?.lat ?? null, p_lng: at?.lng ?? null, p_accuracy: at?.acc ?? null })
    setBusy(null)
    if (error) { setMsg({ tone: 'red', text: error.message }); return }
    const r = res as { ok: boolean; left?: number; locked?: boolean }
    if (r.ok) { setMsg({ tone: 'green', text: 'Delivered — thank you · ደርሷል' }); qc.invalidateQueries({ queryKey: ['trip-sheet', token] }); return }
    setCode('')
    setMsg({ tone: 'red', text: r.locked || r.left === 0 ? 'Too many wrong codes — call our office · ብዙ ጊዜ ተሳስቷል፣ ቢሮውን ይደውሉ'
      : `Wrong code — ${r.left} tries left · ኮዱ ትክክል አይደለም (${r.left} ሙከራ ቀርቷል)` })
  }

  return (
    <div className="space-y-3 rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-sm font-semibold">Your trip · ጉዞዎ</p>
      <ol className="space-y-2">
        {STEPS.map((s, i) => {
          const done = steps[s.key]
          return (
            <li key={s.key}>
              {done ? (
                <div className="flex items-center gap-2 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">
                  <CheckCircle2 className="h-5 w-5 shrink-0" /><span className="flex-1">{s.label}</span><span className="tabular-nums text-xs">{hhmm(done)}</span>
                </div>
              ) : (
                <button disabled={!!busy} onClick={() => step(s.key)}
                  className={`flex w-full items-center gap-2 rounded-xl px-3 py-3 text-left text-sm font-semibold disabled:opacity-50 ${s.key === next ? 'bg-brand text-white' : 'border text-slate-600'}`}>
                  <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] ${s.key === next ? 'bg-white/25' : 'bg-slate-100'}`}>{i + 1}</span>
                  {busy === s.key ? 'Saving… · በማስቀመጥ ላይ…' : s.label}
                </button>
              )}
            </li>
          )
        })}
      </ol>

      {data.needs_code && (
        <div className="rounded-xl border-2 bg-violet-50 p-3" style={{ borderColor: '#ddd6fe' }}>
          <p className="flex items-center gap-2 text-sm font-semibold text-violet-900"><KeyRound className="h-4 w-4" /> Handover code · የማስረከቢያ ኮድ</p>
          <p className="mt-0.5 text-xs text-violet-800">When the goods are off the truck, ask whoever receives them for the 4-number code. · እቃው ሲወርድ ተቀባዩን ባለ 4 ቁጥር ኮድ ይጠይቁ።</p>
          {data.code_locked ? (
            <p className="mt-2 text-sm font-semibold text-red-700">Too many wrong codes — call our office · ቢሮውን ይደውሉ</p>
          ) : (
            <div className="mt-2 flex gap-2">
              <input inputMode="numeric" maxLength={4} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="0000"
                className="w-full min-w-0 rounded-xl border bg-white px-3 py-3 text-center font-mono text-2xl tracking-[0.5em] outline-none focus:border-violet-500" />
              <button disabled={!!busy || code.length !== 4} onClick={handover} className="shrink-0 rounded-xl bg-violet-700 px-4 text-sm font-bold text-white disabled:opacity-40">
                {busy === 'code' ? '…' : 'Done · ጨርሻለሁ'}
              </button>
            </div>
          )}
        </div>
      )}
      {msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.tone === 'red' ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700'}`}>{msg.text}</p>}
    </div>
  )
}
