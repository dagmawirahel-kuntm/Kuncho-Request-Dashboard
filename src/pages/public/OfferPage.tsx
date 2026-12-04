import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { classLabel, COUNTER_AUTO } from '@/lib/hiredDispatch'
import { CheckCircle2, Clock, Crosshair, MapPin, Package, Truck, XCircle } from 'lucide-react'

interface OfferView {
  status: 'offered' | 'accepted' | 'declined' | 'countered' | 'lost' | 'refused'
  fare: number
  counter_fare: number | null
  counter_allowed: boolean
  taken: boolean
  mine: boolean
  trip_token: string | null
  driver: string | null
  job: string | null
  date: string | null
  vehicle: string | null
  pickup: string | null
  pickup_area: string | null
  dropoff: string | null
  dropoff_area: string | null
  items: { name: string; qty: number; unit: string | null }[]
  base?: string | null          // where he waits for work (566)
  ask_base?: boolean
  stands?: { id: string; name: string; area: string | null }[]
}

const etb = (n: number | null | undefined) => (n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }))

/**
 * A trip offered to a hired driver (565), opened from the link dispatch sends
 * by SMS or Telegram — no sign-in. He sees where, when and the fare, and
 * accepts, asks once for a different price, or says no. The first driver to
 * accept takes the trip and goes on to his trip link.
 */
export default function OfferPage() {
  const { token } = useParams<{ token: string }>()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const [price, setPrice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [answer, setAnswer] = useState<string | null>(null)

  const { data, isLoading, isError } = useQuery({
    queryKey: ['driver-offer', token],
    enabled: !!token,
    retry: 1,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('driver_offer', { p_token: token! })
      if (error) throw error
      return (data ?? null) as OfferView | null
    },
  })

  async function respond(kind: 'accept' | 'decline' | 'counter') {
    setError(null)
    const counter = kind === 'counter' ? Number(price) : null
    if (kind === 'counter' && !(counter && counter > 0)) { setError('Enter your price · ዋጋዎን ያስገቡ'); return }
    setBusy(true)
    const { data: res, error: err } = await supabase.rpc('driver_offer_respond', { p_token: token!, p_answer: kind, p_counter: counter })
    setBusy(false)
    if (err) { setError(err.message); return }
    const r = res as { result: string; trip_token?: string }
    if (r.result === 'accepted' && r.trip_token) { navigate(`/trip/${r.trip_token}`); return }
    setAnswer(r.result)
    setAsking(false)
    qc.invalidateQueries({ queryKey: ['driver-offer', token] })
  }

  if (isLoading) return <div className="min-h-screen bg-slate-100 py-20 text-center text-sm text-slate-500">Loading… / በመጫን ላይ…</div>
  if (isError || !data) {
    return <Notice tone="red" icon={<XCircle className="mt-0.5 h-6 w-6 shrink-0" />} title="This offer link is not valid" sub="ይህ አገናኝ ትክክል አይደለም። Call the person who sent it." />
  }
  if (data.mine && data.trip_token) {
    return <Notice tone="green" icon={<CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0" />} title="This trip is yours · ጉዞው የእርስዎ ነው"
      sub={<Link to={`/trip/${data.trip_token}`} className="font-semibold underline">Open your trip · ጉዞዎን ይክፈቱ</Link>} />
  }
  const state = answer ?? (data.taken ? 'taken' : data.status)
  if (state === 'taken' || state === 'lost') {
    return <Notice tone="slate" icon={<Truck className="mt-0.5 h-6 w-6 shrink-0" />} title="Another driver took this trip" sub="ይህን ጉዞ ሌላ ሹፌር ወስዶታል። Thank you — we'll send you the next one."
      extra={data.ask_base && token ? <BaseAsk token={token} stands={data.stands ?? []} /> : null} />
  }
  if (state === 'declined') {
    return <Notice tone="slate" icon={<XCircle className="mt-0.5 h-6 w-6 shrink-0" />} title="You said no to this trip" sub="ይህን ጉዞ አልተቀበሉም። Thank you for answering."
      extra={data.ask_base && token ? <BaseAsk token={token} stands={data.stands ?? []} /> : null} />
  }
  if (state === 'refused') {
    return <Notice tone="slate" icon={<XCircle className="mt-0.5 h-6 w-6 shrink-0" />} title={`Your price of ${etb(data.counter_fare)} ETB was not accepted`} sub="የጠየቁት ዋጋ አልተቀበለም። Thank you — we'll send you the next one." />
  }

  const day = data.date ? new Date(`${data.date}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) : null
  const waiting = state === 'countered'
  return (
    <div className="min-h-screen bg-slate-100 px-4 py-5 text-slate-800">
      <div className="mx-auto max-w-md space-y-3">
        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-400"><Truck className="h-4 w-4" /> Trip offer · የስራ ጥያቄ</p>
          <p className="mt-1 text-sm text-slate-500">{data.driver ? `${data.driver}, ` : ''}a trip for a {classLabel(data.vehicle)}</p>
          <p className="mt-2 text-4xl font-bold tabular-nums">{etb(data.fare)} <span className="text-base font-semibold text-slate-400">ETB</span></p>
          {day && <p className="mt-1 flex items-center gap-1.5 text-sm text-slate-600"><Clock className="h-4 w-4 text-slate-400" /> {day}</p>}
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-sm">
          <Stop n="1" title="Pick up · መጫኛ" name={data.pickup} area={data.pickup_area} />
          <div className="my-2 ml-2.5 h-5 border-l-2 border-dashed border-slate-200" />
          <Stop n="2" title="Deliver to · ማውረጃ" name={data.dropoff} area={data.dropoff_area} />
        </div>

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

        {error && <p className="rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

        {waiting ? (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-amber-900">
            <p className="font-semibold">You asked {etb(data.counter_fare)} ETB · {etb(data.counter_fare)} ብር ጠይቀዋል</p>
            <p className="text-sm">Our office will answer soon. If they agree, this page opens your trip. · ቢሮው በቅርቡ ይመልሳል።</p>
          </div>
        ) : asking ? (
          <div className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
            <p className="text-sm font-semibold">Your price · የእርስዎ ዋጋ (ETB)</p>
            <input inputMode="numeric" autoFocus value={price} onChange={e => setPrice(e.target.value.replace(/[^\d]/g, ''))}
              className="w-full rounded-xl border px-3 py-3 text-2xl font-bold tabular-nums outline-none focus:border-brand" />
            <p className="text-xs text-slate-500">
              Up to {etb(data.fare * COUNTER_AUTO)} ETB and the trip is yours at once. More than that, our office decides. You can ask only once.
              {' '}እስከ {etb(data.fare * COUNTER_AUTO)} ብር ወዲያውኑ ይሰጥዎታል። አንድ ጊዜ ብቻ መጠየቅ ይችላሉ።
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button onClick={() => setAsking(false)} className="rounded-xl border px-3 py-3 text-sm font-semibold">Back · ተመለስ</button>
              <button disabled={busy} onClick={() => respond('counter')} className="rounded-xl bg-slate-800 px-3 py-3 text-sm font-semibold text-white disabled:opacity-50">Send my price · ላክ</button>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <button disabled={busy} onClick={() => respond('accept')}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 py-4 text-lg font-bold text-white shadow-sm disabled:opacity-50">
              <CheckCircle2 className="h-6 w-6" /> {busy ? '…' : `Accept ${etb(data.fare)} ETB · እቀበላለሁ`}
            </button>
            <div className="grid grid-cols-2 gap-2">
              {data.counter_allowed
                ? <button disabled={busy} onClick={() => setAsking(true)} className="rounded-xl border bg-white px-3 py-3 text-sm font-semibold">Ask another price · ሌላ ዋጋ</button>
                : <span />}
              <button disabled={busy} onClick={() => respond('decline')} className="rounded-xl border bg-white px-3 py-3 text-sm font-semibold text-red-600">No, thanks · አልችልም</button>
            </div>
            <p className="pt-1 text-center text-xs text-slate-400">The first driver to accept takes the trip. · ቀድሞ የተቀበለ ጉዞውን ይወስዳል።</p>
          </div>
        )}

        {data.ask_base && token && <BaseAsk token={token} stands={data.stands ?? []} />}
      </div>
    </div>
  )
}

function Stop({ n, title, name, area }: { n: string; title: string; name: string | null; area: string | null }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-white">{n}</span>
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</p>
        <p className="text-base font-bold">{name ?? '—'}</p>
        {area && <p className="flex items-start gap-1 text-sm text-slate-500"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />{area}</p>}
      </div>
    </div>
  )
}

function Notice({ tone, icon, title, sub, extra }: { tone: 'red' | 'green' | 'slate'; icon: React.ReactNode; title: string; sub: React.ReactNode; extra?: React.ReactNode }) {
  const cls = { red: 'border-red-200 bg-red-50 text-red-900', green: 'border-emerald-200 bg-emerald-50 text-emerald-900', slate: 'border-slate-200 bg-white text-slate-800' }[tone]
  return (
    <div className="min-h-screen bg-slate-100 px-4 py-10">
      <div className={`mx-auto flex max-w-md items-start gap-3 rounded-xl border p-4 ${cls}`}>
        {icon}
        <div><p className="font-bold">{title}</p><div className="text-sm">{sub}</div></div>
      </div>
      {extra && <div className="mx-auto mt-3 max-w-md">{extra}</div>}
    </div>
  )
}

/**
 * Asked once (566): where the driver waits for work in the day. Trips that
 * start near there rank him higher, so they reach him sooner.
 */
function BaseAsk({ token, stands }: { token: string; stands: { id: string; name: string; area: string | null }[] }) {
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function save(location: string | null) {
    setBusy(true); setError(null)
    let at: GeolocationPosition | null = null
    if (!location) {
      at = await new Promise(resolve => {
        if (!navigator.geolocation) { resolve(null); return }
        navigator.geolocation.getCurrentPosition(resolve, () => resolve(null), { enableHighAccuracy: true, timeout: 10000 })
      })
      if (!at) { setBusy(false); setError('Couldn’t get your location — pick a place instead · ቦታዎን ማግኘት አልተቻለም'); return }
    }
    const { data, error: err } = await supabase.rpc('driver_set_base', {
      p_token: token, p_location: location,
      p_lat: at?.coords.latitude ?? null, p_lng: at?.coords.longitude ?? null, p_accuracy: at ? Math.round(at.coords.accuracy) : null,
    })
    setBusy(false)
    if (err) { setError(err.message); return }
    setSaved((data as { name: string | null }).name ?? 'your spot')
    qc.invalidateQueries({ queryKey: ['driver-offer', token] })
  }

  if (saved) {
    return <p className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm text-emerald-800">Saved: <b>{saved}</b>. Trips that start near there will reach you sooner. · ተመዝግቧል።</p>
  }
  return (
    <div className="space-y-2 rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-sm font-semibold">Where do you usually wait for work? · ስራ የሚጠብቁት የት ነው?</p>
      <p className="text-xs text-slate-500">During the day. Trips that start near there will reach you sooner.</p>
      <div className="grid grid-cols-2 gap-2">
        {stands.map(st => (
          <button key={st.id} disabled={busy} onClick={() => save(st.id)} className="rounded-xl border px-3 py-2.5 text-left text-sm font-semibold disabled:opacity-50">
            {st.name}{st.area && <span className="block text-[11px] font-normal text-slate-400">{st.area}</span>}
          </button>
        ))}
      </div>
      <button disabled={busy} onClick={() => save(null)} className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-800 px-3 py-3 text-sm font-semibold text-white disabled:opacity-50">
        <Crosshair className="h-4 w-4" /> {busy ? '…' : 'I’m there now — use my location · ያሉበትን ቦታ ይጠቀሙ'}
      </button>
      {error && <p className="text-sm text-red-700">{error}</p>}
    </div>
  )
}
