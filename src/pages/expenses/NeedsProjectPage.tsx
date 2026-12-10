import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useUserProfiles } from '@/hooks/useLookups'
import { formatCurrency, formatDate } from '@/lib/utils'
import { OVERHEAD } from '@/lib/expenseQuality'
import { ProjectOrOverheadSelect } from '@/components/expenses/ExpenseFields'
import { Stat, Pill } from '@/components/record/Record'
import { FolderInput, Check, Loader2, CheckCircle2, ShoppingCart, Receipt } from 'lucide-react'

// Costs no project carries yet (589): purchase requests with no project (their
// PO lines are costed nowhere until placed) and bills with no project. The
// purchaser says which project each was for. Workshop now takes only
// Zuriyash's morning and afternoon requests, so what else sat there lands here.

interface Row {
  kind: 'order' | 'expense'; id: string; code: string | null; title: string | null; detail: string | null
  amount: number; po_codes: string | null; on_date: string | null; owner_user_id: string | null
  from_project_id: string | null; from_project: string | null; reason: string | null
}

const MANAGERS = ['admin', 'executive', 'finance', 'procurement_officer', 'operations_manager']

export default function NeedsProjectPage() {
  const { profile, role } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const isManager = MANAGERS.includes(role ?? '')
  const [who, setWho] = useState<'mine' | 'all'>(isManager ? 'all' : 'mine')
  const [kind, setKind] = useState<'' | 'order' | 'expense'>('')
  const [fromWorkshop, setFromWorkshop] = useState(false)
  const [picked, setPicked] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState<string | null>(null)

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['costs-needing-project'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_costs_needing_project').select('*').order('amount', { ascending: false })
      if (error) throw error
      return (data ?? []) as Row[]
    },
  })
  const { data: people = [] } = useUserProfiles()
  const nameOf = useMemo(() => new Map((people as { id: string; full_name: string }[]).map(p => [p.id, p.full_name])), [people])

  const shown = rows.filter(r => (who === 'all' || r.owner_user_id === profile?.id)
    && (!kind || r.kind === kind) && (!fromWorkshop || !!r.from_project))
  const mine = rows.filter(r => r.owner_user_id === profile?.id)
  const total = shown.reduce((s, r) => s + Number(r.amount), 0)

  async function place(r: Row) {
    const choice = picked[`${r.kind}:${r.id}`]
    if (!choice) { toast('Pick the project first', 'error'); return }
    if (choice === OVERHEAD && r.kind === 'order') { toast('A purchase request needs a project or a cost bucket', 'error'); return }
    setBusy(`${r.kind}:${r.id}`)
    const { error } = await supabase.rpc('assign_cost_project', {
      p_kind: r.kind, p_id: r.id, p_project: choice === OVERHEAD ? null : choice, p_overhead: choice === OVERHEAD,
    })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    toast(`${r.code ?? 'Cost'} placed`, 'success')
    for (const k of ['costs-needing-project', 'expenses', 'orders', 'project-budget-summary']) qc.invalidateQueries({ queryKey: [k] })
  }

  const chip = (on: boolean) => `rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${on ? 'border-brand bg-brand text-white' : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300'}`

  return (
    <div className="space-y-4">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><FolderInput className="h-5 w-5" /> Needs a project</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          Purchases and bills no project carries yet. Until each is placed, its cost shows on no project's books, so the project looks cheaper than it was.
          Workshop takes only Zuriyash's morning and afternoon requests; anything else bought “for the workshop” belongs to the project it was used on.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label="Waiting" value={rows.length} sub={`${formatCurrency(rows.reduce((s, r) => s + Number(r.amount), 0))}`} />
        <Stat label="Yours" value={mine.length} sub={mine.length ? formatCurrency(mine.reduce((s, r) => s + Number(r.amount), 0)) : 'nothing waiting'} tone={mine.length ? 'amber' : undefined} />
        <Stat label="Moved out of Workshop" value={rows.filter(r => r.from_project).length} />
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <button className={chip(who === 'mine')} onClick={() => setWho('mine')}>Mine ({mine.length})</button>
        <button className={chip(who === 'all')} onClick={() => setWho('all')}>Everyone ({rows.length})</button>
        <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-700" />
        <button className={chip(kind === '')} onClick={() => setKind('')}>All</button>
        <button className={chip(kind === 'order')} onClick={() => setKind('order')}>Purchase requests</button>
        <button className={chip(kind === 'expense')} onClick={() => setKind('expense')}>Bills</button>
        <button className={chip(fromWorkshop)} onClick={() => setFromWorkshop(v => !v)}>Moved out of Workshop</button>
        <span className="ml-auto text-xs text-slate-500">{shown.length} · {formatCurrency(total)}</span>
      </div>

      {isLoading ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p> : shown.length === 0 ? (
        <div className="rounded-xl border-2 border-dashed bg-white py-14 text-center dark:border-slate-700 dark:bg-slate-800">
          <CheckCircle2 className="mx-auto mb-3 h-8 w-8 text-emerald-400" />
          <p className="text-sm text-slate-500">Nothing waiting here.</p>
        </div>
      ) : (
        <div className="divide-y rounded-xl border bg-white shadow-sm dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
          {shown.map(r => {
            const key = `${r.kind}:${r.id}`
            return (
              <div key={key} className="flex flex-col gap-2 px-4 py-3 lg:flex-row lg:items-center">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {r.kind === 'order' ? <ShoppingCart className="h-3.5 w-3.5 text-slate-400" /> : <Receipt className="h-3.5 w-3.5 text-slate-400" />}
                    <Link to={r.kind === 'order' ? `/purchase-requests/${r.id}` : `/expenses/${r.id}`} className="font-mono text-xs font-semibold text-brand hover:underline">{r.code ?? '—'}</Link>
                    <span className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{r.title}</span>
                    {r.from_project && <Pill tone="amber">was {r.from_project}</Pill>}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    {[r.detail, r.po_codes && `on ${r.po_codes}`, r.on_date && formatDate(r.on_date),
                      r.owner_user_id ? `purchaser: ${nameOf.get(r.owner_user_id) ?? '—'}` : 'purchaser not recorded'].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100 lg:w-32 lg:text-right">
                  {Number(r.amount) > 0 ? formatCurrency(r.amount) : <span className="text-xs font-normal text-slate-400">not bought yet</span>}
                </span>
                <div className="w-full lg:w-72">
                  <ProjectOrOverheadSelect value={picked[key] ?? null} onChange={v => setPicked(p => ({ ...p, [key]: v }))} placeholder="Which project was it for?" />
                </div>
                <button onClick={() => place(r)} disabled={busy === key || !picked[key]}
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">
                  {busy === key ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Place
                </button>
              </div>
            )
          })}
        </div>
      )}
      <p className="text-[11px] text-slate-400">
        A purchase request placed on a project carries its PO lines with it: a PO that mixes several requests is costed line by line on each request's project.
        To split one bill over several projects, open it and use the purchase request lines instead.
      </p>
    </div>
  )
}
