import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { KeyRound, Paperclip } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { birr } from '@/lib/maintenance'
import { formatDateGC } from '@/lib/utils'
import { rateText, span, type RatePer, type RentVat } from '@/lib/vehicleRental'

interface Source {
  vehicle_id: string; vehicle: string; owner: string; account: string | null; from: string; to: string; rate: number; per: RatePer; vat: RentVat
  agreement_url: string | null; returned_on: string | null; before: { n: number; total: number }
}

/** The rented vehicle a payment is for (638). */
export function RentExpenseCard({ expenseId }: { expenseId: string }) {
  const { data: s } = useQuery({
    queryKey: ['expense-rent-source', expenseId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('vehicle_rent_source', { p_expense: expenseId })
      if (error) throw error
      return (data ?? null) as Source | null
    },
  })
  if (!s?.vehicle_id) return null
  return (
    <div className="rounded-xl border bg-white p-4 text-sm dark:border-slate-700 dark:bg-slate-800">
      <p className="flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-100"><KeyRound className="h-4 w-4 text-brand" /> <span>Rent of <Link to={`/logistics/vehicles/${s.vehicle_id}`} className="text-brand hover:underline">{s.vehicle}</Link></span></p>
      <p className="mt-1 text-slate-600 dark:text-slate-300">{span(s.from, s.to)} · {rateText(s)} · owner {s.owner}{s.account ? `, account ${s.account}` : ''}</p>
      <p className="mt-1 text-xs text-slate-500">
        {s.before.n ? `${s.before.n} payment${s.before.n === 1 ? '' : 's'} made before, ${birr(Number(s.before.total))} in all.` : 'No rent was paid through the system before this.'}
        {s.returned_on ? ` It went back on ${formatDateGC(s.returned_on)}.` : ''}
      </p>
      {s.agreement_url && <a href={s.agreement_url} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"><Paperclip className="h-3.5 w-3.5" /> Rental agreement</a>}
    </div>
  )
}
