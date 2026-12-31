import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import type { ColumnDef } from '@tanstack/react-table'
import { Pencil, Plus, Trash2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { cpoState, isOut, purposeLabel } from '@/lib/cpo'
import { DataTable } from '@/components/shared/DataTable'
import { Pill } from '@/components/record/Record'
import { formatCurrency, formatDate } from '@/lib/utils'
import { useToast } from '@/contexts/ToastContext'
import type { CpoBond } from '@/types/database'

type Row = CpoBond & { vendors: { vendor_name: string | null } | null; accounts: { account_name: string | null } | null }

// Every CPO the company has out: who holds it, what for, and when it is due
// back. New ones are asked for as a payment request (635).
export default function CpoBondsPage() {
  const [searchParams] = useSearchParams()
  const { toast } = useToast()
  const qc = useQueryClient()
  const today = new Date().toLocaleDateString('en-CA')

  const { data = [], isLoading, isError } = useQuery({
    queryKey: ['cpo-bonds'],
    queryFn: async () => {
      const { data, error } = await supabase.from('cpo_bonds').select('*, vendors(vendor_name), accounts(account_name)').order('created_at', { ascending: false })
      if (error) throw error
      return data as unknown as Row[]
    },
  })

  const out = data.filter(isOut)
  const late = out.filter(b => cpoState(b, today).late)
  const sum = (l: Row[]) => formatCurrency(l.reduce((s, b) => s + Number(b.total_bond_amount ?? 0), 0))

  async function remove(id: string) {
    if (!window.confirm('Delete this CPO? This cannot be undone.')) return
    const { error } = await supabase.from('cpo_bonds').delete().eq('id', id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['cpo-bonds'] })
    toast('CPO deleted', 'success')
  }
  const columns: ColumnDef<Row>[] = [
    {
      id: 'ref', header: 'Number', accessorFn: b => [b.letter_no ?? b.bond_id_ref, b.cpo_number].filter(Boolean).join(' '),
      cell: ({ row: { original: b } }) => {
        const text = b.letter_no ?? b.bond_id_ref ?? 'No number'
        return (
          <>
            {b.letter_no && b.related_expense_id ? <Link to={`/expenses/${b.related_expense_id}`} className="font-medium text-brand hover:underline">{text}</Link> : text}
            {b.cpo_number && <span className="block text-xs text-slate-500">CPO {b.cpo_number}</span>}
          </>
        )
      },
    },
    { id: 'purpose', header: 'For', accessorFn: b => purposeLabel(b.purpose) ?? '—' },
    { accessorKey: 'project', header: 'Project', cell: ({ row: { original: b } }) => (b.project_id ? <Link to={`/projects/${b.project_id}`} className="hover:text-brand hover:underline">{b.project}</Link> : b.project ?? '—') },
    { id: 'holder', header: 'Made out to', accessorFn: b => b.beneficiary ?? b.vendors?.vendor_name ?? '—' },
    { accessorKey: 'total_bond_amount', header: 'Amount', cell: ({ getValue }) => <span className="tabular-nums">{formatCurrency(getValue() as number)}</span> },
    { id: 'bank', header: 'Bank', accessorFn: b => b.bank_name ?? b.accounts?.account_name ?? '—' },
    {
      id: 'due_back', header: 'Due back', accessorFn: b => b.returned_on ?? b.due_back ?? '',
      cell: ({ row: { original: b } }) => (b.returned_on ? `Came back ${formatDate(b.returned_on).split(' · ')[0]}` : b.due_back ? formatDate(b.due_back).split(' · ')[0] : 'No date'),
    },
    { id: 'status', header: 'Status', accessorFn: b => cpoState(b, today).label, cell: ({ row: { original: b } }) => { const s = cpoState(b, today); return <Pill tone={s.tone}>{s.label}</Pill> } },
    {
      id: 'actions', header: '',
      // One asked for as a payment request is changed there, where it was approved.
      cell: ({ row: { original: b } }) => (b.letter_no ? null : (
        <div className="flex items-center gap-1">
          <Link to={`/cpo-bonds/${b.id}/edit`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Edit"><Pencil className="h-3.5 w-3.5" /></Link>
          <button onClick={() => remove(b.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      )),
    },
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">CPOs</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Our money held by clients as a guarantee: retention, bids, performance and advances.</p>
        </div>
        <Link to="/expenses/new/cpo" className="flex items-center gap-1.5 rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90">
          <Plus className="h-4 w-4" /> Ask for a CPO
        </Link>
      </div>
      {out.length > 0 && (
        <p className="text-sm text-slate-700 dark:text-slate-200">
          <b>{sum(out)}</b> is with clients in {out.length === 1 ? '1 CPO' : `${out.length} CPOs`}.
          {late.length > 0 && <span className="font-semibold text-red-700 dark:text-red-400"> {sum(late)} is past its return date. Ask for it back.</span>}
        </p>
      )}
      {isError ? <p className="py-12 text-center text-sm text-red-600">The CPOs didn't load. Refresh the page to try again.</p>
        : isLoading ? <div className="py-12 text-center text-sm text-slate-400">Loading…</div>
        : <DataTable columns={columns} data={data} searchPlaceholder="Search CPOs…" persistKey="cpos" initialGlobalFilter={searchParams.get('q') ?? undefined} />}
    </div>
  )
}
