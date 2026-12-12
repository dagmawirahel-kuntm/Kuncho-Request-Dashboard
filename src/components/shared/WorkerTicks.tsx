import { useState } from 'react'
import { Search } from 'lucide-react'
import { Segmented } from '@/components/shared/Segmented'

export type TickPerson = { id: string; employee_name: string; role: string | null; staff_type: string | null }
type Crew = 'Work Shop' | 'Leather Workshop' | 'Site' | 'Office' | 'all'

/** The tick list: everyone on staff, by where they work, with a search. */
export function WorkerTicks({ crew, picked, onChange, title = 'Workers' }: { crew: TickPerson[]; picked: string[]; onChange: (ids: string[]) => void; title?: string }) {
  const [where, setWhere] = useState<Crew>('Work Shop')
  const [q, setQ] = useState('')
  const set = new Set(picked)
  const lists: { value: Crew; label: string }[] = ([
    { value: 'Work Shop', label: 'Workshop' }, { value: 'Leather Workshop', label: 'Leather' }, { value: 'Site', label: 'Site' }, { value: 'Office', label: 'Office' }, { value: 'all', label: 'Everyone' },
  ] as { value: Crew; label: string }[]).filter(g => g.value === 'all' || crew.some(c => c.staff_type === g.value))
  const shown = crew.filter(c => (where === 'all' || c.staff_type === where) && (!q || c.employee_name.toLowerCase().includes(q.toLowerCase())))
  const elsewhere = picked.filter(id => !shown.some(c => c.id === id)).length
  const toggle = (id: string, on: boolean) => onChange(on ? [...picked, id] : picked.filter(x => x !== id))
  return (
    <div className="border-t px-4 py-3 dark:border-slate-700">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{title} · {picked.length} ticked</span>
        <Segmented value={where} onChange={setWhere} size="sm" ariaLabel="Where they work" options={lists} />
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a name" className="w-40 rounded-md border py-1 pl-7 pr-2 text-xs outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900" />
        </div>
        <button onClick={() => onChange([...new Set([...picked, ...shown.map(c => c.id)])])} className="text-xs text-blue-600 hover:underline">Tick all shown</button>
        {picked.length > 0 && <button onClick={() => onChange([])} className="text-xs text-slate-500 hover:underline">Clear</button>}
        {elsewhere > 0 && <span className="text-xs text-slate-400">+{elsewhere} ticked in another list</span>}
      </div>
      <div className="grid max-h-72 grid-cols-2 gap-x-3 gap-y-0.5 overflow-y-auto sm:grid-cols-3 lg:grid-cols-4">
        {shown.map(c => (
          <label key={c.id} className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm ${set.has(c.id) ? 'bg-brand/5 font-medium text-slate-800 dark:text-slate-100' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700/40'}`}>
            <input type="checkbox" checked={set.has(c.id)} onChange={e => toggle(c.id, e.target.checked)} />
            <span className="truncate">{c.employee_name}</span>
            {c.role && <span className="truncate text-[11px] font-normal text-slate-400">{c.role}</span>}
          </label>
        ))}
        {shown.length === 0 && <p className="col-span-full py-3 text-center text-xs text-slate-400">No one here</p>}
      </div>
    </div>
  )
}

