import { Link } from 'react-router-dom'
import { formatDate } from '@/lib/utils'
import { birr, useProjectDocs, type ProjectOverview } from '@/lib/projectOverview'
import { useVariations } from '@/lib/variations'

type Tone = 'done' | 'now' | 'todo'
const BOX: Record<Tone, string> = {
  done: 'border-emerald-200 bg-emerald-50 dark:border-emerald-900/60 dark:bg-emerald-900/15',
  now: 'border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-900/15',
  todo: 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-900/30',
}
const HEAD: Record<Tone, string> = {
  done: 'text-emerald-800 dark:text-emerald-300', now: 'text-amber-800 dark:text-amber-300', todo: 'text-slate-600 dark:text-slate-400',
}

/**
 * Everything with the client on a project (594): the chain from quote to
 * cash in one row, then the payers, the payment plan and the variations.
 * Invoices and payment requests are finance's, so others see the first half.
 */
export function ProjectMoneyTab({ o, moneyIn, children }: { o: ProjectOverview; moneyIn: boolean; children?: React.ReactNode }) {
  const { data: docs } = useProjectDocs(o.project_id)
  const { data: vos = [] } = useVariations(o.project_id)
  const pf = docs?.proformas[0]
  const contracts = docs?.contracts ?? []
  const agreed = vos.filter(v => v.status === 'agreed')
  const open = vos.filter(v => ['awaiting_exec', 'ready', 'sent'].includes(v.status))

  const steps: { n: string; title: string; main: React.ReactNode; sub: React.ReactNode; tone: Tone; to?: string; jump?: string }[] = [
    {
      n: 'Proforma', tone: pf ? 'done' : contracts.length ? 'done' : 'todo', to: pf ? `/proformas/${pf.id}` : undefined,
      title: pf?.proforma_number ?? (contracts.length ? 'Not on record' : 'None yet'),
      main: pf?.total != null ? birr(pf.total) : '', sub: pf ? `${pf.status}${pf.date ? ` · ${formatDate(pf.date).split(' · ')[0]}` : ''}` : '',
    },
    {
      n: 'Contract', tone: contracts.length ? 'done' : pf ? 'now' : 'todo', to: contracts[0] ? `/contracts/${contracts[0].id}/edit` : undefined,
      title: contracts.length === 1 ? contracts[0].contract_no ?? '(no number)' : contracts.length > 1 ? `${contracts.length} contracts` : 'None yet',
      main: o.contract_value != null ? birr(o.contract_value) : '',
      sub: contracts[0]?.signed_date ? `signed ${formatDate(contracts[0].signed_date).split(' · ')[0]}` : contracts.length ? contracts[0].status : 'sign one to fix the value',
    },
    {
      n: 'Addenda', tone: open.length ? 'now' : agreed.length ? 'done' : 'todo', jump: 'project-variations',
      title: vos.length ? `${agreed.length} agreed${open.length ? ` · ${open.length} open` : ''}` : 'None',
      main: agreed.length ? `+ ${birr(agreed.reduce((s, v) => s + v.total, 0))}` : open.length ? `+ ${birr(open.reduce((s, v) => s + v.total, 0))}` : '',
      sub: open.length ? `${open.map(v => v.vo_code).join(', ')} not agreed yet` : agreed.length ? 'in the contract sum' : 'variation orders',
    },
    ...(moneyIn ? [
      {
        n: 'Requested', tone: (o.requested_open > 0 ? 'now' : o.invoiced > 0 ? 'done' : 'todo') as Tone,
        title: o.requested_open_n ? `${o.requested_open_n} open` : 'None open', main: o.requested_open ? birr(o.requested_open) : '',
        sub: o.requested_open ? 'payment requests not invoiced yet' : 'advance or progress requests',
      },
      {
        n: 'Invoiced', tone: (o.invoiced > 0 ? 'done' : 'todo') as Tone, title: o.invoiced > 0 ? birr(o.invoiced) : 'None yet',
        main: '', sub: o.value ? `${Math.round((o.invoiced / o.value) * 100)}% of the value` : '',
      },
      {
        n: 'Received', tone: (o.received > 0 && o.received >= o.billed ? 'done' : o.received > 0 ? 'now' : 'todo') as Tone,
        title: birr(o.received), main: '', sub: o.billed - o.received > 0 ? `${birr(o.billed - o.received)} still to come` : o.value ? `of ${birr(o.value)}` : '',
      },
    ] : []),
  ]

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">From quote to cash</h2>
        <ol className={`grid grid-cols-2 gap-2 sm:grid-cols-3 ${moneyIn ? 'xl:grid-cols-6' : ''}`}>
          {steps.map((s, i) => {
            const body = (
              <>
                <p className={`text-[11px] font-bold uppercase tracking-wide ${HEAD[s.tone]}`}>{i + 1} · {s.n}</p>
                <p className="mt-1 truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{s.title}</p>
                {s.main && <p className="text-sm tabular-nums text-slate-700 dark:text-slate-200">{s.main}</p>}
                {s.sub && <p className="text-xs text-slate-500 dark:text-slate-400">{s.sub}</p>}
              </>
            )
            return (
              <li key={s.n} className={`rounded-xl border px-3 py-2.5 ${BOX[s.tone]}`}>
                {s.to ? <Link to={s.to} className="block hover:opacity-80">{body}</Link>
                  : s.jump ? <button type="button" onClick={() => document.getElementById(s.jump!)?.scrollIntoView({ behavior: 'smooth' })} className="block w-full text-left hover:opacity-80">{body}</button>
                  : body}
              </li>
            )
          })}
        </ol>
        {!moneyIn && <p className="text-xs text-slate-500 dark:text-slate-400">Payment requests, invoices and what the client has paid are with finance.</p>}
      </section>
      {children}
    </div>
  )
}
