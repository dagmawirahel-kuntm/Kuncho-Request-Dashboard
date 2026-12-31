import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Eye, Pencil, Undo2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useCompanyProfile, useCompanySignoff } from '@/lib/companyProfile'
import { formatCurrency, formatDate } from '@/lib/utils'
import { accountKey, bankAccounts, cpoState, letterOf, purposeLabel, useCpo } from '@/lib/cpo'
import { buildBankLetterHtml } from '@/lib/documents/bankLetter'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { DocumentActions } from '@/components/documents/DocumentActions'
import { DocumentFrame } from '@/components/documents/DocumentFrame'
import { Ask, fieldCls } from '@/components/expenses/FormBits'
import { Pill } from '@/components/record/Record'
import type { CpoBond, Expense } from '@/types/database'

const FINANCE = ['admin', 'finance', 'executive']
const btn = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'
const today = () => new Date().toLocaleDateString('en-CA')
const day = (d: string | null | undefined) => (d ? formatDate(d).split(' · ')[0] : null)

/** A CPO's payment request (635): what it guarantees, its letter to the bank, and its way back. */
export function CpoCard({ expense }: { expense: Expense }) {
  const { user, hasRole } = useAuth()
  const { data: b } = useCpo(expense.cpo_bond_id)
  const { data: profile } = useCompanyProfile()
  const { data: signoff } = useCompanySignoff()
  const [open, setOpen] = useState<null | 'letter' | 'edit' | 'number' | 'back'>(null)

  const approved = expense.approval_status === 'finance_approved'
  const letter = useMemo(() => (b?.letter_no ? letterOf(b, { draft: !approved, date: approved && expense.finance_approved_at ? expense.finance_approved_at : today() }) : null), [b, approved, expense.finance_approved_at])
  // The profile is a dependency because the builder reads the letterhead from it.
  const html = useMemo(() => (letter && profile && open === 'letter' ? buildBankLetterHtml(letter, approved ? signoff ?? null : null, null) : ''), [letter, profile, signoff, approved, open])
  if (!b) return null

  const finance = hasRole(...FINANCE as Parameters<typeof hasRole>)
  const state = cpoState(b, today())
  const canEdit = !!letter && (finance || (b.requested_by === user?.id && ['pending', 'rejected'].includes(expense.approval_status ?? '')))
  const withClient = (b.bond_status ?? '').toLowerCase() === 'active'
  const gaps = letter ? [!letter.accountNo && 'the account', !letter.bankBranch && 'the branch', !letter.collectorName && 'who collects it'].filter(Boolean) as string[] : []

  const facts: [string, React.ReactNode][] = [
    ['For', [purposeLabel(b.purpose), b.percent ? `${Number(b.percent)}% of the contract` : null].filter(Boolean).join(', ') || '—'],
    ['Project', b.project_id ? <Link to={`/projects/${b.project_id}`} className="text-brand hover:underline">{b.project}</Link> : b.project || '—'],
    ['Client', b.beneficiary || expense.vendors_name || '—'],
    ['Contract', [b.contract_ref, b.basis_amount ? formatCurrency(Number(b.basis_amount)) : null].filter(Boolean).join(' · ') || '—'],
    ['Bank', [b.bank_name, b.bank_branch, b.bank_account_no].filter(Boolean).join(' · ') || '—'],
    ['Needed by', day(b.needed_by) ?? 'No date'],
    b.returned_on ? ['Came back', day(b.returned_on)] : ['Comes back on', day(b.due_back) ?? 'No date'],
    ['CPO number', b.cpo_number || (withClient ? 'Not written down yet' : 'Given by the bank')],
  ]

  return (
    <section className="space-y-4 rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-slate-800 dark:text-slate-100">
            CPO for the client {b.letter_no && <span className="font-mono text-xs font-normal text-slate-500 dark:text-slate-400">{b.letter_no}</span>} <Pill tone={state.tone}>{state.label}</Pill>
          </h2>
          <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">This money comes back, so it is not counted in the project's cost.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {letter && <button type="button" className={btn} onClick={() => setOpen('letter')}><Eye className="h-4 w-4" /> See the letter</button>}
          {canEdit && <button type="button" className={btn} onClick={() => setOpen('edit')}><Pencil className="h-4 w-4" /> Change the letter</button>}
        </div>
      </div>

      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-slate-500 dark:text-slate-400">{k}</dt>
            <dd className="break-words text-sm font-medium text-slate-800 dark:text-slate-100">{v}</dd>
          </div>
        ))}
      </dl>

      {letter && (
        <div className="border-t pt-3 dark:border-slate-700">
          {approved ? (
            <>
              <p className="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">Send the letter to the bank</p>
              <div className="flex flex-wrap gap-2">
                <DocumentActions type="bank_letter" sourceId={b.id} number={b.letter_no ?? null} title="Letter to the bank" party={b.bank_name ?? null}
                  total={letter.amount} build={v => buildBankLetterHtml(letter, signoff ?? null, v)} />
              </div>
              {gaps.length > 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">The letter doesn't say {gaps.join(' or ')} yet.{canEdit ? ' Add it with “Change the letter”.' : ' Finance can add it.'}</p>}
            </>
          ) : (
            <p className="text-sm text-slate-600 dark:text-slate-300">{expense.approval_status === 'rejected' ? 'It was not approved, so no letter goes to the bank.' : 'The letter is a draft until finance approves this request. After that it can be printed here.'}</p>
          )}
        </div>
      )}

      {finance && withClient && b.letter_no && (
        <div className="flex flex-wrap items-center gap-2 border-t pt-3 dark:border-slate-700">
          <button type="button" className={btn} onClick={() => setOpen('number')}>{b.cpo_number ? 'Change the CPO number' : 'Write down the CPO number'}</button>
          <button type="button" className={btn} onClick={() => setOpen('back')}><Undo2 className="h-4 w-4" /> It came back</button>
        </div>
      )}
      {b.returned_on && (
        <p className="border-t pt-3 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-300">
          {b.return_note ? `${b.return_note}. ` : ''}When the bank credits the money, explain that line as “CPO money returned” in bank reconciliation.
        </p>
      )}

      {open === 'letter' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 sm:p-4" onMouseDown={e => { if (e.target === e.currentTarget) setOpen(null) }}>
          <div role="dialog" aria-modal="true" aria-label="Letter to the bank" className="flex h-full w-full max-w-4xl flex-col overflow-hidden bg-white shadow-2xl dark:bg-slate-800 sm:h-[92vh] sm:rounded-2xl">
            <div className="flex items-center justify-between border-b px-4 py-3 dark:border-slate-700">
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Letter to the bank{approved ? '' : ', draft'}</h3>
              <button type="button" className={btn} onClick={() => setOpen(null)}>Close</button>
            </div>
            <DocumentFrame html={html} title="Letter to the bank" className="min-h-0 flex-1" />
          </div>
        </div>
      )}
      {open === 'edit' && <EditLetter b={b} sent={['sent', 'paid'].includes(expense.payment_state ?? '')} onClose={() => setOpen(null)} />}
      {open === 'number' && <CpoNumber b={b} onClose={() => setOpen(null)} />}
      {open === 'back' && <CameBack b={b} onClose={() => setOpen(null)} />}
    </section>
  )
}

function useRun(onClose: () => void) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  async function run(fn: string, args: Record<string, unknown>, done: string) {
    setBusy(true)
    const { error } = await supabase.rpc(fn, args)
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    for (const k of ['cpo-bond', 'cpo-bonds', 'expense-detail', 'expenses']) qc.invalidateQueries({ queryKey: [k] })
    toast(done, 'success')
    onClose()
  }
  return { busy, run }
}

function EditLetter({ b, sent, onClose }: { b: CpoBond; sent: boolean; onClose: () => void }) {
  const { data: profile } = useCompanyProfile()
  const accounts = bankAccounts(profile?.bank_accounts)
  const { busy, run } = useRun(onClose)
  const [f, setF] = useState({
    beneficiary: b.beneficiary ?? '', needed_by: b.needed_by ?? '', due_back: b.due_back ?? '', bank_name: b.bank_name ?? '', bank_branch: b.bank_branch ?? '',
    bank_account_no: b.bank_account_no ?? '', collector_name: b.collector_name ?? '', collector_id_no: b.collector_id_no ?? '', letter_note: b.letter_note ?? '', enclosures: b.enclosures ?? '',
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF(x => ({ ...x, [k]: e.target.value }))
  function pick(no: string) {
    const a = accounts.find(x => accountKey(x.account_number) === no)
    setF(x => ({ ...x, bank_account_no: no, ...(a ? { bank_name: a.bank, bank_branch: a.branch ?? '' } : {}) }))
  }
  return (
    <ActionDialog title="Change the letter" description="The amount and what it is for stay as they were asked for." confirmLabel="Save" busy={busy} canConfirm={!!f.beneficiary.trim()}
      onClose={onClose} onConfirm={() => run('save_cpo_letter', { p_bond: b.id, p: f }, 'Letter changed')}>
      <Ask label="Made out to the client" hint={sent ? 'The bank already has it, so this stays.' : undefined}><input className={fieldCls} value={f.beneficiary} disabled={sent} onChange={set('beneficiary')} aria-label="Made out to the client" /></Ask>
      <Ask label="Bank account to debit">
        <select className={fieldCls} value={f.bank_account_no} onChange={e => pick(e.target.value)} aria-label="Bank account to debit">
          {!accounts.some(a => accountKey(a.account_number) === f.bank_account_no) && <option value={f.bank_account_no}>{f.bank_account_no || 'Pick the account'}</option>}
          {accounts.map(a => <option key={a.account_number} value={accountKey(a.account_number)!}>{a.bank} · {a.account_number}</option>)}
        </select>
      </Ask>
      <Ask label="Branch"><input className={fieldCls} value={f.bank_branch} onChange={set('bank_branch')} aria-label="Branch" /></Ask>
      <div className="grid grid-cols-2 gap-3">
        <Ask label="Needed by"><input type="date" className={fieldCls} value={f.needed_by} onChange={set('needed_by')} aria-label="Needed by" /></Ask>
        <Ask label="Comes back on"><input type="date" className={fieldCls} value={f.due_back} onChange={set('due_back')} aria-label="Comes back on" /></Ask>
        <Ask label="Who collects it"><input className={fieldCls} value={f.collector_name} onChange={set('collector_name')} aria-label="Who collects it" /></Ask>
        <Ask label="Their ID number"><input className={fieldCls} value={f.collector_id_no} onChange={set('collector_id_no')} aria-label="Their ID number" /></Ask>
      </div>
      <Ask label="Papers sent with the letter" hint="One on each line"><textarea rows={2} className={fieldCls} value={f.enclosures} onChange={set('enclosures')} aria-label="Papers sent with the letter" /></Ask>
      <Ask label="Anything else the bank should know"><textarea rows={2} className={fieldCls} value={f.letter_note} onChange={set('letter_note')} aria-label="Anything else the bank should know" /></Ask>
    </ActionDialog>
  )
}

function CpoNumber({ b, onClose }: { b: CpoBond; onClose: () => void }) {
  const { busy, run } = useRun(onClose)
  const [no, setNo] = useState(b.cpo_number ?? '')
  return (
    <ActionDialog title="CPO number" description="The number the bank printed on the CPO. It is how you find it again when it comes back." confirmLabel="Save" busy={busy} canConfirm={!!no.trim()}
      onClose={onClose} onConfirm={() => run('save_cpo_letter', { p_bond: b.id, p: { cpo_number: no } }, 'CPO number saved')}>
      <input className={fieldCls} value={no} onChange={e => setNo(e.target.value)} aria-label="CPO number" autoFocus />
    </ActionDialog>
  )
}

function CameBack({ b, onClose }: { b: CpoBond; onClose: () => void }) {
  const { busy, run } = useRun(onClose)
  const [on, setOn] = useState(today())
  const [note, setNote] = useState('')
  return (
    <ActionDialog title="The CPO came back" description={`${b.beneficiary ?? 'The client'} gave back the CPO of ${formatCurrency(Number(b.total_bond_amount ?? 0))}.`} confirmLabel="Record it" busy={busy} canConfirm={!!on}
      onClose={onClose} onConfirm={() => run('cpo_came_back', { p_bond: b.id, p_on: on, p_note: note.trim() || null }, 'Recorded. Return it to the bank to have the money credited')}>
      <Ask label="On which day?"><input type="date" className={fieldCls} value={on} max={today()} onChange={e => setOn(e.target.value)} aria-label="On which day?" /></Ask>
      <Ask label="Note"><input className={fieldCls} value={note} onChange={e => setNote(e.target.value)} placeholder="Who brought it, where it is now" aria-label="Note" /></Ask>
    </ActionDialog>
  )
}
