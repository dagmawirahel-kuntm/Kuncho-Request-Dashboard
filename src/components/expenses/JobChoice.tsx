import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, ClipboardList, Plus, Trash2, X } from 'lucide-react'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { useStaffDirectory } from '@/hooks/useLookups'
import { UNITS } from '@/lib/workOrders'
import { formatCurrency } from '@/lib/utils'
import { closestJobs, NO_JOB, qtyText, type JobAnswer, type JobPart, type NewJobPart, type PayJob, type PayJobs } from '@/lib/expenseRouting'

const inputCls = 'w-full rounded-lg border bg-white px-3 py-2 text-sm outline-none focus:border-brand focus:ring-2 focus:ring-brand/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'

/**
 * Which work order a payment is for, and which part of it. The open jobs slide
 * in from the side; with none that fits, the job is made here from what is
 * already typed (618).
 */
export function JobChoice({ data, work, quantity, unit, counted, value, onChange }: {
  data: PayJobs | undefined
  work: string
  /** What is being paid for now, when it is counted. */
  quantity: number | null
  unit: string
  counted: boolean
  value: JobAnswer
  onChange: (v: JobAnswer) => void
}) {
  const [open, setOpen] = useState(false)
  if (!data) return <p className="rounded-lg border border-dashed px-3 py-3 text-sm text-slate-500 dark:border-slate-600">Pick the project first. Its open jobs show here.</p>

  const job = data.jobs.find(j => j.id === value.jobId) ?? null
  const item = job?.items.find(i => i.id === value.itemId) ?? null
  const startNew = () => {
    setOpen(false)
    onChange({ ...NO_JOB, making: true, title: work.trim(), lead: data.manager_id,
      parts: [{ description: work.trim(), quantity: quantity, unit: unit || 'pcs' }] })
  }

  return (
    <div className="space-y-2">
      {value.making ? (
        <NewJob data={data} value={value} onChange={onChange} counted={counted} quantity={quantity}
          onCancel={() => onChange(NO_JOB)} />
      ) : job ? (
        <div className="rounded-xl border bg-white dark:border-slate-600 dark:bg-slate-900">
          <div className="flex items-start gap-3 px-3 py-2.5">
            <ClipboardList className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100"><span className="mr-1.5 font-mono text-xs text-slate-500">{job.code}</span>{job.title}</p>
              <p className="text-xs text-slate-500">{item ? item.description : job.items.length ? 'No part picked' : 'This job has no parts'}{job.crew ? ` · ${job.crew}` : ''}</p>
            </div>
            <button type="button" onClick={() => setOpen(true)} className="shrink-0 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">Change</button>
          </div>
          {item && <PartLimit item={item} canRaise={data.can_make} manager={data.manager} quantity={quantity} value={value} onChange={onChange} />}
        </div>
      ) : data.jobs.length ? (
        <button type="button" onClick={() => setOpen(true)}
          className="flex w-full items-center justify-between rounded-lg border border-brand/40 bg-brand/5 px-3 py-2.5 text-left text-sm font-medium text-brand hover:bg-brand/10">
          Pick the job
          <span className="text-xs font-normal text-slate-500 dark:text-slate-400">{data.jobs.length} open</span>
        </button>
      ) : data.can_make ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-800/40 dark:bg-amber-900/10">
          <p className="text-sm font-medium text-amber-900 dark:text-amber-200">This project has no open work order</p>
          <p className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">Make one now from what you've filled in. Nothing is typed twice.</p>
          <button type="button" onClick={startNew} className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-white"><Plus className="h-4 w-4" /> Make the work order</button>
        </div>
      ) : null}

      {!value.making && !job && !data.can_make && !data.internal && (
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
          {data.jobs.length ? 'Not in the list? Send it without one: ' : 'No open work order on this project yet. Send it anyway: '}
          <b>{data.manager ?? 'operations'}</b> is asked which job it was for, and finance approves it after that.
        </p>
      )}
      {!value.making && !job && data.internal && <p className="text-xs text-slate-500">This is the company's own cost, so a work order is not needed.</p>}

      {open && (
        <JobPanel jobs={closestJobs(data.jobs, work)} value={value} counted={counted} work={work}
          onClose={() => setOpen(false)}
          onUse={(jobId, itemId) => { setOpen(false); onChange({ ...NO_JOB, jobId, itemId }) }}
          onNew={data.can_make ? startNew : undefined} />
      )}
    </div>
  )
}

function PartLimit({ item, canRaise, manager, quantity, value, onChange }: {
  item: JobPart; canRaise: boolean; manager: string | null; quantity: number | null; value: JobAnswer; onChange: (v: JobAnswer) => void
}) {
  const unit = item.unit ?? ''
  if (item.quantity == null) {
    if (!quantity || !canRaise) return null
    return (
      <div className="space-y-1.5 border-t px-3 py-2.5 dark:border-slate-700">
        <label className="block text-xs font-medium text-slate-700 dark:text-slate-200" htmlFor="part-total">How much of “{item.description}” is there in all?</label>
        <div className="flex items-center gap-2">
          <div className="w-32"><FormattedNumberInput id="part-total" className={inputCls} value={value.itemTotal} onChange={n => onChange({ ...value, itemTotal: n ?? null })} /></div>
          <span className="text-sm text-slate-500">{unit}</span>
        </div>
        <p className="text-[11px] text-slate-500">Asked once. Later payments on this part are held to it.</p>
      </div>
    )
  }
  const after = item.paid + (quantity ?? 0)
  const over = after > item.quantity
  const pct = (n: number) => `${Math.min((n / item.quantity!) * 100, 100)}%`
  return (
    <div className="space-y-2 border-t px-3 py-2.5 dark:border-slate-700">
      <div className="relative h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700" aria-hidden>
        <div className={`absolute inset-y-0 left-0 ${over ? 'bg-red-400' : 'bg-brand/40'}`} style={{ width: pct(after) }} />
        <div className="absolute inset-y-0 left-0 bg-brand" style={{ width: pct(item.paid) }} />
      </div>
      <p className={`text-xs ${over ? 'font-medium text-red-600 dark:text-red-400' : 'text-slate-600 dark:text-slate-300'}`}>
        {over
          ? `${qtyText(after)} ${unit} would be paid for, and the job has ${qtyText(item.quantity)}.`
          : `${qtyText(after)} of ${qtyText(item.quantity)} ${unit} paid for${quantity ? ', with this one' : ' so far'}.`}
      </p>
      {over && (canRaise ? (
        <div className="grid gap-2 sm:grid-cols-[9rem_1fr]">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Raise it to</span>
            <FormattedNumberInput className={inputCls} value={value.raiseTo} onChange={n => onChange({ ...value, raiseTo: n ?? null })} placeholder={qtyText(after)} />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Why is there more?</span>
            <input className={inputCls} value={value.raiseReason} onChange={e => onChange({ ...value, raiseReason: e.target.value })} placeholder="The balcony was added" />
          </label>
        </div>
      ) : <p className="text-xs text-slate-500">If there is more work, {manager ?? 'the project manager'} raises the quantity on the job first.</p>)}
    </div>
  )
}

function JobPanel({ jobs, value, counted, work, onClose, onUse, onNew }: {
  jobs: PayJob[]; value: JobAnswer; counted: boolean; work: string
  onClose: () => void; onUse: (jobId: string, itemId: string | null) => void; onNew?: () => void
}) {
  const [at, setAt] = useState<string | null>(value.jobId ?? jobs[0]?.id ?? null)
  const [part, setPart] = useState<string | null>(value.itemId)
  const [find, setFind] = useState('')
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [onClose])
  const shown = find.trim()
    ? jobs.filter(j => `${j.code} ${j.title} ${j.crew ?? ''} ${j.items.map(i => i.description).join(' ')}`.toLowerCase().includes(find.trim().toLowerCase()))
    : jobs
  const job = jobs.find(j => j.id === at) ?? null
  const needsPart = counted && !!job?.items.length && !part

  return createPortal(
    <div className="fixed inset-0 z-50 flex flex-col justify-end bg-black/40 sm:flex-row sm:justify-end" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label="Which job is it for?"
        className="flex max-h-[88dvh] w-full flex-col rounded-t-2xl bg-white shadow-2xl animate-fade-in dark:bg-slate-800 sm:h-full sm:max-h-none sm:w-[26rem] sm:rounded-none">
        <div className="flex items-start justify-between gap-3 border-b px-4 py-3 dark:border-slate-700">
          <div>
            <h2 className="text-base font-semibold text-slate-800 dark:text-slate-100">Which job is it for?</h2>
            <p className="text-xs text-slate-500">{jobs.length} open {jobs.length === 1 ? 'job' : 'jobs'}{work.trim().length > 2 ? `. The closest to “${work.trim().slice(0, 40)}” is first.` : '.'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
        </div>
        {jobs.length > 6 && (
          <div className="border-b px-4 py-2 dark:border-slate-700">
            <input className={inputCls} value={find} onChange={e => setFind(e.target.value)} placeholder="Find a job, a part or a person" aria-label="Find a job" />
          </div>
        )}
        <div className="flex-1 space-y-2 overflow-y-auto p-3">
          {shown.map(j => {
            const on = j.id === at
            return (
              <div key={j.id} className={`rounded-xl border ${on ? 'border-brand ring-1 ring-brand' : 'dark:border-slate-600'}`}>
                <button type="button" onClick={() => { setAt(j.id); if (j.id !== at) setPart(null) }} aria-expanded={on} className="flex w-full items-start gap-2 px-3 py-2.5 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100"><span className="mr-1.5 font-mono text-xs font-normal text-slate-500">{j.code}</span>{j.title}</span>
                    <span className="block text-xs text-slate-500">{j.crew ? `Crew: ${j.crew}` : j.status === 'requested' ? 'Not started' : 'No crew named'}</span>
                  </span>
                  <ChevronDown className={`mt-1 h-4 w-4 shrink-0 text-slate-400 transition-transform ${on ? 'rotate-180' : ''}`} />
                </button>
                {on && (
                  <div className="space-y-1 border-t px-2 py-2 dark:border-slate-700">
                    {j.items.length === 0 ? <p className="px-1 text-xs text-slate-500">This job has no parts written on it.</p> : (
                      <>
                        <p className="px-1 text-xs font-medium text-slate-500">Which part of it?{counted ? '' : ' (if it was one)'}</p>
                        {j.items.map(i => (
                          <button key={i.id} type="button" onClick={() => setPart(part === i.id && !counted ? null : i.id)} aria-pressed={part === i.id}
                            className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm ${part === i.id ? 'bg-brand/10 text-brand' : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-700/50'}`}>
                            <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${part === i.id ? 'border-brand bg-brand text-white' : 'border-slate-300'}`}>{part === i.id && <Check className="h-3 w-3" />}</span>
                            <span className="min-w-0 flex-1">{i.description}</span>
                            <span className="shrink-0 text-xs text-slate-500">
                              {i.quantity == null ? 'No quantity yet' : i.paid ? `${qtyText(Math.max(i.quantity - i.paid, 0))} ${i.unit ?? ''} left` : `${qtyText(i.quantity)} ${i.unit ?? ''}`}
                            </span>
                          </button>
                        ))}
                      </>
                    )}
                    {j.confirmed_etb ? <p className="px-1 pt-1 text-[11px] text-slate-500">{formatCurrency(j.confirmed_etb)} of labour already on this job</p> : null}
                  </div>
                )}
              </div>
            )
          })}
          {!shown.length && <p className="py-6 text-center text-sm text-slate-500">No job matches “{find}”.</p>}
          {onNew && (
            <button type="button" onClick={onNew} className="flex w-full items-center gap-2 rounded-xl border border-dashed px-3 py-3 text-left text-sm font-medium text-slate-700 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-200">
              <Plus className="h-4 w-4" /> None of these, make a new work order
            </button>
          )}
        </div>
        <div className="border-t p-3 dark:border-slate-700">
          <button type="button" disabled={!job || needsPart} onClick={() => job && onUse(job.id, part)}
            className="w-full rounded-xl bg-brand px-4 py-3 text-sm font-semibold text-white disabled:opacity-50">
            {needsPart ? 'Pick the part first' : 'Use this job'}
          </button>
        </div>
      </div>
    </div>, document.body)
}

function NewJob({ data, value, onChange, counted, quantity, onCancel }: {
  data: PayJobs; value: JobAnswer; onChange: (v: JobAnswer) => void; counted: boolean; quantity: number | null; onCancel: () => void
}) {
  const { data: staff = [] } = useStaffDirectory()
  const leads = useMemo(() => (staff as { id: string; employee_name: string; role: string | null; employment_type: string | null }[])
    .filter(s => s.employment_type !== 'tier_2_casual').map(s => ({ id: s.id, label: s.employee_name, sub: s.role ?? undefined })), [staff])
  const set = (i: number, patch: Partial<NewJobPart>) => onChange({ ...value, parts: value.parts.map((p, k) => (k === i ? { ...p, ...patch } : p)) })
  const paid = value.parts[value.paying]
  return (
    <div className="space-y-3 rounded-xl border border-brand/40 bg-brand/5 p-3">
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">New work order</p>
        <button type="button" onClick={onCancel} className="text-xs font-medium text-slate-500 hover:underline">{data.jobs.length ? 'Pick an open one instead' : 'Cancel'}</button>
      </div>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">The job</span>
        <input className={inputCls} value={value.title} onChange={e => onChange({ ...value, title: e.target.value })} placeholder="Electrical works" />
      </label>
      <div>
        <p className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-300">What is done in it</p>
        <ul className="space-y-2">
          {value.parts.map((p, i) => (
            <li key={i} className="rounded-lg border bg-white p-2 dark:border-slate-600 dark:bg-slate-900">
              <div className="flex gap-2">
                <input className={`${inputCls} flex-1`} value={p.description} onChange={e => set(i, { description: e.target.value })} placeholder="Lights fitted" aria-label={`Part ${i + 1}`} />
                {value.parts.length > 1 && (
                  <button type="button" aria-label={`Remove part ${i + 1}`} className="px-1 text-slate-400 hover:text-red-500"
                    onClick={() => onChange({ ...value, parts: value.parts.filter((_, k) => k !== i), paying: value.paying === i ? 0 : value.paying - (i < value.paying ? 1 : 0) })}><Trash2 className="h-4 w-4" /></button>
                )}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <div className="w-24"><FormattedNumberInput className={inputCls} value={p.quantity} onChange={n => set(i, { quantity: n ?? null })} placeholder="In all" /></div>
                <div className="w-24 shrink-0"><select className={inputCls} value={p.unit} onChange={e => set(i, { unit: e.target.value })} aria-label="Unit">
                  {[...new Set([...UNITS, p.unit])].filter(Boolean).map(u => <option key={u}>{u}</option>)}
                </select></div>
                {value.parts.length > 1 && (
                  <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                    <input type="radio" checked={value.paying === i} onChange={() => onChange({ ...value, paying: i })} /> Paying for this one
                  </label>
                )}
              </div>
            </li>
          ))}
        </ul>
        <button type="button" onClick={() => onChange({ ...value, parts: [...value.parts, { description: '', quantity: null, unit: 'pcs' }] })}
          className="mt-2 inline-flex items-center gap-1 text-xs font-medium text-brand"><Plus className="h-3.5 w-3.5" /> Something else done in it</button>
        {counted && paid && quantity ? <p className="mt-1 text-xs text-slate-500">Write how much there is in all, not only what is paid now. Later payments are held to it.</p> : null}
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-300">Who runs it</p>
        <SearchableSelect value={value.lead} onChange={id => onChange({ ...value, lead: id })} options={leads} placeholder="Pick someone" />
      </div>
    </div>
  )
}
