import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { CalendarCheck, Clock4 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatDate } from '@/lib/utils'
import { ecMonthLabel } from '@/lib/attendance'
import { kindsLabel, useOvertimeLines } from '@/lib/overtimeSheets'

type Month = {
  ec_year: number; ec_month: number; days_in: number; half_days: number; absent_days: number; excused_days: number
  late_mornings: number; late_afternoons: number; left_at_lunch: number; from_sheets: number; approved_days: number
}

/**
 * One person's record from the paper (593): each month's days, absences
 * and how many times late in the morning and after lunch, from the signed
 * sign-in sheets; and their overtime as HR decided it.
 */
export function StaffSheetRecord({ staffId }: { staffId: string }) {
  const { data: months = [] } = useQuery({
    queryKey: ['staff-attendance-months', staffId],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_staff_attendance_month').select('*').eq('staff_id', staffId)
        .order('ec_year', { ascending: false }).order('ec_month', { ascending: false }).limit(12)
      if (error) throw error
      return (data ?? []) as Month[]
    },
  })
  const { data: ot = [] } = useOvertimeLines({ staffId })
  const approved = ot.filter(l => l.decision === 'approved')
  const waiting = ot.filter(l => l.decision === 'pending')
  if (!months.length && !ot.length) return null

  const cell = 'px-3 py-1.5 text-right tabular-nums'
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-2">
      <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <h3 className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
          <CalendarCheck className="h-4 w-4 text-brand" /> Attendance by month
        </h3>
        {months.length === 0 ? <p className="p-4 text-sm text-slate-400">Nothing recorded yet.</p> : (
          <table className="w-full text-sm">
            <thead className="text-xs text-slate-500 dark:text-slate-400">
              <tr className="border-b dark:border-slate-700">
                <th className="px-3 py-1.5 text-left font-medium">Month</th><th className={cell}>Days in</th><th className={cell}>Absent</th>
                <th className={cell} title="Came late in the morning">Late a.m.</th><th className={cell} title="Came back late after lunch">Late p.m.</th>
                <th className="px-3 py-1.5 text-left font-medium">Paper</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700/60">
              {months.map(m => (
                <tr key={`${m.ec_year}-${m.ec_month}`}>
                  <td className="px-3 py-1.5 text-slate-700 dark:text-slate-200">{ecMonthLabel({ year: m.ec_year, month: m.ec_month })}</td>
                  <td className={cell}>{m.days_in}{m.half_days ? <span className="text-slate-400"> +{m.half_days}½</span> : ''}</td>
                  <td className={`${cell} ${m.absent_days ? 'text-red-600' : 'text-slate-400'}`}>{m.absent_days}</td>
                  <td className={`${cell} ${m.late_mornings ? 'text-amber-600' : 'text-slate-400'}`}>{m.late_mornings}</td>
                  <td className={`${cell} ${m.late_afternoons ? 'text-amber-600' : 'text-slate-400'}`}>{m.late_afternoons}</td>
                  <td className="px-3 py-1.5 text-xs text-slate-500">{m.from_sheets ? `${m.approved_days}/${m.from_sheets} days approved` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <h3 className="flex items-center gap-2 border-b px-4 py-2.5 text-sm font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
          <Clock4 className="h-4 w-4 text-brand" /> Overtime
          <span className="ml-auto text-xs font-normal text-slate-500">
            {approved.reduce((t, l) => t + Number(l.approved_hours ?? l.hours), 0)} h approved{waiting.length ? ` · ${waiting.length} waiting for HR` : ''}
          </span>
        </h3>
        {ot.length === 0 ? <p className="p-4 text-sm text-slate-400">No overtime written yet.</p> : (
          <ul className="max-h-72 divide-y overflow-y-auto text-sm dark:divide-slate-700/60">
            {ot.slice(0, 40).map(l => (
              <li key={l.id} className="flex items-center gap-3 px-4 py-1.5">
                <span className="w-40 shrink-0 text-xs text-slate-500">{formatDate(l.work_date)}</span>
                <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200">{[l.project_name, l.place, kindsLabel(l.kinds)].filter(Boolean).join(' · ')}{l.task ? <span className="text-slate-400"> · {l.task}</span> : ''}</span>
                <span className="tabular-nums">{Number(l.decision === 'approved' ? l.approved_hours ?? l.hours : l.hours)} h</span>
                <Link to={`/overtime-sheets/${l.sheet_id}`} className={`w-20 text-right text-xs ${l.decision === 'approved' ? 'text-emerald-600' : l.decision === 'rejected' ? 'text-red-600 line-through' : 'text-amber-600'}`}>{l.ref}</Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
