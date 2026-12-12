// The guessed tank level and next fill-up (src/lib/fuelEstimate.ts).
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { Fuel } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { GAUGE_CHOICES, dueText, roughLevel, type FuelEstimate } from '@/lib/fuelEstimate'

const tone = (e: FuelEstimate) =>
  e.fillDueDays === 0 || e.percent <= 15 ? { bar: 'bg-red-500', text: 'text-red-600 dark:text-red-400' }
  : e.low ? { bar: 'bg-amber-500', text: 'text-amber-600 dark:text-amber-400' }
  : { bar: 'bg-emerald-500', text: 'text-emerald-600 dark:text-emerald-400' }

const ago = (iso: string) => {
  const h = (Date.now() - new Date(iso).getTime()) / 3_600_000
  if (h < 1) return 'just now'
  if (h < 24) return `${Math.round(h)} h ago`
  const d = Math.round(h / 24)
  return `${d} day${d === 1 ? '' : 's'} ago`
}

/** One line for the fleet board card. */
export function FuelEstimateLine({ estimate: e }: { estimate: FuelEstimate }) {
  const t = tone(e)
  const due = dueText(e)
  return (
    <div className="flex items-center gap-1.5 text-xs" title={basis(e)}>
      <Fuel className={`h-3.5 w-3.5 shrink-0 ${t.text}`} />
      <span className="h-1.5 w-14 shrink-0 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
        <span className={`block h-full ${t.bar}`} style={{ width: `${Math.max(3, e.percent)}%` }} />
      </span>
      <span className="truncate text-slate-600 dark:text-slate-300">
        ~{e.percent}%
        {due && <> · {due === 'now' ? <b className={t.text}>fill up now</b> : <>fill-up ~{due}</>}</>}
      </span>
    </div>
  )
}

function basis(e: FuelEstimate) {
  return [
    `Estimated: ${e.kmPerLitre.toFixed(1)} km/L ${e.kmplSource === 'measured' ? `(this vehicle, last ${e.kmplSamples} fill-ups)` : '(typical for its type — fill-ups need odometer readings)'}`,
    `last odometer reading ${ago(e.lastReadingAt)}`,
    e.projected && e.dailyKm ? `carried forward at its usual ${Math.round(e.dailyKm)} km a day` : null,
  ].filter(Boolean).join(' · ')
}

/** The full card: My Trips and the vehicle page. */
export function FuelEstimateCard({ estimate: e, action }: { estimate: FuelEstimate; action?: React.ReactNode }) {
  const t = tone(e)
  const due = dueText(e)
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Tank about <b className={`text-lg ${t.text}`}>{e.percent}%</b>
          <span className="text-slate-400"> · ~{Math.round(e.litres)} of {e.tankLiters} L · ~{e.kmLeft.toLocaleString()} km left</span>
        </p>
      </div>
      <div className="relative h-3 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
        <div className={`h-full ${t.bar} transition-all`} style={{ width: `${Math.max(2, e.percent)}%` }} />
        {/* the reserve line: 15% */}
        <span className="absolute inset-y-0 w-px bg-slate-400/70" style={{ left: '15%' }} title="Reserve" />
      </div>
      <p className={`text-sm font-medium ${due === 'now' ? t.text : 'text-slate-700 dark:text-slate-200'}`}>
        {due === 'now' ? 'Down to the reserve — fill up now'
          : due ? `Expect to fill up ${due === 'today' || due === 'tomorrow' ? due : `around ${due}`}`
          : 'Log the odometer at home for a fill-up date'}
      </p>
      {action}
      <p className="text-[11px] leading-snug text-slate-400">
        A guess from the odometer: {e.kmSinceFill.toLocaleString()} km since the last fill-up at {e.kmPerLitre.toFixed(1)} km/L
        {e.kmplSource === 'measured' ? '' : ' (a typical figure until fill-ups have odometer readings)'}
        {e.dailyKm ? `, about ${Math.round(e.dailyKm)} km a day` : ''}.
        {e.projected ? ` No reading since ${new Date(e.lastReadingAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}, so today's driving is assumed.` : ''}
      </p>
    </div>
  )
}

/**
 * The driver's version: a reminder, not an audit. The level in quarters, the
 * next fill-up, and "Gauge says different?" so the driver can put it right —
 * their reading restarts the guess (migration 597).
 */
export function DriverFuelCard({ estimate: e, vehicleId }: { estimate: FuelEstimate; vehicleId: string }) {
  const { user } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const [fixing, setFixing] = useState(false)
  const [saving, setSaving] = useState(false)
  const level = roughLevel(e.percent)
  const due = dueText(e)
  const t = tone(e)

  async function setGauge(share: number) {
    setSaving(true)
    const { error } = await supabase.from('vehicle_energy_log').insert([{
      vehicle_id: vehicleId,
      energy_type: 'fuel',
      fuel_liters: Math.round(e.tankLiters * share * 10) / 10,
      odometer_km: e.odometerNow || null,
      note: 'Gauge check from My Trips',
      logged_by: user?.id ?? null,
    }])
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Thanks — the guess now starts from your gauge', 'success')
    setFixing(false)
    qc.invalidateQueries({ queryKey: ['odometer-points'] })
    qc.invalidateQueries({ queryKey: ['vehicle-energy', vehicleId] })
  }

  return (
    <div className="space-y-3">
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className={`text-base font-bold sm:text-lg ${due === 'now' ? t.text : 'text-slate-800 dark:text-slate-100'}`}>
            {due === 'now' ? 'Time to fill up'
              : due ? `Fill up ${due === 'today' || due === 'tomorrow' ? due : `around ${due}`}`
              : level.label}
          </p>
          <p className="text-sm text-slate-500 dark:text-slate-400">{due ? level.tank : 'Log the odometer at home for a fill-up day'}</p>
        </div>
        {/* A gauge in quarters, like the one on the dashboard */}
        <div className="flex h-8 items-end gap-1" aria-label={`Fuel: ${level.label}`}>
          {[1, 2, 3, 4].map(q => (
            <span key={q} className={`w-3 rounded-sm ${q <= level.quarters ? t.bar : 'bg-slate-200 dark:bg-slate-700'}`} style={{ height: `${q * 25}%` }} />
          ))}
        </div>
      </div>

      {fixing ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">What does your fuel gauge show?</p>
          <div className="grid grid-cols-5 gap-1.5">
            {GAUGE_CHOICES.map(c => (
              <button key={c.label} type="button" disabled={saving} onClick={() => setGauge(c.share)} aria-label={c.label} title={c.label}
                className="rounded-lg border px-1 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
                {c.label === 'Nearly empty' ? 'E' : c.label}
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setFixing(false)} className="text-xs text-slate-400 hover:underline">Cancel</button>
        </div>
      ) : (
        <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
          <span>A rough guess from your odometer — your gauge knows best.</span>
          <button type="button" onClick={() => setFixing(true)}
            className="rounded-full border px-3 py-1 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
            Gauge says different?
          </button>
        </p>
      )}
    </div>
  )
}
