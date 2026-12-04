import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { birr } from '@/lib/hiredDispatch'
import { KeyRound, Phone, Star } from 'lucide-react'

interface Handover {
  job_status: string
  handover_code: string | null
  handover_tries: number
  amount: number | null
  driver_rating: number | null
  rating_note: string | null
  hired_driver_id: string | null
  driver: { full_name: string; plate_number: string | null; phone: string | null } | null
}

/**
 * For whoever asked for a hired truck (565): while it's on its way, the
 * four-digit code to give the driver once the goods are off the truck —
 * that closes the trip and lets the cashier pay him. Afterwards, rate him.
 */
export function HandoverCard({ jobId }: { jobId: string }) {
  const { data } = useQuery({
    queryKey: ['transport-handover', jobId],
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('transportation_requests')
        .select('job_status, handover_code, handover_tries, amount, driver_rating, rating_note, hired_driver_id, driver:transport_drivers!transportation_requests_hired_driver_id_fkey(full_name, plate_number, phone)')
        .eq('id', jobId).single()
      if (error) throw error
      return data as unknown as Handover
    },
  })
  if (!data || !data.hired_driver_id) return null
  const open = data.job_status === 'assigned' || data.job_status === 'in_progress'
  if (open && data.handover_code) return <CodeCard h={data} />
  if (data.job_status === 'completed') return <RateCard jobId={jobId} h={data} />
  return null
}

function CodeCard({ h }: { h: Handover }) {
  const d = h.driver
  return (
    <div className="rounded-xl border-2 bg-violet-50 p-4 dark:bg-violet-900/15" style={{ borderColor: 'rgb(196 181 253 / 0.7)' }}>
      <div className="flex flex-wrap items-start gap-4">
        <div>
          <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-violet-700 dark:text-violet-300"><KeyRound className="h-3.5 w-3.5" /> Handover code</p>
          <p className="mt-1 font-mono text-4xl font-bold tracking-[0.3em] text-violet-900 dark:text-violet-100">{h.handover_code}</p>
        </div>
        <div className="min-w-0 flex-1 text-sm text-violet-900 dark:text-violet-200">
          <p className="font-semibold">{[d?.full_name, d?.plate_number].filter(Boolean).join(' · ')}{h.amount != null ? ` · ${birr(h.amount)} ETB` : ''}</p>
          <p className="mt-0.5 text-xs">
            Give this code to the driver <b>only when the goods are off the truck and checked</b> — or pass it to whoever receives them on site.
            Entering it closes the trip and lets the cashier pay him.
          </p>
          {h.handover_tries > 0 && <p className="mt-1 text-xs font-semibold text-red-600">{h.handover_tries} wrong tr{h.handover_tries === 1 ? 'y' : 'ies'} on his phone so far.</p>}
          {d?.phone && <a href={`tel:${d.phone}`} className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-violet-700 hover:underline dark:text-violet-300"><Phone className="h-3 w-3" /> {d.phone}</a>}
        </div>
      </div>
    </div>
  )
}

function RateCard({ jobId, h }: { jobId: string; h: Handover }) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const [stars, setStars] = useState(0)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const name = h.driver?.full_name ?? 'the driver'

  if (h.driver_rating != null) {
    return (
      <div className="flex items-center gap-2 rounded-xl border bg-white px-4 py-2.5 text-sm dark:border-slate-700 dark:bg-slate-800">
        <span className="flex">{[1, 2, 3, 4, 5].map(i => <Star key={i} className={`h-4 w-4 ${i <= h.driver_rating! ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} />)}</span>
        <span className="text-slate-600 dark:text-slate-300">{name}{h.rating_note ? ` — “${h.rating_note}”` : ''}</span>
      </div>
    )
  }

  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('transport_rate_trip', { p_job: jobId, p_stars: stars, p_note: note.trim() || null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Thanks — it helps pick drivers next time', 'success')
    qc.invalidateQueries({ queryKey: ['transport-handover', jobId] })
  }

  return (
    <div className="space-y-2 rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">How was {name}?</p>
      <div className="flex gap-1">
        {[1, 2, 3, 4, 5].map(i => (
          <button key={i} type="button" onClick={() => setStars(i)} aria-label={`${i} star${i === 1 ? '' : 's'}`}>
            <Star className={`h-7 w-7 ${i <= stars ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-slate-600'}`} />
          </button>
        ))}
      </div>
      {stars > 0 && (
        <div className="flex flex-wrap gap-2">
          <input value={note} onChange={e => setNote(e.target.value)} placeholder={stars <= 3 ? 'What went wrong? (late, rough, overcharged…)' : 'Anything to note? (optional)'}
            className="min-w-0 flex-1 rounded-md border px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
          <button type="button" disabled={busy} onClick={save} className="btn btn-primary">{busy ? 'Saving…' : 'Rate'}</button>
        </div>
      )}
      <p className="text-[11px] text-slate-400">Ratings decide who gets offered trips first.</p>
    </div>
  )
}
