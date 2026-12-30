import { useMemo, useRef, useState } from 'react'
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, FolderOpen, ListChecks, Pencil, ReceiptText, Table2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { getClientLogoUrl } from '@/hooks/useClientLogo'
import { emblemTransitionName, useClientWorld } from '@/lib/clientWorld'
import { ClientEmblem, WorldBar, WorldHero } from '@/components/clientWorld/ClientWorld'
import { daysSince } from '@/lib/clientHistory'
import { clientPath, money, owedNow, type ClientTableMode } from '@/lib/clientTable'
import { agreedWork, clientJobs, clientTodos, type ClientFile, type PapersPart } from '@/lib/clientPage'
import type { ClientContact } from '@/types/database'
import { ClientJobsBrief, ClientPeople, ClientTodoList } from '@/components/clients/page/ClientTodoList'
import { ClientJobsTable } from '@/components/clients/page/ClientJobsTable'
import { ClientStatement } from '@/components/clients/page/ClientStatement'
import { ClientPapers } from '@/components/clients/page/ClientPapers'
import { panel, TONE } from '@/components/clients/page/look'
import { useClientFile } from '@/components/clients/page/useClientFile'
import { ContactDialog, LogInteractionDialog } from '@/pages/sales/client-history/ClientHistoryDialogs'
import { TierBadge, clientColor } from './ClientsPage'
import { useClientTier } from './useClientTier'

type View = 'todo' | 'jobs' | 'statement' | 'papers'
const VIEWS: { key: View; label: string; icon: typeof ListChecks }[] = [
  { key: 'todo', label: 'To do', icon: ListChecks },
  { key: 'jobs', label: 'Jobs', icon: Table2 },
  { key: 'statement', label: 'Statement', icon: ReceiptText },
  { key: 'papers', label: 'Papers', icon: FolderOpen },
]

/**
 * One client. Sales and Money open the same page: what to do next, the jobs,
 * the account statement and the papers, each side in the order it needs.
 */
export default function ClientPage() {
  const { pathname } = useLocation()
  const mode: ClientTableMode = pathname.startsWith('/sales-journey') ? 'sales' : 'money'
  const { id = '' } = useParams<{ id: string }>()
  const { user, role } = useAuth()
  const [params, setParams] = useSearchParams()
  const view = VIEWS.find(v => v.key === params.get('view'))?.key ?? 'todo'
  const [log, setLog] = useState<{ contactId: string | null } | null>(null)
  const [editing, setEditing] = useState<ClientContact | 'new' | null>(null)
  /** Which part of the papers a to-do asked for. */
  const [part, setPart] = useState<PapersPart | null>(null)
  const heroRef = useRef<HTMLElement>(null)
  const f = useClientFile(id)
  const { rel } = f

  const isSales = (role as string) === 'sales'
  const canMoney = role === 'admin' || role === 'finance' || role === 'executive'
  const canWrite = canMoney || isSales
  const canEditClient = role === 'admin' || role === 'finance'
  const tier = useClientTier(id, mode === 'money')

  const { data: settings } = useQuery({
    queryKey: ['sales-settings'],
    queryFn: async () => {
      const { data, error } = await supabase.from('sales_settings').select('key, value')
      if (error) throw error
      return Object.fromEntries((data ?? []).map(r => [r.key, Number(r.value)])) as Record<string, number>
    },
  })
  const world = useClientWorld(rel?.client_name, rel ? getClientLogoUrl(rel.logo_url, rel.email) : null, clientColor(rel?.client_name ?? ''))
  const { client, deals, projects, sales, contacts, talks, attachments, dealSteps } = f
  const file = useMemo<ClientFile | null>(() => (rel ? { rel, client, deals, projects, sales, contacts, talks, attachments, dealSteps } : null),
    [rel, client, deals, projects, sales, contacts, talks, attachments, dealSteps])
  const jobs = useMemo(() => (file ? clientJobs(file) : []), [file])
  const todos = useMemo(() => (file ? clientTodos(mode, file, jobs) : []), [mode, file, jobs])

  const back = mode === 'sales' ? '/sales-journey' : '/clients'
  if (f.isLoading) return <p className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">Loading…</p>
  if (!rel || !file) {
    return (
      <div className="space-y-3 py-12 text-center">
        <p className="text-sm text-slate-600 dark:text-slate-300">{f.error ? `This client did not load: ${f.error.message}` : 'This client is not here, or you cannot see it.'}</p>
        <Link to={back} className="text-sm font-medium underline underline-offset-4">Back to clients</Link>
      </div>
    )
  }

  function show(v: View) {
    setParams(p => { const n = new URLSearchParams(p); if (v === 'todo') n.delete('view'); else n.set('view', v); return n }, { replace: true })
  }
  const name = rel.client_name.trim()
  const seen = new Date(rel.first_seen ?? rel.client_since).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
  const running = jobs.filter(j => j.running).length
  const agreed = agreedWork(jobs, deals)
  const spoke = daysSince(rel.last_interaction_at)
  const owed = owedNow(rel), said = Number(rel.said_paid)
  const figures: { label: string; value: string; tone?: string }[] = mode === 'sales'
    ? [
      { label: 'Running jobs', value: running ? String(running) : 'None' },
      { label: 'Agreed work, ETB', value: agreed ? money(agreed) : 'None' },
      { label: 'Papers missing', value: Number(rel.docs_missing) ? String(rel.docs_missing) : 'None' },
      { label: 'Last spoke', value: spoke == null ? 'Not logged' : spoke === 0 ? 'Today' : spoke === 1 ? 'Yesterday' : `${spoke} days ago` },
    ]
    : [
      { label: 'Agreed work, ETB', value: agreed ? money(agreed) : 'None' },
      { label: 'Billed', value: Number(rel.invoiced) ? money(rel.invoiced) : 'Nothing yet' },
      { label: 'Received', value: Number(rel.received) ? money(rel.received) : 'Nothing yet' },
      owed > 0 || said === 0
        ? { label: 'Owes us', value: owed > 0 ? money(owed) : 'Nothing', tone: owed > 0 ? TONE.owed : undefined }
        : { label: 'Said paid, check the bank', value: money(said), tone: TONE.said },
    ]
  const act = 'inline-flex min-h-10 flex-1 items-center justify-center whitespace-nowrap rounded-lg px-3.5 text-sm font-semibold @2xl:flex-none'
  const first = `${act} bg-[#ffffff] text-[#0f172a] hover:opacity-90`
  const next = `${act} border border-white/30 bg-white/15 text-white hover:bg-white/25`

  return (
    <div className="@container space-y-4">
      <WorldBar world={world} heroRef={heroRef} meta={<>
        {owed > 0 && <span>Owes <b className="text-white">{money(owed)}</b></span>}
        <span>{running} running job{running === 1 ? '' : 's'}</span>
      </>} />
      <Link to={back} viewTransition className="inline-flex min-h-8 items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white">
        <ArrowLeft className="h-4 w-4" /> Clients
      </Link>

      <WorldHero world={world} heroRef={heroRef}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 @2xl:px-5">
          <ClientEmblem world={world} size="md" transitionName={emblemTransitionName(id)} />
          <div className="min-w-0 flex-1 basis-52">
            <h1 className="break-words text-xl font-bold leading-tight text-white @2xl:text-2xl">{name}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-white/90">
              {rel.business_type && rel.business_type !== 'Business' && <span>{rel.business_type}</span>}
              <span>Client since {seen}</span>
              {rel.phone_number && <a href={`tel:${rel.phone_number}`} className="hover:underline">{rel.phone_number}</a>}
              {rel.email && <a href={`mailto:${rel.email}`} className="break-all hover:underline">{rel.email}</a>}
              {rel.tin && <span>TIN {rel.tin}</span>}
              {tier && <TierBadge tier={tier} size="sm" />}
            </p>
          </div>
          <div className="flex w-full flex-wrap gap-2 @3xl:w-auto">
            {mode === 'sales' ? <>
              {canWrite && <button type="button" className={first} onClick={() => setLog({ contactId: null })}>Log a talk</button>}
              <Link className={next} to={`/clients/${id}/proforma`}>New quote</Link>
              <Link className={next} to={`/opportunities/new?client_id=${id}`}>New deal</Link>
              {canMoney && <Link className={next} to={clientPath(id, 'money')} viewTransition>Money</Link>}
            </> : <>
              {canMoney && <Link className={first} to={`/clients/${id}/payment-request`}>Ask for payment</Link>}
              {canEditClient && <Link className={next} to={`/sales/new?client_id=${id}`}>New sale</Link>}
              <Link className={next} to={clientPath(id, 'sales')} viewTransition>Sales</Link>
              {canEditClient && <Link className={`${next} hidden! w-11 px-0 @2xl:inline-flex!`} to={`/clients/${id}/edit`} aria-label="Edit this client" title="Edit this client"><Pencil className="h-4 w-4" /></Link>}
            </>}
          </div>
        </div>
      </WorldHero>

      {f.isFilling ? <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">Loading their jobs and invoices…</p> : <>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 px-1 @2xl:grid-cols-4">
          {figures.map(x => (
            <div key={x.label}>
              <dt className="text-[13px] text-slate-500 dark:text-slate-400">{x.label}</dt>
              <dd className={`text-lg font-bold leading-tight tabular-nums @2xl:text-xl ${x.tone ?? 'text-slate-800 dark:text-slate-100'}`}>{x.value}</dd>
            </div>
          ))}
        </dl>

        <div role="group" aria-label="View" className={`${panel} flex w-full p-0.5 @2xl:w-fit`}>
          {VIEWS.map(({ key, label, icon: Icon }) => (
            <button key={key} type="button" onClick={() => { setPart(null); show(key) }} aria-pressed={view === key}
              className={`inline-flex min-h-10 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2 text-sm font-medium @2xl:px-4 ${view === key ? 'bg-slate-200 text-slate-900 dark:bg-slate-600 dark:text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700'}`}>
              <Icon className="hidden h-4 w-4 shrink-0 @md:block" /> {label}
            </button>
          ))}
        </div>

        {f.error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">Part of this page did not load, so something may be missing: {f.error.message}</p>}

        {view === 'todo' && (
          <div className="grid items-start gap-4 @4xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
            <ClientTodoList todos={todos} clientId={id} contacts={contacts} rel={rel} canMoney={canMoney}
              onLog={() => setLog({ contactId: null })} onContact={() => setEditing('new')} onPapers={at => { setPart(at); show('papers') }} />
            <div className="space-y-4">
              <ClientJobsBrief jobs={jobs} showPapers={mode === 'sales'} onAll={() => show('jobs')} />
              <ClientPeople contacts={contacts} talks={talks} warmDays={settings?.contact_warm_days ?? 30} activeDays={settings?.contact_active_days ?? rel.active_window_days ?? 90}
                canWrite={canWrite} onAdd={() => setEditing('new')} onEdit={setEditing} onLog={contactId => setLog({ contactId })} />
            </div>
          </div>
        )}
        {view === 'jobs' && <ClientJobsTable mode={mode} jobs={jobs} deals={deals} clientId={id} canRefund={canEditClient} />}
        {view === 'statement' && <ClientStatement rel={rel} sales={sales} jobs={jobs} canMoney={canMoney} />}
        {view === 'papers' && <ClientPapers file={file} at={part} canWrite={canWrite} canEditClient={canEditClient} canFill={canEditClient || isSales} isSalesRole={isSales} />}
      </>}

      {log && (
        <LogInteractionDialog clientId={id} contacts={contacts} userId={user?.id} defaultContactId={log.contactId}
          deals={deals.filter(d => d.opportunity_id).map(d => ({ id: d.opportunity_id!, title: d.title }))}
          projects={projects.map(p => ({ id: p.id, project_name: p.project_name }))}
          onClose={() => setLog(null)} />
      )}
      {editing && <ContactDialog clientId={id} contact={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  )
}
