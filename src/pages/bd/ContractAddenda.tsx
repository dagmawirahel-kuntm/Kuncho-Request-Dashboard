import { Link } from 'react-router-dom'
import { Pill } from '@/components/record/Record'
import { formatCurrency, formatDate } from '@/lib/utils'
import { useVariations, VO_STATUS } from '@/lib/variations'

// The project's variation orders, each an addendum annexed to this contract
// (459, 585). Agreed ones are part of the contract sum; the rest are not yet.
export function ContractAddenda({ projectId }: { projectId: string }) {
  const { data: vos = [], isLoading } = useVariations(projectId)
  if (isLoading) return <p className="text-xs text-slate-400">Loading…</p>
  if (vos.length === 0) return <p className="text-xs text-slate-400">No variation orders on this project yet. Each one becomes an addendum to this contract.</p>
  const list = [...vos].sort((a, b) => a.vo_number - b.vo_number)
  const agreed = list.filter(v => v.status === 'agreed').reduce((s, v) => s + v.total, 0)
  return (
    <div className="space-y-2">
      <ul className="divide-y rounded-lg border text-sm dark:divide-slate-700 dark:border-slate-700">
        {list.map(v => (
          <li key={v.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <span className="w-24 shrink-0 text-xs font-medium text-slate-500">Addendum {v.vo_number}</span>
            <Link to={`/variations/${v.id}`} className="min-w-0 flex-1 truncate text-brand hover:underline">{v.vo_code} · {v.title}</Link>
            <Pill tone={VO_STATUS[v.status].tone}>{VO_STATUS[v.status].label}</Pill>
            <span className={`w-28 text-right tabular-nums ${v.total < 0 ? 'text-red-600' : ''}`}>{formatCurrency(v.total)}</span>
            {v.agreed_on && <span className="w-full pl-[6.75rem] text-xs text-slate-400 sm:w-auto sm:pl-0">agreed {formatDate(v.agreed_on)}</span>}
          </li>
        ))}
      </ul>
      {agreed !== 0 && (
        <p className="text-xs text-slate-500">
          Agreed addenda change the contract sum by <b className="tabular-nums">{formatCurrency(agreed)}</b> (VAT included).
        </p>
      )}
    </div>
  )
}
