import type { NightPayKind } from '@/lib/labourDay'

export type Night = { pay: NightPayKind; hours: number | null; amount: number | null }
/** A full night, by the hour: where the choice starts. */
export const NEW_NIGHT: Night = { pay: 'hours', hours: 8, amount: null }
export const nightOf = (w: { night_pay?: NightPayKind | null; night_hours?: number | null; night_amount?: number | null }): Night | null =>
  w.night_pay ? { pay: w.night_pay, hours: w.night_hours == null ? null : Number(w.night_hours), amount: w.night_amount == null ? null : Number(w.night_amount) } : null
export const nightFields = (n: Night | null | undefined) => ({ night_pay: n?.pay ?? null, night_hours: n?.pay === 'hours' ? n.hours : null, night_amount: n?.pay === 'amount' ? n.amount : null })
export const nightReady = (n: Night | null | undefined) => !n || (n.pay === 'hours' ? !!n.hours && n.hours <= 16 : n.pay === 'amount' ? !!n.amount : true)

/** What a night comes to, as labour_day_costs prices it (634). */
export function nightTotal(n: Night, rate: number | null, multiplier: number) {
  if (n.pay === 'amount') return n.amount ?? 0
  if (n.pay === 'day') return Number(rate ?? 0)
  return Math.round((n.hours ?? 0) * Number(rate ?? 0) / 8 * multiplier * 100) / 100
}

const KINDS: [NightPayKind, string][] = [['hours', 'By the hour'], ['day', 'As a normal day'], ['amount', 'Fixed amount']]
const input = 'rounded-lg border px-2 py-1.5 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

/** How one night is paid: by the hour, as a normal day, or an amount agreed for it. */
export function NightPayFields({ value, onChange, rate, multiplier, disabled, compact, name }: {
  value: Night; onChange: (n: Night) => void; rate: number | null; multiplier: number; disabled?: boolean; compact?: boolean; name: string
}) {
  const total = nightTotal(value, rate, multiplier)
  const set = (pay: NightPayKind) => onChange({ pay, hours: value.hours ?? 8, amount: value.amount })
  return (
    <div className={compact ? 'w-40 space-y-1' : 'space-y-2'}>
      {compact ? (
        <select value={value.pay} disabled={disabled} onChange={e => set(e.target.value as NightPayKind)} aria-label={`${name}: how the night is paid`} className={`${input} w-full`}>
          {KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      ) : (
        <>
          <p className="text-xs text-slate-500">How is the night paid?</p>
          <div className="grid grid-cols-3 gap-2">
            {KINDS.map(([k, l]) => (
              <button key={k} type="button" disabled={disabled} onClick={() => set(k)} aria-pressed={value.pay === k}
                className={`rounded-lg border px-2 py-2 text-sm ${value.pay === k ? 'border-brand bg-brand/10 font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{l}</button>
            ))}
          </div>
        </>
      )}
      <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
        {value.pay === 'hours' && (
          <label className="flex items-center gap-1.5">
            <input type="number" min={0.5} max={16} step={0.5} disabled={disabled} value={value.hours ?? ''} aria-label={`${name}: hours that night`}
              onChange={e => onChange({ ...value, hours: e.target.value === '' ? null : Number(e.target.value) })} className={`${input} w-16 text-center`} />
            {compact ? 'h' : `hours at ${multiplier}×`}
          </label>
        )}
        {value.pay === 'amount' && (
          <input inputMode="decimal" disabled={disabled} value={value.amount ?? ''} placeholder="birr" aria-label={`${name}: amount agreed for the night`}
            onChange={e => { const t = e.target.value.replace(/[^\d.]/g, ''); onChange({ ...value, amount: t === '' ? null : Number(t) }) }} className={`${input} w-24 text-right`} />
        )}
        {value.pay !== 'amount' && <span className={`tabular-nums ${rate ? 'font-semibold' : 'text-red-600'}`}>{rate ? `${compact ? '' : '= '}${total.toLocaleString()} birr` : 'no day rate'}</span>}
      </div>
    </div>
  )
}
