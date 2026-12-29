import { useQuery, useQueryClient } from '@tanstack/react-query'
import { dropRecordCache } from '@/lib/queryCache'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { FormPage } from '@/components/shared/FormPage'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FileUpload } from '@/components/shared/FileUpload'
import { TrainerHintBanner } from '@/components/shared/TrainerHintBanner'
import { resolveHint } from '@/lib/trainerHints'
import type { Contract, ContractInsert, Client, PaymentMilestone } from '@/types/database'
import { useClients, useProjects, useOpportunities } from '@/hooks/useLookups'
import { openProjectOptions, type PickerProject } from '@/lib/buckets'
import { useToast } from '@/contexts/ToastContext'
import { ContractShareBanner } from '@/components/projects/ContractShareBanner'
import { buildContractDocx, clientContractSpec, contractDocumentFileName } from '@/lib/generateContractDocument'
import { missingTerms, renderContractHtml } from '@/lib/documents/contractLayout'
import { DocumentActions } from '@/components/documents/DocumentActions'
import { useCompanyProfile, useCompanySignoff } from '@/lib/companyProfile'
import { AlertTriangle, FileCog, Plus, X } from 'lucide-react'
import { ContractPaymentPlan } from './ContractPaymentPlan'
import { ContractAddenda } from './ContractAddenda'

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

// A fresh name for each generated file, so an older copy is never overwritten.
const uploadPath = (folder: string, fileName: string) => `${folder}/${Date.now()}-${fileName}`

export default function ContractFormPage() {
  const { id } = useParams<{ id: string }>()
  const isEdit = !!id
  const { data: record, isLoading } = useQuery({
    queryKey: ['contract', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts').select('*').eq('id', id).single()
      if (error) throw error
      return data as Contract
    },
    enabled: isEdit,
  })

  if (isEdit && isLoading) {
    return <FormPage title={isEdit ? 'Edit Contract' : 'New Contract'} backTo="/contracts" loading onSave={() => {}} />
  }

  return <ContractFormPageBody id={id} record={record} />
}

function ContractFormPageBody({ id, record }: { id?: string; record?: Contract }) {
  const isEdit = !!id
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const prefillClientId = searchParams.get('client_id')
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: clients = [] } = useClients()
  const { data: projects = [] } = useProjects()
  const { data: opportunities = [] } = useOpportunities()
  const clientOptions = useMemo(() => clients.map((c: any) => ({ id: c.id, label: c.client_name })), [clients])
  const contractHint = useMemo(() => {
    if (!record) return null
    return resolveHint({ entityType: 'contract', id: record.id, clientId: record.client_id, status: record.status, projectId: record.project_id })
  }, [record])

  const [form, setForm] = useState<Partial<ContractInsert>>(
    record
      ? {
        contract_no: record.contract_no,
        client_id: record.client_id,
        project_id: record.project_id,
        opportunity_id: record.opportunity_id,
        contract_value: record.contract_value ?? undefined,
        signed_date: record.signed_date,
        scope_of_work: record.scope_of_work,
        completion_date: record.completion_date,
        payment_terms: record.payment_terms,
        wht_rate: record.wht_rate ?? undefined,
        retention_percent: record.retention_percent ?? undefined,
        status: record.status,
        document_url: record.document_url,
        document_name: record.document_name,
        notes: record.notes,
        wht_deduction_mode: record.wht_deduction_mode ?? 'per_payment',
        contract_value_includes_vat: record.contract_value_includes_vat ?? false,
        defects_period_months: record.defects_period_months,
        notice_period_days: record.notice_period_days,
      }
      : {
        status: 'draft', client_id: prefillClientId ?? undefined,
        wht_deduction_mode: 'per_payment', contract_value_includes_vat: false,
        // Kuncho's clients have not asked for retention (migration 330).
        retention_percent: 0,
        // The same 14 days the vendor agreement has always given.
        notice_period_days: 14,
      }
  )
  // Only the contract's own client's opportunities (or prospects not yet a
  // client): a contract under another client's opportunity drops out of the
  // deals list (migration 450 refuses it).
  const opportunityOptions = useMemo(() => (opportunities as { id: string; title: string; stage: string; client_id: string | null }[])
    .filter(o => !o.client_id || !form.client_id || o.client_id === form.client_id || o.id === form.opportunity_id)
    .map(o => ({ id: o.id, label: o.title, sub: o.stage })), [opportunities, form.client_id, form.opportunity_id])
  // Other opportunities this one contract also covers (603): same client,
  // each with its own project. The value and payment plan stay on this
  // contract and its main project.
  type Cover = { opportunity_id: string | null; project_id: string | null }
  const [covers, setCovers] = useState<Cover[] | null>(null)
  const { data: savedCovers = [] } = useQuery({
    queryKey: ['contract-covers', id],
    enabled: isEdit,
    queryFn: async () => {
      const { data, error } = await supabase.from('contract_covers').select('opportunity_id, project_id').eq('contract_id', id!)
      if (error) throw error
      return (data ?? []) as Cover[]
    },
  })
  const coverRows = covers ?? savedCovers
  const projectOptions = openProjectOptions(projects as PickerProject[], [form.project_id, ...coverRows.map(c => c.project_id)])
  // Opportunities already on a contract (as its main one, or covered by another): not offered.
  const { data: takenOpps = [] } = useQuery({
    queryKey: ['contract-opportunities-taken', id],
    queryFn: async () => {
      const [a, b] = await Promise.all([
        supabase.from('contracts').select('id, opportunity_id').not('opportunity_id', 'is', null),
        supabase.from('contract_covers').select('contract_id, opportunity_id'),
      ])
      if (a.error) throw a.error
      if (b.error) throw b.error
      return [
        ...((a.data ?? []) as { id: string; opportunity_id: string }[]).filter(r => r.id !== id).map(r => r.opportunity_id),
        ...((b.data ?? []) as { contract_id: string; opportunity_id: string }[]).filter(r => r.contract_id !== id).map(r => r.opportunity_id),
      ]
    },
  })
  const coverOptions = (current: string | null) => (opportunities as { id: string; title: string; stage: string; client_id: string | null }[])
    .filter(o => o.id === current || (!!form.client_id && o.client_id === form.client_id && o.id !== form.opportunity_id
      && !takenOpps.includes(o.id) && !coverRows.some(c => c.opportunity_id === o.id)))
    .map(o => ({ id: o.id, label: o.title, sub: o.stage }))
  const setCover = (i: number, patch: Partial<Cover>) => setCovers(coverRows.map((c, j) => (j === i ? { ...c, ...patch } : c)))

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [generating, setGenerating] = useState(false)

  function set(key: keyof ContractInsert, value: unknown) { setForm(f => ({ ...f, [key]: value })) }

  // Contract files live in the client's private folder (client-documents,
  // migration 330) as a storage path; a row still holding a full URL opens
  // it as a link.
  const clientFolder = `${form.client_id ?? 'unassigned'}/contracts`

  // Contract numbers already in use, so a clash shows up while typing
  // rather than as a failed save. Read-only to every signed-in user
  // (contracts_read), so this is the same list the person can already see
  // on the Contracts page — nothing is exposed that wasn't.
  const { data: takenNumbers = [] } = useQuery({
    queryKey: ['contract-numbers-taken', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts').select('id, contract_no').not('contract_no', 'is', null)
      if (error) throw error
      return (data as { id: string; contract_no: string }[])
        .filter(c => c.id !== id)
        .map(c => c.contract_no)
    },
  })
  const trimmedNo = (form.contract_no ?? '').trim()
  const isDuplicateNo = trimmedNo.length > 0
    && takenNumbers.some(n => n.toLowerCase() === trimmedNo.toLowerCase())

  // Full client record (not just the id) — needed to fill in the
  // generated document's client-details section.
  const { data: selectedClient } = useQuery({
    queryKey: ['client-for-contract-doc', form.client_id],
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('*').eq('id', form.client_id!).single()
      if (error) throw error
      return data as Client
    },
    enabled: !!form.client_id,
  })

  function assembleContractForDoc(): Contract | null {
    if (!id || !form.client_id) return null
    return {
      id, client_id: form.client_id,
      contract_no: form.contract_no ?? null,
      project_id: form.project_id ?? null,
      opportunity_id: form.opportunity_id ?? null,
      contract_value: form.contract_value ?? null,
      signed_date: form.signed_date ?? null,
      scope_of_work: form.scope_of_work ?? null,
      completion_date: form.completion_date ?? null,
      payment_terms: form.payment_terms ?? null,
      wht_rate: form.wht_rate ?? null,
      retention_percent: form.retention_percent ?? null,
      status: form.status ?? 'draft',
      document_url: form.document_url ?? null,
      document_name: form.document_name ?? null,
      notes: form.notes ?? null,
      wht_deduction_mode: form.wht_deduction_mode ?? 'per_payment',
      contract_value_includes_vat: form.contract_value_includes_vat ?? false,
      defects_period_months: form.defects_period_months ?? null,
      notice_period_days: form.notice_period_days ?? null,
      created_at: record?.created_at ?? '',
      updated_at: record?.updated_at ?? '',
    }
  }

  // The payment plan becomes Annex B (same cache as ContractPaymentPlan below).
  const { data: milestones = [] } = useQuery({
    queryKey: ['contract-milestones', id],
    enabled: isEdit,
    queryFn: async () => {
      const { data, error } = await supabase.from('payment_milestones').select('*').eq('contract_id', id!).order('sequence_number')
      if (error) throw error
      return data as PaymentMilestone[]
    },
  })
  const { data: signoff } = useCompanySignoff()
  // The letterhead and the Contractor's TIN come from the company profile:
  // loading it re-renders this page, and the contract is laid out again.
  useCompanyProfile()
  const contractForDoc = assembleContractForDoc()
  const spec = contractForDoc && selectedClient ? clientContractSpec(contractForDoc, selectedClient, milestones, signoff) : null
  const missing = spec ? missingTerms(spec) : []

  async function handleGenerateDocument() {
    if (!spec || !contractForDoc) { toast('Save the contract with a client selected first', 'error'); return }
    if (missing.length) { toast(`Fill in first: ${missing.join(', ')}`, 'error'); return }
    setGenerating(true)
    try {
      const blob = await buildContractDocx(spec)
      const fileName = contractDocumentFileName(contractForDoc)
      const path = uploadPath(clientFolder, fileName)
      const { error: upErr } = await supabase.storage.from('client-documents').upload(path, blob, {
        upsert: true,
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
      if (upErr) throw upErr
      set('document_url', path)
      set('document_name', fileName)
      // Attach it to the contract record immediately — not just the
      // in-progress form state — so it's saved even if the user
      // navigates away without pressing Save Changes.
      await supabase.from('contracts').update({ document_url: path, document_name: fileName }).eq('id', id!)
      qc.invalidateQueries({ queryKey: ['contract', id] })
      toast('Contract document generated and attached', 'success')
    } catch (err: any) {
      toast(err.message ?? 'Failed to generate document', 'error')
    } finally {
      setGenerating(false)
    }
  }

  async function handleSave() {
    setError('')
    if (!form.client_id) { setError('Client is required'); return }
    setSaving(true)
    // contract_no is UNIQUE and optional. A cleared input hands us '',
    // which is a real value to Postgres — so the first blank contract
    // would take '' and every later blank one would collide with it on
    // the unique index. NULL is the value that means "no number", and
    // Postgres lets any number of rows hold it.
    const contractNo = form.contract_no?.trim()
    const payload = { ...form, contract_no: contractNo ? contractNo : null }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const op = isEdit ? supabase.from('contracts').update(payload as any).eq('id', id!).select('id').single() : supabase.from('contracts').insert([payload as any]).select('id').single()
    const { data: savedRow, error: err0 } = await op
    let err = err0
    // The other opportunities it covers, once the contract itself is saved.
    if (!err && savedRow && (covers !== null || coverRows.length)) {
      const rows = coverRows.filter(c => c.opportunity_id && c.opportunity_id !== form.opportunity_id)
      const { error: covErr } = await supabase.rpc('set_contract_covers', { p_contract: (savedRow as { id: string }).id, p_rows: rows })
      if (covErr) err = covErr
    }
    setSaving(false)
    if (err) {
      // 23505 = unique_violation. Raw Postgres text ("duplicate key value
      // violates unique constraint contracts_contract_no_key") tells the
      // person nothing about what to do; name the number instead.
      const msg = err.code === '23505' && err.message.includes('contract_no')
        ? `Contract No. ${contractNo ? `"${contractNo}" ` : ''}is already used by another contract. Pick a different one.`
        : err.message
      setError(msg); toast(msg, 'error'); return
    }
    dropRecordCache(qc, 'contract', 'client-for-contract-doc')
    qc.invalidateQueries({ queryKey: ['contracts'] })
    qc.invalidateQueries({ queryKey: ['contract-covers'] })
    toast(isEdit ? 'Contract updated' : 'Contract created', 'success')
    navigate('/contracts')
  }

  return (
    <FormPage title={isEdit ? 'Edit Contract' : 'New Contract'} backTo="/contracts" error={error} saving={saving} saveLabel={isEdit ? 'Save Changes' : 'Add Contract'} onSave={handleSave}>
      {isEdit && <TrainerHintBanner entityType="contract" entityId={id!} hint={contractHint} />}
      {isEdit && record?.project_id && <ContractShareBanner contractId={id!} projectId={record.project_id} />}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Contract No.">
          <input type="text" className={inputCls} value={form.contract_no ?? ''} onChange={e => set('contract_no', e.target.value)} placeholder="e.g. KUN-2026-001" />
          {isDuplicateNo && (
            <p className="mt-1 text-xs font-medium text-red-600 dark:text-red-400">
              Already used by another contract — pick a different number.
            </p>
          )}
        </Field>
        <Field label="Status">
          <select className={inputCls} value={form.status ?? ''} onChange={e => set('status', e.target.value)}>
            <option value="draft">Draft</option>
            <option value="signed">Signed</option>
            <option value="active">Active</option>
            <option value="completed">Completed</option>
            <option value="terminated">Terminated</option>
          </select>
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Client *">
          <SearchableSelect value={form.client_id ?? null} onChange={id => set('client_id', id)} options={clientOptions} placeholder="Select client…" />
        </Field>
        <Field label="Project">
          <SearchableSelect value={form.project_id ?? null} onChange={id => set('project_id', id)} options={projectOptions} placeholder="Select project…" />
        </Field>
      </div>
      <Field label="Originating Opportunity">
        <SearchableSelect value={form.opportunity_id ?? null} onChange={id => set('opportunity_id', id)} options={opportunityOptions} placeholder="Only if this deal came from a logged opportunity…" />
      </Field>
      {(form.opportunity_id || coverRows.length > 0) && (
        <div className="rounded-lg border border-dashed px-3 py-2.5 dark:border-slate-600">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Also covers</p>
              <p className="text-[11px] text-slate-400">Other opportunities of this client signed under this one contract, each with its own project. The value and payment plan below are for the whole contract and stay on the main project.</p>
            </div>
            <button type="button" onClick={() => setCovers([...coverRows, { opportunity_id: null, project_id: null }])} disabled={!form.client_id}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-600 hover:border-brand hover:text-brand disabled:opacity-40 dark:border-slate-600 dark:text-slate-300">
              <Plus className="h-3.5 w-3.5" /> Add an opportunity
            </button>
          </div>
          {coverRows.map((c, i) => (
            <div key={i} className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
              <SearchableSelect value={c.opportunity_id} onChange={v => setCover(i, { opportunity_id: v })} options={coverOptions(c.opportunity_id)} placeholder="Opportunity…" />
              <SearchableSelect value={c.project_id} onChange={v => setCover(i, { project_id: v })} options={projectOptions.filter(p => p.id !== form.project_id)} placeholder="Its project…" />
              <button type="button" onClick={() => setCovers(coverRows.filter((_, j) => j !== i))} className="justify-self-start rounded p-1.5 text-slate-400 hover:text-red-600" aria-label="Remove"><X className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Contract Value (ETB)">
          <input type="number" step="0.01" className={inputCls} value={form.contract_value ?? ''} onChange={e => set('contract_value', e.target.value ? parseFloat(e.target.value) : null)} />
          {/* Payment milestones compute WHT and retention on the VAT-exclusive
              figure, so they need to know which one was typed here. Without
              this the column stayed false for every contract, and a
              VAT-inclusive value silently had both deductions taken on an
              amount 15% too high. */}
          <label className="flex items-center gap-2 mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 rounded border-slate-300 text-brand focus:ring-brand"
              checked={form.contract_value_includes_vat === true}
              onChange={e => set('contract_value_includes_vat', e.target.checked)}
            />
            This amount already includes 15% VAT
          </label>
          <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
            {form.contract_value_includes_vat
              ? 'Milestone WHT and retention will be computed on the value excluding VAT.'
              : 'Treated as VAT-exclusive — milestone WHT and retention use this figure directly.'}
          </p>
        </Field>
        <Field label="Signed Date">
          <input type="date" className={inputCls} value={form.signed_date ?? ''} onChange={e => set('signed_date', e.target.value || null)} />
        </Field>
      </div>
      <Field label="Scope of Work">
        <textarea rows={3} className={inputCls} value={form.scope_of_work ?? ''} onChange={e => set('scope_of_work', e.target.value)} placeholder="What the Contractor will deliver — labor, materials, fabrication, installation, etc." />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Target Completion Date">
          <input type="date" className={inputCls} value={form.completion_date ?? ''} onChange={e => set('completion_date', e.target.value || null)} />
        </Field>
      </div>
      <Field label="Payment Terms">
        <textarea rows={2} className={inputCls} value={form.payment_terms ?? ''} onChange={e => set('payment_terms', e.target.value)} placeholder="e.g. 30% advance, 40% on delivery, 30% on completion" />
      </Field>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="WHT Rate (%)">
          <input type="number" step="0.01" className={inputCls} value={form.wht_rate ?? ''} onChange={e => set('wht_rate', e.target.value ? parseFloat(e.target.value) : null)} placeholder="e.g. 3" />
        </Field>
        <Field label="Retention (%)">
          <input type="number" step="0.01" className={inputCls} value={form.retention_percent ?? ''} onChange={e => set('retention_percent', e.target.value ? parseFloat(e.target.value) : null)} />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Defects liability period (months)">
          <input type="number" min={0} max={120} step={1} className={inputCls} value={form.defects_period_months ?? ''}
            onChange={e => set('defects_period_months', e.target.value === '' ? null : Math.max(0, Math.round(Number(e.target.value))))} placeholder="e.g. 12 (0 = none)" />
        </Field>
        <Field label="Notice to terminate (days)">
          <input type="number" min={1} max={365} step={1} className={inputCls} value={form.notice_period_days ?? ''}
            onChange={e => set('notice_period_days', e.target.value === '' ? null : Math.max(1, Math.round(Number(e.target.value))))} placeholder="e.g. 14" />
        </Field>
      </div>
      <Field label="WHT Deduction on invoices">
        <div className="flex gap-2">
          {[
            { v: 'per_payment', label: 'On every payment', desc: 'Each qualifying invoice (≥20k) needs its own WHT receipt.' },
            { v: 'final_only',  label: 'On final payment',  desc: 'One WHT receipt, on the invoice marked final, for the whole contract.' },
          ].map(opt => (
            <label key={opt.v} className={`flex-1 cursor-pointer rounded-md border px-3 py-2 text-sm ${form.wht_deduction_mode === opt.v ? 'border-brand bg-brand/5 text-brand dark:bg-brand/10' : 'border-slate-200 text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
              <input type="radio" name="whtmode" className="sr-only" checked={form.wht_deduction_mode === opt.v} onChange={() => set('wht_deduction_mode', opt.v)} />
              <span className="block font-medium text-center">{opt.label}</span>
              <span className="block text-[10px] text-slate-400 mt-0.5 text-center">{opt.desc}</span>
            </label>
          ))}
        </div>
        {/* This setting decides when WHT receipts are collected against
            sales/invoices. It does not change payment milestone amounts —
            milestone WHT is a contract-level deduction spread across the
            plan, so both options produce identical milestone figures. Said
            here because the previous copy ("computed on the full contract
            value") read as though it set the amount. */}
        <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1.5">
          Affects when WHT receipts are collected on invoices. Payment milestone amounts are
          the same either way — milestone WHT is deducted from the contract as a whole and
          spread across the plan.
        </p>
      </Field>
      <Field label="Contract Document">
        {isEdit ? (
          <div className="space-y-3">
            {spec && missing.length > 0 && (
              <p className="flex items-start gap-1.5 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/50 dark:bg-amber-900/20 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-none" />
                <span>Fill in before printing, so nothing is left blank on the signed copy: <b>{missing.join(', ')}</b>.</span>
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleGenerateDocument}
                disabled={generating || !spec || missing.length > 0}
                className="flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand/90 disabled:opacity-50"
              >
                <FileCog className="h-3.5 w-3.5" /> {generating ? 'Generating…' : 'Generate Word Document'}
              </button>
              {spec && (
                <DocumentActions compact type="contract" sourceId={id!} number={form.contract_no?.trim() || null} title="Service Contract"
                  party={selectedClient?.client_name ?? null} partyEmail={selectedClient?.email} partyPhone={selectedClient?.phone_number}
                  total={form.contract_value ?? null} disabled={missing.length > 0}
                  build={verify => renderContractHtml(spec, verify)} />
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              Page one sums up the parties and key terms; the clauses are numbered, with a signature page and the scope and
              payment schedule as annexes. Printing files a copy with a QR code that shows it’s genuine — use “Save as PDF” in
              the print dialog, or print to paper for signing. The Word file is attached to this record.
            </p>
            <FileUpload
              bucket="client-documents"
              folder={clientFolder}
              privateBucket
              fileUrl={form.document_url ?? null}
              fileName={form.document_name ?? null}
              onUpload={(url, name) => { set('document_url', url); set('document_name', name) }}
              onClear={() => { set('document_url', null); set('document_name', null) }}
              accept=".doc,.docx,application/pdf"
              label="Or Upload a File"
            />
          </div>
        ) : (
          <p className="text-xs text-slate-400">Save the contract first to generate or attach a document.</p>
        )}
      </Field>
      <Field label="Payment Plan">
        {isEdit
          ? <ContractPaymentPlan contractId={id!} projectId={record?.project_id ?? null} status={record?.status} />
          : <p className="text-xs text-slate-400">Save the contract first, then set its advance, progress and final payments.</p>}
      </Field>
      {isEdit && record?.project_id && (
        <Field label="Addenda (variation orders)">
          <ContractAddenda projectId={record.project_id} />
        </Field>
      )}
      <Field label="Notes">
        <textarea rows={2} className={inputCls} value={form.notes ?? ''} onChange={e => set('notes', e.target.value)} />
      </Field>
    </FormPage>
  )
}
