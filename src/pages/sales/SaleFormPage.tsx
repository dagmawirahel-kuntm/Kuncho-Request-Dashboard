import { useQuery, useQueryClient } from '@tanstack/react-query'
import { dropRecordCache } from '@/lib/queryCache'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { autoMatchBankLines } from '@/lib/bankAutoMatch'
import { FormPage } from '@/components/shared/FormPage'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import type { Sale, SaleInsert } from '@/types/database'
import { useClients, useProjects, useAccounts, useUserProfiles } from '@/hooks/useLookups'
import { openProjectOptions, type PickerProject } from '@/lib/buckets'
import { useTaxPeriodLabel } from '@/hooks/useTaxPeriod'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { canApproveAsExecutive, canApproveAsFinance } from '@/lib/expenseAccess'
import { formatCurrency, formatDate } from '@/lib/utils'
import { Landmark } from 'lucide-react'

const inputCls = 'w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand focus:border-brand transition-colors'
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const required = label.endsWith('*')
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-slate-600">
        {required ? label.slice(0, -1).trim() : label}
        {required && <span className="text-brand"> *</span>}
      </label>
      {children}
    </div>
  )
}

// Money in that the statement shows and no sale accounts for (the bank
// audit, migration 440): the sale it was, recorded from its line.
type BankLinePrefill = {
  line_id: string; account_id: string; value_date: string; amount: number; direction: 'debit' | 'credit'
  reference_code: string | null; narration: string | null; transaction_type: string | null; reconciled_as: string | null
}

export default function SaleFormPage() {
  const { id } = useParams<{ id: string }>()
  const isEdit = !!id
  const [searchParams] = useSearchParams()
  const bankLineId = searchParams.get('bank_line')
  const { data: record, isLoading } = useQuery({
    queryKey: ['sale', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('sales').select('*').eq('id', id).single()
      if (error) throw error
      return data as Sale
    },
    enabled: isEdit,
  })
  const { data: bankLine, isLoading: lineLoading } = useQuery({
    queryKey: ['bank-line-for-sale', bankLineId],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_bank_line_status')
        .select('line_id, account_id, value_date, amount, direction, reference_code, narration, transaction_type, reconciled_as')
        .eq('line_id', bankLineId!).maybeSingle()
      if (error) throw error
      return data as BankLinePrefill | null
    },
    enabled: !isEdit && !!bankLineId,
  })

  if ((isEdit && isLoading) || (!isEdit && bankLineId && lineLoading)) {
    return <FormPage title={isEdit ? 'Edit Sale' : 'New Sale'} backTo="/sales" loading onSave={() => {}} />
  }

  return <SaleFormPageBody id={id} record={record} bankLine={bankLine?.direction === 'credit' ? bankLine : undefined} />
}

function SaleFormPageBody({ id, record, bankLine }: { id?: string; record?: Sale; bankLine?: BankLinePrefill }) {
  const isEdit = !!id
  const taxPeriodOf = useTaxPeriodLabel()
    const navigate = useNavigate()
    const [searchParams] = useSearchParams()
    const clientId = searchParams.get('client_id')
    const { role } = useAuth()
    const { toast } = useToast()
    const qc = useQueryClient()
    const { data: clients = [] } = useClients()
    const { data: projects = [] } = useProjects()
    const { data: accounts = [] } = useAccounts()
    const { data: userProfiles = [] } = useUserProfiles()
    const clientOptions = useMemo(() => clients.map((c: any) => ({ id: c.id, label: c.client_name, sub: c.phone_number ?? undefined })), [clients])
    const [formClientId, setFormClientId] = useState<string | null>(record?.client_id ?? clientId ?? null)
    const { data: clientContracts = [] } = useQuery({
      queryKey: ['contracts-for-client', formClientId],
      queryFn: async () => {
        const { data, error } = await supabase
          .from('contracts')
          .select('id, contract_no, wht_deduction_mode')
          .eq('client_id', formClientId!)
          .order('signed_date', { ascending: false, nullsFirst: false })
        if (error) throw error
        return data
      },
      enabled: !!formClientId,
    })
    const contractOptions = useMemo(() => clientContracts.map((c: any) => ({ id: c.id, label: c.contract_no ?? 'Untitled contract' })), [clientContracts])
    const accountOptions = useMemo(() => accounts.map((a: any) => ({ id: a.id, label: a.account_name })), [accounts])

    function profileName(userId: string | null) {
      if (!userId) return null
      return (userProfiles as any[]).find(p => p.id === userId)?.full_name ?? 'Unknown user'
    }

  const [form, setForm] = useState<Partial<SaleInsert>>(
    record
      ? {
        sales_description: record.sales_description,
        sales_status: record.sales_status,
        date: record.date,
        amount: record.amount ?? undefined,
        product_or_service: record.product_or_service,
        payment_method: record.payment_method,
        notes: record.notes,
        client_id: record.client_id,
        project_id: record.project_id,
        is_project_funded: record.is_project_funded,
        account_id: record.account_id,
        tax_summary_id: record.tax_summary_id,
        due_date: record.due_date,
        payment_date: record.payment_date,
        contract_id: record.contract_id,
        is_final_payment: record.is_final_payment,
      }
      : {
        sales_status: 'Draft', is_project_funded: true, client_id: clientId ?? undefined, is_final_payment: false,
        // From a project's "who pays" list: the project and the client's contract on it.
        project_id: searchParams.get('project_id') ?? undefined, contract_id: searchParams.get('contract_id') ?? undefined,
        // From a bank line: what came in, when, where and with which
        // reference. Saved, the line links to it and marks it paid.
        ...(bankLine ? {
          sales_status: 'Invoiced' as const,
          sales_description: (bankLine.narration ?? bankLine.transaction_type ?? '').trim().slice(0, 140),
          date: bankLine.value_date,
          amount: Number(bankLine.amount),
          account_id: bankLine.account_id,
          payment_method: 'Bank Transfer',
          bank_ref: bankLine.reference_code,
          notes: `Recorded from the bank statement: ${formatCurrency(Number(bankLine.amount))} received ${formatDate(bankLine.value_date)}`
            + `${bankLine.reference_code ? ` (${bankLine.reference_code})` : ''}${bankLine.narration ? ` — ${bankLine.narration}` : ''}.`,
        } : {}),
      }
  )
    const projectOptions = useMemo(() => openProjectOptions(projects as PickerProject[], form.project_id), [projects, form.project_id])
    const selectedContract = useMemo(() => clientContracts.find((c: any) => c.id === form.contract_id) ?? null, [clientContracts, form.contract_id])
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const [rejecting, setRejecting] = useState(false)
    const [rejectionReason, setRejectionReason] = useState('')

    function set(key: keyof SaleInsert, value: unknown) { setForm(f => ({ ...f, [key]: value })) }
    function setClient(newClientId: string | null) {
      setFormClientId(newClientId)
      setForm(f => ({ ...f, client_id: newClientId ?? undefined, contract_id: null, is_final_payment: false }))
    }

  const approvalStatus = record?.approval_status ?? 'pending'
  const showManagerActions = isEdit && approvalStatus === 'pending' && canApproveAsExecutive(role)
  const showFinanceActions = isEdit && approvalStatus === 'manager_approved' && canApproveAsFinance(role)
  const canResubmit = isEdit && approvalStatus === 'rejected' && (role === 'admin' || role === 'executive' || role === 'finance')

  async function handleApprovalTransition(nextStatus: string, extra: Record<string, unknown> = {}) {
    if (!id) return
    const { error: err } = await supabase.from('sales').update({ approval_status: nextStatus, ...extra }).eq('id', id)
    if (err) { toast(err.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['sale', id] })
    qc.invalidateQueries({ queryKey: ['sales'] })
    toast('Approval status updated', 'success')
    setRejecting(false)
    setRejectionReason('')
  }

  async function handleSave() {
    if (!form.sales_description?.trim()) { setError('Description is required'); return }
    setError(''); setSaving(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const op = isEdit ? supabase.from('sales').update(form as any).eq('id', id!) : supabase.from('sales').insert([form as any])
    const { error: err } = await op
    if (err) { setSaving(false); setError(err.message); toast(err.message, 'error'); return }
    // Recorded from a bank line: link the two now, by the line's reference.
    let linked = false
    if (!isEdit && bankLine) {
      linked = (await autoMatchBankLines({ accountId: bankLine.account_id }).catch(() => ({ matched: 0 }))).matched > 0
      for (const k of ['bank-audit-flags', 'bank-audit-accounts', 'bank-lines', 'bank-overview']) qc.invalidateQueries({ queryKey: [k] })
    }
    setSaving(false)
    dropRecordCache(qc, 'sale')
    qc.invalidateQueries({ queryKey: ['sales'] })
    toast(isEdit ? 'Sale updated' : bankLine ? (linked ? 'Sale recorded and matched to its bank line' : 'Sale recorded — match it to the line on the bank queue') : 'Sale created', 'success')
    navigate(bankLine ? '/bank-statement-import?tab=audit' : '/sales')
  }

  return (
    <FormPage title={isEdit ? 'Edit Sale' : 'New Sale'} backTo={bankLine ? '/bank-statement-import?tab=audit' : '/sales'} error={error} saving={saving} saveLabel={isEdit ? 'Save Changes' : 'Save Sale'} onSave={handleSave}>

      {bankLine && (
        <div className="flex items-start gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 dark:border-sky-800/40 dark:bg-sky-900/20">
          <Landmark className="mt-0.5 h-4 w-4 flex-shrink-0 text-sky-600 dark:text-sky-400" />
          <div className="min-w-0 flex-1">
            <p className="text-xs font-semibold text-sky-700 dark:text-sky-300">From money in that no sale accounts for</p>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              {formatCurrency(Number(bankLine.amount))} in on {formatDate(bankLine.value_date)}
              {bankLine.reference_code && <> · <span className="font-mono">{bankLine.reference_code}</span></>}
              {bankLine.narration && <span className="text-slate-400"> · {bankLine.narration}</span>}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              If the client withheld tax, enter the invoice amount — what they kept back is recorded when the line is matched. Pick the client and project.
            </p>
            {bankLine.reconciled_as && (
              <p className="mt-1 text-[11px] font-medium text-amber-700 dark:text-amber-400">This line has been reconciled since — check it isn’t recorded already.</p>
            )}
          </div>
        </div>
      )}

      {isEdit && (
        <div className="rounded-lg border bg-slate-50 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-semibold text-slate-400 uppercase tracking-wide">Invoice</p>
              <p className="font-mono text-base font-bold text-slate-800 dark:text-slate-100">{record?.invoice_number ?? '—'}</p>
            </div>
            <StatusBadge status={approvalStatus} />
          </div>
          {record?.manager_approved_by && (
            <p className="text-xs text-slate-500">Manager reviewed: {profileName(record.manager_approved_by)} on {formatDate(record.manager_approved_at)}</p>
          )}
          {record?.finance_approved_by && (
            <p className="text-xs text-slate-500">Finance approved: {profileName(record.finance_approved_by)} on {formatDate(record.finance_approved_at)}</p>
          )}
          {approvalStatus === 'rejected' && record?.rejection_reason && (
            <p className="text-xs text-red-600">Rejection reason: {record.rejection_reason}</p>
          )}
          {(showManagerActions || showFinanceActions) && !rejecting && (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => handleApprovalTransition(showFinanceActions ? 'finance_approved' : 'manager_approved')}
                className="rounded-md bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700"
              >
                {showFinanceActions ? 'Give Final Approval' : 'Approve'}
              </button>
              <button type="button" onClick={() => setRejecting(true)} className="rounded-md bg-red-50 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-100">
                Reject
              </button>
            </div>
          )}
          {(showManagerActions || showFinanceActions) && rejecting && (
            <div className="space-y-2">
              <textarea rows={2} className={inputCls} placeholder="Reason for rejection…" value={rejectionReason} onChange={e => setRejectionReason(e.target.value)} />
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={!rejectionReason.trim()}
                  onClick={() => handleApprovalTransition('rejected', { rejection_reason: rejectionReason.trim() })}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                >
                  Confirm Reject
                </button>
                <button type="button" onClick={() => { setRejecting(false); setRejectionReason('') }} className="rounded-md border px-3 py-1.5 text-xs hover:bg-slate-100">
                  Cancel
                </button>
              </div>
            </div>
          )}
          {canResubmit && (
            <button type="button" onClick={() => handleApprovalTransition('pending')} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand/90">
              Resubmit for Approval
            </button>
          )}
        </div>
      )}

      <Field label="Description *">
        <textarea rows={2} className={inputCls} value={form.sales_description ?? ''} onChange={e => set('sales_description', e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Date">
          <input type="date" className={inputCls} value={form.date ?? ''} onChange={e => set('date', e.target.value)} />
        </Field>
        {/* VAT-inclusive by decision (migration 156): output VAT is taken out
            of this figure, and WHT is tested on it with VAT removed (310). */}
        <Field label="Amount (ETB, incl. VAT)">
          <FormattedNumberInput className={inputCls} value={form.amount ?? null} onChange={n => set('amount', n ?? null)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Due Date">
          <input type="date" className={inputCls} value={form.due_date ?? ''} onChange={e => set('due_date', e.target.value || null)} />
        </Field>
        <Field label="Payment Date">
          <input type="date" className={inputCls} value={form.payment_date ?? ''} onChange={e => set('payment_date', e.target.value || null)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Status">
          <select className={inputCls} value={form.sales_status ?? ''} onChange={e => set('sales_status', e.target.value || null)}>
            <option value="">— Select —</option>
            <option>Draft</option><option>Invoiced</option><option>Paid</option><option>Refunded</option><option>Cancelled</option>
          </select>
        </Field>
        <Field label="Payment Method">
          <select className={inputCls} value={form.payment_method ?? ''} onChange={e => set('payment_method', e.target.value)}>
            <option value="">— Select —</option>
            <option>Cash</option><option>Bank Transfer</option><option>Check</option><option>Other</option>
          </select>
        </Field>
      </div>
      <Field label="Product / Service">
        <input type="text" className={inputCls} value={form.product_or_service ?? ''} onChange={e => set('product_or_service', e.target.value)} />
      </Field>
      <Field label="Client">
        <SearchableSelect value={form.client_id ?? null} onChange={setClient} options={clientOptions} placeholder="Select client…" />
      </Field>
      {formClientId && (
        <Field label="Contract">
          <SearchableSelect value={form.contract_id ?? null} onChange={id => set('contract_id', id)} options={contractOptions} placeholder="Select signed contract (optional)…" />
          {selectedContract && (
            <div className="mt-2 space-y-2">
              <p className="text-xs text-slate-500">
                WHT deduction mode: {selectedContract.wht_deduction_mode === 'final_only' ? 'On final payment only' : 'On every payment'}
              </p>
              {selectedContract.wht_deduction_mode === 'final_only' && (
                <label className="flex items-center gap-2 text-xs text-slate-500">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-300 text-brand focus:ring-brand"
                    checked={form.is_final_payment === true}
                    onChange={e => set('is_final_payment', e.target.checked)}
                  />
                  This is the final payment on this contract — withhold WHT now
                </label>
              )}
            </div>
          )}
        </Field>
      )}
      <Field label="Project">
        <SearchableSelect value={form.project_id ?? null} onChange={id => set('project_id', id)} options={projectOptions} placeholder="Select project…" />
        <label className="mt-2 flex items-center gap-2 text-xs text-slate-500">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-slate-300 text-brand focus:ring-brand"
            checked={form.is_project_funded === false}
            onChange={e => set('is_project_funded', !e.target.checked)}
          />
          This is an ad-hoc/retail sale — not expected to fund a specific project
        </label>
      </Field>
      <Field label="Received Through (Account)">
        <SearchableSelect value={form.account_id ?? null} onChange={id => set('account_id', id)} options={accountOptions} placeholder="Select account…" />
      </Field>
      {/* Was a "Tax Month" picker over tax_summary, which is empty and
          retired. The VAT return a sale belongs to follows from its date. */}
      <Field label="VAT return period">
        <p className="py-2 text-sm text-slate-600 dark:text-slate-300">{taxPeriodOf(form.date) ?? 'Set a date'}</p>
      </Field>
      <Field label="Notes">
        <textarea rows={2} className={inputCls} value={form.notes ?? ''} onChange={e => set('notes', e.target.value)} />
      </Field>
    </FormPage>
  )
}

