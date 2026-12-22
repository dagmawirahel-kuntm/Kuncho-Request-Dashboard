import { useMemo } from 'react'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { useStaffDirectory, useVendors } from '@/hooks/useLookups'
import { fieldCls } from './FormBits'
import { NOBODY, type Payee } from '@/lib/expenseRouting'


/** Anyone we can pay in one list: workers and staff, then vendors, or a typed name. */
export function PayeePicker({ value, onChange, typing, onTyping, workersFirst = true, placeholder }: {
  value: Payee; onChange: (p: Payee) => void; typing: boolean; onTyping: (v: boolean) => void; workersFirst?: boolean; placeholder: string
}) {
  const { data: staff = [] } = useStaffDirectory()
  const { data: vendors = [] } = useVendors()
  const options = useMemo(() => {
    const people = (staff as { id: string; employee_name: string; role: string | null; employment_type: string | null; trade_tag: string | null }[])
      .map(s => ({ id: `s:${s.id}`, label: s.employee_name, sub: s.employment_type === 'tier_2_casual' ? `Casual worker${s.trade_tag ? ` · ${s.trade_tag}` : ''}` : s.role ?? 'Staff' }))
    const names = new Set(people.map(p => p.label.trim().toLowerCase()))
    const sellers = (vendors as { id: string; vendor_name: string }[]).filter(v => !workersFirst || !names.has(v.vendor_name.trim().toLowerCase()))
      .map(v => ({ id: `v:${v.id}`, label: v.vendor_name, sub: 'Vendor' }))
    return workersFirst ? [...people, ...sellers] : [...sellers, ...people]
  }, [staff, vendors, workersFirst])
  const id = value.staff_id ? `s:${value.staff_id}` : value.vendor_id ? `v:${value.vendor_id}` : null
  return typing ? (
    <div>
      <input className={fieldCls} value={value.name} onChange={e => onChange({ staff_id: null, vendor_id: null, name: e.target.value })} placeholder="Full name" aria-label="Full name" />
      <button type="button" onClick={() => { onTyping(false); onChange(NOBODY) }} className="mt-1 text-xs font-medium text-brand hover:underline">Pick from the list instead</button>
    </div>
  ) : (
    <div>
      <SearchableSelect value={id} options={options} placeholder={placeholder}
        onChange={v => onChange(!v ? NOBODY : v.startsWith('s:') ? { staff_id: v.slice(2), vendor_id: null, name: '' } : { staff_id: null, vendor_id: v.slice(2), name: '' })} />
      <button type="button" onClick={() => { onTyping(true); onChange(NOBODY) }} className="mt-1 text-xs font-medium text-brand hover:underline">Not in the list? Type the name</button>
    </div>
  )
}
