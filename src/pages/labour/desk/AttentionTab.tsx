import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react'
import { KIND_LABEL, SEVERITY, attentionLink, birr, daysSince, shortDay, useAttention, type AttentionItem, type Severity } from '@/lib/labourDesk'
import { Empty, Loading, Pane, Search } from './ui'

const ORDER: Severity[] = ['high', 'medium', 'low']

// Only what is wrong or stuck: money that would go out wrong first, then pay
// waiting on someone, then things to follow up. Each line opens where it is
// fixed.
export function AttentionTab() {
  const { data = [], isLoading } = useAttention()
  const [q, setQ] = useState('')
  const items = useMemo(() => {
    const n = q.trim().toLowerCase()
    return n ? data.filter(a => `${a.title} ${a.detail} ${a.project_name ?? ''} ${a.ref_code ?? ''}`.toLowerCase().includes(n)) : data
  }, [data, q])

  if (isLoading) return <Pane><Loading /></Pane>
  if (data.length === 0) return (
    <Pane><div className="flex flex-col items-center gap-2 py-16 text-slate-500"><CheckCircle2 className="h-8 w-8 text-emerald-500" />Nothing needs attention. All labour pay is moving.</div></Pane>
  )

  return (
    <div className="flex flex-col gap-3 md:min-h-0 md:flex-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-slate-500 dark:text-slate-400">{data.length} things across {new Set(data.map(a => a.project_id)).size} sites. Each opens where it is fixed.</p>
        <Search value={q} onChange={setQ} placeholder="Site, code or word" />
      </div>
      <div className="grid gap-3 md:min-h-0 md:flex-1 md:grid-cols-2 xl:grid-cols-3">
        {ORDER.map(sev => {
          const list = items.filter(a => a.severity === sev)
          const S = SEVERITY[sev]
          return (
            <Pane key={sev} className={sev === 'low' ? 'md:col-span-2 xl:col-span-1' : ''}
              title={<span className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${S.dot}`} />{S.label}<span className="font-normal text-slate-400">{list.length}</span></span>}
              sub={S.hint}>
              {list.length === 0 ? <Empty>Nothing here.</Empty> : <Groups items={list} />}
            </Pane>
          )
        })}
      </div>
    </div>
  )
}

function Groups({ items }: { items: AttentionItem[] }) {
  const groups = useMemo(() => {
    const m = new Map<string, AttentionItem[]>()
    for (const a of items) { const l = m.get(a.kind); if (l) l.push(a); else m.set(a.kind, [a]) }
    return [...m.entries()]
  }, [items])
  return <div className="divide-y dark:divide-slate-700">{groups.map(([kind, list]) => <Group key={kind} kind={kind} list={list} />)}</div>
}

function Group({ kind, list }: { kind: string; list: AttentionItem[] }) {
  const [open, setOpen] = useState(list.length <= 4)
  const [all, setAll] = useState(false)
  const total = list.reduce((s, a) => s + Number(a.amount ?? 0), 0)
  const shown = all ? list : list.slice(0, 8)
  return (
    <div>
      <button onClick={() => setOpen(o => !o)} className="sticky top-0 z-10 flex w-full items-center gap-2 bg-white/95 px-4 py-2 text-left backdrop-blur dark:bg-slate-800/95">
        {open ? <ChevronDown className="h-4 w-4 text-slate-400" /> : <ChevronRight className="h-4 w-4 text-slate-400" />}
        <span className="flex-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{KIND_LABEL[kind] ?? kind}</span>
        <span className="rounded-full bg-slate-100 px-2 text-xs font-semibold text-slate-600 dark:bg-slate-700 dark:text-slate-300">{list.length}</span>
        {total > 0 && <span className="text-xs tabular-nums text-slate-500">{birr(total)}</span>}
      </button>
      {open && (
        <ul className="pb-2">
          {shown.map((a, i) => {
            const to = attentionLink(a)
            const age = daysSince(a.since)
            const body = (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-slate-800 dark:text-slate-100">{a.detail}</div>
                  <div className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-slate-500">
                    {a.project_name && <span>{a.project_name}</span>}
                    {a.since && <span>{shortDay(a.since)}{age != null && age > 0 ? ` · ${age} day${age === 1 ? '' : 's'} ago` : ''}</span>}
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {a.amount != null && <span className="text-sm font-semibold tabular-nums">{birr(a.amount)}</span>}
                  {to && <ArrowRight className="h-4 w-4 text-slate-300 group-hover:text-brand" />}
                </div>
              </>
            )
            return (
              <li key={i}>
                {to ? <Link to={to} className="group mx-2 flex gap-3 rounded-lg px-2 py-2 hover:bg-slate-50 dark:hover:bg-slate-700/40">{body}</Link>
                  : <div className="mx-2 flex gap-3 px-2 py-2">{body}</div>}
              </li>
            )
          })}
          {list.length > shown.length && (
            <li><button onClick={() => setAll(true)} className="mx-4 my-1 text-xs font-medium text-brand hover:underline">Show all {list.length}</button></li>
          )}
        </ul>
      )}
    </div>
  )
}
