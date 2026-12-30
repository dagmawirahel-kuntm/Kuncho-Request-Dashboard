import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { CalendarDays, ExternalLink, Moon } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { addDays } from '@/lib/labour'
import { projectLabel, useLabourProjects } from '@/lib/labourDay'
import { DAY_STATUS, birr, birr2, qty, useAttendance } from '@/lib/labourDesk'
import { Empty, Loading, Pane, Stat, WeekNav } from './ui'

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

// One site's week, worker by day, to check against the signed attendance
// sheet before approving: who came which day, the overtime, what it costs,
// and the piece work measured.
export function AttendanceTab({ week, setWeek, project, setProject }: {
  week: string; setWeek: (w: string) => void; project: string | null; setProject: (p: string | null) => void
}) {
  const { data: projects = [] } = useLabourProjects()
  const site = project ?? projects[0]?.project_id ?? null
  const { data, isLoading } = useAttendance(site, week)
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week])
  const daily = useMemo(() => days.map(d => (data?.workers ?? []).reduce((s, w) => s + w.cells.filter(c => c.date === d).reduce((t, c) => t + Number(c.amount), 0), 0)), [data, days])
  const heads = useMemo(() => days.map(d => new Set((data?.workers ?? []).filter(w => w.cells.some(c => c.date === d && Number(c.days) > 0)).map(w => w.staff_id)).size), [data, days])
  const dayTotal = (data?.workers ?? []).reduce((s, w) => s + Number(w.amount), 0)
  const pieceTotal = (data?.pieces ?? []).reduce((s, p) => s + Number(p.amount), 0)
  const siteName = projects.find(p => p.project_id === site)?.project_name ?? ''

  return (
    <div className="flex flex-col gap-3 md:min-h-0 md:flex-1">
      <div className="flex flex-wrap items-center gap-2">
        <SearchableSelect className="min-w-[14rem] flex-1 sm:flex-none" value={site} onChange={v => setProject(v)}
          options={projects.map(p => ({ id: p.project_id, label: projectLabel(p) }))} placeholder="Pick a site" />
        <WeekNav week={week} onChange={setWeek} />
        {site && (
          <Link to={`/labour/week-sheet?week=${week}&project=${site}`} className="btn btn-secondary btn-sm ml-auto">
            <ExternalLink className="h-4 w-4" /> Open the week sheet
          </Link>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Stat label="Day work" value={birr(dayTotal)} sub={`${data?.workers.length ?? 0} people · ${qty((data?.workers ?? []).reduce((s, w) => s + Number(w.days), 0))} days`} />
        <Stat label="Overtime" value={birr((data?.workers ?? []).reduce((s, w) => s + Number(w.ot_amount ?? 0), 0))} sub={`${qty((data?.workers ?? []).reduce((s, w) => s + Number(w.ot_hours ?? 0), 0))} h`} />
        <Stat label="Piece work" value={birr(pieceTotal)} sub={`${data?.pieces.length ?? 0} measurements`} />
        <Stat label="Week" value={birr(dayTotal + pieceTotal)} sub="ETB" tone="blue" />
      </div>
      <Pane title={<span className="flex items-center gap-2"><CalendarDays className="h-4 w-4 text-brand" /> {siteName || 'Site'} — day by day</span>}
        sub="Days worked each day, overtime underneath. Check it against the signed attendance sheet." bodyClass="overflow-x-auto">
        {!site ? <Empty>Pick a site.</Empty> : isLoading ? <Loading /> : !data || (data.workers.length === 0 && data.pieces.length === 0) ? <Empty>Nothing recorded on this site this week.</Empty> : (
          <>
            <table className="w-full min-w-[46rem] border-separate border-spacing-0 text-sm">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-20 min-w-[10rem] border-b bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800">Worker</th>
                  {days.map((d, i) => {
                    const info = data.days.find(x => x.date === d)
                    const st = info?.status ? DAY_STATUS[info.status] : null
                    return (
                      <th key={d} className="sticky top-0 z-10 border-b bg-slate-50 px-2 py-1.5 text-center text-[11px] font-semibold text-slate-500 dark:border-slate-700 dark:bg-slate-800">
                        <Link to={`/labour/day?date=${d}&project=${site}`} className="block hover:text-brand">
                          <div className="uppercase">{DOW[i]} {Number(d.slice(8))}</div>
                          <div className="mt-0.5">{st ? <Pill tone={st.tone}>{st.label}</Pill> : <span className="font-normal text-slate-300">—</span>}</div>
                        </Link>
                      </th>
                    )
                  })}
                  <th className="sticky top-0 z-10 border-b bg-slate-50 px-3 py-2 text-right text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-700 dark:bg-slate-800">Days</th>
                  <th className="sticky top-0 z-10 border-b bg-slate-50 px-3 py-2 text-right text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-700 dark:bg-slate-800">OT</th>
                  <th className="sticky top-0 z-10 border-b bg-slate-50 px-3 py-2 text-right text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-700 dark:bg-slate-800">Amount</th>
                </tr>
              </thead>
              <tbody>
                {data.workers.map(w => (
                  <tr key={w.staff_id} className="group">
                    <td className="sticky left-0 z-10 border-b bg-white px-3 py-1.5 group-hover:bg-slate-50 dark:border-slate-700/60 dark:bg-slate-800 dark:group-hover:bg-slate-700/60">
                      <div className="font-medium text-slate-800 dark:text-slate-100">{w.name}</div>
                      <div className="text-[11px] text-slate-400">{birr(w.rate)}/day{w.in_run ? ' · confirmed' : ''}</div>
                    </td>
                    {days.map(d => {
                      const cs = w.cells.filter(c => c.date === d)
                      const dd = cs.reduce((s, c) => s + Number(c.days), 0)
                      const oh = cs.reduce((s, c) => s + Number(c.ot_hours ?? 0), 0)
                      const oa = cs.reduce((s, c) => s + Number(c.ot_amount ?? 0), 0)
                      return (
                        <td key={d} className="border-b px-1 py-1 text-center dark:border-slate-700/60" title={cs.length ? `${birr2(cs.reduce((s, c) => s + Number(c.amount), 0))} ETB` : ''}>
                          {cs.length === 0 ? <span className="text-slate-200 dark:text-slate-600">·</span> : (
                            <div className={`mx-auto flex h-10 w-full max-w-[4.5rem] flex-col items-center justify-center rounded-md ${cs.some(c => c.night) ? 'bg-indigo-50 dark:bg-indigo-500/10' : dd >= 1 ? 'bg-emerald-50 dark:bg-emerald-500/10' : dd > 0 ? 'bg-amber-50 dark:bg-amber-500/10' : 'bg-slate-50 dark:bg-slate-700/30'}`}>
                              <span className="font-semibold tabular-nums">{cs.some(c => c.night) && <Moon className="-mt-0.5 mr-0.5 inline h-3 w-3 text-indigo-600 dark:text-indigo-300" aria-label="Night shift" />}{dd === 0.5 ? '½' : qty(dd)}</span>
                              {oh > 0 && <span className={`text-[10px] font-semibold ${oa > 0 ? 'text-amber-700 dark:text-amber-400' : 'text-red-600'}`}>+{qty(oh)}h{oa > 0 ? '' : ' ⚠'}</span>}
                            </div>
                          )}
                        </td>
                      )
                    })}
                    <td className="border-b px-3 py-1.5 text-right tabular-nums dark:border-slate-700/60">{qty(w.days)}</td>
                    <td className="border-b px-3 py-1.5 text-right tabular-nums dark:border-slate-700/60">{Number(w.ot_amount) > 0 ? <>{birr(w.ot_amount)}<div className="text-[11px] text-slate-400">{qty(w.ot_hours)} h</div></> : '—'}</td>
                    <td className="border-b px-3 py-1.5 text-right font-semibold tabular-nums dark:border-slate-700/60">{birr(w.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="text-sm font-semibold">
                  <td className="sticky bottom-0 left-0 z-20 border-t bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800">Each day</td>
                  {days.map((d, i) => (
                    <td key={d} className="sticky bottom-0 border-t bg-slate-50 px-1 py-2 text-center tabular-nums dark:border-slate-700 dark:bg-slate-800">
                      {daily[i] ? <>{birr(daily[i])}<div className="text-[10px] font-normal text-slate-400">{heads[i]} people</div></> : <span className="text-slate-300">—</span>}
                    </td>
                  ))}
                  <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{qty(data.workers.reduce((s, w) => s + Number(w.days), 0))}</td>
                  <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{birr(data.workers.reduce((s, w) => s + Number(w.ot_amount ?? 0), 0))}</td>
                  <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{birr(dayTotal)}</td>
                </tr>
              </tfoot>
            </table>
            {data.pieces.length > 0 && (
              <div className="border-t p-4 dark:border-slate-700">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Piece work measured this week</h3>
                <table className="w-full text-sm">
                  <tbody>
                    {data.pieces.map((p, i) => (
                      <tr key={i} className="border-b last:border-0 dark:border-slate-700/60">
                        <td className="py-1.5 pr-3 text-slate-500">{DOW[days.indexOf(p.date)] ?? ''} {Number(p.date.slice(8))}</td>
                        <td className="py-1.5 pr-3 font-medium">{p.role}</td>
                        <td className="py-1.5 pr-3 tabular-nums">{p.basis === 'fixed_price' ? `${qty(p.percent)}%` : `${qty(p.quantity)} ${p.unit ?? ''}`}</td>
                        <td className="py-1.5 pr-3 text-slate-500">{p.crew ?? '—'}</td>
                        <td className="py-1.5 pr-3">{p.billed ? <Pill tone="green">Billed</Pill> : <Pill tone="amber">Not billed</Pill>}</td>
                        <td className="py-1.5 text-right font-semibold tabular-nums">{birr2(p.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Pane>
    </div>
  )
}
