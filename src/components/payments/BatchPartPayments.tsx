import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Banknote, CheckCircle2, Landmark, RotateCcw, SplitSquareHorizontal, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { MarkPaidModal } from '@/components/payments/MarkPaidModal'
import { payResultText, type PayResult } from '@/lib/payments'
import type { BatchProgress } from '@/lib/batchParts'
import { PaymentRequestActions } from '@/components/shared/PaymentRequestActions'
import type { LaborPaymentRequestInput } from '@/lib/laborPaymentRequestDocument'

type PrDoc = Omit<LaborPaymentRequestInput, 'documentCode' | 'status' | 'revision'>
type Share = { batch_part_id: string; expense_id: string; amount_etb: number; wht_etb: number }

// Paying a batch in parts (581): an amount now, the rest later. The amount
// is shared over the batch's bills by what each still has to pay, so each
// bill carries a part of its own and the books, withholding and VAT work as
// for any bill paid in parts.

type PartRow = {
  id: string; seq: number; amount_etb: number; payment_method: 'batch_wire' | 'cash'; account_id: string | null
  account_name: string | null; disbursed_by_name: string | null; bank_ref: string | null; paid_date: string | null
  note: string | null; created_at: string; created_by_name: string | null; cancelled_at: string | null
  bills: number; bills_paid: number; cash_etb: number; wht_etb: number; state: 'sent' | 'paid' | 'cancelled'; on_statement: boolean
}

type Left = { expense_id: string; expense_code: string | null; cash_left: number; approved: boolean }

const money = (n: number) => formatCurrency(Math.round(n * 100) / 100)

export function BatchPartPayments({ batchId, code, progress, canPay, blockedReason, payerOptions, accountOptions, defaultMethod, defaultAccountId, baseDocument }: {
  batchId: string
  code: string
  progress: BatchProgress | null | undefined
  /** admin or finance */
  canPay: boolean
  /** Why a part can't be paid now (not approved, dissolved, paid whole…). */
  blockedReason: string | null
  payerOptions: { id: string; label: string }[]
  accountOptions: { id: string; label: string; sub?: string }[]
  defaultMethod: string | null
  defaultAccountId: string | null
  /** The whole batch's Payment Request document; each part payment's own
   *  request (583) is this, narrowed to the bills' shares in that payment. */
  baseDocument?: PrDoc | null
}) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [marking, setMarking] = useState<PartRow | null>(null)
  const [busy, setBusy] = useState(false)

  const { data: parts = [] } = useQuery({
    queryKey: ['batch-payment-parts', batchId],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_batch_payment_parts').select('*').eq('batch_payment_id', batchId).order('seq')
      if (error) throw error
      return data as PartRow[]
    },
  })

  // Each bill's share in each part payment, and the parts' issued requests.
  const partIds = parts.map(p => p.id)
  const { data: shares = [] } = useQuery({
    queryKey: ['batch-part-shares', batchId, partIds.join(',')],
    enabled: partIds.length > 0 && !!baseDocument,
    queryFn: async () => {
      const { data, error } = await supabase.from('expense_payments')
        .select('batch_part_id, expense_id, amount_etb, wht_etb').in('batch_part_id', partIds)
      if (error) throw error
      return (data ?? []) as Share[]
    },
  })
  const { data: prqCodes = new Map<string, string>() } = useQuery({
    queryKey: ['batch-part-prq', batchId],
    enabled: partIds.length > 0 && !!baseDocument,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_payment_requests').select('batch_part_id, request_code')
        .eq('batch_payment_id', batchId).eq('status', 'issued').not('batch_part_id', 'is', null)
      if (error) throw error
      return new Map((data ?? []).map(r => [r.batch_part_id as string, r.request_code as string]))
    },
  })

  /** A part payment's Payment Request: the batch's document with every line
   *  narrowed to its bill's share in this payment, and the payments on the
   *  batch with the balance left after this one. */
  const partDocument = (p: PartRow): PrDoc | null => {
    if (!baseDocument) return null
    const mine = shares.filter(s => s.batch_part_id === p.id)
    if (!mine.length) return null
    const gross = new Map(mine.map(s => [s.expense_id, Number(s.amount_etb)]))
    const billAmount = new Map(baseDocument.drafts.map(d => [d.id, Number(d.amount ?? 0)]))
    const factor = (expenseId: string) => {
      const whole = billAmount.get(expenseId) ?? 0
      return whole > 0 ? (gross.get(expenseId) ?? 0) / whole : 0
    }
    const r2 = (n: number) => Math.round(n * 100) / 100
    const partGross = (q: PartRow) => Number(q.cash_etb) + Number(q.wht_etb)
    const thisGross = r2(mine.reduce((s, x) => s + Number(x.amount_etb), 0))
    const wht = r2(mine.reduce((s, x) => s + Number(x.wht_etb), 0))
    const liveParts = parts.filter(q => q.state !== 'cancelled')
    const settledBefore = r2(liveParts.filter(q => q.id !== p.id).reduce((s, q) => s + partGross(q), 0))
    const billTotal = r2(Number(baseDocument.total) - Number(baseDocument.creditApplied ?? 0))
    return {
      ...baseDocument,
      drafts: baseDocument.drafts.filter(d => gross.has(d.id)).map(d => ({ ...d, amount: gross.get(d.id) ?? 0 })),
      workers: baseDocument.workers.filter(w => gross.has(w.expenseId)).map(w => {
        const f = factor(w.expenseId)
        return {
          ...w,
          subtotal: w.subtotal == null ? null : r2(w.subtotal * f),
          overtimeAmount: w.overtimeAmount == null ? null : r2(w.overtimeAmount * f),
          whtAmount: null, creditApplied: null,
        }
      }),
      total: thisGross,
      whtAmount: wht > 0.005 ? wht : null,
      creditApplied: null,
      creditNote: null,
      approvals: baseDocument.approvals.map(a => a.label === 'Disbursed By' ? { ...a, name: p.disbursed_by_name ?? a.name } : a),
      installment: {
        partNo: p.seq, partCount: liveParts.length,
        label: `Payment ${p.seq}`,
        billTotal, settledBefore, thisAmount: thisGross,
        balanceAfter: Math.max(0, r2(billTotal - settledBefore - thisGross)),
        whtMode: 'last',
        parts: liveParts.map(q => ({
          no: q.seq, label: `Payment ${q.seq}`,
          due: q.state === 'paid' ? (q.paid_date ? `Paid ${formatDate(q.paid_date)}` : 'Paid') : `Sent ${formatDate(q.created_at)}`,
          amount: partGross(q), wht: Number(q.wht_etb), state: q.state,
          code: prqCodes.get(q.id) ?? null, current: q.id === p.id,
        })),
      },
    }
  }

  const refresh = () => {
    for (const k of ['batch-payment-parts', 'batch-payment-progress', 'batch-payment-expenses-detail', 'batch-payment-detail']) {
      qc.invalidateQueries({ queryKey: [k, batchId] })
    }
    qc.invalidateQueries({ queryKey: ['batch-payments'] })
    qc.invalidateQueries({ queryKey: ['v-to-pay-queue'] })
    qc.invalidateQueries({ queryKey: ['v-sent-batches'] })
    qc.invalidateQueries({ queryKey: ['v-awaiting-bank-confirmation'] })
  }

  const total = Number(progress?.total_cash ?? 0)
  const paid = Number(progress?.paid_cash ?? 0)
  const sent = Number(progress?.sent_cash ?? 0)
  const inParts = !!progress?.in_parts
  // Sent whole and not yet paid still counts as open: part of it can go now.
  const left = Math.max(0, Math.round((total - paid - (inParts ? sent : 0)) * 100) / 100)
  const live = parts.filter(p => p.state !== 'cancelled')

  async function takeBack(p: PartRow) {
    if (!window.confirm(`Take back payment ${p.seq} (${money(p.amount_etb)})? Its bills go back to waiting.`)) return
    setBusy(true)
    const { error } = await supabase.rpc('cancel_batch_part', { p_part: p.id })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Taken back', 'success')
    refresh()
  }

  if (!inParts) {
    if (!canPay || blockedReason || left <= 0) return null
    return (
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-slate-300 px-4 py-2.5 text-sm dark:border-slate-600">
        <SplitSquareHorizontal className="h-4 w-4 text-slate-400" />
        <span className="text-slate-600 dark:text-slate-300">Paying only part of this batch now?</span>
        <button onClick={() => setOpen(true)} className="ml-auto rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700">
          Pay part
        </button>
        {open && <PayPartModal batchId={batchId} code={code} left={left} payerOptions={payerOptions} accountOptions={accountOptions}
          defaultMethod={defaultMethod} defaultAccountId={defaultAccountId} onClose={() => setOpen(false)} onDone={() => { setOpen(false); refresh() }} />}
      </div>
    )
  }

  const pct = (n: number) => `${total > 0 ? Math.min(100, (n / total) * 100) : 0}%`
  return (
    <div className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-5 py-3.5 dark:border-slate-700">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
            <SplitSquareHorizontal className="h-4 w-4 text-slate-400" /> Paid in parts
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {money(paid)} paid{sent > 0 ? ` · ${money(sent)} sent` : ''} · <b className="text-slate-700 dark:text-slate-200">{money(left)} left</b> of {money(total)}
          </p>
        </div>
        {canPay && left > 0 && !blockedReason && (
          <button onClick={() => setOpen(true)} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white hover:bg-brand/90">
            Pay {live.length ? 'another part' : 'part'}
          </button>
        )}
      </div>
      <div className="px-5 pt-3">
        <div className="flex h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
          <div className="bg-emerald-500" style={{ width: pct(paid) }} />
          <div className="bg-sky-400" style={{ width: pct(sent) }} />
        </div>
      </div>
      <ul className="divide-y px-5 py-2 text-sm dark:divide-slate-700">
        {parts.map(p => {
          const Icon = p.payment_method === 'cash' ? Banknote : Landmark
          return (
            <li key={p.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 py-2 ${p.state === 'cancelled' ? 'opacity-50' : ''}`}>
              <span className="w-6 text-xs text-slate-400">#{p.seq}</span>
              <Icon className="h-4 w-4 text-slate-400" />
              <span className="mr-auto font-semibold tabular-nums text-slate-800 dark:text-slate-100 sm:mr-0">{money(p.amount_etb)}</span>
              <span className="order-last min-w-0 basis-full pl-9 text-xs text-slate-500 dark:text-slate-400 sm:order-none sm:basis-0 sm:flex-1 sm:truncate sm:pl-0">
                {[p.payment_method === 'cash' ? 'Cash' : p.account_name, p.disbursed_by_name && `by ${p.disbursed_by_name}`,
                  p.bank_ref && `ref ${p.bank_ref}`, p.paid_date && formatDate(p.paid_date), p.note].filter(Boolean).join(' · ')}
                {p.wht_etb > 0 && ` · ${money(p.wht_etb)} withheld`}
              </span>
              {p.state !== 'cancelled' && (() => {
                const doc = partDocument(p)
                return doc ? (
                  <PaymentRequestActions compact sourceType="batch_payment" sourceId={batchId} batchPartId={p.id}
                    label={`PRQ · payment ${p.seq}`} document={doc} />
                ) : null
              })()}
              {p.state === 'cancelled' && <span className="text-xs text-slate-400">taken back</span>}
              {p.state === 'paid' && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Paid{p.on_statement ? ' · on the statement' : ''}
                </span>
              )}
              {p.state === 'sent' && canPay && (
                <span className="flex items-center gap-1">
                  <button onClick={() => setMarking(p)} className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700">
                    {p.payment_method === 'cash' ? 'Confirm paid' : 'Mark paid'}
                  </button>
                  <button onClick={() => takeBack(p)} disabled={busy} title="Take back — its bills go back to waiting"
                    className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700"><RotateCcw className="h-3.5 w-3.5" /></button>
                </span>
              )}
              {p.state === 'sent' && !canPay && <span className="text-xs text-sky-600">Sent</span>}
            </li>
          )
        })}
      </ul>
      {open && <PayPartModal batchId={batchId} code={code} left={left} payerOptions={payerOptions} accountOptions={accountOptions}
        defaultMethod={defaultMethod} defaultAccountId={defaultAccountId} onClose={() => setOpen(false)} onDone={() => { setOpen(false); refresh() }} />}
      {marking && (
        <MarkPaidModal
          target={{ kind: 'batch_part', id: marking.id, title: `${code} · payment ${marking.seq}`, subtitle: `${marking.bills} bills`,
            amount: Number(marking.amount_etb), method: marking.payment_method, accountId: marking.account_id, bankRef: marking.bank_ref }}
          accountOptions={accountOptions}
          onClose={() => setMarking(null)}
          onDone={(res: PayResult) => { setMarking(null); toast(payResultText(res, marking.payment_method), 'success'); refresh() }}
        />
      )}
    </div>
  )
}

function PayPartModal({ batchId, code, left, payerOptions, accountOptions, defaultMethod, defaultAccountId, onClose, onDone }: {
  batchId: string; code: string; left: number
  payerOptions: { id: string; label: string }[]
  accountOptions: { id: string; label: string; sub?: string }[]
  defaultMethod: string | null; defaultAccountId: string | null
  onClose: () => void; onDone: () => void
}) {
  const { toast } = useToast()
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<'batch_wire' | 'cash'>(defaultMethod === 'cash' ? 'cash' : 'batch_wire')
  const [accountId, setAccountId] = useState<string | null>(defaultAccountId)
  const [payerId, setPayerId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)

  const { data: bills = [] } = useQuery({
    queryKey: ['batch-payment-left', batchId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('batch_payment_left', { p_batch: batchId })
      if (error) throw error
      return (data ?? []) as Left[]
    },
  })
  const amt = Number(amount.replace(/,/g, '')) || 0
  const share = useMemo(() => {
    const open = bills.filter(b => Number(b.cash_left) > 0)
    const tot = open.reduce((s, b) => s + Number(b.cash_left), 0)
    return open.map(b => ({ ...b, now: tot > 0 ? Math.min(Number(b.cash_left), amt * Number(b.cash_left) / tot) : 0 }))
  }, [bills, amt])
  const valid = amt > 0 && amt <= left + 0.005 && !!payerId && (method === 'cash' || !!accountId)

  async function submit() {
    if (!valid) return
    setSaving(true)
    const { error } = await supabase.rpc('pay_batch_amount', {
      p_batch: batchId, p_amount: amt, p_disbursed_by: payerId, p_method: method,
      p_account_id: method === 'cash' ? null : accountId, p_note: note.trim() || null,
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    toast(method === 'cash' ? 'Sent — confirm it once the cash is handed over' : 'Sent — mark it paid with the FT number from the slip', 'success')
    onDone()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="flex max-h-[92vh] w-full max-w-md flex-col overflow-hidden rounded-xl bg-white shadow-xl dark:bg-slate-800" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b px-5 py-3 dark:border-slate-700">
          <div>
            <h2 className="font-bold text-slate-800 dark:text-slate-100">Pay part of {code}</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">{money(left)} left to pay. The rest stays on the batch.</p>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-3 overflow-y-auto px-5 py-4 text-sm">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Amount to pay now (ETB)</label>
            <div className="flex gap-2">
              <input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" autoFocus
                className="w-full rounded-md border px-3 py-2 text-base tabular-nums dark:border-slate-600 dark:bg-slate-900" />
              <button type="button" onClick={() => setAmount(String(left))}
                className="shrink-0 rounded-md border px-2 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">All that's left</button>
            </div>
            {amt > left + 0.005 && <p className="mt-1 text-xs text-red-600">Only {money(left)} is left.</p>}
          </div>
          <div className="grid grid-cols-2 gap-2">
            {(['batch_wire', 'cash'] as const).map(m => (
              <button key={m} type="button" onClick={() => setMethod(m)}
                className={`flex items-center justify-center gap-1.5 rounded-md border px-3 py-2 text-xs font-medium ${method === m ? 'border-brand bg-brand/5 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
                {m === 'cash' ? <Banknote className="h-3.5 w-3.5" /> : <Landmark className="h-3.5 w-3.5" />} {m === 'cash' ? 'Cash' : 'Bank transfer'}
              </button>
            ))}
          </div>
          {method !== 'cash' && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Paid from</label>
              <SearchableSelect value={accountId} onChange={setAccountId} options={accountOptions} placeholder="Select account…" />
            </div>
          )}
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Who is paying</label>
            <SearchableSelect value={payerId} onChange={setPayerId} options={payerOptions} placeholder="Not anyone who approved these…" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">Note</label>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="Optional"
              className="w-full rounded-md border px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" />
          </div>
          {amt > 0 && share.length > 0 && (
            <div className="rounded-lg border bg-slate-50 p-2 text-xs dark:border-slate-700 dark:bg-slate-900/40">
              <p className="mb-1 font-medium text-slate-600 dark:text-slate-300">Shared over the bills by what each still has to pay</p>
              {share.map(b => (
                <div key={b.expense_id} className="flex justify-between gap-2 py-0.5">
                  <span className="truncate font-mono text-slate-500">{b.expense_code}</span>
                  <span className="tabular-nums text-slate-700 dark:text-slate-200">{money(b.now)} <span className="text-slate-400">of {money(Number(b.cash_left))}</span></span>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t px-5 py-3 dark:border-slate-700">
          <button onClick={onClose} className="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700">Cancel</button>
          <button onClick={submit} disabled={!valid || saving} className="rounded-md bg-brand px-4 py-1.5 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-50">
            {saving ? 'Sending…' : `Send ${amt > 0 ? money(amt) : ''}`}
          </button>
        </div>
      </div>
    </div>
  )
}
