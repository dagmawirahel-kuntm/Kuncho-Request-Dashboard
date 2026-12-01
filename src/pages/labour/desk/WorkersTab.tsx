import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowDown, ArrowUp, Landmark, ShieldAlert, Users } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { addDays, isoDay } from '@/lib/labour'
import {
  LINE_STATUS, birr, birr2, qty, shortDay, summariseWorkers, useDeskWorkers, weekLabel, type WorkerSummary,
} from '@/lib/labourDesk'
import { Detail, Empty, Loading, Pane, Search, Split, Stat, Toggle, WeekNav } from './ui'
import { rowCls, td, th } from './styles'

type SortKey = 'name' | 'days' | 'ot' | 'piece' | 'net' | 'status'
type Filter = 'all' | 'flags' | 'unpaid' | 'unbilled'

type Sort = { key: SortKey; desc: boolean }
function SortTh({ k, children, right, sort, setSort }: { k: SortKey; children: string; right?: boolean; sort: Sort; setSort: (f: (s: Sort) => Sort) => void }) {
  return (
    <th className={`${th} ${right ? 'text-right' : ''}`}>
      <button onClick={() => setSort(s => ({ key: k, desc: s.key === k ? !s.desc : k !== 'name' }))} className="inline-flex items-center gap-1 uppercase hover:text-slate-800 dark:hover:text-slate-100">
        {children}{sort.key === k && (sort.desc ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />)}
      </button>
    </th>
  )
}

// Everyone paid in a week (or a month): day work, overtime, piece work,
// advances and what reaches them — billed or still on the day sheets. Money
// going to the wrong person, or to one person twice, shows here.
export function WorkersTab({ week, setWeek }: { week: string; setWeek: (w: string) => void }) {
  const [span, setSpan] = useState<'week' | 'month'>('week')
  const from = span === 'week' ? week : `${week.slice(0, 7)}-01`
  const to = span === 'week' ? addDays(week, 6) : (() => { const d = new Date(`${from}T12:00:00`); d.setMonth(d.getMonth() + 1); d.setDate(0); return isoDay(d) })()
  const { data: lines = [], isLoading } = useDeskWorkers(from, to)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [sort, setSort] = useState<Sort>({ key: 'net', desc: true })
  const [sel, setSel] = useState<string | null>(null)

  const people = useMemo(() => summariseWorkers(lines), [lines])
  const flags = (w: WorkerSummary) => [
    w.held && 'Held for HR', !w.verified && 'Not verified', !w.account_number && 'No bank account',
    w.sites.length > 1 && `${w.sites.length} sites`,
  ].filter(Boolean) as string[]

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase()
    const list = people.filter(w =>
      (!needle || w.name.toLowerCase().includes(needle) || w.sites.some(s => s.toLowerCase().includes(needle)))
      && (filter === 'all' || (filter === 'flags' && flags(w).length > 0) || (filter === 'unpaid' && w.status !== 'paid')
        || (filter === 'unbilled' && w.unbilled > 0)))
    const val = (w: WorkerSummary): number | string => sort.key === 'name' ? w.name : sort.key === 'days' ? w.days : sort.key === 'ot' ? w.ot_amount
      : sort.key === 'piece' ? w.piece : sort.key === 'status' ? (LINE_STATUS[w.status]?.rank ?? 9) : w.net
    return list.sort((a, b) => {
      const x = val(a), y = val(b)
      const c = typeof x === 'string' ? x.localeCompare(String(y)) : x - Number(y)
      return sort.desc ? -c : c
    })
  }, [people, q, filter, sort])

  const tot = useMemo(() => shown.reduce((t, w) => ({ days: t.days + w.days, ot: t.ot + w.ot_amount, piece: t.piece + w.piece, adv: t.adv + w.advance, net: t.net + w.net }),
    { days: 0, ot: 0, piece: 0, adv: 0, net: 0 }), [shown])
  const flagged = people.filter(w => flags(w).length > 0).length
  const unbilled = people.reduce((s, w) => s + w.unbilled, 0)
  const selected = people.find(w => w.staff_id === sel) ?? null

  return (
    <div className="flex flex-col gap-3 md:min-h-0 md:flex-1">
      <div className="flex flex-wrap gap-2">
        <Stat label="People" value={people.length} sub={span === 'week' ? weekLabel(week) : new Date(`${from}T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })} />
        <Stat label="To reach them" value={birr(people.reduce((s, w) => s + w.net, 0))} sub="ETB after advances" />
        <Stat label="Overtime" value={birr(people.reduce((s, w) => s + w.ot_amount, 0))} sub={`${qty(people.reduce((s, w) => s + w.ot_hours, 0))} h`} />
        <Stat label="Not billed yet" value={birr(unbilled)} sub="still on day sheets" tone={unbilled > 0 ? 'amber' : 'slate'}
          onClick={() => setFilter(f => f === 'unbilled' ? 'all' : 'unbilled')} active={filter === 'unbilled'} />
        <Stat label="Flags" value={flagged} sub="held, unverified, no account, several sites" tone={flagged ? 'red' : 'slate'}
          onClick={() => setFilter(f => f === 'flags' ? 'all' : 'flags')} active={filter === 'flags'} />
      </div>
      <Split onClose={() => setSel(null)} wide
        list={
          <Pane title={<span className="flex items-center gap-2"><Users className="h-4 w-4 text-brand" /> People</span>}
            right={<>
              <Search value={q} onChange={setQ} placeholder="Name or site" />
              <Toggle value={filter} onChange={setFilter} options={[{ id: 'all', label: 'All' }, { id: 'unpaid', label: 'Not paid' }, { id: 'flags', label: 'Flags' }]} />
              <Toggle value={span} onChange={setSpan} options={[{ id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }]} />
              <WeekNav week={week} onChange={setWeek} />
            </>}>
            {isLoading ? <Loading /> : shown.length === 0 ? <Empty>No one {filter === 'all' ? 'was paid for work' : 'matches'} in this period.</Empty> : (
              <>
                {/* Phone: cards */}
                <ul className="divide-y md:hidden dark:divide-slate-700">
                  {shown.map(w => (
                    <li key={w.staff_id}>
                      <button onClick={() => setSel(w.staff_id)} className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 dark:text-slate-100">{w.name}</div>
                          <div className="truncate text-xs text-slate-500">{w.sites.join(', ')}</div>
                          <div className="mt-1 flex flex-wrap gap-1">{flags(w).map(f => <Pill key={f} tone="red">{f}</Pill>)}</div>
                        </div>
                        <div className="text-right">
                          <div className="font-semibold tabular-nums">{birr(w.net)}</div>
                          <Pill tone={LINE_STATUS[w.status]?.tone ?? 'slate'}>{LINE_STATUS[w.status]?.label ?? w.status}</Pill>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
                {/* Tablet and desktop: a table */}
                <table className="hidden w-full text-sm md:table">
                  <thead>
                    <tr>
                      <SortTh k="name" sort={sort} setSort={setSort}>Person</SortTh>
                      <th className={th}>Sites</th>
                      <SortTh k="days" sort={sort} setSort={setSort} right>Days</SortTh>
                      <SortTh k="ot" sort={sort} setSort={setSort} right>Overtime</SortTh>
                      <SortTh k="piece" sort={sort} setSort={setSort} right>Piece work</SortTh>
                      <th className={`${th} text-right`}>Advance</th>
                      <SortTh k="net" sort={sort} setSort={setSort} right>To reach them</SortTh>
                      <SortTh k="status" sort={sort} setSort={setSort}>Where</SortTh>
                      <th className={`${th} hidden xl:table-cell`}>Bank</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map(w => {
                      const f = flags(w)
                      return (
                        <tr key={w.staff_id} onClick={() => setSel(w.staff_id)} className={rowCls(sel === w.staff_id)}>
                          <td className={td}>
                            <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-100">
                              {w.name}{f.length > 0 && <span title={f.join(' · ')}><ShieldAlert className="h-3.5 w-3.5 text-red-500" /></span>}
                            </div>
                          </td>
                          <td className={`${td} max-w-[14rem] truncate text-slate-500`} title={w.sites.join(', ')}>{w.sites.join(', ')}</td>
                          <td className={`${td} text-right tabular-nums`}>{w.days ? qty(w.days) : '—'}</td>
                          <td className={`${td} text-right tabular-nums`}>{w.ot_amount ? <>{birr(w.ot_amount)}<div className="text-[11px] text-slate-400">{qty(w.ot_hours)} h</div></> : '—'}</td>
                          <td className={`${td} text-right tabular-nums`}>{w.piece ? birr(w.piece) : '—'}</td>
                          <td className={`${td} text-right tabular-nums text-slate-500`}>{w.advance ? `−${birr(w.advance)}` : '—'}</td>
                          <td className={`${td} text-right font-semibold tabular-nums`}>{birr(w.net)}</td>
                          <td className={td}><Pill tone={LINE_STATUS[w.status]?.tone ?? 'slate'}>{LINE_STATUS[w.status]?.label ?? w.status}</Pill></td>
                          <td className={`${td} hidden font-mono text-xs text-slate-500 xl:table-cell`}>{w.account_number ?? <span className="font-sans text-red-500">None</span>}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="text-sm font-semibold">
                      <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800">{shown.length} people</td>
                      <td className="sticky bottom-0 border-t bg-slate-50 dark:border-slate-700 dark:bg-slate-800" />
                      <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{qty(tot.days)}</td>
                      <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{birr(tot.ot)}</td>
                      <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{birr(tot.piece)}</td>
                      <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{tot.adv ? `−${birr(tot.adv)}` : '—'}</td>
                      <td className="sticky bottom-0 border-t bg-slate-50 px-3 py-2 text-right tabular-nums dark:border-slate-700 dark:bg-slate-800">{birr(tot.net)}</td>
                      <td className="sticky bottom-0 border-t bg-slate-50 dark:border-slate-700 dark:bg-slate-800" />
                      <td className="sticky bottom-0 hidden border-t bg-slate-50 xl:table-cell dark:border-slate-700 dark:bg-slate-800" />
                    </tr>
                  </tfoot>
                </table>
              </>
            )}
          </Pane>
        }
        detail={selected && (
          <Detail onClose={() => setSel(null)} title={selected.name}
            sub={<span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1"><Landmark className="h-3.5 w-3.5" />{selected.account_number ? `${selected.bank ?? 'Bank'} · ${selected.account_number}` : 'No bank account'}</span>
              {!selected.verified && <Pill tone="amber">Not verified by HR</Pill>}
              {selected.held && <Pill tone="red">Pay held</Pill>}
            </span>}
            actions={<Link to={`/staff/${selected.staff_id}`} className="btn btn-secondary btn-sm">Staff record</Link>}>
            <div className="mb-3 grid grid-cols-3 gap-2 text-sm">
              <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-900/40"><div className="text-[11px] uppercase text-slate-400">Earned</div><div className="font-bold tabular-nums">{birr2(selected.gross)}</div></div>
              <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-900/40"><div className="text-[11px] uppercase text-slate-400">Advances</div><div className="font-bold tabular-nums">{selected.advance ? `−${birr2(selected.advance)}` : '—'}</div></div>
              <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-slate-900/40"><div className="text-[11px] uppercase text-slate-400">To reach them</div><div className="font-bold tabular-nums">{birr2(selected.net)}</div></div>
            </div>
            <ul className="space-y-2">
              {selected.lines.map((l, i) => {
                const st = LINE_STATUS[l.status]
                return (
                  <li key={i} className="rounded-xl border px-3 py-2.5 text-sm dark:border-slate-700">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-slate-800 dark:text-slate-100">
                          {l.kind === 'day' ? `${qty(l.units)} day${Number(l.units) === 1 ? '' : 's'}` : l.kind === 'piece' ? `${qty(l.units)} ${l.unit_label}` : `${qty(l.units)}${l.unit_label}`}
                          {l.rate ? <span className="font-normal text-slate-500"> × {birr2(l.rate)}</span> : null}
                        </div>
                        <div className="truncate text-xs text-slate-500">{l.project_name}{l.period_start ? ` · ${shortDay(l.period_start)}${l.period_end && l.period_end !== l.period_start ? ` – ${shortDay(l.period_end)}` : ''}` : ''}</div>
                        {Number(l.ot_amount) > 0 && <div className="text-xs font-medium text-amber-700 dark:text-amber-400">incl. overtime {qty(l.ot_hours)} h · {birr2(l.ot_amount)}</div>}
                        {Number(l.advance) > 0 && <div className="text-xs text-slate-500">advance −{birr2(l.advance)}</div>}
                      </div>
                      <div className="text-right">
                        <div className="font-semibold tabular-nums">{birr2(l.gross)}</div>
                        {st && <Pill tone={st.tone}>{st.label}</Pill>}
                      </div>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                      {l.expense_id && <Link to={`/expenses/${l.expense_id}`} className="font-mono text-brand hover:underline">{l.expense_code}</Link>}
                      {l.request_id && <Link to={`/labour/requests/${l.request_id}`} className="font-mono text-brand hover:underline">{l.request_code}</Link>}
                      {l.batch_id && <Link to={`/batch-payments/${l.batch_id}`} className="text-brand hover:underline">Batch{l.prq_code ? ` · ${l.prq_code}${l.prq_status !== 'issued' ? ` (${l.prq_status})` : ''}` : ''}</Link>}
                      {l.source === 'unbilled' && <span className="text-slate-500">On the day sheets — not on a pay sheet yet</span>}
                    </div>
                  </li>
                )
              })}
            </ul>
          </Detail>
        )}
      />
    </div>
  )
}
