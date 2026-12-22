import { useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowRight, CarTaxiFront, Plane, Truck, Wallet } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useProjects } from '@/hooks/useLookups'
import { submitted } from '@/lib/celebrate'
import { formatCurrency } from '@/lib/utils'
import { costPickerOptions, type PickerProject } from '@/lib/buckets'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { FileUpload } from '@/components/shared/FileUpload'
import { VatQuestion } from '@/components/expenses/ExpenseFields'
import { PayeePicker } from '@/components/expenses/PayeePicker'
import { Ask, Choices, fieldCls, KindForm, Tick } from '@/components/expenses/FormBits'
import { hasPayee, NOBODY, payeePayload, type Payee, useExpenseFormRules, type ExpenseDraft } from '@/lib/expenseRouting'

type Kind = 'flight' | 'bus' | 'hotel' | 'other'

// Moving things or people (618). Vehicles and drivers already have their own
// page, which pays the trip; tickets and stays had nowhere to go.
export default function ExpenseMovingPage() {
  const draft = ((useLocation().state as { draft?: ExpenseDraft } | null)?.draft) ?? {}
  const [params, setParams] = useSearchParams()
  useExpenseFormRules()
  const text = (draft.what ?? '').toLowerCase()
  const ticket = params.get('for') === 'ticket' || (!params.get('for') && /flight|air ?ticket|tickets?|hotel/.test(text))
  const project = params.get('project_id') ?? draft.project_id ?? null

  if (ticket) return <TicketForm draft={draft} project={project} />

  const q = new URLSearchParams({ mode: 'hired' })
  if (project) q.set('project_id', project)
  if (draft.what) q.set('name', draft.what)
  if (draft.amount) q.set('amount', String(draft.amount))
  if (draft.notes) q.set('notes', draft.notes)
  const card = 'flex items-start gap-3 rounded-2xl border bg-white p-4 text-left hover:border-brand dark:border-slate-700 dark:bg-slate-800'
  return (
    <div className="mx-auto max-w-2xl space-y-3 pb-10 animate-fade-in-up">
      <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Moving things or people</h1>
      <p className="text-sm text-slate-500 dark:text-slate-400">{draft.what ? `“${draft.what}” comes along to the one you pick.` : 'Which one is it?'}</p>
      <Link to={`/transportation/new?${q}`} className={card}>
        <Truck className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-slate-800 dark:text-slate-100">A vehicle and driver</span>
          <span className="block text-sm text-slate-600 dark:text-slate-300">An Isuzu, a Lada or a pickup we hire. Give from, to and the driver; the trip is paid from its own page.</span>
        </span><ArrowRight className="mt-1 h-4 w-4 text-slate-400" />
      </Link>
      <Link to="/transportation" className={card}>
        <Wallet className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-slate-800 dark:text-slate-100">Trips already written down</span>
          <span className="block text-sm text-slate-600 dark:text-slate-300">Open the trip and pay it. Several rounds for one driver are paid trip by trip, so each lands on its project.</span>
        </span><ArrowRight className="mt-1 h-4 w-4 text-slate-400" />
      </Link>
      <Link to={`/rides/new${project ? `?project_id=${project}` : ''}`} className={card}>
        <CarTaxiFront className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-slate-800 dark:text-slate-100">A ride</span>
          <span className="block text-sm text-slate-600 dark:text-slate-300">Someone going somewhere on Ride Plus. Ask first; admin approves it, and the fare goes on the project.</span>
        </span><ArrowRight className="mt-1 h-4 w-4 text-slate-400" />
      </Link>
      <button type="button" className={`${card} w-full`} onClick={() => setParams(p => { p.set('for', 'ticket'); return p }, { state: { draft } })}>
        <Plane className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-slate-800 dark:text-slate-100">A ticket or a stay</span>
          <span className="block text-sm text-slate-600 dark:text-slate-300">A flight, a bus ticket or a hotel for someone travelling for work.</span>
        </span><ArrowRight className="mt-1 h-4 w-4 text-slate-400" />
      </button>
    </div>
  )
}

function TicketForm({ draft, project: startProject }: { draft: ExpenseDraft; project: string | null }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [kind, setKind] = useState<Kind>(/hotel/i.test(draft.what ?? '') ? 'hotel' : 'flight')
  const [who, setWho] = useState('')
  const [from, setFrom] = useState('Addis Ababa')
  const [to, setTo] = useState('')
  const [leaves, setLeaves] = useState('')
  const [returns, setReturns] = useState('')
  const [ticketNo, setTicketNo] = useState('')
  const [purpose, setPurpose] = useState(draft.what ?? '')
  const [project, setProject] = useState<string | null>(startProject)
  const [amount, setAmount] = useState<number | null>(draft.amount ?? null)
  const [vat, setVat] = useState<boolean | null>(null)
  const [mine, setMine] = useState(false)
  const [payee, setPayee] = useState<Payee>({ staff_id: draft.staff_id ?? null, vendor_id: draft.vendor_id ?? null, name: draft.staff_id || draft.vendor_id ? '' : draft.payee_name ?? '' })
  const [typing, setTyping] = useState(!draft.staff_id && !draft.vendor_id && !!draft.payee_name)
  const [receipt, setReceipt] = useState<{ url: string | null; name: string | null }>({ url: draft.receipt_url ?? null, name: draft.receipt_name ?? null })
  const [saving, setSaving] = useState(false)
  const { data: projects = [] } = useProjects()
  const options = useMemo(() => costPickerOptions(projects as PickerProject[], project), [projects, project])
  const stay = kind === 'hotel'

  const missing: string[] = []
  if (!who.trim()) missing.push(stay ? 'say who is staying' : 'say who is travelling')
  if (!to.trim()) missing.push('say where to')
  if (!leaves) missing.push(stay ? 'give the first night' : 'give the day it leaves')
  if (returns && returns < leaves) missing.push('the return is before the trip out')
  if (!project) missing.push('pick the project')
  if (!amount) missing.push('enter the amount')
  if (!mine && !hasPayee(payee)) missing.push('say who is paid')

  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('pay_for_travel', { p: {
      kind, travellers: who, from_place: stay ? null : from, to_place: to, leaves_on: leaves, returns_on: returns || null, ticket_no: ticketNo, purpose,
      notes: purpose, project_id: project, amount, vat_included: vat, paid_by_me: mine, ...(mine ? {} : payeePayload(payee)),
      receipt_url: receipt.url, receipt_name: receipt.name,
    } })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { id: string; code: string }
    qc.invalidateQueries({ queryKey: ['expenses'] }); qc.invalidateQueries({ queryKey: ['expense-approval-queue'] })
    submitted(toast, `${r.code} sent for approval`, 'Finance approves it next')
    navigate(`/expenses/${r.id}`, { replace: true })
  }

  return (
    <KindForm title="A ticket or a stay" missing={missing} saving={saving} saveLabel={amount ? `Send ${formatCurrency(amount)}` : 'Send for approval'} onSave={save}
      lead="For someone travelling for work. An owner's own trip goes under Personal.">
      <Choices<Kind> label="What is it?" value={kind} onChange={setKind} options={[['flight', 'Flight'], ['bus', 'Bus'], ['hotel', 'Hotel'], ['other', 'Something else']]} />
      <Ask label={stay ? 'Who is staying?' : 'Who is travelling?'}><input className={fieldCls} value={who} onChange={e => setWho(e.target.value)} placeholder="Every name, with commas" aria-label="Who is travelling?" /></Ask>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {!stay && <Ask label="From"><input className={fieldCls} value={from} onChange={e => setFrom(e.target.value)} aria-label="From" /></Ask>}
        <Ask label={stay ? 'Which city?' : 'To'}><input className={fieldCls} value={to} onChange={e => setTo(e.target.value)} placeholder="Istanbul" aria-label="To" /></Ask>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Ask label={stay ? 'First night' : 'Leaves'}><input type="date" className={fieldCls} value={leaves} onChange={e => setLeaves(e.target.value)} aria-label="Leaves" /></Ask>
        <Ask label={<>{stay ? 'Last night' : 'Comes back'} <span className="font-normal text-slate-400">(if any)</span></>}><input type="date" className={fieldCls} min={leaves || undefined} value={returns} onChange={e => setReturns(e.target.value)} aria-label="Comes back" /></Ask>
      </div>
      <Ask label="For which project?"><SearchableSelect value={project} onChange={setProject} options={options} placeholder="Pick the project" /></Ask>
      <Ask label="What is the trip for?"><input className={fieldCls} value={purpose} onChange={e => setPurpose(e.target.value)} placeholder="COP 32 summit" aria-label="What is the trip for?" /></Ask>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Ask label="Amount, ETB"><FormattedNumberInput className={fieldCls} value={amount} onChange={n => setAmount(n ?? null)} /></Ask>
        <Ask label={<>Ticket or booking number <span className="font-normal text-slate-400">(optional)</span></>}><input className={fieldCls} value={ticketNo} onChange={e => setTicketNo(e.target.value)} aria-label="Ticket number" /></Ask>
      </div>
      <Ask label="Who is paid?">
        {!mine && <PayeePicker value={payee} onChange={setPayee} typing={typing} onTyping={setTyping} workersFirst={false} placeholder="The airline or travel agent" />}
        <div className="mt-2"><Tick checked={mine} onChange={v => { setMine(v); if (v) setPayee(NOBODY) }}>I already paid it from my own money. Pay it back to me.</Tick></div>
      </Ask>
      <VatQuestion value={vat} onChange={setVat} total={amount} payeeIsVendor={!mine && !!payee.vendor_id} vendorTin={null} hasReceipt={!!receipt.url} paid={false} />
      <Ask label="Photo of the ticket or receipt">
        <FileUpload folder="expense-receipts" fileUrl={receipt.url} fileName={receipt.name} accept="image/*,application/pdf" label="Add a photo or PDF"
          onUpload={(url, name) => setReceipt({ url, name })} onClear={() => setReceipt({ url: null, name: null })} />
      </Ask>
    </KindForm>
  )
}
