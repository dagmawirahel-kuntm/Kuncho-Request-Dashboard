import { useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Banknote, CalendarPlus, ChevronRight, Landmark } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { ecMonthName, toEthiopian } from '@/lib/ethiopianCalendar'
import { formatDate } from '@/lib/utils'

// The payroll months (579), newest first, each with where its Bank and Cash
// halves stand. Once the first month is opened, a new one opens by itself
// each month.

type Row = {
  id: string; ec_year: number; ec_month: number; label: string; start_date: string; end_date: string
  half: 'bank' | 'cash'; status: 'open' | 'confirmed'; people: number; net: number
  runs: number; runs_approved: number; runs_paid: number
}

const money = (n: number) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 0 })

function stage(r: Row | undefined) {
  if (!r || r.runs === 0) return { label: 'Nobody', tone: 'text-slate-400' }
  if (r.runs_paid === r.runs) return { label: 'Paid', tone: 'text-emerald-600' }
  if (r.status === 'confirmed' && r.runs_approved === r.runs) return { label: 'Approved', tone: 'text-sky-600' }
  if (r.status === 'confirmed') return { label: 'HR confirmed', tone: 'text-violet-600' }
  return { label: 'Open', tone: 'text-amber-600' }
}

export function PayrollMonthsStrip() {
  const { role } = useAuth()
  const { toast } = useToast()
  const nav = useNavigate()
  const qc = useQueryClient()
  const canBuild = ['admin', 'finance', 'hr_officer'].includes(role ?? '')

  const { data = [] } = useQuery({
    queryKey: ['payroll-months'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_payroll_months').select('*').order('ec_year', { ascending: false }).order('ec_month', { ascending: false })
      if (error) throw error
      return data as Row[]
    },
  })
  const months = useMemo(() => {
    const m = new Map<string, { id: string; label: string; start: string; end: string; bank?: Row; cash?: Row; y: number; mo: number }>()
    for (const r of data) {
      const cur = m.get(r.id) ?? { id: r.id, label: r.label, start: r.start_date, end: r.end_date, y: r.ec_year, mo: r.ec_month }
      cur[r.half] = r
      m.set(r.id, cur)
    }
    return [...m.values()]
  }, [data])

  const now = toEthiopian(new Date())
  const cur = { y: now.year, m: now.month === 13 ? 12 : now.month }
  const hasCurrent = months.some(x => x.y === cur.y && x.mo === cur.m)

  const open = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('payroll_month_open', { p_y: cur.y, p_m: cur.m })
      if (error) throw new Error(error.message)
      return data as string
    },
    onSuccess: monthId => { qc.invalidateQueries({ queryKey: ['payroll-months'] }); qc.invalidateQueries({ queryKey: ['payroll'] }); nav(`/payroll/month/${monthId}`) },
    onError: (e: Error) => toast(e.message, 'error'),
  })

  if (months.length === 0 && !canBuild) return null

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">Salary by month</h2>
        {canBuild && !hasCurrent && (
          <button onClick={() => open.mutate()} disabled={open.isPending}
            className="flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand/90 disabled:opacity-50">
            <CalendarPlus className="h-3.5 w-3.5" /> Open {ecMonthName(cur.m)} {cur.y}
          </button>
        )}
      </div>
      {months.length === 0 ? (
        <p className="rounded-xl border border-dashed p-4 text-sm text-slate-500 dark:border-slate-600 dark:text-slate-400">
          Open {ecMonthName(cur.m)} {cur.y} to put everyone on the monthly payroll into a Bank list and a Cash list. Salary runs already made for the month join it. After that, each new month opens by itself.
        </p>
      ) : (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {months.map(m => (
            <Link key={m.id} to={`/payroll/month/${m.id}`}
              className="min-w-[15rem] flex-1 rounded-xl border bg-white p-3 hover:border-slate-300 hover:shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:max-w-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-800 dark:text-slate-100">{m.label}</span>
                <ChevronRight className="h-4 w-4 text-slate-300" />
              </div>
              <p className="text-[11px] text-slate-400">{formatDate(m.start)} – {formatDate(m.end)}</p>
              {([['bank', Landmark], ['cash', Banknote]] as const).map(([h, Icon]) => {
                const r = m[h]; const s = stage(r)
                return (
                  <div key={h} className="mt-1.5 flex items-center gap-2 text-xs">
                    <Icon className={`h-3.5 w-3.5 ${h === 'bank' ? 'text-sky-600' : 'text-emerald-600'}`} />
                    <span className="w-9 text-slate-500">{h === 'bank' ? 'Bank' : 'Cash'}</span>
                    <span className="tabular-nums text-slate-700 dark:text-slate-200">{money(r?.net ?? 0)}</span>
                    <span className="text-slate-400">· {r?.people ?? 0}</span>
                    <span className={`ml-auto font-medium ${s.tone}`}>{s.label}</span>
                  </div>
                )
              })}
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
