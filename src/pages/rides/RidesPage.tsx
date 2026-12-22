import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { CarTaxiFront, ChevronRight, Plus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Pill } from '@/components/record/Record'
import { ProjectOrOffice, type Charge } from '@/components/rides/ProjectOrOffice'
import { Ask, field, panel, quiet } from '@/components/rides/RideBits'
import { chargedTo, dayClock, etb, lineProblem, OPEN, OWED, RIDE_STATUS, route, useMyRideLines, useMyRides, useRideRules, type Ride, type RideLine } from '@/lib/rides'

// My rides (619): the one in hand first, then what the bill asks about, then the rest.
export default function RidesPage() {
  const { desk, bills } = useRideRules()
  const { data: rides = [], isLoading, error } = useMyRides()
  const { data: lines = [] } = useMyRideLines()
  const [params] = useSearchParams()
  const open = rides.filter(r => OPEN.includes(r.status))
  const past = rides.filter(r => !OPEN.includes(r.status))
  const owed = rides.find(r => OWED.includes(r.status))
  return (
    <div className="mx-auto max-w-2xl space-y-5 pb-10 animate-fade-in-up">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Rides</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Ask here, then request it in the RIDE app once it is approved.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {desk && <Link to="/rides/desk" className={quiet}>Ride desk</Link>}
          {bills && <Link to="/rides/bills" className={quiet}>Monthly bill</Link>}
          {!owed && <Link to="/rides/new" className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white"><Plus className="h-4 w-4" /> Ask for a ride</Link>}
        </div>
      </div>

      {lines.map(l => <LineToExplain key={l.id} line={l} first={params.get('line') === l.id} />)}

      {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : isLoading ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p> : !rides.length ? (
        <div className={`${panel} py-10 text-center`}>
          <CarTaxiFront className="mx-auto h-8 w-8 text-slate-300" />
          <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-200">No rides yet</p>
          <p className="text-sm text-slate-500">Say where you're going and for which project, and it is charged there.</p>
        </div>
      ) : <>
        {open.map(r => <Row key={r.id} r={r} big />)}
        {owed && <p className="text-xs text-slate-500">You can ask for the next ride once {owed.code} is filled in.</p>}
        {past.length > 0 && <div className="divide-y rounded-2xl border bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">{past.map(r => <Row key={r.id} r={r} />)}</div>}
      </>}
    </div>
  )
}

function Row({ r, big }: { r: Ride; big?: boolean }) {
  const s = RIDE_STATUS[r.status]
  return (
    <Link to={`/rides/${r.id}`} className={`flex items-center gap-3 px-4 py-3 ${big ? 'rounded-2xl border-2 border-brand/50 bg-white dark:bg-slate-800' : 'hover:bg-slate-50 dark:hover:bg-slate-700/40'}`}>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{route(r)}</span>
        <span className="block text-xs text-slate-500">{r.code} · {chargedTo(r)} · {dayClock(r.needed_at)}</span>
      </span>
      {r.fare != null && <span className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{etb(r.fare)}</span>}
      {(big || r.status !== 'done') && <Pill tone={s.tone}>{s.label}</Pill>}
      <ChevronRight className="h-4 w-4 shrink-0 text-slate-300" />
    </Link>
  )
}

function LineToExplain({ line: l, first }: { line: RideLine; first: boolean }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [note, setNote] = useState('')
  const [charge, setCharge] = useState<Charge>({ project_id: l.project_id, office_errand: l.office_errand })
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('ride_line_answer', { p_line: l.id, p: { ...charge, note } })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Thanks, finance has it', 'success')
    qc.invalidateQueries({ queryKey: ['ride-lines'] })
  }
  return (
    <section className={`${panel} space-y-3 ${first ? 'ring-2 ring-brand/50' : ''}`}>
      <div>
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Finance asks about this ride on the bill</p>
        <p className="text-sm text-slate-600 dark:text-slate-300">{[dayClock(l.ride_at), [l.from_text, l.to_text].filter(Boolean).join(' to '), etb(l.fare)].filter(Boolean).join(' · ')}</p>
        <p className="text-sm text-amber-700 dark:text-amber-400">{lineProblem(l)}</p>
      </div>
      <Ask label="What happened?"><input className={field} value={note} onChange={e => setNote(e.target.value)} aria-label="What happened?" /></Ask>
      <Ask label="For which project"><ProjectOrOffice value={charge} onChange={setCharge} /></Ask>
      <button type="button" disabled={busy || note.trim().length < 4 || !(charge.project_id || charge.office_errand)} onClick={save} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">Send the answer</button>
    </section>
  )
}
