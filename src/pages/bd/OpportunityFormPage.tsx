import { useQuery, useQueryClient } from '@tanstack/react-query'
import { dropRecordCache } from '@/lib/queryCache'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { FormPage } from '@/components/shared/FormPage'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { TrainerHintBanner } from '@/components/shared/TrainerHintBanner'
import { resolveHint } from '@/lib/trainerHints'
import type { Opportunity, OpportunityInsert } from '@/types/database'
import { DEAL_OPEN_STAGES, DEPARTMENT_GUIDE, NATURES, SOURCES, STAGE_BY_VALUE, dealStage, isWon } from '@/lib/salesJourney'
import { useJobDepartments } from '@/lib/jobDepartments'
import { DealWonPanel } from './DealWonPanel'
import { useClients, useStaff } from '@/hooks/useLookups'
import { useToast } from '@/contexts/ToastContext'
import { FileText } from 'lucide-react'

const inputCls = 'w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-colors dark:bg-slate-900 dark:border-slate-600 dark:text-slate-100'
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const required = label.endsWith('*')
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-400">
        {required ? label.slice(0, -1).trim() : label}
        {required && <span className="text-brand"> *</span>}
      </label>
      {children}
    </div>
  )
}

export default function OpportunityFormPage() {
  const { id } = useParams<{ id: string }>()
  const isEdit = !!id
  const { data: record, isLoading } = useQuery({
    queryKey: ['opportunity', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('opportunities').select('*').eq('id', id).single()
      if (error) throw error
      return data as Opportunity
    },
    enabled: isEdit,
  })

  if (isEdit && isLoading) {
    return <FormPage title={isEdit ? 'Deal' : 'New enquiry'} backTo="/sales-hub" loading onSave={() => {}} />
  }

  return <OpportunityFormPageBody id={id} record={record} />
}

function OpportunityFormPageBody({ id, record }: { id?: string; record?: Opportunity }) {
  const isEdit = !!id
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const prefillClientId = searchParams.get('client_id')
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: clients = [] } = useClients()
  const { data: staff = [] } = useStaff()
  const { data: depts = [] } = useJobDepartments()
  const [showGuide, setShowGuide] = useState(false)
  const clientOptions = useMemo(() => clients.map((c: any) => ({ id: c.id, label: c.client_name })), [clients])
  const staffOptions = useMemo(() => staff.map((s: any) => ({ id: s.id, label: s.employee_name })), [staff])

  // Trainer hint: a proforma issued for this deal (proformas.opportunity_id,
  // migration 330), or failing that one for its client.
  const { data: hasProforma } = useQuery({
    queryKey: ['opportunity-has-proforma', record?.id, record?.client_id],
    queryFn: async () => {
      const q = supabase.from('proformas').select('id', { count: 'exact', head: true })
      const { count, error } = await (record!.client_id
        ? q.or(`opportunity_id.eq.${record!.id},client_id.eq.${record!.client_id}`)
        : q.eq('opportunity_id', record!.id))
      if (error) throw error
      return (count ?? 0) > 0
    },
    enabled: !!record,
  })
  const opportunityHint = useMemo(() => {
    if (!record) return null
    return resolveHint({
      entityType: 'opportunity',
      id: record.id,
      clientId: record.client_id,
      stage: record.stage,
      hasProforma: hasProforma ?? true,
    })
  }, [record, hasProforma])

  const [form, setForm] = useState<Partial<OpportunityInsert>>(
    record
      ? {
        title: record.title,
        client_id: record.client_id,
        prospect_name: record.prospect_name,
        estimated_value: record.estimated_value ?? undefined,
        stage: record.stage,
        owner_staff_id: record.owner_staff_id,
        expected_close_date: record.expected_close_date,
        notes: record.notes,
        source: record.source,
        brought_by_staff_id: record.brought_by_staff_id,
        referrer_name: record.referrer_name,
        lost_reason: record.lost_reason,
        next_step: record.next_step ?? null,
        next_step_due: record.next_step_due ?? null,
        win_chance: record.win_chance ?? null,
        nature: record.nature ?? null,
        lead_department_id: record.lead_department_id ?? null,
        support_department_ids: record.support_department_ids ?? [],
      }
      : { stage: 'enquiry', client_id: prefillClientId ?? undefined, support_department_ids: [] }
  )
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  function set(key: keyof OpportunityInsert, value: unknown) { setForm(f => ({ ...f, [key]: value })) }
  const won = isWon(record?.stage)
  function pickNature(v: string) {
    const code = NATURES.find(n => n.value === v)?.dept
    const dept = depts.find(d => d.code === code)
    setForm(f => ({ ...f, nature: (v || null) as OpportunityInsert['nature'], lead_department_id: dept?.id ?? f.lead_department_id ?? null }))
  }
  function toggleSupport(id: string) {
    setForm(f => {
      const cur = f.support_department_ids ?? []
      return { ...f, support_department_ids: cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id] }
    })
  }

  async function handleSave() {
    setError('')
    if (!form.title) { setError('Title is required'); return }
    if (!won && !form.nature && !form.lead_department_id) { setError('Pick the nature of the job, so it lands in the right department'); return }
    if (form.stage === 'lost' && !form.lost_reason?.trim()) { setError('Say why the deal was lost'); return }
    if (form.next_step_due && !form.next_step?.trim()) { setError('Say what the next step is for that date'); return }
    // A won deal's stage moves only through the Won and handover steps.
    const base: Partial<OpportunityInsert> = { ...form }
    if (won) delete base.stage
    const payload = form.stage === 'lost' ? base : { ...base, lost_reason: null }
    setSaving(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const op = isEdit ? supabase.from('opportunities').update(payload as any).eq('id', id!) : supabase.from('opportunities').insert([payload as any])
    const { error: err } = await op
    setSaving(false)
    if (err) { setError(err.message); toast(err.message, 'error'); return }
    dropRecordCache(qc, 'opportunity')
    qc.invalidateQueries({ queryKey: ['opportunities'] })
    toast(isEdit ? 'Deal updated' : 'Enquiry added', 'success')
    navigate('/sales-hub')
  }

  return (
    <FormPage title={isEdit ? 'Deal' : 'New enquiry'} backTo="/sales-hub" error={error} saving={saving} saveLabel={isEdit ? 'Save Changes' : 'Add enquiry'} onSave={handleSave}>
      {isEdit && <TrainerHintBanner entityType="opportunity" entityId={id!} hint={opportunityHint} />}
      {isEdit && record?.client_id && (
        // Build the quote from the catalog, a template or a BOQ (migration 337).
        <Link to={`/clients/${record.client_id}/proforma?opportunity_id=${id}`}
          className="flex items-center justify-between gap-2 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2 text-sm text-brand hover:bg-brand/10">
          <span className="flex items-center gap-2 font-medium"><FileText className="h-4 w-4" /> Generate a proforma for this deal</span>
          <span className="text-xs">from the catalog, a template or a BOQ →</span>
        </Link>
      )}
      {isEdit && record && <DealWonPanel deal={record} />}
      <Field label="Title *">
        <input type="text" className={inputCls} value={form.title ?? ''} onChange={e => set('title', e.target.value)} placeholder="e.g. XYZ Office Fit-Out" />
      </Field>
      <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">What kind of job, and who leads it</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Nature of the job *">
          <select className={inputCls} value={form.nature ?? ''} onChange={e => pickNature(e.target.value)}>
            <option value="">Pick one…</option>
            {NATURES.map(n => <option key={n.value} value={n.value}>{n.label}</option>)}
          </select>
        </Field>
        <Field label="Lead department">
          <select className={inputCls} value={form.lead_department_id ?? ''} onChange={e => set('lead_department_id', e.target.value || null)}>
            <option value="">Follows the nature</option>
            {depts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </Field>
      </div>
      <div>
        <p className="mb-1 text-xs font-medium text-slate-600 dark:text-slate-400">Also needs</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2">
          {depts.filter(d => d.id !== form.lead_department_id).map(d => (
            <label key={d.id} className="flex min-h-[32px] items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input type="checkbox" className="h-4 w-4" checked={(form.support_department_ids ?? []).includes(d.id)} onChange={() => toggleSupport(d.id)} /> {d.name}
            </label>
          ))}
        </div>
        <button type="button" className="mt-1 text-xs text-brand hover:underline" onClick={() => setShowGuide(g => !g)}>{showGuide ? 'Hide' : 'Not sure? Show'} the department guide</button>
        {showGuide && (
          <ol className="mt-2 space-y-1 rounded-md bg-slate-50 p-3 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
            {DEPARTMENT_GUIDE.map((g, i) => (
              <li key={g.q}>{i + 1}. {g.q} <span className="text-slate-400">({g.eg})</span> → <b>{depts.find(d => d.code === g.dept)?.name}</b></li>
            ))}
            <li className="pt-1 text-slate-500">The first yes is the lead. Other departments the job needs support it through their own work orders, at cost.</li>
          </ol>
        )}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Client">
          <SearchableSelect value={form.client_id ?? null} onChange={id => set('client_id', id)} options={clientOptions} placeholder="Select client…" />
        </Field>
        <Field label="Prospect Name">
          <input type="text" className={inputCls} value={form.prospect_name ?? ''} onChange={e => set('prospect_name', e.target.value)} placeholder="For leads without a client record yet" />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Estimated Value (ETB)">
          <input type="number" step="0.01" className={inputCls} value={form.estimated_value ?? ''} onChange={e => set('estimated_value', e.target.value ? parseFloat(e.target.value) : null)} />
        </Field>
        <Field label="Stage">
          {won
            ? <p className={`${inputCls} bg-slate-50 dark:bg-slate-800`}>{STAGE_BY_VALUE[record!.stage].label}</p>
            : (
              <select className={inputCls} value={dealStage(form.stage)} onChange={e => set('stage', e.target.value)}>
                {[...DEAL_OPEN_STAGES, 'lost' as const].map(v => <option key={v} value={v}>{STAGE_BY_VALUE[v].label}</option>)}
              </select>
            )}
        </Field>
      </div>
      {form.stage === 'lost' && (
        <Field label="Why was it lost? *">
          <input type="text" className={inputCls} value={form.lost_reason ?? ''} onChange={e => set('lost_reason', e.target.value)}
            placeholder="e.g. price, timing, went with another supplier" />
        </Field>
      )}

      <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">Where it came from</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Field label="Source">
          <select className={inputCls} value={form.source ?? ''} onChange={e => set('source', e.target.value || null)}>
            <option value="">—</option>
            {SOURCES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </Field>
        <Field label="Brought in by">
          <SearchableSelect value={form.brought_by_staff_id ?? null} onChange={id => set('brought_by_staff_id', id)} options={staffOptions} placeholder="Executive or staff…" />
        </Field>
        <Field label="Associate / referrer">
          <input type="text" className={inputCls} value={form.referrer_name ?? ''} onChange={e => set('referrer_name', e.target.value || null)}
            placeholder="Who outside Kuncho referred it" />
        </Field>
      </div>
      {form.source === 'tender' && (
        <p className="text-[11px] text-slate-500 dark:text-slate-400">A tender is bid with a CPO — record the bid bond under CPO Bonds and link it to this opportunity.</p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Owner">
          <SearchableSelect value={form.owner_staff_id ?? null} onChange={id => set('owner_staff_id', id)} options={staffOptions} placeholder="Select owner…" />
        </Field>
        <Field label="Expected Close Date">
          <input type="date" className={inputCls} value={form.expected_close_date ?? ''} onChange={e => set('expected_close_date', e.target.value || null)} />
        </Field>
      </div>
      {/* Migration 539: the hub chases the next step and weights the pipeline by the win chance. */}
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto] gap-3">
        <Field label="Next step">
          <input className={inputCls} placeholder="e.g. Send the revised proforma" value={form.next_step ?? ''} onChange={e => set('next_step', e.target.value || null)} />
        </Field>
        <Field label="By">
          <input type="date" className={inputCls} value={form.next_step_due ?? ''} onChange={e => set('next_step_due', e.target.value || null)} />
        </Field>
        <Field label="Win chance %">
          <input type="number" min={0} max={100} placeholder="Stage default" className={`${inputCls} w-32`} value={form.win_chance ?? ''} onChange={e => set('win_chance', e.target.value === '' ? null : Math.max(0, Math.min(100, parseInt(e.target.value, 10))))} />
        </Field>
      </div>
      <Field label="Notes">
        <textarea rows={2} className={inputCls} value={form.notes ?? ''} onChange={e => set('notes', e.target.value)} />
      </Field>
    </FormPage>
  )
}
