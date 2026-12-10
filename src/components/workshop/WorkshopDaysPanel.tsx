import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { formatDate } from '@/lib/utils'
import { Hammer } from 'lucide-react'

// One person's days on the workshop day sheet (590): what they built and for
// which project, and the share of their time each project took.

interface Day {
  id: string; work_date: string; sheet_status: string; share: number; progress: string
  project_id: string | null; project_name: string | null; is_internal: boolean | null
  work_order_id: string | null; work_order_title: string | null; task: string | null; held_up_reason: string | null
}

const LABEL: Record<string, string> = { started: 'Started', going: 'Going', finished: 'Finished', held_up: 'Held up', no_work: 'No work', absent: 'Absent' }

export function WorkshopDaysPanel({ staffId }: { staffId: string }) {
  const { data: days = [] } = useQuery({
    queryKey: ['staff-workshop-days', staffId],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_staff_workshop_days').select('*').eq('staff_id', staffId)
        .order('work_date', { ascending: false }).limit(200)
      if (error) throw error
      return (data ?? []) as Day[]
    },
  })
  const byProject = useMemo(() => {
    const m = new Map<string, number>()
    for (const d of days) if (d.project_id && d.sheet_status === 'submitted') m.set(d.project_name ?? '—', (m.get(d.project_name ?? '—') ?? 0) + Number(d.share))
    const total = [...m.values()].reduce((s, v) => s + v, 0)
    return { total, rows: [...m.entries()].sort((a, b) => b[1] - a[1]) }
  }, [days])

  if (days.length === 0) return null
  return (
    <div className="mb-4 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-slate-100"><Hammer className="h-4 w-4" /> Workshop days</h3>
      {byProject.total > 0 && (
        <div className="mb-3 space-y-1">
          {byProject.rows.slice(0, 6).map(([name, d]) => (
            <div key={name} className="flex items-center gap-2 text-xs">
              <span className="w-40 truncate text-slate-600 dark:text-slate-300">{name}</span>
              <div className="h-2 flex-1 rounded bg-slate-100 dark:bg-slate-700"><div className="h-2 rounded bg-brand" style={{ width: `${(d / byProject.total) * 100}%` }} /></div>
              <span className="w-16 text-right tabular-nums text-slate-500">{d.toFixed(d % 1 ? 2 : 0)} day{d === 1 ? '' : 's'}</span>
            </div>
          ))}
        </div>
      )}
      <ul className="divide-y text-sm dark:divide-slate-700">
        {days.slice(0, 15).map(d => (
          <li key={d.id} className="flex flex-wrap items-baseline gap-x-2 py-1.5">
            <Link to="/workshop/sheet" className="w-24 shrink-0 text-xs text-slate-400 hover:text-brand">{formatDate(d.work_date)}</Link>
            <span className="font-medium text-slate-700 dark:text-slate-200">{d.project_name ?? LABEL[d.progress]}</span>
            {d.work_order_title && <Link to={`/work-orders/${d.work_order_id}`} className="text-xs text-brand hover:underline">{d.work_order_title}</Link>}
            {d.task && <span className="text-xs text-slate-500">{d.task}</span>}
            <span className={`ml-auto text-[11px] font-medium ${d.progress === 'held_up' ? 'text-red-600' : d.progress === 'finished' ? 'text-emerald-600' : 'text-slate-400'}`}>
              {LABEL[d.progress]}{Number(d.share) < 1 ? ` · ${Number(d.share) * 100}%` : ''}{d.held_up_reason ? `: ${d.held_up_reason}` : ''}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
