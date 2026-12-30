import { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Award, FilePlus, FileText, Medal, MoreHorizontal, Pencil, ShoppingCart, Trash2, Trophy } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { ClientsTable } from '@/components/clients/ClientsTable'
import { NewClientDialog } from '@/components/clients/NewClientDialog'
import { useClientRelationships } from '@/pages/sales/client-history/useClientRelationships'

// ── Shared helpers ─────────────────────────────────────────────────────────────
const PALETTE = [
  '#3B82F6', '#8B5CF6', '#10B981', '#F59E0B', '#EF4444',
  '#06B6D4', '#F97316', '#6366F1', '#EC4899', '#14B8A6',
]
// ── Tier system ───────────────────────────────────────────────────────────────
export type ClientTier = 'gold' | 'silver' | 'bronze' | null

/**
 * Assigns tiers relative to the entire client base so thresholds shift
 * automatically as paid amounts change.
 * Score = 75% normalised paid revenue + 25% normalised engagement count.
 * Gold: top 15% (min 1) · Silver: next 25% (min 1) · Bronze: any remaining active client
 */
export function computeClientTiers(
  statsMap: Record<string, { count: number; paidRevenue: number }>,
  clientIds: string[],
): Record<string, ClientTier> {
  const entries = clientIds.map(id => ({
    id,
    paidRevenue: statsMap[id]?.paidRevenue ?? 0,
    count:       statsMap[id]?.count       ?? 0,
  }))

  const result: Record<string, ClientTier> = {}
  const active = entries.filter(e => e.paidRevenue > 0 || e.count > 0)
  entries.filter(e => e.paidRevenue === 0 && e.count === 0).forEach(e => { result[e.id] = null })

  const n = active.length
  if (n === 0) return result

  const maxRevenue = Math.max(...active.map(e => e.paidRevenue), 1)
  const maxCount   = Math.max(...active.map(e => e.count), 1)
  const score = (e: typeof active[0]) =>
    (e.paidRevenue / maxRevenue) * 0.75 + (e.count / maxCount) * 0.25

  const sorted = [...active].sort((a, b) => score(b) - score(a))
  const goldCutoff   = Math.max(1, Math.ceil(n * 0.15))
  const silverCutoff = Math.max(2, Math.ceil(n * 0.40))

  sorted.forEach((e, idx) => {
    const rank = idx + 1
    result[e.id] = rank <= goldCutoff ? 'gold' : rank <= silverCutoff ? 'silver' : 'bronze'
  })
  return result
}

const TIER_STYLES = {
  gold:   { label: 'Gold',   Icon: Trophy, bg: 'linear-gradient(135deg,#F59E0B,#D97706)', color: '#F59E0B', glow: 'rgba(245,158,11,0.5)',  shadow: 'rgba(245,158,11,0.32)' },
  silver: { label: 'Silver', Icon: Award,  bg: 'linear-gradient(135deg,#94A3B8,#64748B)', color: '#94A3B8', glow: 'rgba(100,116,139,0.4)', shadow: 'rgba(148,163,184,0.26)' },
  bronze: { label: 'Bronze', Icon: Medal,  bg: 'linear-gradient(135deg,#CD7F32,#92400E)', color: '#CD7F32', glow: 'rgba(180,100,40,0.45)', shadow: 'rgba(205,127,50,0.3)'  },
}

/** Text + icon pill — use for prominent display (detail hero, etc.) */
export function TierBadge({ tier, size = 'md' }: { tier: ClientTier; size?: 'sm' | 'md' | 'lg' }) {
  if (!tier) return null
  const { label, Icon, bg, glow } = TIER_STYLES[tier]
  const cls =
    size === 'lg' ? 'flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-bold text-white' :
    size === 'sm' ? 'flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold text-white' :
                   'flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-bold text-white'
  const iconCls = size === 'lg' ? 'h-4 w-4' : size === 'sm' ? 'h-2.5 w-2.5' : 'h-3 w-3'
  return (
    <span className={cls} style={{ background: bg, boxShadow: `0 0 10px 2px ${glow}` }}>
      <Icon className={iconCls} />{label}
    </span>
  )
}

export function clientColor(name: string) {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) & 0xffffffff
  return PALETTE[Math.abs(h) % PALETTE.length]
}
export function clientInitials(name: string) {
  const w = name.trim().split(/\s+/)
  return w.length >= 2 ? (w[0][0] + w[1][0]).toUpperCase() : name.slice(0, 2).toUpperCase()
}

// ── Row menu ───────────────────────────────────────────────────────────────────
function ClientRowMenu({ id, name, canWrite, onDelete }: { id: string; name: string; canWrite: boolean; onDelete: () => void }) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const items = [
    ...(canWrite ? [{ label: 'New sale', icon: ShoppingCart, go: () => navigate(`/sales/new?client_id=${id}`) }] : []),
    { label: 'Proforma invoice', icon: FileText, go: () => navigate(`/clients/${id}/proforma`) },
    { label: 'Payment request, advance', icon: FilePlus, go: () => navigate(`/clients/${id}/payment-request?type=new`) },
    { label: 'Payment request, progress', icon: FilePlus, go: () => navigate(`/clients/${id}/payment-request?type=existing`) },
    ...(canWrite ? [
      { label: 'Edit client', icon: Pencil, go: () => navigate(`/clients/${id}/edit`) },
      { label: 'Delete client', icon: Trash2, go: onDelete, danger: true },
    ] : []),
  ] as { label: string; icon: typeof Pencil; go: () => void; danger?: boolean }[]
  return (
    <div className="relative" onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} aria-label={`Actions for ${name}`}
        className="grid h-10 w-10 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-700">
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-10 z-50 w-60 rounded-lg border bg-white py-1 text-left shadow-xl dark:border-slate-700 dark:bg-slate-800">
            {items.map(({ label, icon: Icon, go, danger }) => (
              <button key={label} type="button" onClick={() => { setOpen(false); go() }}
                className={`flex min-h-10 w-full items-center gap-2.5 px-3 text-sm hover:bg-slate-50 dark:hover:bg-slate-700 ${danger ? 'text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-200'}`}>
                <Icon className="h-4 w-4 shrink-0 opacity-70" /> {label}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

// ── Main page ──────────────────────────────────────────────────────────────────
/** Money's clients: what each was billed, what came in and what they still owe. */
export default function ClientsPage() {
  const { toast } = useToast()
  const qc = useQueryClient()
  // /clients/new and old links to it open the form over the list.
  const [params, setParams] = useSearchParams()
  const { role } = useAuth()
  const canWrite = role === 'admin' || role === 'finance'
  const { data: rows = [], isLoading, error } = useClientRelationships()

  async function remove(id: string, name: string) {
    if (!window.confirm(`Delete client "${name}"? This cannot be undone.`)) return
    const { error: err } = await supabase.from('clients').delete().eq('id', id)
    if (err) { toast(err.message, 'error'); return }
    for (const k of ['clients', 'clients-lookup', 'client-relationships']) qc.invalidateQueries({ queryKey: [k] })
    toast('Client deleted', 'success')
  }

  return (<>
    <ClientsTable mode="money" rows={rows} isLoading={isLoading} error={error}
      onNew={canWrite ? () => setParams({ new: '1' }) : undefined}
      rowMenu={r => <ClientRowMenu id={r.client_id} name={r.client_name} canWrite={canWrite} onDelete={() => void remove(r.client_id, r.client_name)} />} />
    {canWrite && params.has('new') && <NewClientDialog mode="money" onClose={() => setParams({}, { replace: true })} />}
  </>)
}
