import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { Pill } from '@/components/record/Record'
import { Ask, field, quiet } from '@/components/rides/RideBits'
import { chargedTo, clock, dayClock, etb, RIDE_STATUS, route, usualFare, useDeskRides, useRideRules, type Ride } from '@/lib/rides'

const main = 'rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-40'

// The ride desk (619): approve here, then let the same ride through on Ride Plus.
export default function RideDeskPage() {
  const { desk, logistics, isLoading: rulesLoading } = useRideRules()
  const { hasRole } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const [params] = useSearchParams()
  const focus = params.get('ride')
  const { data: rides = [], isLoading, error } = useDeskRides(desk)
  const [busy, setBusy] = useState<string | null>(null)
  const [refusing, setRefusing] = useState<Ride | null>(null)
  const [closing, setClosing] = useState<Ride | null>(null)
  const [reason, setReason] = useState('')
  const [found, setFound] = useState(false)

  const g = useMemo(() => ({
    asked: rides.filter(r => r.status === 'asked'),
    through: rides.filter(r => r.status === 'approved').sort((a, b) => Number(!!b.requested_there_at) - Number(!!a.requested_there_at)),
    road: rides.filter(r => r.status === 'let_through' || r.status === 'riding'),
    waiting: rides.filter(r => r.status === 'arrived' || r.status === 'explain'),
    closed: rides.filter(r => ['done', 'refused', 'cancelled'].includes(r.status)).reverse(),
  }), [rides])

  if (rulesLoading) return <p className="py-16 text-center text-sm text-slate-400">Loading…</p>
  if (!desk) return <Navigate to="/rides" replace />

  async function call(r: Ride | null, fn: string, args: Record<string, unknown>, said: string) {
    setBusy(r?.id ?? 'x')
    const { error: e } = await supabase.rpc(fn, args)
    setBusy(null)
    if (e) { toast(e.message, 'error'); return false }
    toast(said, 'success')
    qc.invalidateQueries({ queryKey: ['rides'] })
    return true
  }

  return (
    <div className="mx-auto max-w-4xl space-y-6 pb-10">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Ride desk</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Approve a ride here, then let it through on Ride Plus.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setFound(true)} className={quiet}>One on Ride Plus isn't here</button>
          <Link to="/rides/bills" className={quiet}>Monthly bill</Link>
        </div>
      </div>

      {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : isLoading ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p> : <>
        <Group title="To approve" n={g.asked.length} empty="Nobody is waiting.">
          {g.asked.map(r => (
            <Card key={r.id} r={r} focus={focus === r.id} said={`Asked ${clock(r.asked_at)}`}>
              <button type="button" className={main} disabled={busy === r.id} onClick={() => call(r, 'ride_decide', { p_ride: r.id, p_ok: true }, r.unasked ? `${r.code} accepted` : `${r.code} approved. ${r.rider_name} was told to request it in RIDE`)}>{r.unasked ? 'Accept' : 'Approve'}</button>
              <button type="button" className={quiet} onClick={() => { setReason(''); setRefusing(r) }}>Refuse</button>
            </Card>
          ))}
        </Group>
        <Group title="Let through on Ride Plus" n={g.through.length} empty="Nothing to let through.">
          {g.through.map(r => (
            <Card key={r.id} r={r} focus={focus === r.id} said={r.requested_there_at ? `Requested in RIDE ${clock(r.requested_there_at)}` : 'Not requested in RIDE yet'} check={!!r.requested_there_at}>
              <button type="button" className={r.requested_there_at ? main : quiet} disabled={busy === r.id} onClick={() => call(r, 'ride_let_through', { p_ride: r.id }, `${r.code} is let through`)}>I approved it on Ride Plus</button>
              <button type="button" className={quiet} onClick={() => { setReason(''); setRefusing(r) }}>Refuse</button>
            </Card>
          ))}
        </Group>
        <Group title="On the road" n={g.road.length} empty="Nobody is riding.">
          {g.road.map(r => <Card key={r.id} r={r} focus={focus === r.id} said={r.got_in_at ? `Got in ${clock(r.got_in_at)}` : `Let through ${clock(r.let_through_at)}`} />)}
        </Group>
        {g.waiting.length > 0 && (
          <Group title="Waiting on the rider" n={g.waiting.length} empty="">
            {g.waiting.map(r => <Card key={r.id} r={r} focus={focus === r.id} said={r.status === 'explain' ? 'Never asked for here' : `Got out ${clock(r.got_out_at)}, no fare yet`}>
              <button type="button" className={quiet} onClick={() => { setReason(''); setClosing(r) }}>Close it</button>
            </Card>)}
          </Group>
        )}
        {g.closed.length > 0 && (
          <Group title="Last 7 days" n={g.closed.length} empty="">
            <ul className="divide-y rounded-2xl border bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
              {g.closed.map(r => (
                <li key={r.id}><Link to={`/rides/${r.id}`} className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-700/40">
                  <span className="min-w-0 flex-1"><b className="font-medium text-slate-800 dark:text-slate-100">{r.rider_name}</b> <span className="text-slate-500">{route(r)} · {chargedTo(r)} · {dayClock(r.needed_at)}</span></span>
                  {r.off_m != null && r.off_m > 1500 && <span className="shrink-0 text-xs text-amber-700 dark:text-amber-400">Ended {(r.off_m / 1000).toFixed(1)} km away</span>}
                  {r.fare != null ? <span className="shrink-0 font-semibold tabular-nums">{etb(r.fare)}</span> : <Pill tone={RIDE_STATUS[r.status].tone}>{RIDE_STATUS[r.status].label}</Pill>}
                </Link></li>
              ))}
            </ul>
          </Group>
        )}
      </>}

      {hasRole('admin') && (
        <label className="flex items-start gap-3 rounded-2xl border bg-white p-4 text-sm dark:border-slate-700 dark:bg-slate-800">
          <input type="checkbox" className="mt-0.5 h-4 w-4" checked={logistics} onChange={async e => {
            if (await call(null, 'set_ride_desk_logistics', { p_on: e.target.checked }, e.target.checked ? 'Logistics officers can run the desk now' : 'Only admin approves rides now')) qc.invalidateQueries({ queryKey: ['ride-settings'] })
          }} />
          <span><b className="text-slate-800 dark:text-slate-100">Logistics officers run this desk too</b><span className="block text-slate-500">Off: only admin approves rides. Turn it on when logistics is ready. Project managers and operations never approve.</span></span>
        </label>
      )}

      {(refusing || closing) && (
        <ActionDialog title={refusing ? `Refuse ${refusing.code}` : `Close ${closing!.code}`} description={refusing ? `${refusing.rider_name} sees your reason.` : 'It leaves the desk and no longer holds back their next ride.'} danger={!!refusing}
          confirmLabel={refusing ? 'Refuse' : 'Close it'} busy={!!busy} canConfirm={reason.trim().length > 2} onClose={() => { setRefusing(null); setClosing(null) }}
          onConfirm={async () => {
            const ok = refusing ? await call(refusing, 'ride_decide', { p_ride: refusing.id, p_ok: false, p_note: reason }, `${refusing.code} refused`) : await call(closing, 'ride_cancel', { p_ride: closing!.id, p_reason: reason }, `${closing!.code} closed`)
            if (ok) { setRefusing(null); setClosing(null) }
          }}>
          <input autoFocus className={field} value={reason} onChange={e => setReason(e.target.value)} placeholder={refusing ? 'Our pickup leaves at 11:00, go with it' : 'Why'} aria-label="Reason" />
        </ActionDialog>
      )}
      {found && <Found onClose={() => setFound(false)} onSave={p => call(null, 'ride_seen_there', { p }, 'They were asked to say what it was for')} busy={!!busy} />}
    </div>
  )
}

function Group({ title, n, empty, children }: { title: string; n: number; empty: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{title}<span className="text-xs font-normal text-slate-500">{n || ''}</span></h2>
      {n ? <div className="space-y-2">{children}</div> : <p className="text-sm text-slate-500">{empty}</p>}
    </section>
  )
}

function Card({ r, said, check, focus, children }: { r: Ride; said: string; check?: boolean; focus: boolean; children?: React.ReactNode }) {
  const el = useRef<HTMLDivElement>(null)
  useEffect(() => { if (focus) el.current?.scrollIntoView({ block: 'center' }) }, [focus])
  const fare = usualFare(r)
  return (
    <div ref={el} className={`rounded-2xl border bg-white p-4 dark:bg-slate-800 ${focus ? 'border-brand ring-2 ring-brand/30' : 'dark:border-slate-700'}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <Link to={`/rides/${r.id}`} className="text-sm font-semibold text-slate-800 hover:underline dark:text-slate-100">{r.rider_name}</Link>
          <p className="text-sm text-slate-700 dark:text-slate-200">{route(r)}</p>
          {r.why && <p className="text-sm text-slate-500 dark:text-slate-400">{r.why}</p>}
        </div>
        <p className="shrink-0 text-right text-xs text-slate-500"><span className="font-mono">{r.code}</span><br />{said}</p>
      </div>
      <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">{[chargedTo(r), fare ? `Usually ${fare}` : null, r.asked_at && new Date(r.needed_at).getTime() > new Date(r.asked_at).getTime() + 20 * 60_000 ? `For ${dayClock(r.needed_at)}` : null].filter(Boolean).join(' · ')}</p>
      {check && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">Check it's the same ride there: <b>{r.rider_phone ?? 'no phone given'}</b>, to <b>{r.to_name}</b>.</p>}
      {children && <div className="mt-3 flex flex-wrap gap-2">{children}</div>}
    </div>
  )
}

function Found({ onClose, onSave, busy }: { onClose: () => void; onSave: (p: Record<string, unknown>) => Promise<boolean>; busy: boolean }) {
  const [who, setWho] = useState<string | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const { data: people = [] } = useQuery({
    queryKey: ['ride-people'], staleTime: 600_000,
    queryFn: async () => { const { data, error } = await supabase.rpc('ride_people'); if (error) throw error; return (data ?? []) as { id: string; name: string }[] },
  })
  return (
    <ActionDialog title="On Ride Plus, never asked for here" description="Hold it there. They get a message to say what it is for, and can't ask for another ride until they do." confirmLabel="Ask them" busy={busy} canConfirm={!!who} onClose={onClose}
      onConfirm={async () => { if (await onSave({ user_id: who, from_name: from, to_name: to })) onClose() }}>
      <Ask label="Whose ride is it?"><SearchableSelect value={who} onChange={setWho} options={people.map(p => ({ id: p.id, label: p.name }))} placeholder="Pick the person" /></Ask>
      <div className="grid grid-cols-2 gap-3">
        <Ask label="From"><input className={field} value={from} onChange={e => setFrom(e.target.value)} aria-label="From" /></Ask>
        <Ask label="To"><input className={field} value={to} onChange={e => setTo(e.target.value)} aria-label="To" /></Ask>
      </div>
    </ActionDialog>
  )
}
