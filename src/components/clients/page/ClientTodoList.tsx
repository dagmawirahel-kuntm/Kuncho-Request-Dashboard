import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Check, Copy, Mail, MessageCircle, Pencil, Phone, Plus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency, formatDateGC } from '@/lib/utils'
import { companyName } from '@/lib/documentTheme'
import { CONTACT_ROLE_LABEL, INTERACTION_BY_VALUE, daysSince, warmth, whatsappLink } from '@/lib/clientHistory'
import { money, shortDate } from '@/lib/clientTable'
import type { ClientJob, ClientSale, PapersPart, Todo } from '@/lib/clientPage'
import type { ClientContact, ClientInteraction, ClientRelationshipRow } from '@/types/database'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { JobBar } from './JobBar'
import { jobLine, panel, smallBtn, TONE } from './look'
import { useRefreshClient } from './useClientFile'

/** What to do next, each line with the button that does it. */
export function ClientTodoList({ todos, clientId, contacts, rel, canMoney, onLog, onContact, onPapers }: {
  todos: Todo[]; clientId: string; contacts: ClientContact[]; rel: ClientRelationshipRow
  canMoney: boolean; onLog: () => void; onContact: () => void; onPapers: (at: PapersPart) => void
}) {
  const navigate = useNavigate()
  const { toast } = useToast()
  const refresh = useRefreshClient(clientId)
  const [remind, setRemind] = useState<ClientSale | null>(null)

  async function run(t: Todo) {
    const a = t.act
    if (a.do === 'remind') setRemind(a.sale)
    else if (a.do === 'log') onLog()
    else if (a.do === 'contact') onContact()
    else if (a.do === 'papers') onPapers(a.at)
    else if (a.do === 'go') navigate(a.to)
    else if (a.do === 'deal-done') {
      const { error } = await supabase.from('opportunities').update({ next_step: null, next_step_due: null }).eq('id', a.deal.id)
      if (error) { toast(error.message, 'error'); return }
      refresh()
      toast('Done. Write the next one on the deal', 'success')
    } else {
      const { error } = await supabase.from('client_interactions').update({ next_step_done_at: new Date().toISOString() }).eq('id', a.talk.id)
      if (error) { toast(error.message, 'error'); return }
      refresh()
      toast('Done', 'success')
    }
  }

  return (
    <section className={panel}>
      <header className="flex items-baseline justify-between gap-3 border-b px-4 py-3 dark:border-slate-700">
        <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">What to do next</h2>
        <span className="text-[13px] text-slate-500 dark:text-slate-400">{todos.length ? `${todos.length} thing${todos.length === 1 ? '' : 's'}` : ''}</span>
      </header>
      {todos.length === 0 ? (
        <p className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">Nothing is waiting. Worth a call for the next job.</p>
      ) : (
        <ul className="divide-y dark:divide-slate-700">
          {todos.map((t, i) => (
            <li key={t.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
              <div className="min-w-0 flex-1 basis-60">
                <p className="text-[15px] font-semibold leading-snug text-slate-800 dark:text-slate-100">
                  {t.title}{t.figure && <> <span className={`tabular-nums ${TONE[t.figure.tone]}`}>{money(t.figure.n)}</span></>}
                </p>
                {t.detail && <p className={`text-[13px] ${t.late ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>{t.detail}</p>}
              </div>
              {(t.act.do !== 'go' || !t.act.needs || canMoney) && (
                <button type="button" onClick={() => void run(t)}
                  className={`w-full @2xl:w-auto ${i === 0 ? 'min-h-10 rounded-lg bg-brand px-3.5 text-sm font-semibold text-brand-foreground hover:opacity-90' : smallBtn}`}>
                  {(t.act.do === 'done' || t.act.do === 'deal-done') && <Check className="mr-1 inline h-4 w-4" />}{t.button}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {remind && <ReminderDialog sale={remind} rel={rel} contacts={contacts} onClose={() => setRemind(null)} />}
    </section>
  )
}

/** A payment reminder, written and ready to send from your own WhatsApp or email. */
function ReminderDialog({ sale, rel, contacts, onClose }: { sale: ClientSale; rel: ClientRelationshipRow; contacts: ClientContact[]; onClose: () => void }) {
  const { toast } = useToast()
  const days = daysSince(sale.due_date ?? sale.date) ?? 0
  const people = contacts.filter(c => c.is_active)
  const to = people.find(c => c.role === 'finance') ?? people.find(c => c.is_primary) ?? people[0]
  const phone = to?.phone ?? rel.phone_number
  const email = to?.email ?? rel.email
  const [text, setText] = useState(
    `Dear ${to?.full_name ?? rel.client_name.trim()},\n\nThis is a friendly reminder that invoice ${sale.invoice_number ?? ''} of ${formatCurrency(Number(sale.amount ?? 0))}, dated ${formatDateGC(sale.date)}, for ${sale.sales_description}, is still open after ${days} days.\n\nIf you have already paid, please send us the bank slip so we can match it.\n\nThank you,\n${companyName()}`)
  const link = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-3 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'
  return (
    <ActionDialog title="Payment reminder" confirmLabel="Copy the text" onClose={onClose}
      description={to ? `For ${to.full_name}` : 'Nobody is recorded at this client yet, so it is addressed to the company.'}
      onConfirm={async () => {
        try { await navigator.clipboard.writeText(text); toast('Copied', 'success'); onClose() } catch { toast('Could not copy. Select the text and copy it by hand', 'error') }
      }}>
      <textarea aria-label="Reminder text" rows={11} value={text} onChange={e => setText(e.target.value)}
        className="w-full rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" />
      <div className="mt-2 flex flex-wrap gap-2">
        {phone && <a className={link} target="_blank" rel="noopener noreferrer" href={`${whatsappLink(phone)}?text=${encodeURIComponent(text)}`}><MessageCircle className="h-4 w-4" /> WhatsApp</a>}
        {email && <a className={link} href={`mailto:${email}?subject=${encodeURIComponent(`Invoice ${sale.invoice_number ?? ''}`)}&body=${encodeURIComponent(text)}`}><Mail className="h-4 w-4" /> Email</a>}
        <Link className={link} to={`/invoices/${sale.id}`}><Copy className="h-4 w-4" /> Open the invoice</Link>
      </div>
      {!phone && !email && <p className="mt-2 text-[13px] text-slate-500 dark:text-slate-400">No phone or email is on record, so copy the text and send it yourself.</p>}
    </ActionDialog>
  )
}

/** The jobs beside the list, with a bar for the money on each. */
export function ClientJobsBrief({ jobs, showPapers, onAll }: { jobs: ClientJob[]; showPapers: boolean; onAll: () => void }) {
  const open = jobs.filter(j => !j.closed)
  const closed = jobs.length - open.length
  return (
    <section className={panel}>
      <header className="flex items-baseline justify-between gap-3 border-b px-4 py-3 dark:border-slate-700">
        <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">Jobs</h2>
        <span className="text-[13px] text-slate-500 dark:text-slate-400">{open.length} open{closed ? `, ${closed} closed` : ''}</span>
      </header>
      {jobs.length === 0 && <p className="px-4 py-6 text-center text-sm text-slate-500 dark:text-slate-400">No jobs, deals or invoices yet.</p>}
      <ul className="divide-y dark:divide-slate-700">
        {(open.length ? open : jobs).slice(0, 5).map(j => (
          <li key={j.key} className="px-4 py-3">
            <div className="flex justify-between gap-3 text-sm font-semibold text-slate-800 dark:text-slate-100">
              <JobName job={j} />
              {j.value > 0 && <span className="shrink-0 tabular-nums">{money(j.value)}</span>}
            </div>
            {!j.asked && <JobBar job={j} />}
            <p className="mt-0.5 text-[13px] text-slate-500 dark:text-slate-400">
              {jobLine(j)}{showPapers && j.papers > 0 ? `. ${j.papers} paper${j.papers === 1 ? '' : 's'} missing` : ''}
            </p>
          </li>
        ))}
      </ul>
      {jobs.length > 0 && (
        <button type="button" onClick={onAll} className="min-h-11 w-full border-t text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-700/40">
          {open.length > 5 ? `See all ${jobs.length} jobs` : 'See the jobs table'}
        </button>
      )}
    </section>
  )
}

function JobName({ job }: { job: ClientJob }) {
  const deal = job.deals.find(d => d.opportunity_id)
  const to = job.projectId ? `/projects/${job.projectId}` : deal ? `/opportunities/${deal.opportunity_id}/edit` : job.deals[0]?.contract_id ? `/contracts/${job.deals[0].contract_id}/edit` : null
  return to ? <Link to={to} className="min-w-0 break-words hover:underline">{job.name}</Link> : <span className="min-w-0 break-words">{job.name}</span>
}

/** Who we deal with there, and the last things said. */
export function ClientPeople({ contacts, talks, warmDays, activeDays, canWrite, onAdd, onEdit, onLog }: {
  contacts: ClientContact[]; talks: ClientInteraction[]; warmDays: number; activeDays: number; canWrite: boolean
  onAdd: () => void; onEdit: (c: ClientContact) => void; onLog: (contactId: string | null) => void
}) {
  const [all, setAll] = useState(false)
  const icon = 'grid h-10 w-10 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700'
  return (
    <section className={panel}>
      <header className="flex items-center justify-between gap-3 border-b px-4 py-1.5 dark:border-slate-700">
        <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">People and talks</h2>
        {canWrite && <button type="button" onClick={onAdd} className="inline-flex min-h-10 items-center gap-1 text-sm font-medium text-slate-700 hover:underline dark:text-slate-200"><Plus className="h-4 w-4" /> Add</button>}
      </header>
      {contacts.length === 0 ? (
        <p className="px-4 py-4 text-sm text-slate-500 dark:text-slate-400">Nobody recorded yet.</p>
      ) : (
        <ul className="divide-y dark:divide-slate-700">
          {contacts.map(c => {
            const last = talks.find(t => t.contact_id === c.id)?.occurred_at ?? null
            const w = warmth(last, warmDays, activeDays)
            return (
              <li key={c.id} className={`flex flex-wrap items-center gap-x-2 px-4 py-2 ${c.is_active ? '' : 'opacity-60'}`}>
                <div className="min-w-0 flex-1 basis-32">
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{c.full_name}{c.is_primary ? ' (main contact)' : ''}</p>
                  <p className="text-[13px] text-slate-500 dark:text-slate-400">
                    {c.job_title ?? CONTACT_ROLE_LABEL[c.role]}{!c.is_active ? ', no longer there' : last ? `, spoke ${w.label.toLowerCase()}` : ''}
                  </p>
                </div>
                <div className="flex">
                  {c.phone && <a className={icon} href={`tel:${c.phone}`} aria-label={`Call ${c.full_name}`} title={c.phone}><Phone className="h-4 w-4" /></a>}
                  {c.phone && <a className={icon} href={whatsappLink(c.phone)} target="_blank" rel="noopener noreferrer" aria-label={`WhatsApp ${c.full_name}`}><MessageCircle className="h-4 w-4" /></a>}
                  {c.email && <a className={icon} href={`mailto:${c.email}`} aria-label={`Email ${c.full_name}`} title={c.email}><Mail className="h-4 w-4" /></a>}
                  {canWrite && <button type="button" className={icon} onClick={() => onEdit(c)} aria-label={`Edit ${c.full_name}`}><Pencil className="h-4 w-4" /></button>}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      <div className="border-t px-4 py-3 dark:border-slate-700">
        {talks.length === 0 ? (
          <p className="text-sm text-slate-500 dark:text-slate-400">No talk is written down yet.{canWrite && <> <button type="button" onClick={() => onLog(null)} className="font-medium text-slate-700 underline underline-offset-4 dark:text-slate-200">Write one</button></>}</p>
        ) : (
          <ul className="space-y-2.5">
            {(all ? talks : talks.slice(0, 3)).map(t => {
              const who = contacts.find(c => c.id === t.contact_id)?.full_name
              return (
                <li key={t.id} className="text-sm text-slate-700 dark:text-slate-200">
                  <span className="text-[13px] text-slate-500 dark:text-slate-400">{shortDate(t.occurred_at)}, {(INTERACTION_BY_VALUE[t.kind]?.label ?? 'Talk').toLowerCase()}{who ? ` with ${who}` : ''}</span>
                  <span className="block break-words">{t.summary}</span>
                </li>
              )
            })}
          </ul>
        )}
        {talks.length > 3 && <button type="button" onClick={() => setAll(a => !a)} className="mt-1 min-h-10 text-sm font-medium text-slate-700 underline underline-offset-4 dark:text-slate-200">{all ? 'Show fewer' : `Show all ${talks.length} talks`}</button>}
      </div>
    </section>
  )
}
