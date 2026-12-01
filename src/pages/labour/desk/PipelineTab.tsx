import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { Clock } from 'lucide-react'
import { usePayPipeline, type PipelineRow } from '@/lib/labourGives'
import { PIPELINE_STAGES, birr, daysSince, shortDay } from '@/lib/labourDesk'
import { Loading, Pane } from './ui'
import { paneCls } from './styles'

const TONE_BAR: Record<string, string> = {
  amber: 'bg-amber-400', blue: 'bg-sky-500', violet: 'bg-violet-500', brand: 'bg-indigo-500', green: 'bg-emerald-500', red: 'bg-red-500', slate: 'bg-slate-400',
}
// Nine stages in five columns, so the whole flow fits one desktop screen.
const GROUPS: { label: string; keys: string[] }[] = [
  { label: 'On site', keys: ['open', 'review', 'locked'] },
  { label: 'Requests', keys: ['to_send', 'with_finance'] },
  { label: 'Finance and cashier', keys: ['approved', 'sent'] },
  { label: 'Held', keys: ['held'] },
  { label: 'Paid', keys: ['paid'] },
]
const STAGE = new Map(PIPELINE_STAGES.map(s => [s.key, s]))
const sum = (rows: PipelineRow[]) => rows.reduce((t, r) => t + Number(r.amount), 0)

// Where every birr of labour pay is, from a day sheet to paid: one card per
// site manager in each stage, with the oldest item's age. A column that fills
// up is where pay is stuck.
export function PipelineTab() {
  const { data = [], isLoading } = usePayPipeline()
  const byStage = useMemo(() => {
    const m = new Map<string, PipelineRow[]>()
    for (const r of data) { const l = m.get(r.key); if (l) l.push(r); else m.set(r.key, [r]) }
    return m
  }, [data])
  const unpaid = data.filter(r => r.key !== 'paid').reduce((s, r) => s + Number(r.amount), 0)

  if (isLoading) return <Pane><Loading /></Pane>

  return (
    <div className="flex flex-col gap-3 md:min-h-0 md:flex-1">
      <div className={`${paneCls} px-4 py-3`}>
        <div className="mb-2 flex items-baseline justify-between text-sm">
          <span className="font-semibold text-slate-700 dark:text-slate-200">Not paid yet</span>
          <span className="text-lg font-bold tabular-nums">{birr(unpaid)} <span className="text-xs font-normal text-slate-400">ETB</span></span>
        </div>
        <div className="flex h-3 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
          {PIPELINE_STAGES.filter(s => s.key !== 'paid').map(s => {
            const amt = sum(byStage.get(s.key) ?? [])
            return amt > 0 ? <div key={s.key} title={`${s.label}: ${birr(amt)}`} className={TONE_BAR[s.tone]} style={{ width: `${(amt / unpaid) * 100}%` }} /> : null
          })}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500">
          {PIPELINE_STAGES.filter(s => s.key !== 'paid').map(s => (
            <span key={s.key} className="inline-flex items-center gap-1.5"><span className={`h-2 w-2 rounded-full ${TONE_BAR[s.tone]}`} />{s.label} {birr(sum(byStage.get(s.key) ?? []))}</span>
          ))}
        </div>
      </div>
      <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:min-h-0 md:flex-1 md:px-0">
        <div className="grid auto-cols-[minmax(13rem,1fr)] grid-flow-col gap-3 md:h-full">
          {GROUPS.map(g => {
            const rows = g.keys.flatMap(k => byStage.get(k) ?? [])
            return (
              <section key={g.label} className={`${paneCls} flex min-w-0 flex-col md:min-h-0`}>
                <header className="flex shrink-0 items-baseline justify-between gap-2 border-b px-3 py-2.5 dark:border-slate-700">
                  <span className="text-sm font-semibold text-slate-800 dark:text-slate-100">{g.label}</span>
                  <span className="text-sm font-bold tabular-nums">{birr(sum(rows))}</span>
                </header>
                <div className="min-h-0 flex-1 overflow-y-auto">
                  {g.keys.map(k => {
                    const s = STAGE.get(k)!
                    const list = byStage.get(k) ?? []
                    return (
                      <div key={k}>
                        <Link to={s.to} className="sticky top-0 z-10 flex items-center gap-2 border-b bg-white/95 px-3 py-1.5 backdrop-blur hover:text-brand dark:border-slate-700/60 dark:bg-slate-800/95">
                          <span className={`h-2 w-2 rounded-full ${TONE_BAR[s.tone]}`} />
                          <span className="flex-1 truncate text-xs font-semibold uppercase tracking-wide text-slate-600 dark:text-slate-300" title={s.hint}>{s.label}</span>
                          <span className="text-xs tabular-nums text-slate-500">{birr(sum(list))}</span>
                        </Link>
                        <ul className="space-y-1.5 p-2">
                          {list.length === 0 && <li className="py-2 text-center text-xs text-slate-300 dark:text-slate-600">Empty</li>}
                          {list.map(r => {
                            const age = daysSince(r.oldest)
                            const late = k !== 'paid' && age != null && age > 7
                            return (
                              <li key={`${r.key}-${r.pm_staff_id}`}>
                                <Link to={s.to} className="block rounded-xl border bg-white px-3 py-2 text-sm hover:border-brand/50 dark:border-slate-700 dark:bg-slate-900/30">
                                  <div className="flex items-baseline justify-between gap-2">
                                    <span className="truncate font-medium text-slate-700 dark:text-slate-200">{r.pm_name}</span>
                                    <span className="font-semibold tabular-nums">{birr(r.amount)}</span>
                                  </div>
                                  <div className="mt-0.5 flex items-center justify-between gap-2 text-xs text-slate-500">
                                    <span>{r.items} item{r.items === 1 ? '' : 's'}</span>
                                    {r.oldest && k !== 'paid' && (
                                      <span className={`inline-flex items-center gap-1 ${late ? 'font-semibold text-red-600 dark:text-red-400' : ''}`}>
                                        <Clock className="h-3 w-3" />{age ? `${age}d` : 'today'} · {shortDay(r.oldest)}
                                      </span>
                                    )}
                                  </div>
                                </Link>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )
                  })}
                </div>
              </section>
            )
          })}
        </div>
      </div>
    </div>
  )
}
