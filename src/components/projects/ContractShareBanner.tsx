import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Users } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatCurrency } from '@/lib/utils'

// Where a contract stands under its project's common contract (584): the
// common contract lists the payers whose contracts are shares of it, with
// what each has been invoiced and paid; a payer's contract says which share
// of the whole job it is.

type Payer = { contract_id: string | null; client_id: string | null; client_name: string | null; contract_no: string | null
  contract_value: number | null; invoiced: number; received: number }

export function ContractShareBanner({ contractId, projectId }: { contractId: string; projectId: string }) {
  const { data } = useQuery({
    queryKey: ['contract-share', projectId],
    queryFn: async () => {
      const { data: p, error } = await supabase.from('projects').select('project_name, base_contract_id').eq('id', projectId).single()
      if (error) throw error
      const proj = p as { project_name: string; base_contract_id: string | null }
      if (!proj.base_contract_id) return { proj, base: null, payers: [] as Payer[] }
      const [b, e] = await Promise.all([
        supabase.from('contracts').select('id, contract_no, contract_value').eq('id', proj.base_contract_id).single(),
        supabase.from('v_sales_engagements').select('contract_id, client_id, client_name, contract_no, contract_value, invoiced, received').eq('project_id', projectId).eq('shared_contract', false),
      ])
      if (b.error) throw b.error
      if (e.error) throw e.error
      return {
        proj,
        base: b.data as { id: string; contract_no: string | null; contract_value: number | null },
        payers: ((e.data ?? []) as Payer[]).filter(x => x.contract_id && x.contract_id !== proj.base_contract_id),
      }
    },
  })
  if (!data?.base) return null
  const { proj, base, payers } = data
  const whole = Number(base.contract_value ?? 0)
  const shares = payers.reduce((s, x) => s + Number(x.contract_value ?? 0), 0)

  if (contractId === base.id) {
    const invoiced = payers.reduce((s, x) => s + Number(x.invoiced ?? 0), 0)
    const received = payers.reduce((s, x) => s + Number(x.received ?? 0), 0)
    return (
      <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm dark:border-blue-800/50 dark:bg-blue-900/20">
        <p className="flex items-center gap-1.5 font-semibold text-blue-900 dark:text-blue-200">
          <Users className="h-4 w-4" /> Common contract of {proj.project_name}
        </p>
        <p className="mt-0.5 text-xs text-blue-800 dark:text-blue-300">
          The whole job. Each payer's contract is their share of it; payment is asked of them, never under this one.
          Shares {formatCurrency(shares)}{whole ? ` of ${formatCurrency(whole)}` : ''} · invoiced {formatCurrency(invoiced)} · received {formatCurrency(received)}.
        </p>
        {payers.length > 0 && (
          <ul className="mt-2 divide-y rounded-lg border border-blue-100 bg-white text-xs dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
            {payers.map(x => (
              <li key={x.contract_id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-1.5">
                <Link to={`/contracts/${x.contract_id}/edit`} className="min-w-0 flex-1 truncate font-medium text-slate-800 hover:underline dark:text-slate-100">{x.client_name}</Link>
                <span className="font-mono text-slate-400">{x.contract_no}</span>
                <span className="tabular-nums text-slate-600 dark:text-slate-300">{x.contract_value == null ? 'no price yet' : formatCurrency(Number(x.contract_value))}</span>
                <span className={`tabular-nums ${Number(x.received) > 0 ? 'text-emerald-600' : 'text-slate-400'}`}>
                  {Number(x.received) > 0 ? `received ${formatCurrency(Number(x.received))}` : Number(x.invoiced) > 0 ? `invoiced ${formatCurrency(Number(x.invoiced))}` : 'not invoiced'}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    )
  }

  const mine = payers.find(x => x.contract_id === contractId)
  const value = Number(mine?.contract_value ?? 0)
  return (
    <div className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900 dark:border-blue-800/50 dark:bg-blue-900/20 dark:text-blue-200">
      <Users className="mr-1.5 inline h-4 w-4 align-[-3px]" />
      A share of {proj.project_name}'s common contract{' '}
      <Link to={`/contracts/${base.id}/edit`} className="font-mono font-semibold underline-offset-2 hover:underline">{base.contract_no ?? 'the common contract'}</Link>
      {whole > 0 && value > 0 && <>: {formatCurrency(value)} of {formatCurrency(whole)} ({Math.round((value / whole) * 1000) / 10}% of the job)</>}.
    </div>
  )
}
