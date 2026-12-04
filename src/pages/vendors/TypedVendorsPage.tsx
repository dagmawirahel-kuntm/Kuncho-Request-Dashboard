import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import { MATCH_REASON, useCanManageVendors } from '@/lib/vendors'
import { QuickAddVendor, type AddedVendor } from '@/components/vendors/QuickAddVendor'
import { ArrowLeft, Ban, Link2, Plus, Search, Undo2, UserPlus } from 'lucide-react'

// Typed-in payees (562): bills paid to "Someone else" carry only a typed name.
// The same name is grouped however it was spelt (account numbers typed in are
// kept as the account); each is linked to a vendor — one already on file, or
// one added from it — and every bill with that name follows. A penalty or a
// one-off can be set aside as not a vendor.

interface TypedName {
  key: string; name: string; spellings: string[]; account_number: string | null
  bills: number; total: number; kinds: string[]; first_date: string | null; last_date: string | null
  dismissed: boolean; dismiss_reason: string | null
  match_id: string | null; match_name: string | null; match_reasons: string[] | null
}

const KIND: Record<string, string> = {
  transportation: 'transport', labor_payment: 'labour', general: 'general', maintenance: 'vehicle / penalty',
  fuel: 'fuel', purchase_order: 'purchase order', subcontract: 'subcontract', property_rent: 'rent',
}

export default function TypedVendorsPage() {
  const { toast } = useToast()
  const qc = useQueryClient()
  const canManage = useCanManageVendors()
  const [params] = useSearchParams()
  const [search, setSearch] = useState(params.get('q') ?? '')
  const [showSetAside, setShowSetAside] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)
  const [busyKey, setBusyKey] = useState<string | null>(null)

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['typed-vendor-names'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('typed_vendor_names')
      if (error) throw error
      return (data ?? []) as TypedName[]
    },
  })

  const q = search.trim().toLowerCase()
  const shown = useMemo(() => rows.filter(r =>
    (showSetAside ? r.dismissed : !r.dismissed)
    && (!q || `${r.name} ${r.spellings.join(' ')} ${r.account_number ?? ''}`.toLowerCase().includes(q))), [rows, q, showSetAside])
  const open = rows.filter(r => !r.dismissed)
  const openBills = open.reduce((n, r) => n + r.bills, 0)
  const openTotal = open.reduce((n, r) => n + Number(r.total), 0)

  function refresh() {
    for (const k of ['typed-vendor-names', 'expenses', 'vendor-money', 'vendors', 'vendors-lookup']) qc.invalidateQueries({ queryKey: [k] })
  }

  async function link(r: TypedName, v: AddedVendor, added: boolean) {
    setBusyKey(r.key)
    const { data, error } = await supabase.rpc('link_typed_vendor', { p_key: r.key, p_vendor_id: v.id })
    setBusyKey(null)
    if (error) { toast(error.message, 'error'); return }
    setAdding(null)
    refresh()
    toast(`${added ? `Added ${v.vendor_name} and linked` : `Linked to ${v.vendor_name}:`} ${data} bill${data === 1 ? '' : 's'}`, 'success')
  }

  async function setAside(r: TypedName, undo = false) {
    const reason = undo ? null : window.prompt(`Why isn't "${r.name}" a vendor? (e.g. a traffic penalty, a one-off)`, '')
    if (!undo && reason === null) return
    setBusyKey(r.key)
    const { error } = await supabase.rpc('dismiss_typed_vendor', { p_key: r.key, p_name: r.name, p_reason: reason ?? '', p_undo: undo })
    setBusyKey(null)
    if (error) { toast(error.message, 'error'); return }
    refresh()
  }

  const defaultType = (r: TypedName) =>
    r.kinds.every(k => k === 'transportation' || k === 'labor_payment') ? 'Individual' : ''

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div>
        <Link to="/vendors" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Vendors</Link>
        <h1 className="mt-1 text-xl font-semibold text-slate-800 dark:text-slate-100">Typed-in payees</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Bills paid to “Someone else” carry only a typed name: they show on no vendor’s statement, and bank matching can’t tell who was paid.
          Link each name to a vendor — every bill with that name follows.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className="font-semibold text-slate-700 dark:text-slate-200">{open.length} name{open.length === 1 ? '' : 's'} · {openBills} bills · {formatCurrency(openTotal)}</span>
        <div className="relative">
          <Search className="absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Name or account number"
            className="w-56 rounded-md border py-1.5 pl-7 pr-2 text-xs outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
        </div>
        <button onClick={() => setShowSetAside(v => !v)} className="ml-auto text-slate-500 hover:text-brand">
          {showSetAside ? 'Back to the names to link' : `Set aside (${rows.length - open.length})`}
        </button>
      </div>

      {error && <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700">{(error as Error).message}</p>}
      {isLoading ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p>
      : shown.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">{showSetAside ? 'Nothing set aside.' : 'Every typed-in payee is linked to a vendor.'}</p>
      : (
        <div className="divide-y rounded-xl border bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
          {shown.map(r => (
            <div key={r.key} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
                <div className="min-w-[14rem] flex-1">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{r.name}</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {r.bills} bill{r.bills === 1 ? '' : 's'} · {r.kinds.map(k => KIND[k] ?? k).join(', ')} · {formatDate(r.first_date)}{r.last_date !== r.first_date ? ` – ${formatDate(r.last_date)}` : ''}
                    {r.account_number && <> · account {r.account_number}</>}
                  </p>
                  {r.spellings.length > 1 && <p className="text-[11px] text-slate-400">Typed as: {r.spellings.join(' · ')}</p>}
                  {r.dismissed && <p className="text-[11px] text-slate-500">Not a vendor{r.dismiss_reason ? `: ${r.dismiss_reason}` : ''}</p>}
                </div>
                <span className="text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">{formatCurrency(Number(r.total))}</span>
              </div>

              {canManage && (
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <Link to={`/expenses?view=records&q=${encodeURIComponent(r.spellings[0] ?? r.name)}`} className="text-slate-500 hover:text-brand hover:underline">See the bills</Link>
                  {r.dismissed ? (
                    <button disabled={busyKey === r.key} onClick={() => setAside(r, true)} className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300">
                      <Undo2 className="h-3 w-3" /> Put back
                    </button>
                  ) : (
                    <>
                      {r.match_id && r.match_name && (
                        <button disabled={busyKey === r.key} onClick={() => link(r, { id: r.match_id!, vendor_name: r.match_name! }, false)}
                          className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 font-medium text-white hover:opacity-90 disabled:opacity-50">
                          <Link2 className="h-3 w-3" /> Link to {r.match_name}
                          <span className="font-normal opacity-80">({(r.match_reasons ?? []).map(x => MATCH_REASON[x] ?? x).join(', ')})</span>
                        </button>
                      )}
                      <button disabled={busyKey === r.key} onClick={() => setAdding(adding === r.key ? null : r.key)}
                        className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium disabled:opacity-50 ${r.match_id ? 'border text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300' : 'bg-brand text-white hover:opacity-90'}`}>
                        {r.match_id ? <><UserPlus className="h-3 w-3" /> A different vendor</> : <><Plus className="h-3 w-3" /> Add as a vendor</>}
                      </button>
                      <button disabled={busyKey === r.key} onClick={() => setAside(r)} className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-600">
                        <Ban className="h-3 w-3" /> Not a vendor
                      </button>
                    </>
                  )}
                </div>
              )}

              {adding === r.key && (
                <QuickAddVendor initialName={r.name} initialAccount={r.account_number} defaultType={defaultType(r)}
                  onAdded={v => link(r, v, true)} onUseExisting={v => link(r, v, false)} onCancel={() => setAdding(null)} />
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
