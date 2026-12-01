import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, CalendarRange, ExternalLink, Users } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { REQUEST_STATUS, type PayRequestStatus } from '@/lib/labourPayRequests'
import { addDays } from '@/lib/labour'
import { WEEK_STAGE, birr, birr2, shortDay, thisMonday, useWeekBoard, weekLabel, type WeekRow } from '@/lib/labourDesk'
import { Detail, Empty, Loading, Pane, Split, Toggle } from './ui'
import { paneCls } from './styles'

// Sites down the side, weeks across: what each site's week cost and where its
// pay is. Two requests in one cell, or a worked week with nothing requested,
// shows at a glance.
export function BoardTab({ goTo }: { goTo: (tab: string, extra?: Record<string, string>) => void }) {
  const [span, setSpan] = useState<'8' | '12'>('8')
  const weeks = useMemo(() => {
    const now = thisMonday()
    return Array.from({ length: Number(span) }, (_, i) => addDays(now, -7 * (Number(span) - 1 - i)))
  }, [span])
  const { data = [], isLoading } = useWeekBoard(weeks[0])
  const [sel, setSel] = useState<string | null>(null)

  const { sites, cell, totals } = useMemo(() => {
    const cell = new Map<string, WeekRow>()
    const names = new Map<string, string>()
    const totals = new Map<string, number>()
    for (const r of data) {
      cell.set(`${r.project_id}|${r.week_of}`, r)
      names.set(r.project_id, r.project_name)
      totals.set(r.week_of, (totals.get(r.week_of) ?? 0) + Number(r.amount ?? 0))
    }
    const sites = [...names.entries()].map(([id, name]) => ({ id, name, total: weeks.reduce((s, w) => s + Number(cell.get(`${id}|${w}`)?.amount ?? 0), 0) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return { sites, cell, totals }
  }, [data, weeks])

  const selected = sel ? cell.get(sel) ?? null : null
  const dupes = data.filter(r => r.requests.length > 1).length
  const toSend = data.filter(r => r.stage === 'send' || r.stage === 'prepare').length

  return (
    <Split onClose={() => setSel(null)}
      list={
        <Pane
          title={<span className="flex items-center gap-2"><CalendarRange className="h-4 w-4 text-brand" /> Sites by week</span>}
          sub="Each cell is a site's Monday–Sunday: what it cost and where the pay is. Click a cell for the detail."
          right={<>
            {dupes > 0 && <Pill tone="red" icon={AlertTriangle}>{dupes} with several requests</Pill>}
            {toSend > 0 && <Pill tone="violet">{toSend} to prepare or send</Pill>}
            <Toggle value={span} onChange={setSpan} options={[{ id: '8', label: '8 weeks' }, { id: '12', label: '12 weeks' }]} />
          </>}
          footer={<>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
            {(['days', 'prepare', 'send', 'finance', 'paid'] as const).map(k => (
              <span key={k} className="inline-flex items-center gap-1.5"><span className={`h-2.5 w-2.5 rounded ring-1 ${WEEK_STAGE[k].cell}`} />{WEEK_STAGE[k].label}</span>
            ))}
            <span className="inline-flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-red-500" />Several requests</span>
          </div>
          </>}
          bodyClass="overflow-x-auto">
          {isLoading ? <Loading /> : sites.length === 0 ? <Empty>No labour recorded in these weeks.</Empty> : (
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead>
                <tr>
                  <th className="sticky left-0 top-0 z-20 min-w-[9.5rem] border-b bg-slate-50 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800">Site</th>
                  {weeks.map(w => (
                    <th key={w} className="sticky top-0 z-10 min-w-[6.5rem] border-b bg-slate-50 px-1.5 py-2 text-left text-[11px] font-semibold text-slate-500 dark:border-slate-700 dark:bg-slate-800">
                      <div className="uppercase tracking-wide">{shortDay(w)}</div>
                      <div className="font-normal normal-case text-slate-400">to {shortDay(addDays(w, 6))}</div>
                    </th>
                  ))}
                  <th className="sticky top-0 z-10 border-b bg-slate-50 px-3 py-2 text-right text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800">Total</th>
                </tr>
              </thead>
              <tbody>
                {sites.map(s => (
                  <tr key={s.id}>
                    <td className="sticky left-0 z-10 border-b bg-white px-3 py-1.5 font-medium text-slate-700 dark:border-slate-700/60 dark:bg-slate-800 dark:text-slate-200">
                      <span className="line-clamp-2">{s.name}</span>
                    </td>
                    {weeks.map(w => {
                      const k = `${s.id}|${w}`; const r = cell.get(k)
                      if (!r) return <td key={w} className="border-b px-1.5 py-1.5 dark:border-slate-700/60"><div className="h-14 rounded-lg border border-dashed border-slate-200 dark:border-slate-700" /></td>
                      const st = WEEK_STAGE[r.stage]
                      return (
                        <td key={w} className="border-b px-1.5 py-1.5 dark:border-slate-700/60">
                          <button onClick={() => setSel(k)}
                            className={`relative flex h-14 w-full flex-col justify-between rounded-lg px-2 py-1.5 text-left ring-1 transition hover:ring-2 hover:ring-brand/60 ${st.cell} ${sel === k ? 'ring-2 ring-brand' : ''}`}>
                            <span className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{birr(r.amount)}</span>
                            <span className="flex items-center justify-between gap-1 text-[10.5px] text-slate-500 dark:text-slate-400">
                              <span className="truncate">{st.short}</span>
                              {r.requests.length > 0 && <span className="truncate font-mono">{r.requests.map(q => q.code.replace(/^LPR-\d{4}-/, '#')).join(' ')}</span>}
                            </span>
                            {r.requests.length > 1 && <span title="More than one request for this week" className="absolute -right-1 -top-1 h-3 w-3 rounded-full bg-red-500 ring-2 ring-white dark:ring-slate-800" />}
                          </button>
                        </td>
                      )
                    })}
                    <td className="border-b px-3 py-1.5 text-right font-semibold tabular-nums text-slate-700 dark:border-slate-700/60 dark:text-slate-200">{birr(s.total)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="sticky bottom-0 left-0 z-20 border-t bg-slate-50 px-3 py-2 text-xs font-semibold uppercase text-slate-500 dark:border-slate-700 dark:bg-slate-800">All sites</td>
                  {weeks.map(w => <td key={w} className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-sm font-semibold tabular-nums text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">{birr(totals.get(w) ?? 0)}</td>)}
                  <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right text-sm font-bold tabular-nums dark:border-slate-700 dark:bg-slate-800">{birr([...totals.values()].reduce((a, b) => a + b, 0))}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </Pane>
      }
      detail={selected && (
        <Detail onClose={() => setSel(null)} title={selected.project_name}
          sub={<>Week of {weekLabel(selected.week_of)}{selected.pm_name ? ` · PM ${selected.pm_name}` : ''}</>}
          actions={<>
            <Link to={`/labour/week-sheet?week=${selected.week_of}&project=${selected.project_id}`} className="btn btn-secondary btn-sm">
              <ExternalLink className="h-4 w-4" /> Week sheet
            </Link>
            <button onClick={() => goTo('attendance', { project: selected.project_id, week: selected.week_of })} className="btn btn-secondary btn-sm">
              <CalendarRange className="h-4 w-4" /> Day by day
            </button>
            <button onClick={() => goTo('workers', { week: selected.week_of })} className="btn btn-secondary btn-sm">
              <Users className="h-4 w-4" /> People
            </button>
          </>}>
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Pill tone={WEEK_STAGE[selected.stage].tone}>{WEEK_STAGE[selected.stage].label}</Pill>
              {selected.requests.length > 1 && <Pill tone="red" icon={AlertTriangle}>{selected.requests.length} requests — merge them</Pill>}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className={`${paneCls} px-3 py-2`}><div className="text-[11px] uppercase text-slate-400">Cost</div><div className="text-lg font-bold tabular-nums">{birr2(selected.amount)}</div></div>
              <div className={`${paneCls} px-3 py-2`}><div className="text-[11px] uppercase text-slate-400">Locked, not prepared</div><div className="text-lg font-bold tabular-nums">{birr2(selected.to_prepare)}</div></div>
            </div>
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase text-slate-400">Day sheets</h4>
              <div className="flex flex-wrap gap-2">
                {selected.days_open > 0 && <Pill tone="amber">{selected.days_open} open</Pill>}
                {selected.days_review > 0 && <Pill tone="violet">{selected.days_review} with the PM</Pill>}
                {selected.days_locked > 0 && <Pill tone="green">{selected.days_locked} locked</Pill>}
              </div>
            </div>
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase text-slate-400">Requests</h4>
              {selected.requests.length === 0 ? <p className="text-slate-400">None yet.</p> : (
                <ul className="divide-y rounded-xl border dark:divide-slate-700 dark:border-slate-700">
                  {selected.requests.map(q => {
                    const st = REQUEST_STATUS[q.status as PayRequestStatus]
                    return (
                      <li key={q.id}>
                        <Link to={`/labour/requests/${q.id}`} className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                          <span className="font-mono text-sm">{q.code}</span>
                          <span className="flex items-center gap-2"><span className="tabular-nums">{birr2(q.total)}</span>{st && <Pill tone={st.tone}>{st.label}</Pill>}</span>
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
            {selected.projects.length > 1 && (
              <div>
                <h4 className="mb-1 text-xs font-semibold uppercase text-slate-400">Cost by site worked</h4>
                <ul className="space-y-1">{selected.projects.map(p => <li key={p.project_id} className="flex justify-between"><span>{p.name}</span><span className="tabular-nums">{birr2(p.amount)}</span></li>)}</ul>
              </div>
            )}
          </div>
        </Detail>
      )}
    />
  )
}
