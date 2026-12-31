import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { fieldCls } from '@/lib/formStyles'
import { Pill } from '@/components/record/Record'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { PAY_STATE, birr, useRepairShops, type PayState, type Shop } from '@/lib/maintenance'

/** Who we pay: from the vendors, repair shops first, or a typed name. */
export function ShopPicker({ value, onChange, placeholder }: { value: Shop; onChange: (s: Shop) => void; placeholder: string }) {
  const { data: shops = [] } = useRepairShops()
  const [typing, setTyping] = useState(false)
  const options = useMemo(() => shops.map(v => ({ id: v.id, label: v.vendor_name, sub: [v.category, v.phone_contact].filter(Boolean).join(' · ') || undefined })), [shops])
  const flip = 'mt-1 text-xs font-medium text-brand hover:underline'
  return typing ? (
    <div>
      <input value={value.name} onChange={e => onChange({ vendor_id: null, name: e.target.value })} placeholder="Name of the shop or person" aria-label="Name of the shop or person" className={fieldCls} autoFocus />
      <button type="button" onClick={() => { setTyping(false); onChange({ vendor_id: null, name: '' }) }} className={flip}>Pick from the list instead</button>
    </div>
  ) : (
    <div>
      <SearchableSelect value={value.vendor_id} options={options} placeholder={placeholder} onChange={id => onChange({ vendor_id: id, name: '' })} />
      <button type="button" onClick={() => { setTyping(true); onChange({ vendor_id: null, name: '' }) }} className={flip}>Not in the list? Type the name</button>
    </div>
  )
}
/** Is the shop still to be paid, or did the person asking pay it already? */
export function WhoPaid({ mine, onChange, shop }: { mine: boolean; onChange: (v: boolean) => void; shop: string }) {
  return (
    <div className="grid grid-cols-2 gap-1.5">
      {([[false, `Pay the ${shop}`, 'Finance sends the money'], [true, 'I paid already', 'Finance pays me back']] as const).map(([v, l, h]) => (
        <button key={l} type="button" onClick={() => onChange(v)} aria-pressed={mine === v}
          className={`rounded-lg border px-3 py-2 text-left text-sm font-medium ${mine === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
          {l}<span className="block text-xs font-normal text-slate-500">{h}</span>
        </button>
      ))}
    </div>
  )
}

/** An amount and where its payment has got to. */
export function Money({ amount, state, to, none }: { amount: number | null; state: PayState | null; to: string | null; none?: string }) {
  if (!state || !to) return <span className="text-xs text-slate-500">{none ?? ''}</span>
  return (
    <Link to={`/expenses/${to}`} className="flex flex-none items-center gap-2 hover:underline">
      <Pill tone={PAY_STATE[state].tone}>{PAY_STATE[state].label}</Pill>
      {amount != null && <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{birr(amount)}</span>}
    </Link>
  )
}
