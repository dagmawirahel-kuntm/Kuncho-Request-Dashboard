import { Phone, Truck } from 'lucide-react'
import { DriverPicker } from '@/components/transport/DriverPicker'
import { useTransportDrivers } from '@/lib/transport'
import { etb, useDayCandidates } from '@/lib/driverDays'
import type { CollectionTruck } from '@/lib/receiving'

// How the goods travelled (531). A truck hired on the day is recorded here.
// 575: buyers usually call one driver for the day, so the driver is named
// once — today's driver is one tap — and the fare can wait for the evening
// close, where the day is priced by area. Drivers are ranked for the
// moment: the buyer's own usual drivers, this vendor's regulars, drivers
// based nearby, each with a call button and their usual price.
const inputCls = 'w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

export function TruckAtCollection({ value, onChange, booked, vendorId }: {
  value: CollectionTruck
  onChange: (t: CollectionTruck) => void
  /** A transport job already booked for this order. */
  booked?: { name: string | null; driver: string | null; amount: number | null } | null
  /** The order's vendor, to rank the drivers who usually carry for it. */
  vendorId?: string | null
}) {
  const { data: drivers = [] } = useTransportDrivers()
  const { data: ranked = [] } = useDayCandidates(vendorId, value.kind === 'hired' && !booked)
  const driver = drivers.find(d => d.id === value.driverId) ?? null
  const set = (patch: Partial<CollectionTruck>) => onChange({ ...value, ...patch })
  const today = ranked.filter(c => c.today_mine)
  const others = ranked.filter(c => !c.today_mine)
  const pick = (id: string, phone: string | null, plate: string | null) => set({ driverId: id, driverPhone: phone ?? '', plate: plate ?? '' })

  return (
    <div className="space-y-2.5">
      <div>
        <p className="mb-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">How did it travel?</p>
        <div className="flex flex-wrap gap-1.5">
          {([['hired', 'Hired truck'], ['own', 'Our truck'], ['vendor', "Vendor's truck"]] as const).map(([k, l]) => (
            <button key={k} type="button" onClick={() => set({ kind: k })}
              className={`rounded-full border px-3 py-1.5 text-xs font-medium ${value.kind === k ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
              {l}
            </button>
          ))}
        </div>
      </div>
      {booked && (
        <p className="text-xs text-slate-500">
          Booked ahead: {booked.name ?? 'transport job'}{booked.driver ? ` · ${booked.driver}` : ''}{booked.amount ? ` · ${Number(booked.amount).toLocaleString()} ETB` : ''}
        </p>
      )}
      {value.kind === 'hired' && (
        <div className="space-y-2">
          {!booked && today.length > 0 && (
            <div className="space-y-1.5">
              {today.map(c => (
                <button key={c.driver_id} type="button" onClick={() => pick(c.driver_id, c.phone, c.plate)} aria-pressed={value.driverId === c.driver_id}
                  className={`flex w-full items-center gap-2 rounded-lg border-2 px-3 py-2 text-left text-sm ${value.driverId === c.driver_id ? 'border-brand bg-brand/10' : 'border-emerald-300 bg-emerald-50 dark:border-emerald-800/50 dark:bg-emerald-900/10'}`}>
                  <Truck className="h-4 w-4 shrink-0 text-emerald-600" />
                  <span className="min-w-0 flex-1"><span className="font-semibold text-slate-800 dark:text-slate-100">{c.name}</span>
                    <span className="block text-[11px] text-slate-500">Today's driver — carried by him too</span></span>
                </button>
              ))}
            </div>
          )}
          {!booked && others.length > 0 && !value.driverId && (
            <div className="rounded-lg border dark:border-slate-700">
              <p className="border-b px-3 py-1.5 text-[11px] font-medium text-slate-500 dark:border-slate-700">Drivers for this pickup</p>
              <ul className="divide-y dark:divide-slate-700/60">
                {others.slice(0, 6).map(c => (
                  <li key={c.driver_id} className="flex items-center gap-2 px-3 py-1.5">
                    <button type="button" onClick={() => pick(c.driver_id, c.phone, c.plate)} className="min-w-0 flex-1 text-left">
                      <span className="block truncate text-sm font-medium text-slate-800 hover:text-brand dark:text-slate-100">{c.name}</span>
                      <span className="block truncate text-[11px] text-slate-500">
                        {[c.why, c.usual ? `usually ${etb(c.usual)}` : null, c.today_with ? `with ${c.today_with} today` : null].filter(Boolean).join(' · ')}
                      </span>
                    </button>
                    {c.phone
                      ? <a href={`tel:${c.phone}`} className="inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300"><Phone className="h-3 w-3" />Call</a>
                      : <span className="shrink-0 text-[10px] text-slate-400">no phone</span>}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <DriverPicker driverId={value.driverId}
            onPick={d => set({ driverId: d?.id ?? null, driverPhone: d?.phone ?? '', plate: d?.plate_number ?? '' })} />
          {driver?.is_blocked && <p className="text-xs font-medium text-red-600">Marked "don't use"{driver.blocked_reason ? `: ${driver.blocked_reason}` : ''}.</p>}
          <div className="grid grid-cols-3 gap-2">
            <label className="text-[11px] text-slate-500">Fare (ETB)
              <input className={`${inputCls} mt-0.5 text-right tabular-nums`} inputMode="decimal" value={value.fare ?? ''}
                onChange={e => set({ fare: e.target.value === '' ? null : Number(e.target.value.replace(/,/g, '')) })}
                placeholder={booked?.amount ? String(booked.amount) : booked ? '0' : 'later'} />
            </label>
            {driver && (
              <>
                <label className="text-[11px] text-slate-500">Phone
                  <input className={`${inputCls} mt-0.5`} inputMode="tel" value={value.driverPhone ?? ''} onChange={e => set({ driverPhone: e.target.value })}
                    placeholder={driver.phone ? '' : 'not on the list'} />
                </label>
                <label className="text-[11px] text-slate-500">Plate
                  <input className={`${inputCls} mt-0.5`} value={value.plate ?? ''} onChange={e => set({ plate: e.target.value })}
                    placeholder={driver.plate_number ? '' : 'not on the list'} />
                </label>
              </>
            )}
          </div>
          <p className="text-[11px] text-slate-400">
            {booked ? 'The trip is recorded with this fare; finance pays the driver once it\'s marked collected.'
              : value.fare ? 'A fare agreed for this pickup alone; finance pays the driver once it\'s marked collected.'
              : `No fare yet: this pickup joins your day with ${driver?.full_name ?? 'the driver'}, and you price the whole day at the evening close (Transport → My driver's day).`}
          </p>
        </div>
      )}
    </div>
  )
}
