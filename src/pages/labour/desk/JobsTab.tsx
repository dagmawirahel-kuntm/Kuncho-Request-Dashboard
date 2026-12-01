import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle, Hammer, UserMinus, UserPlus } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { birr, birr2, crewMismatch, jobProgress, qty, shortDay, useJobs, type Job } from '@/lib/labourDesk'
import { Detail, Empty, Loading, Pane, Search, Split, Stat, Toggle } from './ui'
import { rowCls, td, th } from './styles'

type Filter = 'open' | 'all' | 'issues'

const measuredText = (j: Job) => j.basis === 'fixed_price' ? `${qty(j.measured ?? 0)}% done` : `${qty(j.measured ?? 0)} ${j.unit ?? ''}`
const estimateText = (j: Job) => j.basis === 'fixed_price' ? 'fixed price' : j.est_volume ? `of ${qty(j.est_volume)} ${j.unit ?? ''}` : 'no estimate'

function Bar({ j }: { j: Job }) {
  const p = jobProgress(j)
  if (p == null) return <span className="text-xs text-slate-400">—</span>
  const over = p > 1.001
  return (
    <div className="w-28">
      <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
        <div className={`h-full rounded-full ${over ? 'bg-red-500' : p >= 0.95 ? 'bg-emerald-500' : 'bg-brand'}`} style={{ width: `${Math.min(100, p * 100)}%` }} />
      </div>
      <div className={`mt-0.5 text-[11px] tabular-nums ${over ? 'font-semibold text-red-600' : 'text-slate-400'}`}>{Math.round(p * 100)}%{over ? ' — over' : ''}</div>
    </div>
  )
}

// Piece and fixed-price work: the estimate, what has been measured, billed
// and paid, and who is on the crew. A job running past its estimate, or a
// bill paying someone who has left the crew, is flagged.
export function JobsTab() {
  const { data = [], isLoading } = useJobs()
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('open')
  const [sel, setSel] = useState<string | null>(null)

  const issues = (j: Job) => [crewMismatch(j) && 'Crew changed', (jobProgress(j) ?? 0) > 1.001 && 'Past estimate',
    Number(j.unbilled_amount) > 0 && 'Measured, not billed'].filter(Boolean) as string[]
  const shown = useMemo(() => {
    const n = q.trim().toLowerCase()
    return data.filter(j => (!n || `${j.project_name} ${j.role ?? ''}`.toLowerCase().includes(n))
      && (filter === 'all' || (filter === 'open' && !j.closed) || (filter === 'issues' && issues(j).some(x => x !== 'Measured, not billed'))))
  }, [data, q, filter])
  const selected = data.find(j => j.requisition_id === sel) ?? null
  const flagged = data.filter(j => issues(j).some(x => x !== 'Measured, not billed')).length

  return (
    <div className="flex flex-col gap-3 md:min-h-0 md:flex-1">
      <div className="flex flex-wrap gap-2">
        <Stat label="Jobs" value={data.filter(j => !j.closed).length} sub="open piece and fixed-price" />
        <Stat label="Measured" value={birr(data.reduce((s, j) => s + Number(j.measured_amount ?? 0), 0))} sub="ETB of work recorded" />
        <Stat label="Not billed yet" value={birr(data.reduce((s, j) => s + Number(j.unbilled_amount ?? 0), 0))} sub="measured, not on a pay sheet" tone="amber" />
        <Stat label="Billed, not paid" value={birr(data.reduce((s, j) => s + Number(j.billed) - Number(j.paid), 0))} sub="ETB" tone="blue" />
        <Stat label="Issues" value={flagged} sub="crew changed or past estimate" tone={flagged ? 'red' : 'slate'}
          onClick={() => setFilter(f => f === 'issues' ? 'open' : 'issues')} active={filter === 'issues'} />
      </div>
      <Split onClose={() => setSel(null)}
        list={
          <Pane title={<span className="flex items-center gap-2"><Hammer className="h-4 w-4 text-brand" /> Piece and fixed-price jobs</span>}
            right={<>
              <Search value={q} onChange={setQ} placeholder="Site or job" />
              <Toggle value={filter} onChange={setFilter} options={[{ id: 'open', label: 'Open' }, { id: 'issues', label: 'Issues' }, { id: 'all', label: 'All' }]} />
            </>}>
            {isLoading ? <Loading /> : shown.length === 0 ? <Empty>No jobs here.</Empty> : (
              <>
                <ul className="divide-y md:hidden dark:divide-slate-700">
                  {shown.map(j => (
                    <li key={j.requisition_id}>
                      <button onClick={() => setSel(j.requisition_id)} className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left">
                        <div className="min-w-0">
                          <div className="font-medium">{j.role}</div>
                          <div className="text-xs text-slate-500">{j.project_name} · {measuredText(j)} {estimateText(j)}</div>
                          <div className="mt-1 flex flex-wrap gap-1">{issues(j).map(x => <Pill key={x} tone={x === 'Measured, not billed' ? 'amber' : 'red'}>{x}</Pill>)}</div>
                        </div>
                        <Bar j={j} />
                      </button>
                    </li>
                  ))}
                </ul>
                <table className="hidden w-full text-sm md:table">
                  <thead><tr>
                    <th className={th}>Job</th><th className={th}>Site</th><th className={`${th} text-right`}>Rate</th>
                    <th className={th}>Measured</th><th className={th}>Progress</th>
                    <th className={`${th} text-right`}>Billed</th><th className={`${th} text-right`}>Paid</th>
                    <th className={`${th} text-right`}>Not billed</th><th className={th}>Crew</th><th className={`${th} hidden xl:table-cell`}>Last work</th>
                  </tr></thead>
                  <tbody>
                    {shown.map(j => {
                      const iss = issues(j)
                      const active = j.crew.filter(c => c.active)
                      return (
                        <tr key={j.requisition_id} onClick={() => setSel(j.requisition_id)} className={rowCls(sel === j.requisition_id)}>
                          <td className={td}>
                            <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
                              {j.role}{iss.some(x => x !== 'Measured, not billed') && <span title={iss.join(' · ')}><AlertTriangle className="h-3.5 w-3.5 text-red-500" /></span>}
                            </div>
                            {j.closed && <div className="text-[11px] text-slate-400">closed</div>}
                          </td>
                          <td className={`${td} max-w-[12rem] truncate text-slate-500`}>{j.project_name}</td>
                          <td className={`${td} text-right tabular-nums`}>{j.basis === 'fixed_price' ? birr(j.fixed_price) : <>{birr(j.unit_rate)}<span className="text-slate-400">/{j.unit}</span></>}</td>
                          <td className={td}><div className="tabular-nums">{measuredText(j)}</div><div className="text-[11px] text-slate-400">{estimateText(j)}</div></td>
                          <td className={td}><Bar j={j} /></td>
                          <td className={`${td} text-right tabular-nums`}>{birr(j.billed)}</td>
                          <td className={`${td} text-right tabular-nums text-emerald-700 dark:text-emerald-400`}>{birr(j.paid)}</td>
                          <td className={`${td} text-right tabular-nums ${Number(j.unbilled_amount) > 0 ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-slate-400'}`}>{birr(j.unbilled_amount)}</td>
                          <td className={`${td} max-w-[12rem]`}>
                            <div className="truncate" title={active.map(c => c.name).join(', ')}>{active.map(c => c.name).join(', ') || <span className="text-slate-400">—</span>}</div>
                            {crewMismatch(j) && <div className="text-[11px] font-semibold text-red-600">bill pays someone else</div>}
                          </td>
                          <td className={`${td} hidden text-slate-500 xl:table-cell`}>{j.last_day ? shortDay(j.last_day) : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </>
            )}
          </Pane>
        }
        detail={selected && (
          <Detail onClose={() => setSel(null)} title={selected.role ?? 'Job'}
            sub={`${selected.project_name} · ${selected.basis === 'fixed_price' ? `fixed price ${birr2(selected.fixed_price)}` : `${birr2(selected.unit_rate)} per ${selected.unit}`}`}
            actions={<Link to={`/labour/${selected.requisition_id}`} className="btn btn-secondary btn-sm">Open the job</Link>}>
            <div className="space-y-4 text-sm">
              <div className="grid grid-cols-2 gap-2">
                {[
                  ['Estimate', selected.est_total != null ? birr2(selected.est_total) : '—', estimateText(selected)],
                  ['Measured', birr2(selected.measured_amount), measuredText(selected)],
                  ['Billed', birr2(selected.billed), `${birr2(selected.unbilled_amount)} not billed`],
                  ['Paid', birr2(selected.paid), `${birr2(Number(selected.billed) - Number(selected.paid))} to pay`],
                ].map(([k, v, s]) => (
                  <div key={k} className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-900/40">
                    <div className="text-[11px] uppercase text-slate-400">{k}</div><div className="font-bold tabular-nums">{v}</div><div className="text-xs text-slate-500">{s}</div>
                  </div>
                ))}
              </div>
              <div><Bar j={selected} /></div>
              {crewMismatch(selected) && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">
                  An unpaid bill on this job pays someone no longer on the crew. Fix the payee before it is paid.
                </div>
              )}
              <div>
                <h4 className="mb-1 text-xs font-semibold uppercase text-slate-400">Crew</h4>
                <ul className="space-y-1">
                  {selected.crew.map((c, i) => (
                    <li key={i} className="flex items-center gap-2">
                      {c.active ? <UserPlus className="h-4 w-4 text-emerald-500" /> : <UserMinus className="h-4 w-4 text-slate-400" />}
                      <span className={c.active ? '' : 'text-slate-400 line-through'}>{c.name}</span>
                      <span className="ml-auto text-xs text-slate-400">{c.from ? shortDay(c.from) : ''}{c.to ? ` – ${shortDay(c.to)}` : c.active ? ' – now' : ''}</span>
                    </li>
                  ))}
                  {selected.crew.length === 0 && <li className="text-slate-400">No one assigned.</li>}
                </ul>
              </div>
              <div>
                <h4 className="mb-1 text-xs font-semibold uppercase text-slate-400">Paid to</h4>
                <ul className="space-y-1">
                  {selected.payees.map(p => (
                    <li key={p.staff_id} className="flex items-center justify-between gap-2">
                      <span>{p.name}</span>
                      <span className="flex items-center gap-2"><span className="tabular-nums">{birr2(p.amount)}</span><Pill tone={p.paid ? 'green' : 'amber'}>{p.paid ? 'Paid' : 'Not paid'}</Pill></span>
                    </li>
                  ))}
                  {selected.payees.length === 0 && <li className="text-slate-400">Nothing billed yet.</li>}
                </ul>
              </div>
              <p className="text-xs text-slate-400">Work from {selected.first_day ? shortDay(selected.first_day) : '—'} to {selected.last_day ? shortDay(selected.last_day) : '—'}.</p>
            </div>
          </Detail>
        )}
      />
    </div>
  )
}
