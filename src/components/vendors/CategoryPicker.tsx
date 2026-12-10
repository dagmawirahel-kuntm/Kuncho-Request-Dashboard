import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useCanManageVendors, useVendorCategoryList, GROUP_KIND_LABEL } from '@/lib/vendors'
import { Plus } from 'lucide-react'

// What a vendor supplies, from the managed list (migration 587), grouped the
// way purchased items are. Finance, procurement and admin can add a category
// to a group when nothing fits; everyone else picks from the list.

const inputCls = 'w-full rounded-md border dark:border-slate-600 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-colors dark:bg-slate-800 dark:text-slate-100'

export function CategoryPicker({ value, onChange, className }: {
  value: string | null | undefined
  onChange: (name: string | null) => void
  className?: string
}) {
  const list = useVendorCategoryList()
  const canManage = useCanManageVendors()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [group, setGroup] = useState('')
  const [busy, setBusy] = useState(false)

  const kinds = (['goods', 'services', 'other'] as const).filter(k => list.groups.some(g => g.kind === k))
  const group_ = list.groupOf(value)

  async function add() {
    const n = name.trim().replace(/\s+/g, ' ')
    if (!n || !group) { toast('Give the category a name and a group', 'error'); return }
    const clash = list.categories.find(c => c.name.toLowerCase() === n.toLowerCase())
    if (clash) { onChange(clash.name); setAdding(false); return }
    setBusy(true)
    const sort = Math.max(0, ...list.inGroup(group).map(c => c.sort_order)) + 1
    const { error } = await supabase.from('vendor_categories').insert({ name: n, group_code: group, sort_order: sort })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    await qc.invalidateQueries({ queryKey: ['vendor-categories'] })
    onChange(n)
    setAdding(false); setName('')
    toast(`“${n}” added under ${list.group(group)?.label ?? group}`, 'success')
  }

  return (
    <div className={className}>
      <select className={inputCls} value={value ?? ''} onChange={e => {
        if (e.target.value === '__new') { setAdding(true); setGroup(group_?.code ?? ''); return }
        onChange(e.target.value || null)
      }}>
        <option value="">— Pick what they supply —</option>
        {kinds.map(k => list.groups.filter(g => g.kind === k).map(g => (
          <optgroup key={g.code} label={`${GROUP_KIND_LABEL[k]} · ${g.label}`}>
            {list.inGroup(g.code).filter(c => c.active || c.name === value).map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
          </optgroup>
        )))}
        {value && !list.categories.some(c => c.name === value) && list.categories.length > 0 && <option value={value}>{value}</option>}
        {canManage && <option value="__new">+ New category…</option>}
      </select>
      {group_ && !adding && <p className="mt-1 text-[11px] text-slate-400">{group_.label}{group_.hint ? ` · ${group_.hint}` : ''}</p>}
      {adding && (
        <div className="mt-2 space-y-2 rounded-lg border border-brand/30 bg-brand/5 p-2.5 dark:border-brand/40">
          <p className="text-[11px] text-slate-500">Check the list first: a near-duplicate splits the vendors you'll want to find together.</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input className={inputCls} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Acrylic Sheets" autoFocus />
            <select className={inputCls} value={group} onChange={e => setGroup(e.target.value)}>
              <option value="">In which group?</option>
              {list.groups.map(g => <option key={g.code} value={g.code}>{g.label}</option>)}
            </select>
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={add} className="inline-flex items-center gap-1 rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50">
              <Plus className="h-3.5 w-3.5" /> Add category
            </button>
            <button type="button" onClick={() => setAdding(false)} className="rounded-md border px-2.5 py-1 text-xs dark:border-slate-600">Cancel</button>
          </div>
        </div>
      )}
    </div>
  )
}
