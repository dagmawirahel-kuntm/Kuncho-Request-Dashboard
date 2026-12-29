// Where am I (576): anyone on staff pins the place they're standing at — a
// site, a vendor's shop, a bank branch — from their phone, so the company's
// map fills up from the people who are out there every day.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Loader2, LocateFixed, MapPin, RotateCcw, Trophy } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useProjects, useVendors } from '@/hooks/useLookups'
import { workProjectOptions, type PickerProject } from '@/lib/buckets'
import { BaseMap, type MapPin as MapPinT } from '@/components/map/BaseMap'
import { areaName } from '@/components/map/geo'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { LOCATION_KIND, LOCATION_WRITERS } from '@/lib/locations'
import type { LocationKind } from '@/types/database'

type Fix = { lat: number; lng: number; accuracy: number }
type Near = { id: string; location_name: string; kind: LocationKind; area: string | null; vendor_name: string | null; project_name: string | null; latitude: number; longitude: number; dist: number; pins: number }
type Unlocated = { id: string; location_name: string; kind: LocationKind; area: string | null }
type Summary = {
  mine: number; mine_all: number; vendors_without: number; places_without: number
  board: { name: string; places: number; pins: number; me: boolean }[]
  recent: { at: string; who: string; action: 'added' | 'located' | 'confirmed'; location_id: string | null; place: string | null; kind: LocationKind | null }[]
}

// The kinds people are most likely to be standing at come first.
const PIN_KINDS: LocationKind[] = ['vendor_shop', 'site', 'bank', 'market', 'office', 'client', 'workshop', 'warehouse', 'stand', 'other']

const input = 'w-full rounded-lg border bg-white px-3 py-2.5 text-sm text-slate-800 outline-none placeholder:text-slate-400 focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'
const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'

/** The phone's best reading within a few seconds (the first one is often rough). */
function findMe(): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject(new Error('This browser has no location service')); return }
    let best: Fix | null = null
    const done = () => {
      navigator.geolocation.clearWatch(watch); clearTimeout(timer)
      if (best) resolve(best); else reject(new Error('Your phone gave no location. Check that location is on for this browser'))
    }
    const watch = navigator.geolocation.watchPosition(
      p => {
        const fix = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }
        if (!best || fix.accuracy < best.accuracy) best = fix
        if (fix.accuracy <= 20) done()
      },
      err => { if (!best) { navigator.geolocation.clearWatch(watch); clearTimeout(timer); reject(new Error(err.code === 1 ? 'Location is blocked for this site. Allow it in your browser settings, then try again' : err.message)) } },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    )
    const timer = setTimeout(done, 12000)
  })
}

function KindBadge({ kind }: { kind: LocationKind | null }) {
  const k = LOCATION_KIND[kind ?? 'other'] ?? LOCATION_KIND.other
  const Icon = k.icon
  return <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${k.cls}`}><Icon className="h-3 w-3" />{k.label}</span>
}

/** `embedded`: inside the floating drop's panel, which has its own title. */
export default function WhereAmIPage({ embedded = false }: { embedded?: boolean }) {
  const { hasRole } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const canEdit = hasRole(...LOCATION_WRITERS)

  const [fix, setFix] = useState<Fix | null>(null)
  const [finding, setFinding] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [landmark, setLandmark] = useState<string | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [saved, setSaved] = useState<{ name: string; action: string; vendor_set: boolean } | null>(null)

  // The new-place form.
  const [kind, setKind] = useState<LocationKind | null>(null)
  const [name, setName] = useState('')
  const [vendorId, setVendorId] = useState<string | null>(null)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [note, setNote] = useState('')

  const around = useQuery({
    queryKey: ['where-am-i', fix?.lat, fix?.lng],
    enabled: !!fix,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('where_am_i', { p_lat: fix!.lat, p_lng: fix!.lng, p_accuracy: fix!.accuracy })
      if (error) throw error
      return data as { radius: number; near: Near[]; unlocated: Unlocated[] }
    },
  })
  const summary = useQuery({
    queryKey: ['place-pins-summary'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('place_pins_summary')
      if (error) throw error
      return data as Summary
    },
  })

  const { data: vendors = [] } = useVendors()
  const { data: projects = [] } = useProjects()
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const vendorOptions = useMemo(() => [...vendors]
    .sort((a: any, b: any) => Number(!!a.location_id) - Number(!!b.location_id) || String(a.vendor_name ?? '').localeCompare(String(b.vendor_name ?? '')))
    .map((v: any) => ({ id: v.id, label: v.vendor_name, sub: v.location_id ? 'already has a place' : 'no place yet' })), [vendors])
  const projectOptions = useMemo(() => workProjectOptions(projects as PickerProject[], projectId), [projects, projectId])
  /* eslint-enable @typescript-eslint/no-explicit-any */

  const locate = async () => {
    setFinding(true); setProblem(null); setSaved(null); setLandmark(null)
    try {
      const f = await findMe()
      setFix(f)
      areaName(f.lat, f.lng).then(setLandmark).catch(() => {})
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setFinding(false)
    }
  }
  // Start looking as soon as the page opens: that's what it's for.
  useEffect(() => { locate() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const pin = async (args: { location_id?: string }) => {
    if (!fix) return
    const isNew = !args.location_id
    if (isNew && !kind) { toast('Say what kind of place it is', 'error'); return }
    if (isNew && name.trim().length < 2) { toast('Give the place a name', 'error'); return }
    setSaving(args.location_id ?? 'new')
    const { data, error } = await supabase.rpc('pin_place', {
      p_lat: fix.lat, p_lng: fix.lng, p_accuracy: fix.accuracy,
      p_location_id: args.location_id ?? null,
      p_name: isNew ? name.trim() : null, p_kind: isNew ? kind : null,
      p_vendor_id: isNew && kind === 'vendor_shop' ? vendorId : null,
      p_project_id: isNew && (kind === 'site' || kind === 'client') ? projectId : null,
      p_address: landmark, p_note: isNew ? note.trim() || null : null,
    })
    setSaving(null)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { name: string; action: string; vendor_set: boolean }
    setSaved(r)
    setKind(null); setName(''); setVendorId(null); setProjectId(null); setNote('')
    qc.invalidateQueries({ queryKey: ['where-am-i'] })
    qc.invalidateQueries({ queryKey: ['place-pins-summary'] })
    qc.invalidateQueries({ queryKey: ['locations'] })
    qc.invalidateQueries({ queryKey: ['vendors-lookup'] })
  }

  const near = around.data?.near ?? []
  const unlocated = around.data?.unlocated ?? []
  const mapPins: MapPinT[] = fix ? [
    { id: 'me', name: 'You', lat: fix.lat, lng: fix.lng, color: '#2563eb', size: 14, label: true, sub: `± ${fix.accuracy} m` },
    ...near.map(n => ({ id: n.id, name: n.location_name, lat: Number(n.latitude), lng: Number(n.longitude), sub: `${n.dist} m away`, color: '#64748b' })),
  ] : []

  const rough = fix && fix.accuracy > 100
  const s = summary.data

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        {!embedded && <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Where am I</h1>}
        <p className="text-sm text-slate-500 dark:text-slate-400">At a site, a vendor's shop or a bank branch? Pin it, so everyone can find it next time.</p>
      </div>

      {/* Your position */}
      <section className={`${card} p-4`}>
        {finding ? (
          <p className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-300"><Loader2 className="h-4 w-4 animate-spin" />Asking your phone where you are…</p>
        ) : problem ? (
          <div className="space-y-2">
            <p className="text-sm text-red-600">{problem}</p>
            <button onClick={locate} className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-white"><LocateFixed className="h-4 w-4" />Find me</button>
          </div>
        ) : fix ? (
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-medium text-slate-800 dark:text-slate-100">{landmark ?? 'Finding the nearest landmark…'}</p>
              <p className={`text-xs ${rough ? 'text-amber-600' : 'text-slate-500'}`}>
                Accurate to ± {fix.accuracy} m{rough ? ' — rough. Step outside or turn on precise location, then try again' : ''}
              </p>
            </div>
            <button onClick={locate} className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-600 dark:text-slate-300"><RotateCcw className="h-3.5 w-3.5" />Again</button>
          </div>
        ) : (
          <button onClick={locate} className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-white"><LocateFixed className="h-4 w-4" />Find me</button>
        )}
      </section>

      {saved && (
        <section className="flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <b>{saved.name}</b> {saved.action === 'added' ? 'is on the map now.' : saved.action === 'located' ? 'has its location now.' : 'confirmed — thanks.'}
            {saved.vendor_set && ' The vendor has its place too.'}
            {s && s.mine > 0 && <> You've added {s.mine} place{s.mine === 1 ? '' : 's'} so far.</>}
          </div>
        </section>
      )}

      {fix && (
        <>
          {mapPins.length > 0 && <div className="overflow-hidden rounded-xl border dark:border-slate-700"><BaseMap pins={mapPins} height={240} /></div>}

          {/* Places already saved around you */}
          <section className={card}>
            <h2 className="border-b px-4 py-3 font-semibold text-slate-800 dark:border-slate-700 dark:text-slate-100">Are you at one of these?</h2>
            {around.isLoading ? <p className="p-4 text-sm text-slate-400">Looking around…</p> : near.length === 0 ? (
              <p className="p-4 text-sm text-slate-500">No saved place within {Math.round(around.data?.radius ?? 150)} m. Add it below.</p>
            ) : (
              <ul className="divide-y dark:divide-slate-700/60">
                {near.map(n => (
                  <li key={n.id} className="flex items-center gap-3 px-4 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-100">{n.location_name}<KindBadge kind={n.kind} /></p>
                      <p className="text-xs text-slate-500">{[`${n.dist} m away`, n.vendor_name, n.project_name, n.pins ? `pinned ${n.pins}×` : null].filter(Boolean).join(' · ')}</p>
                    </div>
                    <button disabled={!!saving} onClick={() => pin({ location_id: n.id })} className="shrink-0 rounded-lg border border-brand px-3 py-1.5 text-xs font-medium text-brand hover:bg-brand/5 disabled:opacity-50">
                      {saving === n.id ? 'Saving…' : "I'm here"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Somewhere new */}
          <section className={`${card} space-y-3 p-4`}>
            <h2 className="font-semibold text-slate-800 dark:text-slate-100">Somewhere new</h2>
            <div className="flex flex-wrap gap-1.5">
              {PIN_KINDS.map(k => {
                const K = LOCATION_KIND[k]; const Icon = K.icon
                return (
                  <button key={k} onClick={() => setKind(k)} aria-pressed={kind === k}
                    className={`inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs font-medium ${kind === k ? 'border-brand bg-brand text-white' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
                    <Icon className="h-3.5 w-3.5" />{K.label}
                  </button>
                )
              })}
            </div>
            {kind === 'vendor_shop' && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Which vendor? (if we buy from them)</label>
                <SearchableSelect value={vendorId} options={vendorOptions} placeholder="Search vendors…"
                  onChange={id => { setVendorId(id); const v = vendorOptions.find(o => o.id === id); if (v && !name.trim()) setName(v.label) }} />
              </div>
            )}
            {(kind === 'site' || kind === 'client') && (
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-500">Which project? (optional)</label>
                <SearchableSelect value={projectId} options={projectOptions} placeholder="Search projects…"
                  onChange={id => { setProjectId(id); const p = projectOptions.find(o => o.id === id); if (p && !name.trim()) setName(p.label) }} />
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">Name</label>
              <input className={input} value={name} onChange={e => setName(e.target.value)}
                placeholder={kind === 'bank' ? 'e.g. CBE Bole Medhanialem branch' : kind === 'vendor_shop' ? 'The shop name on the sign' : 'What people call this place'} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-500">How to find it (optional)</label>
              <input className={input} value={note} onChange={e => setNote(e.target.value)} placeholder="Floor, gate colour, behind the petrol station…" />
            </div>
            <button disabled={!!saving || !kind || name.trim().length < 2} onClick={() => pin({})}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand px-4 py-2.5 text-sm font-medium text-white disabled:opacity-50">
              <MapPin className="h-4 w-4" />{saving === 'new' ? 'Saving…' : 'Pin this place'}
            </button>
            {rough && <p className="text-xs text-amber-600">Your location is rough (± {fix.accuracy} m); anything over 300 m can't be saved.</p>}
          </section>

          {unlocated.length > 0 && (
            <section className={card}>
              <h2 className="border-b px-4 py-3 text-sm font-semibold text-slate-800 dark:border-slate-700 dark:text-slate-100">Saved places nobody has located yet</h2>
              <ul className="divide-y dark:divide-slate-700/60">
                {unlocated.map(u => (
                  <li key={u.id} className="flex items-center gap-3 px-4 py-2">
                    <p className="min-w-0 flex-1 text-sm text-slate-700 dark:text-slate-200">{u.location_name} <KindBadge kind={u.kind} /></p>
                    <button disabled={!!saving} onClick={() => pin({ location_id: u.id })} className="shrink-0 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-600 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300">
                      {saving === u.id ? 'Saving…' : "I'm here"}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {/* The count, the month's board, the latest */}
      {s && (
        <section className={`${card} space-y-3 p-4`}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100"><Trophy className="h-4 w-4 text-amber-500" />This month</h2>
            <span className="text-xs text-slate-500">You've added {s.mine} place{s.mine === 1 ? '' : 's'}{s.mine_all > s.mine ? ` and confirmed ${s.mine_all - s.mine}` : ''}</span>
          </div>
          {s.board.length === 0 ? <p className="text-sm text-slate-500">Nobody has pinned a place this month yet. Be the first.</p> : (
            <ol className="space-y-1 text-sm">
              {s.board.map((b, i) => (
                <li key={b.name} className={`flex items-center gap-2 rounded-md px-2 py-1 ${b.me ? 'bg-brand/5 font-medium' : ''}`}>
                  <span className="w-5 text-right tabular-nums text-slate-400">{i + 1}</span>
                  <span className="flex-1 text-slate-700 dark:text-slate-200">{b.name}</span>
                  <span className="tabular-nums text-slate-600 dark:text-slate-300">{b.places} new</span>
                  {b.pins > b.places && <span className="text-xs tabular-nums text-slate-400">+{b.pins - b.places} confirmed</span>}
                </li>
              ))}
            </ol>
          )}
          <p className="text-xs text-slate-500">Still to find: <b>{s.vendors_without}</b> vendors with no place{s.places_without ? <>, and <b>{s.places_without}</b> saved places with no location</> : null}.</p>
          {s.recent.length > 0 && (
            <div className="border-t pt-3 dark:border-slate-700">
              <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-400">Latest</p>
              <ul className="space-y-1 text-sm">
                {s.recent.slice(0, 8).map((r, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-x-1.5 text-slate-600 dark:text-slate-300">
                    <span className="font-medium text-slate-700 dark:text-slate-200">{r.who}</span>
                    {r.action === 'added' ? 'added' : r.action === 'located' ? 'located' : 'was at'}
                    {r.location_id && canEdit ? <Link to={`/locations/${r.location_id}/edit`} className="text-brand hover:underline">{r.place}</Link> : <span>{r.place ?? 'a place since removed'}</span>}
                    <span className="text-xs text-slate-400">· {new Date(r.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
