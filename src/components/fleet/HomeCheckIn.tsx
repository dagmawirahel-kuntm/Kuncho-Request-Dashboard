// "Leaving home" / "Parked at home" with the odometer, for drivers who
// take the vehicle home (migration 548).
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { homeState, lastOdometer, type OdometerPoint } from '@/lib/fuelEstimate'
import { Home, Sunrise, Moon, X } from 'lucide-react'
import { buzz } from '@/lib/celebrate'

type Kind = 'left_home' | 'parked_home'

const time = (iso: string) => {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return d.toLocaleString([], today ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

export function HomeCheckIn({ vehicleId, staffId, points, isElectric, guessKm }: {
  vehicleId: string
  staffId: string
  points: OdometerPoint[]
  isElectric: boolean
  /** The estimated odometer now, shown as a hint */
  guessKm: number | null
}) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [open, setOpen] = useState<Kind | null>(null)
  const [km, setKm] = useState('')
  const [saving, setSaving] = useState(false)
  // Km since parking, when leaving home: was it a work run?
  const [overnight, setOvernight] = useState<{ value: number; km: number } | null>(null)
  const [workNote, setWorkNote] = useState('')

  const state = homeState(points)
  const last = lastOdometer(points)
  const next: Kind = state?.kind === 'left_home' ? 'parked_home' : 'left_home'
  const other: Kind = next === 'left_home' ? 'parked_home' : 'left_home'

  async function save(kind: Kind, work?: { overnight_work: boolean | null; note: string | null }) {
    const value = km.trim() === '' ? null : Number(km)
    if (!isElectric && value == null) { toast('Enter the odometer reading', 'error'); return }
    if (value != null && (Number.isNaN(value) || value < 0)) { toast('That odometer reading doesn’t look right', 'error'); return }
    if (value != null && last && value < last.odometer_km - 1
      && !window.confirm(`The last reading was ${last.odometer_km.toLocaleString()} km. Save ${value.toLocaleString()} km anyway?`)) return
    if (value != null && last && value - last.odometer_km > 1500
      && !window.confirm(`That is ${(value - last.odometer_km).toLocaleString()} km more than the last reading (${last.odometer_km.toLocaleString()} km). Is it right?`)) return
    // Driven since parking? Ask once whether it was for work — a note, not a charge.
    if (!work && kind === 'left_home' && value != null && state?.kind === 'parked_home' && state.odometer_km != null
      && value - Number(state.odometer_km) >= 3) {
      setOvernight({ value, km: Math.round(value - Number(state.odometer_km)) })
      return
    }
    setSaving(true)
    const { error } = await supabase.from('vehicle_check_ins').insert([{
      vehicle_id: vehicleId, staff_id: staffId, kind, odometer_km: value,
      overnight_work: work?.overnight_work ?? null, note: work?.note ?? null,
    }])
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    buzz(30)
    toast(kind === 'left_home' ? 'Have a good day — drive safe' : 'Parked at home — good night', 'success')
    setOpen(null); setKm(''); setOvernight(null); setWorkNote('')
    qc.invalidateQueries({ queryKey: ['odometer-points'] })
  }

  const label = (k: Kind) => k === 'left_home' ? 'Leaving home' : 'Parked at home'
  const Icon = (k: Kind) => k === 'left_home' ? Sunrise : Moon

  return (
    <section className="rounded-2xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="flex items-center gap-3">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${state?.kind === 'parked_home' ? 'bg-indigo-100 text-indigo-600 dark:bg-indigo-900/30 dark:text-indigo-300' : 'bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-300'}`}>
          <Home className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="font-semibold text-slate-800 dark:text-slate-100">
            {!state ? 'Do you take the vehicle home?' : state.kind === 'parked_home' ? 'Parked at home' : 'Out since you left home'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {!state ? 'The vehicle stays with you at night. Log leaving and parking with the odometer, and we’ll tell you when it needs fuel.'
              : `${state.kind === 'parked_home' ? 'Since' : 'Left at'} ${time(state.at)}${state.odometer_km != null ? ` · ${Number(state.odometer_km).toLocaleString()} km` : ''}`}
          </p>
        </div>
      </div>

      {overnight ? (
        <div className="mt-3 space-y-2">
          <p className="text-sm text-slate-700 dark:text-slate-200">
            {overnight.km.toLocaleString()} km since you parked. Was that a work run?
          </p>
          <input value={workNote} onChange={e => setWorkNote(e.target.value)} placeholder="What for? (optional) e.g. late delivery to site"
            className="w-full rounded-xl border bg-white px-3 py-2.5 text-sm text-slate-800 outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" />
          <div className="flex gap-2">
            <button disabled={saving} onClick={() => save('left_home', { overnight_work: true, note: workNote.trim() || null })}
              className="flex-1 rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50">Yes, for work</button>
            <button disabled={saving} onClick={() => save('left_home', { overnight_work: null, note: null })}
              className="flex-1 rounded-xl border py-3 text-sm font-medium text-slate-600 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300">Skip</button>
          </div>
        </div>
      ) : open ? (
        <div className="mt-3 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-200">{label(open)} — odometer{isElectric ? ' (if it has one)' : ''}</p>
            <button onClick={() => { setOpen(null); setKm('') }} aria-label="Cancel" className="rounded-full p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
          </div>
          <div className="flex gap-2">
            <input type="number" inputMode="numeric" min={0} autoFocus value={km} onChange={e => setKm(e.target.value)}
              placeholder={guessKm ? `about ${Math.round(guessKm).toLocaleString()}` : last ? `last was ${last.odometer_km.toLocaleString()}` : 'km on the dashboard'}
              aria-label="Odometer reading in km"
              className="min-w-0 flex-1 rounded-xl border bg-white px-3 py-3 text-base tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none text-slate-800 outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" />
            <button onClick={() => save(open)} disabled={saving}
              className="rounded-xl bg-brand px-5 text-base font-semibold text-white disabled:opacity-50">
              {saving ? '…' : 'Save'}
            </button>
          </div>
          <p className="text-[11px] text-slate-400">The km on the dashboard. It keeps the fuel guess right.</p>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <button onClick={() => setOpen(next)}
            className={`flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-base font-semibold text-white active:scale-[.98] ${next === 'left_home' ? 'bg-amber-500' : 'bg-indigo-600'}`}>
            {(() => { const I = Icon(next); return <I className="h-5 w-5" /> })()}
            {next === 'left_home' ? 'Leaving home' : 'Going home — park for the night'}
          </button>
          {/* Out since an earlier day: they forgot to log parking, and may be leaving again */}
          {state?.kind === 'left_home' && new Date(state.at).toDateString() !== new Date().toDateString() && (
            <button onClick={() => setOpen(other)} className="w-full text-center text-xs text-slate-500 hover:underline dark:text-slate-400">
              Forgot to log parking last night? Log leaving home instead
            </button>
          )}
        </div>
      )}
    </section>
  )
}
