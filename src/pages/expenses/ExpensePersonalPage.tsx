import { useMemo, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { useStaffDirectory } from '@/hooks/useLookups'
import { submitted } from '@/lib/celebrate'
import { formatCurrency } from '@/lib/utils'
import { fromProjectChoice, projectChoice } from '@/lib/expenseQuality'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { FileUpload } from '@/components/shared/FileUpload'
import { ProjectOrOverheadSelect, VatQuestion } from '@/components/expenses/ExpenseFields'
import { PayeePicker } from '@/components/expenses/PayeePicker'
import { Ask, fieldCls, KindForm } from '@/components/expenses/FormBits'
import { NOBODY, payeePayload, type Payee, readsLike, useExpenseFormRules, type ExpenseDraft } from '@/lib/expenseRouting'

type Case = 'pay_back' | 'owner' | 'staff'

// Personal money (618): someone is paid back, an owner takes money out, or a
// staff member's own expense that comes back out of their salary.
export default function ExpensePersonalPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const { hasRole } = useAuth()
  const [params] = useSearchParams()
  const draft = ((useLocation().state as { draft?: ExpenseDraft } | null)?.draft) ?? {}
  const { data: rules } = useExpenseFormRules()
  const { data: me } = useMyStaffId()
  const finance = hasRole('admin', 'finance')
  const forOthers = hasRole('admin', 'finance', 'hr_officer')

  const [picked, setCase] = useState<Case | null>(null)
  const which: Case = picked ?? 'pay_back'
  const [what, setWhat] = useState(draft.what ?? '')
  const [amount, setAmount] = useState<number | null>(draft.amount ?? null)
  const [date, setDate] = useState(draft.date ?? new Date().toISOString().slice(0, 10))
  const [project, setProject] = useState<string | null>(params.get('project_id') ?? draft.project_id ?? null)
  const [overhead, setOverhead] = useState(false)
  const [vat, setVat] = useState<boolean | null>(null)
  const [receipt, setReceipt] = useState<{ url: string | null; name: string | null }>({ url: draft.receipt_url ?? null, name: draft.receipt_name ?? null })
  const [noReceipt, setNoReceipt] = useState('')
  const [staffId, setStaffId] = useState<string | null>(null)
  const [owner, setOwner] = useState<string | null>(null)
  const [payee, setPayee] = useState<Payee>({ ...NOBODY, vendor_id: draft.vendor_id ?? null })
  const [typing, setTyping] = useState(false)
  const [saving, setSaving] = useState(false)

  const { data: owners = [] } = useQuery({
    queryKey: ['company-owners'], enabled: !!rules?.sees_owner, staleTime: 600_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('company_owners')
      if (error) throw error
      return (data ?? []) as { id: string; name: string }[]
    },
  })
  const { data: staff = [] } = useStaffDirectory()
  const staffOptions = useMemo(() => (staff as { id: string; employee_name: string; role: string | null; employment_type: string | null }[])
    .filter(s => s.employment_type !== 'tier_2_casual').map(s => ({ id: s.id, label: s.employee_name, sub: s.role ?? undefined })), [staff])

  const person = staffId ?? me?.id ?? null
  const missing: string[] = []
  if (which === 'owner' && !owner) missing.push('say which owner it is for')
  if (which === 'staff' && !person) missing.push('say whose expense it is')
  if (what.trim().length < 4) missing.push(which === 'pay_back' ? 'say what you bought' : 'say what it is for')
  if (which === 'pay_back' && !project && !overhead) missing.push('pick the project')
  if (!amount) missing.push('enter the amount')
  if (which === 'pay_back' && !receipt.url && noReceipt.trim().length < 4) missing.push('add the receipt, or say why there is none')

  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('record_personal', { p: {
      case: which, what, amount, date,
      ...(which === 'pay_back' ? { project_id: project, is_overhead: overhead, receipt_url: receipt.url, receipt_name: receipt.name, no_receipt_why: receipt.url ? null : noReceipt, vat_included: vat, staff_id: finance ? staffId : null }
        : which === 'owner' ? { owner_id: owner, vendor_id: payee.vendor_id, payee_name: payeePayload(payee).payee_name, receipt_url: receipt.url, receipt_name: receipt.name }
        : { staff_id: person }),
    } })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { id?: string; code?: string; advance_id?: string }
    for (const k of ['expenses', 'expense-approval-queue', 'cash-advances']) qc.invalidateQueries({ queryKey: [k] })
    if (r.id) {
      submitted(toast, `${r.code} sent for approval`, which === 'pay_back' ? 'You are paid back once finance approves it' : 'Recorded as a withdrawal')
      navigate(`/expenses/${r.id}`, { replace: true })
    } else {
      submitted(toast, 'Advance asked for', 'It comes back out of the salary after it is approved and paid')
      navigate('/expenses', { replace: true })
    }
  }

  const cases: { k: Case; title: string; line: string; hide?: boolean }[] = [
    { k: 'pay_back', title: 'I paid for work myself', line: 'The company pays me back' },
    { k: 'owner', title: "An owner's own expense", line: 'Counted as a withdrawal, never as a project cost', hide: rules ? !rules.sees_owner : true },
    { k: 'staff', title: "A staff member's own expense", line: 'An advance, taken back from their salary' },
  ]
  const reads = which === 'pay_back' ? readsLike(what) : null

  return (
    <KindForm title="Personal" lead="Whose money is it?" missing={missing} saving={saving} onSave={save}
      saveLabel={which === 'pay_back' ? 'Ask to be paid back' : which === 'owner' ? 'Record the withdrawal' : 'Ask for the advance'}>
      <div role="radiogroup" aria-label="Whose money is it?" className="space-y-2">
        {cases.filter(c => !c.hide).map(c => (
          <button key={c.k} type="button" role="radio" aria-checked={which === c.k} onClick={() => setCase(c.k)}
            className={`block w-full rounded-xl border px-4 py-3 text-left ${which === c.k ? 'border-brand bg-brand/5 ring-1 ring-brand' : 'dark:border-slate-600'}`}>
            <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{c.title}</span>
            <span className="block text-xs text-slate-500">{c.line}</span>
          </button>
        ))}
      </div>

      {which === 'owner' && <Ask label="Which owner?"><SearchableSelect value={owner} onChange={setOwner} options={owners.map(o => ({ id: o.id, label: o.name }))} placeholder="Pick the owner" /></Ask>}
      {which === 'staff' && forOthers && <Ask label="Whose expense is it?"><SearchableSelect value={person} onChange={setStaffId} options={staffOptions} placeholder="Pick the staff member" /></Ask>}
      {which === 'pay_back' && finance && <Ask label={<>Who is paid back? <span className="font-normal text-slate-400">(you, if left empty)</span></>}><SearchableSelect value={staffId} onChange={setStaffId} options={staffOptions} placeholder="Me" /></Ask>}

      <Ask label={which === 'pay_back' ? 'What did you buy?' : 'What is it for?'}>
        <input className={fieldCls} value={what} onChange={e => setWhat(e.target.value)} placeholder={which === 'pay_back' ? 'Screws and tape for the site' : ''} aria-label="What is it for?" />
        {reads === 'labour' && (
          <p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
            If you paid a worker, <button type="button" className="font-semibold underline" onClick={() => navigate('/expenses/new/work', { state: { draft: { what, amount, date, project_id: project, receipt_url: receipt.url, receipt_name: receipt.name } } })}>use the work form</button> and tick “I already paid them”, so the job is known.
          </p>
        )}
      </Ask>
      {which === 'pay_back' && (
        <Ask label="For which project?">
          <ProjectOrOverheadSelect value={projectChoice(project, overhead)} onChange={v => { const c = fromProjectChoice(v); setProject(c.project_id); setOverhead(c.is_overhead) }} />
        </Ask>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Ask label="How much, ETB"><FormattedNumberInput className={fieldCls} value={amount} onChange={n => setAmount(n ?? null)} /></Ask>
        <Ask label="Date"><input type="date" className={fieldCls} value={date} onChange={e => setDate(e.target.value)} aria-label="Date" /></Ask>
      </div>
      {which === 'owner' && (
        <Ask label={<>Who does the company pay? <span className="font-normal text-slate-400">(the owner, if left empty)</span></>}>
          <PayeePicker value={payee} onChange={setPayee} typing={typing} onTyping={setTyping} workersFirst={false} placeholder="A shop or vendor" />
        </Ask>
      )}
      {which === 'pay_back' && <VatQuestion value={vat} onChange={setVat} total={amount} payeeIsVendor={false} vendorTin={null} hasReceipt={!!receipt.url} paid={false} />}
      {which !== 'staff' && (
        <Ask label={which === 'pay_back' ? 'Photo of the receipt' : <>Receipt <span className="font-normal text-slate-400">(optional)</span></>}>
          <FileUpload folder="expense-receipts" fileUrl={receipt.url} fileName={receipt.name} accept="image/*,application/pdf" label="Add a photo of the receipt"
            onUpload={(url, name) => setReceipt({ url, name })} onClear={() => setReceipt({ url: null, name: null })} />
          {which === 'pay_back' && !receipt.url && (
            <input className={`${fieldCls} mt-2`} value={noReceipt} onChange={e => setNoReceipt(e.target.value)} placeholder="No receipt? Say why" aria-label="Why there is no receipt" />
          )}
        </Ask>
      )}
      {which === 'owner' && <p className="text-xs text-slate-500">Owners' entries are seen only by finance and the owners.</p>}
      {which === 'staff' && amount ? <p className="text-xs text-slate-500">{formatCurrency(amount)} is paid out as an advance once it is approved, and payroll takes it back.</p> : null}
    </KindForm>
  )
}
