// The Won step and what follows it (migration 630).
//   Open deal:  pick the proof (client PO, signed contract or the advance) and
//               the project (a new one, or this client's existing one for a
//               repeat event); deal_mark_won makes or links the project.
//   Won deal:   the proof, the project, the handover and the money track.
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2, Circle, Trophy } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import { PROOFS, PROOF_LABEL, isWon } from '@/lib/salesJourney'
import type { Opportunity, WonProof } from '@/types/database'

const inputCls = 'w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand focus:border-brand dark:bg-slate-900 dark:border-slate-600 dark:text-slate-100'
const btnPrimary = 'inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50'

function useClientChoices(clientId: string | null) {
  return useQuery({
    queryKey: ['deal-won-choices', clientId],
    enabled: !!clientId,
    queryFn: async () => {
      const [projects, contracts, sales] = await Promise.all([
        supabase.from('projects').select('id, project_name, active_for_year').eq('client_id', clientId!).order('created_at', { ascending: false }),
        supabase.from('contracts').select('id, contract_no, contract_value, status, project_id').eq('client_id', clientId!).in('status', ['signed', 'active', 'completed']),
        supabase.from('sales').select('id, invoice_number, amount, amount_received, payment_date, sales_status, project_id')
          .eq('client_id', clientId!).eq('is_archived', false).or('sales_status.eq.Paid,amount_received.gt.0').order('payment_date', { ascending: false }).limit(30),
      ])
      if (projects.error) throw projects.error
      if (contracts.error) throw contracts.error
      if (sales.error) throw sales.error
      return {
        projects: (projects.data ?? []) as { id: string; project_name: string; active_for_year: boolean }[],
        contracts: (contracts.data ?? []) as { id: string; contract_no: string | null; contract_value: number | null; status: string; project_id: string | null }[],
        sales: (sales.data ?? []) as { id: string; invoice_number: string | null; amount: number | null; amount_received: number | null; payment_date: string | null }[],
      }
    },
  })
}

/** The proof fields, shared by Mark won and Record the proof. */
function ProofFields({ proof, setProof, allowToFollow, po, setPo, contractId, setContractId, saleId, setSaleId, note, setNote, choices }: {
  proof: WonProof | ''; setProof: (p: WonProof) => void; allowToFollow: boolean
  po: { po_number: string; po_value: string; po_date: string }; setPo: (p: { po_number: string; po_value: string; po_date: string }) => void
  contractId: string; setContractId: (v: string) => void; saleId: string; setSaleId: (v: string) => void
  note: string; setNote: (v: string) => void
  choices: ReturnType<typeof useClientChoices>['data']
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Proof of the win">
        {PROOFS.filter(p => allowToFollow || p.value !== 'proof_to_follow').map(p => (
          <button key={p.value} type="button" role="radio" aria-checked={proof === p.value} onClick={() => setProof(p.value)}
            className={`rounded-full border px-3 py-1.5 text-sm ${proof === p.value ? 'border-brand bg-brand text-white' : 'text-slate-700 dark:border-slate-600 dark:text-slate-200'}`}>
            {p.label}
          </button>
        ))}
      </div>
      {proof === 'client_po' && (
        <div className="grid gap-2 sm:grid-cols-3">
          <input className={inputCls} placeholder="PO number *" value={po.po_number} onChange={e => setPo({ ...po, po_number: e.target.value })} />
          <input className={inputCls} type="number" placeholder="PO value (ETB)" value={po.po_value} onChange={e => setPo({ ...po, po_value: e.target.value })} />
          <input className={inputCls} type="date" aria-label="PO date" value={po.po_date} onChange={e => setPo({ ...po, po_date: e.target.value })} />
        </div>
      )}
      {proof === 'signed_contract' && (
        <select className={inputCls} value={contractId} onChange={e => setContractId(e.target.value)}>
          <option value="">Pick the signed contract…</option>
          {(choices?.contracts ?? []).map(c => <option key={c.id} value={c.id}>{c.contract_no ?? 'Contract'} · {formatCurrency(Number(c.contract_value ?? 0))} · {c.status}</option>)}
        </select>
      )}
      {proof === 'signed_contract' && !choices?.contracts.length && <p className="text-xs text-amber-600">This client has no signed contract yet. Mark the contract signed under Contracts first, or use another proof.</p>}
      {proof === 'advance_paid' && (
        <select className={inputCls} value={saleId} onChange={e => setSaleId(e.target.value)}>
          <option value="">Pick the advance payment…</option>
          {(choices?.sales ?? []).map(s => <option key={s.id} value={s.id}>{s.invoice_number ?? 'Invoice'} · {formatCurrency(Number(s.amount_received ?? s.amount ?? 0))}{s.payment_date ? ` · ${formatDate(s.payment_date)}` : ''}</option>)}
        </select>
      )}
      {proof === 'advance_paid' && !choices?.sales.length && <p className="text-xs text-amber-600">No payment from this client is recorded yet. Record it under Finance, or use another proof.</p>}
      {proof === 'proof_to_follow' && (
        <input className={inputCls} placeholder="Why the job starts before the proof *" value={note} onChange={e => setNote(e.target.value)} />
      )}
    </div>
  )
}

export function DealWonPanel({ deal }: { deal: Opportunity }) {
  const { role } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const won = isWon(deal.stage)
  const canSell = ['sales', 'admin', 'executive', 'finance'].includes(role ?? '')
  const isExec = role === 'admin' || role === 'executive'
  const { data: choices } = useClientChoices(deal.client_id)
  const [open, setOpen] = useState(false)
  const [proof, setProof] = useState<WonProof | ''>('')
  const [po, setPo] = useState({ po_number: '', po_value: '', po_date: '' })
  const [contractId, setContractId] = useState('')
  const [saleId, setSaleId] = useState('')
  const [note, setNote] = useState('')
  const [projectMode, setProjectMode] = useState<'new' | 'existing'>('new')
  const [projectId, setProjectId] = useState('')
  const [projectName, setProjectName] = useState(deal.title)
  const [busy, setBusy] = useState(false)

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['opportunity', deal.id] })
    qc.invalidateQueries({ queryKey: ['opportunities'] })
    qc.invalidateQueries({ queryKey: ['hub-deals'] })
    qc.invalidateQueries({ queryKey: ['deal-money', deal.project_id] })
  }

  function proofArgs() {
    return {
      p_contract_id: proof === 'signed_contract' ? contractId || null : null,
      p_sale_id: proof === 'advance_paid' ? saleId || null : null,
      p_po: proof === 'client_po' ? { ...po, po_value: po.po_value || null, po_date: po.po_date || null } : null,
    }
  }

  async function markWon() {
    if (!proof) { toast('Pick the proof of the win', 'error'); return }
    setBusy(true)
    const { data, error } = await supabase.rpc('deal_mark_won', {
      p_opportunity: deal.id, p_proof: proof,
      p_project_id: projectMode === 'existing' ? projectId || null : null,
      p_project_name: projectMode === 'new' ? projectName : null,
      p_note: proof === 'proof_to_follow' ? note : null,
      ...proofArgs(),
    })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    refresh()
    const { data: after } = await supabase.from('opportunities').select('advance_request_id').eq('id', deal.id).single()
    toast(after?.advance_request_id
      ? 'Won. The project is ready for its job owner, and the advance request is saved for finance to send.'
      : 'Won. The project is ready for its job owner.', 'success')
    navigate(`/projects/${data as string}`)
  }

  async function recordProof() {
    if (!proof || proof === 'proof_to_follow') { toast('Pick the proof that came in', 'error'); return }
    setBusy(true)
    const { error } = await supabase.rpc('deal_record_proof', { p_opportunity: deal.id, p_proof: proof, ...proofArgs() })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    setOpen(false); refresh(); toast('Proof recorded', 'success')
  }

  async function handOver() {
    setBusy(true)
    const { error } = await supabase.rpc('deal_hand_over', { p_opportunity: deal.id })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    refresh(); toast('Handed over to the job owner', 'success')
  }

  if (!deal.client_id) {
    return <p className="rounded-lg border border-dashed p-3 text-sm text-slate-500 dark:border-slate-600">Add the client to this deal before it can be won.</p>
  }

  if (!won) {
    if (deal.stage === 'lost' || !canSell) return null
    return (
      <div className="rounded-lg border border-green-300 bg-green-50/60 p-3 dark:border-green-800 dark:bg-green-900/10">
        {!open ? (
          <button type="button" className={btnPrimary} onClick={() => setOpen(true)}><Trophy className="h-4 w-4" /> Mark won</button>
        ) : (
          <div className="space-y-3">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">What proves the win? Any one is enough.</p>
            <ProofFields proof={proof} setProof={setProof} allowToFollow={isExec} po={po} setPo={setPo} contractId={contractId} setContractId={setContractId}
              saleId={saleId} setSaleId={setSaleId} note={note} setNote={setNote} choices={choices} />
            <div className="space-y-2">
              <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Which project?</p>
              <div className="flex flex-wrap gap-3 text-sm">
                <label className="flex items-center gap-2"><input type="radio" checked={projectMode === 'new'} onChange={() => setProjectMode('new')} /> A new project</label>
                <label className="flex items-center gap-2"><input type="radio" checked={projectMode === 'existing'} onChange={() => setProjectMode('existing')} disabled={!choices?.projects.length} /> This client&apos;s existing project (a repeat event)</label>
              </div>
              {projectMode === 'new'
                ? <input className={inputCls} value={projectName} onChange={e => setProjectName(e.target.value)} placeholder="Project name" />
                : (
                  <select className={inputCls} value={projectId} onChange={e => setProjectId(e.target.value)}>
                    <option value="">Pick the project…</option>
                    {(choices?.projects ?? []).map(p => <option key={p.id} value={p.id}>{p.project_name}{p.active_for_year ? '' : ' (closed)'}</option>)}
                  </select>
                )}
              <p className="text-xs text-slate-500 dark:text-slate-400">The project gets the client, the lead department, the deal owner as job owner, and the quote&apos;s value and lines as its baseline.</p>
            </div>
            <div className="flex gap-2">
              <button type="button" className={btnPrimary} disabled={busy} onClick={markWon}><Trophy className="h-4 w-4" /> {busy ? 'Saving…' : 'Mark won'}</button>
              <button type="button" className="rounded-lg border px-3 py-2 text-sm dark:border-slate-600" onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-3 rounded-lg border border-green-300 bg-green-50/60 p-3 dark:border-green-800 dark:bg-green-900/10">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="font-semibold text-green-800 dark:text-green-300">
          Won{deal.won_at ? ` on ${formatDate(deal.won_at)}` : ''}: {deal.won_proof ? PROOF_LABEL[deal.won_proof] : 'no proof recorded'}{deal.won_proof_note ? ` (${deal.won_proof_note})` : ''}
        </span>
        {deal.project_id && <Link to={`/projects/${deal.project_id}`} className="text-indigo-600 hover:underline dark:text-indigo-300">Open the project →</Link>}
      </div>
      {deal.stage === 'won' && deal.project_id && (
        <button type="button" className="rounded-lg border bg-white px-3 py-1.5 text-sm font-medium dark:border-slate-600 dark:bg-slate-800" disabled={busy} onClick={handOver}>
          Accept the handover (job owner)
        </button>
      )}
      {deal.stage === 'handed_over' && <p className="text-sm text-slate-600 dark:text-slate-300">Handed over{deal.handed_over_at ? ` on ${formatDate(deal.handed_over_at)}` : ''}.</p>}
      {(deal.won_proof === 'proof_to_follow' || !deal.won_proof) && canSell && (
        !open ? <button type="button" className="text-sm font-medium text-brand hover:underline" onClick={() => setOpen(true)}>Record the proof that came in</button> : (
          <div className="space-y-3">
            <ProofFields proof={proof} setProof={setProof} allowToFollow={false} po={po} setPo={setPo} contractId={contractId} setContractId={setContractId}
              saleId={saleId} setSaleId={setSaleId} note={note} setNote={setNote} choices={choices} />
            <button type="button" className={btnPrimary} disabled={busy} onClick={recordProof}>Save the proof</button>
          </div>
        )
      )}
      {deal.project_id && <MoneyTrack projectId={deal.project_id} clientId={deal.client_id} advanceRequestId={deal.advance_request_id ?? null} advanceNote={deal.advance_request_note ?? null} />}
    </div>
  )
}

/** Advance asked > advance in > final asked > paid in full, from the payment requests and invoices. */
function MoneyTrack({ projectId, clientId, advanceRequestId, advanceNote }: { projectId: string; clientId: string; advanceRequestId: string | null; advanceNote: string | null }) {
  const { data } = useQuery({
    queryKey: ['deal-money', projectId],
    queryFn: async () => {
      const [reqs, sales, proj, po] = await Promise.all([
        supabase.from('client_payment_requests').select('id, request_number, kind, status, amount').eq('project_id', projectId).neq('status', 'cancelled'),
        supabase.from('sales').select('amount, amount_received, sales_status').eq('project_id', projectId).eq('is_archived', false),
        supabase.from('projects').select('contract_value').eq('id', projectId).single(),
        supabase.from('v_project_po_balance').select('po_numbers, po_total, invoiced, left_to_bill').eq('project_id', projectId).maybeSingle(),
      ])
      return {
        reqs: (reqs.data ?? []) as { id: string; request_number: string | null; kind: string; status: string; amount: number }[],
        sales: (sales.data ?? []) as { amount: number | null; amount_received: number | null; sales_status: string | null }[],
        value: Number(proj.data?.contract_value ?? 0),
        po: po.data as { po_numbers: string; po_total: number; invoiced: number; left_to_bill: number } | null,
      }
    },
  })
  const steps = useMemo(() => {
    if (!data) return []
    const received = data.sales.reduce((s, r) => s + Number(r.amount_received ?? (r.sales_status === 'Paid' ? r.amount ?? 0 : 0)), 0)
    return [
      { label: 'Advance asked', done: data.reqs.some(r => r.kind === 'advance') },
      { label: 'Advance in', done: received > 0 },
      { label: 'Final asked', done: data.reqs.some(r => r.kind === 'final') },
      { label: 'Paid in full', done: data.value > 0 && received >= data.value, note: data.value ? `${formatCurrency(received)} of ${formatCurrency(data.value)}` : undefined },
    ]
  }, [data])
  if (!data) return null
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {steps.map(s => (
          <div key={s.label} className={`flex items-start gap-1.5 rounded-md border bg-white p-2 text-xs dark:border-slate-700 dark:bg-slate-800 ${s.done ? 'text-green-700 dark:text-green-300' : 'text-slate-500'}`}>
            {s.done ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span>{s.label}{s.note ? <span className="block text-slate-500">{s.note}</span> : null}</span>
          </div>
        ))}
      </div>
      {data.po && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          PO {data.po.po_numbers}: {formatCurrency(Number(data.po.invoiced))} invoiced of {formatCurrency(Number(data.po.po_total))}, {formatCurrency(Number(data.po.left_to_bill))} left to bill.
        </p>
      )}
      {(() => {
        const adv = data.reqs.find(r => r.id === advanceRequestId) ?? data.reqs.find(r => r.kind === 'advance')
        if (adv) return (
          <p className="text-xs text-slate-600 dark:text-slate-300">
            Advance request <Link to={`/clients/${clientId}/payment-request?request_id=${adv.id}`} className="font-medium text-brand hover:underline">{adv.request_number ?? 'open it'}</Link> for {formatCurrency(Number(adv.amount))}
            {adv.id === advanceRequestId ? ' was saved when the deal was won. Finance checks it and sends it to the client.' : '.'}
          </p>
        )
        return (
          <div className="space-y-0.5">
            {advanceNote && <p className="text-xs text-amber-700 dark:text-amber-300">No advance request was saved when the deal was won: {advanceNote}.</p>}
            <Link to={`/clients/${clientId}/payment-request`} className="inline-block text-xs font-medium text-brand hover:underline">Ask for the advance →</Link>
          </div>
        )
      })()}
    </div>
  )
}
