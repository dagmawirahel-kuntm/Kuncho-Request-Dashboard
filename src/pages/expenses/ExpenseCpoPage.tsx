import { useDeferredValue, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useClients, useProjects } from '@/hooks/useLookups'
import { useCompanyProfile } from '@/lib/companyProfile'
import { submitted } from '@/lib/celebrate'
import { formatCurrency } from '@/lib/utils'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { DocumentFrame } from '@/components/documents/DocumentFrame'
import { Ask, Choices, fieldCls, KindForm } from '@/components/expenses/FormBits'
import { accountKey, bankAccounts, CPO_PURPOSES, PURPOSE_HINT, sameName, useCpoContracts, useCpoProjectClient, type CpoPurpose } from '@/lib/cpo'
import { buildBankLetterHtml, type BankLetter } from '@/lib/documents/bankLetter'
import type { ExpenseDraft } from '@/lib/expenseRouting'

const isPurpose = (v: string | null): v is CpoPurpose => CPO_PURPOSES.some(([k]) => k === v)
const today = () => new Date().toLocaleDateString('en-CA')

function addMonths(d: string, months: number) {
  const x = new Date(`${d}T00:00:00`)
  x.setMonth(x.getMonth() + months)
  return x.toLocaleDateString('en-CA')
}

/**
 * Asking the bank for a CPO to lodge as a guarantee (635). It is a payment
 * request like the others, approved and paid the same way, but its paper is a
 * letter to the bank, drafted beside the questions as they are answered.
 */
export default function ExpenseCpoPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const [params] = useSearchParams()
  const draft = ((useLocation().state as { draft?: ExpenseDraft } | null)?.draft) ?? {}
  const { data: projects = [] } = useProjects()
  const { data: profile } = useCompanyProfile()

  const asked = params.get('purpose')
  const [purpose, setPurpose] = useState<CpoPurpose>(isPurpose(asked) ? asked : params.get('opportunity_id') ? 'bid' : 'retention')
  const [project, setProject] = useState<string | null>(params.get('project_id') ?? draft.project_id ?? null)
  // Each of these is what was typed; undefined means the project's or contract's own answer stands.
  const [pickedContract, setContract] = useState<string>()
  const [typedBeneficiary, setBeneficiary] = useState<string>()
  const [typedRef, setRef] = useState<string>()
  const [typedPercent, setPercent] = useState<number | null>()
  const [typedAmount, setAmount] = useState<number | null | undefined>(draft.amount ?? undefined)
  const [typedDueBack, setDueBack] = useState<string>()
  const [neededBy, setNeededBy] = useState('')
  const [pickedAccount, setAccount] = useState<string>()
  const [collector, setCollector] = useState('')
  const [collectorId, setCollectorId] = useState('')
  const [enclosures, setEnclosures] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  const { data: contracts = [], isFetched } = useCpoContracts(project)
  const { data: projectClient = null, isFetched: clientFetched } = useCpoProjectClient(project)
  const { data: clients = [] } = useClients()
  // One contract is the one. Of several, the project's client's; the others (an event's sponsors) are picked by hand.
  const picked = pickedContract === undefined ? null : contracts.find(c => c.id === pickedContract) ?? null
  const contract = pickedContract !== undefined ? picked
    : contracts.length === 1 ? contracts[0] : contracts.find(c => projectClient && sameName(c.client_name, projectClient)) ?? null
  const accounts = bankAccounts(profile?.bank_accounts)
  const account = accounts.find(a => accountKey(a.account_number) === pickedAccount) ?? accounts[0] ?? null
  const projectName = (projects as { id: string; project_name: string | null }[]).find(p => p.id === project)?.project_name?.trim() ?? null

  // A CPO goes to the project's client, unless another client's contract was picked.
  const beneficiary = typedBeneficiary ?? (purpose === 'bid' ? null : picked?.client_name) ?? projectClient ?? contract?.client_name ?? ''
  const contractClient = purpose === 'bid' ? null : contract?.client_name ?? null
  // The names it could be instead of what the box says.
  const others = [projectClient && { name: projectClient, why: "the project's client" }, contractClient && !sameName(contractClient, projectClient) && { name: contractClient, why: 'on the contract' }]
    .filter((o): o is { name: string; why: string } => !!o && !sameName(o.name, beneficiary))
  const ref = typedRef ?? (purpose === 'bid' ? '' : contract?.contract_no ?? '')
  const percent = typedPercent !== undefined ? typedPercent : purpose === 'retention' && contract?.retention_percent ? contract.retention_percent : null
  const basis = purpose === 'bid' ? null : contract?.contract_value ?? null
  const worked = percent && basis ? Math.round(basis * percent) / 100 : null
  const amount = typedAmount !== undefined ? typedAmount : worked
  // The share is only said in the letter when the amount really is that share.
  const share = worked != null && amount === worked ? percent : null
  const dueBack = typedDueBack ?? (purpose === 'retention' && contract?.completion_date && contract.defects_period_months
    ? addMonths(contract.completion_date, contract.defects_period_months) : '')

  const missing: string[] = []
  if (!project && purpose !== 'bid' && purpose !== 'other') missing.push('pick the project')
  if (!beneficiary.trim()) missing.push('say which client the CPO is for')
  if (!amount) missing.push('enter the amount')
  if (dueBack && dueBack < today()) missing.push('the day it comes back is in the past')
  if (!account) missing.push('add a bank account to the company profile')

  const letter: BankLetter = {
    letterNo: null, date: today(), draft: true, purpose, project: projectName, beneficiary: beneficiary.trim() || null, amount: amount ?? null,
    contractRef: ref.trim() || null, contractDate: purpose === 'bid' ? null : contract?.signed_date ?? null, basisAmount: share ? basis : null, percent: share,
    neededBy: neededBy || null, dueBack: dueBack || null, bankName: account?.bank ?? null, bankBranch: account?.branch ?? null, accountNo: accountKey(account?.account_number),
    collectorName: collector.trim() || null, collectorIdNo: collectorId.trim() || null, note: note.trim() || null, enclosures: enclosures.trim() || null,
  }
  // As text, so the preview is only rebuilt when the words change.
  const shown = useDeferredValue(JSON.stringify(letter))
  // The profile is a dependency because the builder reads the letterhead from it.
  const html = useMemo(() => (profile ? buildBankLetterHtml(JSON.parse(shown) as BankLetter, null, null) : ''), [shown, profile])

  function pickProject(id: string | null) {
    setProject(id)
    setContract(undefined); setBeneficiary(undefined); setRef(undefined); setPercent(undefined); setDueBack(undefined)
    if (percent) setAmount(undefined)
  }

  async function save() {
    setSaving(true)
    const { data, error } = await supabase.rpc('request_cpo', { p: {
      purpose, project_id: project, contract_id: purpose === 'bid' ? null : contract?.id ?? null, beneficiary: letter.beneficiary, contract_ref: letter.contractRef,
      contract_date: letter.contractDate, basis_amount: letter.basisAmount, percent: letter.percent, amount, needed_by: letter.neededBy, due_back: letter.dueBack,
      bank_name: letter.bankName, bank_branch: letter.bankBranch, bank_account_no: letter.accountNo, collector_name: letter.collectorName, collector_id_no: letter.collectorIdNo,
      letter_note: letter.note, enclosures: letter.enclosures, opportunity_id: params.get('opportunity_id'),
    } })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { id: string; letter_no: string }
    for (const k of ['expenses', 'expense-approval-queue', 'cpo-bonds']) qc.invalidateQueries({ queryKey: [k] })
    submitted(toast, `${r.letter_no} sent for approval`, 'The letter can go to the bank once finance approves it')
    navigate(`/expenses/${r.id}`, { replace: true })
  }

  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,42rem)_minmax(0,1fr)] xl:items-start xl:gap-6">
      <KindForm title="CPO for a guarantee" lead="The bank holds our money in a CPO and the client keeps it as a guarantee. It comes back, so it never counts as a project cost."
        missing={missing} saving={saving} onSave={save} saveLabel="Ask for the CPO"
        aside={(
          <details className="mt-4 rounded-2xl border bg-white dark:border-slate-700 dark:bg-slate-800 xl:hidden">
            <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-700 dark:text-slate-200">See the letter to the bank</summary>
            <DocumentFrame html={html} title="Letter to the bank" className="h-[70vh]" />
          </details>
        )}>
        <Ask label="What is the CPO for?" hint={PURPOSE_HINT[purpose]}>
          <Choices value={purpose} onChange={setPurpose} options={CPO_PURPOSES} label="What is the CPO for?" />
        </Ask>

        <Ask label={<>For which project?{(purpose === 'bid' || purpose === 'other') && <span className="font-normal text-slate-500"> (if there is one yet)</span>}</>}>
          <SearchableSelect value={project} onChange={pickProject} placeholder="Pick the project"
            options={(projects as { id: string; project_name: string | null; is_internal: boolean | null }[]).filter(p => !p.is_internal || p.id === project).map(p => ({ id: p.id, label: p.project_name?.trim() || 'No name' }))} />
          {project && purpose !== 'bid' && isFetched && !contracts.length && (
            <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">No contract is recorded on this project. Type the contract number below.</p>
          )}
          {purpose !== 'bid' && contracts.length > 1 && (
            <div className="mt-2">
              <SearchableSelect value={contract?.id ?? null} placeholder={`Which of its ${contracts.length} contracts?`}
                onChange={id => { setContract(id ?? ''); setBeneficiary(undefined); setRef(undefined); setPercent(undefined); setDueBack(undefined) }}
                options={contracts.map(c => ({ id: c.id, label: c.client_name ?? 'No client', sub: [c.contract_no ?? 'No number', c.contract_value != null ? formatCurrency(c.contract_value) : null].filter(Boolean).join(' · ') }))} />
            </div>
          )}
        </Ask>

        <div className="grid gap-5 sm:grid-cols-2 sm:gap-3">
          <Ask label="Made out to the client">
            <input className={fieldCls} value={beneficiary} onChange={e => setBeneficiary(e.target.value)} list="cpo-clients" placeholder="The client's full legal name" aria-label="Made out to the client" />
            <datalist id="cpo-clients">{(clients as { id: string; client_name: string | null }[]).map(c => c.client_name && <option key={c.id} value={c.client_name.trim()} />)}</datalist>
            {others.map(o => (
              <button key={o.name} type="button" onClick={() => setBeneficiary(o.name)} className="mt-1.5 block text-left text-xs font-medium text-brand hover:underline">Use {o.name}, {o.why}</button>
            ))}
            {project && clientFetched && !projectClient && !contractClient && (
              <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">This project has no client yet. Type the name, or <Link to={`/projects/${project}`} className="underline">add the client to the project</Link>.</p>
            )}
          </Ask>
          <Ask label={purpose === 'bid' ? 'Tender number or name' : 'Contract number'}><input className={fieldCls} value={ref} onChange={e => setRef(e.target.value)} aria-label={purpose === 'bid' ? 'Tender number or name' : 'Contract number'} /></Ask>
        </div>

        <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3">
          {basis ? (
            <Ask label="% of contract">
              <FormattedNumberInput className={fieldCls} value={percent} onChange={n => { setPercent(n && n > 0 && n <= 100 ? n : null); setAmount(undefined) }} />
            </Ask>
          ) : null}
          <div className={basis ? '' : 'col-span-2'}>
            <Ask label="Amount, ETB"><FormattedNumberInput className={fieldCls} value={amount ?? null} onChange={n => setAmount(n ?? null)} /></Ask>
          </div>
          {basis ? <p className="col-span-2 -mt-1 text-xs text-slate-500 dark:text-slate-400">The contract is {formatCurrency(basis)}. Type the percent the contract asks for, or the amount itself.</p> : null}
        </div>

        <div className="grid gap-5 sm:grid-cols-2 sm:gap-3">
          <Ask label={<>Needed by <span className="font-normal text-slate-500">(optional)</span></>}><input type="date" className={fieldCls} value={neededBy} onChange={e => setNeededBy(e.target.value)} aria-label="Needed by" /></Ask>
          <Ask label="Comes back on"><input type="date" className={fieldCls} value={dueBack} onChange={e => setDueBack(e.target.value)} aria-label="Comes back on" /></Ask>
        </div>
        {!dueBack && <p className="!mt-2 text-xs text-slate-500 dark:text-slate-400">With a date, the CPO list shows when it is time to collect it.</p>}

        <Ask label="Which bank issues it?">
          <div role="radiogroup" aria-label="Which bank issues it?" className="space-y-2">
            {accounts.map(a => {
              const on = a === account
              return (
                <button key={a.account_number} type="button" role="radio" aria-checked={on} onClick={() => setAccount(accountKey(a.account_number)!)}
                  className={`block w-full rounded-xl border px-4 py-2.5 text-left ${on ? 'border-brand bg-brand/5 ring-1 ring-brand' : 'dark:border-slate-600'}`}>
                  <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{a.bank}</span>
                  <span className="block text-xs text-slate-500 dark:text-slate-400">{a.branch || 'No branch on the company profile'} · {a.account_number}</span>
                </button>
              )
            })}
          </div>
        </Ask>

        <div className="grid gap-5 sm:grid-cols-2 sm:gap-3">
          <Ask label="Who collects it from the bank?"><input className={fieldCls} value={collector} onChange={e => setCollector(e.target.value)} placeholder="Full name, as on the ID" aria-label="Who collects it from the bank?" /></Ask>
          <Ask label="Their ID number"><input className={fieldCls} value={collectorId} onChange={e => setCollectorId(e.target.value)} aria-label="Their ID number" /></Ask>
        </div>

        <Ask label={<>Papers sent with the letter <span className="font-normal text-slate-500">(one on each line)</span></>}>
          <textarea rows={2} className={fieldCls} value={enclosures} onChange={e => setEnclosures(e.target.value)} placeholder={'Copy of the contract\nThe client’s letter asking for the guarantee'} aria-label="Papers sent with the letter" />
        </Ask>
        <Ask label={<>Anything else the bank should know <span className="font-normal text-slate-500">(optional)</span></>}>
          <textarea rows={2} className={fieldCls} value={note} onChange={e => setNote(e.target.value)} aria-label="Anything else the bank should know" />
        </Ask>
      </KindForm>

      <aside className="sticky top-4 hidden overflow-hidden rounded-2xl border bg-white shadow-sm dark:border-slate-700 xl:block">
        <p className="border-b bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">The letter to the bank, as you fill it in</p>
        <DocumentFrame html={html} title="Letter to the bank" className="h-[calc(100vh-9rem)]" />
      </aside>
    </div>
  )
}
