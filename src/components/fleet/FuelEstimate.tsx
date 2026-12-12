// The guessed tank level and next fill-up (src/lib/fuelEstimate.ts).
import { Fuel } from 'lucide-react'
import { dueText, type FuelEstimate } from '@/lib/fuelEstimate'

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
