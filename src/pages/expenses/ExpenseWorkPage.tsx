import { useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useProjects } from '@/hooks/useLookups'
import { submitted } from '@/lib/celebrate'
import { formatCurrency, formatDate } from '@/lib/utils'
import { costPickerOptions, type PickerProject } from '@/lib/buckets'
import { priceLabel, useWorkTypePrices, useWorkTypes } from '@/lib/labourWork'
import { UNITS } from '@/lib/workOrders'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { FileUpload } from '@/components/shared/FileUpload'
import { JobChoice } from '@/components/expenses/JobChoice'
import { PayeePicker } from '@/components/expenses/PayeePicker'
import { Ask, Choices, fieldCls, KindForm, Tick } from '@/components/expenses/FormBits'
import { hasPayee, payeePayload, type Payee, jobPayload, jobProblem, NO_JOB, qtyText, useExpenseFormRules, useWorkPayHints, useWorkPayJobs, type ExpenseDraft, type JobAnswer } from '@/lib/expenseRouting'

type Basis = 'per_day' | 'per_volume' | 'fixed_price'

// Pay for someone's work (618): what, on which work order and part, who, and how
// the price was agreed. The amount is worked out, never typed next to it.
export default function ExpenseWorkPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [params] = useSearchParams()
  const draft = ((useLocation().state as { draft?: ExpenseDraft; moved?: boolean } | null)?.draft) ?? {}
  useExpenseFormRules()

  const [work, setWork] = useState(draft.what ?? '')
  const [project, setProject] = useState<string | null>(params.get('project_id') ?? draft.project_id ?? null)
  const [job, setJob] = useState<JobAnswer>({ ...NO_JOB, jobId: params.get('work_order'), itemId: params.get('item') })
  const [payee, setPayee] = useState<Payee>({ staff_id: draft.staff_id ?? null, vendor_id: draft.vendor_id ?? null, name: draft.staff_id || draft.vendor_id ? '' : draft.payee_name ?? '' })
  const [typing, setTyping] = useState(!draft.staff_id && !draft.vendor_id && !!draft.payee_name)
  const [basis, setBasis] = useState<Basis | null>(null)
  const [quantity, setQuantity] = useState<number | null>(null)
  const [unit, setUnit] = useState('m²')
  const [days, setDays] = useState<number | null>(null)
  const [people, setPeople] = useState<number | null>(1)
  const [rate, setRate] = useState<number | null>(null)
  const [amount, setAmount] = useState<number | null>(draft.amount ?? null)
  const [date, setDate] = useState(draft.date ?? new Date().toISOString().slice(0, 10))
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [mine, setMine] = useState(false)
  const [markDone, setMarkDone] = useState(true)
  const [finish, setFinish] = useState(false)
  const [notes, setNotes] = useState(draft.notes ?? '')
  const [receipt, setReceipt] = useState<{ url: string | null; name: string | null }>({ url: draft.receipt_url ?? null, name: draft.receipt_name ?? null })
  const [saving, setSaving] = useState(false)

  const { data: projects = [] } = useProjects()
  const projectOptions = useMemo(() => {
    const all = costPickerOptions(projects as PickerProject[], project)
    return [...all.filter(o => o.sub !== 'Company overhead'), ...all.filter(o => o.sub === 'Company overhead')]
  }, [projects, project])
  const { data: jobs } = useWorkPayJobs(project)
  const { data: types = [] } = useWorkTypes()
  const type = types.find(t => t.name.toLowerCase() === work.trim().toLowerCase()) ?? null
  const { data: prices = [] } = useWorkTypePrices(type?.id ?? null)
  const { data: hints } = useWorkPayHints({ project, staff: payee.staff_id, vendor: payee.vendor_id, name: payee.name, from: basis === 'per_day' ? from : null, to: basis === 'per_day' ? to : null })

  const picked = jobs?.jobs.find(j => j.id === job.jobId) ?? null
  const part = picked?.items.find(i => i.id === job.itemId) ?? null
  // The part's own unit wins: a part in m² is paid in m².
  const theUnit = (basis !== 'per_day' && part?.unit) || unit
  const qty = basis === 'per_day' ? null : quantity
  const total = basis === 'per_volume' ? (quantity && rate ? Math.round(quantity * rate * 100) / 100 : null)
    : basis === 'per_day' ? (days && rate ? Math.round(days * (people || 1) * rate * 100) / 100 : null) : amount
  const canFinish = !!jobs?.can_make && (!!picked || job.making)
  const canMark = !!qty && (!!part || (job.making && !!job.parts.length))

  const missing: string[] = []
  if (work.trim().length < 4) missing.push('say what work was done')
  if (!project) missing.push('pick the project')
  if (!hasPayee(payee)) missing.push('say who did the work')
  if (!basis) missing.push('say how the price was agreed')
  if (basis === 'per_volume' && !quantity) missing.push(`say how many ${theUnit} were done`)
  if (basis === 'per_day' && !days) missing.push('say how many days')
  if ((basis === 'per_volume' || basis === 'per_day') && !rate) missing.push(basis === 'per_day' ? 'give the price for a day' : `give the price for each ${theUnit}`)
  if (basis === 'fixed_price' && !amount) missing.push('give the price')
  const jp = project ? jobProblem(job, jobs, qty, basis === 'per_volume') : null
  if (project && !jobs) missing.push('wait for the jobs to load')
  if (jp) missing.push(jp.charAt(0).toLowerCase() + jp.slice(1))

  function pickProject(id: string | null) {
    if (id === project) return
    setProject(id); setJob(NO_JOB)
  }
  function chooseBasis(b: Basis) {
    setBasis(b)
    if (b === 'per_volume' && type?.unit) setUnit(type.unit)
  }

  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('pay_for_work', { p: {
      project_id: project, work: work.trim(), basis, quantity: qty, unit: qty ? theUnit : null, days, people, rate, amount, date,
      from_date: basis === 'per_day' ? from || null : null, to_date: basis === 'per_day' ? to || null : null,
      ...payeePayload(payee), paid_by_me: mine, mark_done: canMark && markDone, finish_job: canFinish && finish,
      notes, receipt_url: receipt.url, receipt_name: receipt.name, ...jobPayload(job),
    } })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { id: string; code: string; job: string | null; waits_for_job: boolean; manager: string | null }
    for (const k of ['expenses', 'expense-approval-queue', 'work-pay-jobs', 'work-orders', 'work-order-payments', 'work-order-items']) qc.invalidateQueries({ queryKey: [k] })
    submitted(toast, `${r.code} sent for approval`, r.waits_for_job
      ? `${r.manager ?? 'Operations'} is asked which job it was for first`
      : r.job ? `On work order ${r.job}` : 'Finance approves it next')
    navigate(`/expenses/${r.id}`, { replace: true })
  }

  return (
    <KindForm title="Pay for someone's work" missing={missing} saving={saving} saveLabel={total ? `Send ${formatCurrency(total)}` : 'Send for approval'} onSave={save}
      lead={draft.what && draft.amount ? 'We moved over what you had already filled in.' : 'With the job and the quantity, the next worker’s price can be compared with this one.'}>
      <Ask label="What was done?">
        <input className={fieldCls} list="work-types" value={work} onChange={e => setWork(e.target.value)} placeholder="Floor tiles laid in the lobby" aria-label="What was done?" />
        <datalist id="work-types">{types.map(t => <option key={t.id} value={t.name}>{t.name_am ?? ''}</option>)}</datalist>
        {prices.length > 0 && <p className="mt-1 text-xs text-slate-500">Last paid: {prices.slice(0, 3).map(p => `${priceLabel(p)} ${p.project_name?.trim() ?? ''}`).join(' · ')}</p>}
      </Ask>

      <Ask label="On which project?">
        <SearchableSelect value={project} onChange={pickProject} options={projectOptions} placeholder="Pick the project" />
      </Ask>

      <Ask label="For which work order?">
        <JobChoice data={project ? jobs : undefined} work={work} quantity={qty} unit={theUnit} counted={basis === 'per_volume'} value={job} onChange={setJob} />
        {picked && part && picked.confirmed_etb && part.done === 0 && picked.items.every(i => i.done === 0) ? (
          <p className="mt-2 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/40 dark:bg-amber-900/10 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{formatCurrency(picked.confirmed_etb)} of labour is already on this job, but nothing has been recorded as done. Check it before you send.</span>
          </p>
        ) : null}
      </Ask>

      <Ask label="Who did it?">
        <PayeePicker value={payee} onChange={setPayee} typing={typing} onTyping={setTyping} placeholder="Search workers, staff and vendors" />
        {!!hints?.others.length && (
          <div className="mt-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-xs text-violet-900 dark:border-violet-800/40 dark:bg-violet-900/20 dark:text-violet-200">
            <p className="font-semibold">Also asked for, not paid yet. Check it isn't the same work.</p>
            <ul className="mt-1 space-y-0.5">
              {hints.others.map(o => (
                <li key={o.id}><Link to={`/expenses/${o.id}`} target="_blank" className="font-medium underline">{o.project?.trim() ?? o.code}</Link> · {formatCurrency(o.amount)} · {o.what}, {formatDate(o.date)}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-2"><Tick checked={mine} onChange={setMine}>I already paid them from my own money. Pay it back to me.</Tick></div>
      </Ask>

      <Ask label="How was the price agreed?">
        <Choices<Basis> label="How was the price agreed?" value={basis} onChange={chooseBasis}
          options={[['per_volume', 'By quantity'], ['per_day', 'By the day'], ['fixed_price', 'One price for the job']]} />
      </Ask>

      {basis === 'per_volume' && (
        <div className="grid grid-cols-2 gap-3">
          <Ask label={`${part ? part.description : 'How many'}`}>
            <div className="flex items-center gap-2">
              <FormattedNumberInput className={fieldCls} value={quantity} onChange={n => setQuantity(n ?? null)} placeholder="120" />
              {part?.unit ? <span className="text-sm text-slate-500">{part.unit}</span> : (
                <div className="w-24 shrink-0"><select className={fieldCls} value={unit} onChange={e => setUnit(e.target.value)} aria-label="Unit">
                  {[...new Set([...UNITS, unit])].map(u => <option key={u}>{u}</option>)}
                </select></div>
              )}
            </div>
          </Ask>
          <Ask label={`ETB for each ${theUnit}`}><FormattedNumberInput className={fieldCls} value={rate} onChange={n => setRate(n ?? null)} /></Ask>
        </div>
      )}
      {basis === 'per_day' && (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-3">
            <Ask label="People"><FormattedNumberInput className={fieldCls} value={people} onChange={n => setPeople(n ?? null)} /></Ask>
            <Ask label="Days each"><FormattedNumberInput className={fieldCls} value={days} onChange={n => setDays(n ?? null)} /></Ask>
            <Ask label="ETB a day"><FormattedNumberInput className={fieldCls} value={rate} onChange={n => setRate(n ?? null)} /></Ask>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Ask label="First day"><input type="date" className={fieldCls} value={from} onChange={e => setFrom(e.target.value)} aria-label="First day" /></Ask>
            <Ask label="Last day"><input type="date" className={fieldCls} value={to} min={from || undefined} onChange={e => setTo(e.target.value)} aria-label="Last day" /></Ask>
          </div>
          {!!hints?.days_on_sheet && (
            <p className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/40 dark:bg-amber-900/10 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{hints.days_on_sheet} of these days {hints.days_on_sheet === 1 ? 'is' : 'are'} already on the site's day sheet, which pays them every week. Pay only days that are not on it.</span>
            </p>
          )}
        </div>
      )}
      {basis === 'fixed_price' && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Ask label="Price for it, ETB"><FormattedNumberInput className={fieldCls} value={amount} onChange={n => setAmount(n ?? null)} /></Ask>
          <Ask label={<>How much was done <span className="font-normal text-slate-400">(if it is counted)</span></>}>
            <div className="flex items-center gap-2">
              <FormattedNumberInput className={fieldCls} value={quantity} onChange={n => setQuantity(n ?? null)} />
              {part?.unit ? <span className="text-sm text-slate-500">{part.unit}</span> : (
                <div className="w-24 shrink-0"><select className={fieldCls} value={unit} onChange={e => setUnit(e.target.value)} aria-label="Unit">
                  {[...new Set([...UNITS, unit])].map(u => <option key={u}>{u}</option>)}
                </select></div>
              )}
            </div>
          </Ask>
        </div>
      )}

      {total != null && (
        <div className="rounded-xl bg-slate-50 px-4 py-3 dark:bg-slate-900/40">
          <p className="text-xs text-slate-500">To pay</p>
          <p className="text-2xl font-bold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(total)}</p>
          {basis === 'fixed_price' && quantity && amount ? <p className="text-xs text-slate-500">{formatCurrency(amount / quantity)} for each {theUnit}</p> : null}
          {draft.amount && Math.abs(draft.amount - total) > 0.5 && basis !== 'fixed_price' ? <p className="text-xs text-amber-700 dark:text-amber-400">You typed {formatCurrency(draft.amount)} before.</p> : null}
        </div>
      )}

      {(canMark || canFinish) && (
        <div className="space-y-2">
          {canMark && <Tick checked={markDone} onChange={setMarkDone}>Also mark {qtyText(quantity)} {theUnit} as done on the job when this is approved, so its progress matches</Tick>}
          {canFinish && <Tick checked={finish} onChange={setFinish}>The whole job is finished: close it when this is approved</Tick>}
        </div>
      )}

      <Ask label={<>Photo of the work or the paper <span className="font-normal text-slate-400">(optional)</span></>}>
        <FileUpload folder="expense-receipts" fileUrl={receipt.url} fileName={receipt.name} accept="image/*,application/pdf" label="Add a photo"
          onUpload={(url, name) => setReceipt({ url, name })} onClear={() => setReceipt({ url: null, name: null })} />
      </Ask>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[10rem_1fr]">
        <Ask label="Date"><input type="date" className={fieldCls} value={date} onChange={e => setDate(e.target.value)} aria-label="Date" /></Ask>
        <Ask label={<>Note <span className="font-normal text-slate-400">(optional)</span></>}><input className={fieldCls} value={notes} onChange={e => setNotes(e.target.value)} aria-label="Note" /></Ask>
      </div>
    </KindForm>
  )
}
