import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import type { useToast } from '@/contexts/ToastContext'
import type { PayLine } from '@/lib/documents/labourPay'
import { dayLabel, fmtMoney, isoDay, type PayBasis } from '@/lib/labour'

/** Crew-leader work recorded on a request and not confirmed for pay yet (v_labour_unpaid). */
export type Unpaid = {
  labor_requisition_id: string; project_id: string; project_name: string | null; role_needed: string
  payment_basis: PayBasis; payment_model: string; pay_cycle: string; end_date: string | null
  first_day: string; last_day: string; days_recorded: number; workers: number; ready: boolean; suggested_to: string
}

const input = 'w-full rounded-lg border px-3 py-2.5 text-base sm:text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'
const card = 'rounded-2xl border bg-white dark:border-slate-700 dark:bg-slate-800'

/** Check a request's recorded work up to a day and confirm it for pay (the by-hand step for crew-leader jobs). */
export function ConfirmPay({ u, allowed, onBack, onDone, toast }: {
  u: Unpaid; allowed: boolean; onBack: () => void; onDone: () => void; toast: ReturnType<typeof useToast>['toast']
}) {
  const today = isoDay(new Date())
  const [to, setTo] = useState(u.ready ? u.suggested_to : u.last_day)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const { data: lines = [], isLoading } = useQuery({
    queryKey: ['labour-pay-lines', u.labor_requisition_id, to],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_pay_lines', { p_req: u.labor_requisition_id, p_to: to })
      if (error) throw error
      return (data ?? []) as PayLine[]
    },
  })
  const total = lines.reduce((s, l) => s + Number(l.amount || 0), 0)
  // How each worker's overtime was priced, day by day (migration 458).
  const { data: otByStaff = {} } = useQuery({
    queryKey: ['labour-pay-lines', u.labor_requisition_id, to, 'overtime'],
    enabled: u.payment_basis === 'per_day',
    queryFn: async () => {
      const { data, error } = await supabase.rpc('labour_overtime_lines', { p_req: u.labor_requisition_id, p_to: to })
      if (error) throw error
      const m: Record<string, { work_date: string; basis: string; amount: number }[]> = {}
      for (const o of (data ?? []) as { staff_id: string; work_date: string; basis: string; amount: number }[]) (m[o.staff_id] ??= []).push(o)
      return m
    },
  })

  async function confirm() {
    setBusy(true)
    const { error } = await supabase.rpc('confirm_labour_pay', { p_req: u.labor_requisition_id, p_to: to, p_note: note.trim() || null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(`${fmtMoney(total)} confirmed — put it in a payment request for finance`, 'success')
    onDone()
  }

  return (
    <section className={card}>
      <div className="border-b px-4 py-3 dark:border-slate-700">
        <button onClick={onBack} className="mb-1 text-xs text-slate-500 hover:text-brand">← All waiting</button>
        <p className="font-semibold text-slate-800 dark:text-slate-100">{u.role_needed} · {u.project_name}</p>
        <Link to={`/labour/${u.labor_requisition_id}`} className="text-xs text-brand">Open the request</Link>
      </div>
      <div className="flex items-center gap-2 px-4 py-3 text-sm">
        <span className="text-slate-500">Pay work up to</span>
        <input type="date" className={`${input} w-auto`} value={to} min={u.first_day} max={today} onChange={e => setTo(e.target.value || u.last_day)} />
      </div>
      {isLoading ? <p className="p-6 text-center text-sm text-slate-400">Working it out…</p> : lines.length === 0 ? (
        <p className="p-6 text-center text-sm text-slate-500">Nothing recorded up to {dayLabel(to)}.</p>
      ) : (
        <ul className="divide-y border-y dark:divide-slate-700 dark:border-slate-700">
          {lines.map((l, i) => (
            <li key={l.staff_id ?? `crew-${i}`} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{l.worker_name}</p>
                <p className="text-xs text-slate-500">
                  {u.payment_basis === 'per_day' ? `${Number(l.days ?? 0).toLocaleString()} day${Number(l.days) === 1 ? '' : 's'} (${Number(l.hours ?? 0)} h)${l.overtime_hours ? ` + ${Number(l.overtime_hours)} h overtime` : ''} × ${fmtMoney(l.rate)}`
                    : u.payment_basis === 'per_volume' ? `${Number(l.quantity ?? 0).toLocaleString()} × ${fmtMoney(l.rate)}`
                    : `${Number(l.percent_done ?? 0)}% of ${fmtMoney(l.rate)}`}
                </p>
                {(otByStaff[l.staff_id ?? ''] ?? []).map(o => (
                  <p key={o.work_date} className="text-[11px] text-slate-400">Overtime {dayLabel(o.work_date)} · {o.basis} · {fmtMoney(o.amount)}</p>
                ))}
              </div>
              <p className="text-sm font-semibold">{fmtMoney(l.amount)}</p>
            </li>
          ))}
          <li className="flex items-center justify-between px-4 py-3 font-bold"><span>Total</span><span>{fmtMoney(total)}</span></li>
        </ul>
      )}
      <div className="space-y-3 p-4">
        {!allowed ? (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">The project manager of {u.project_name} confirms this.</p>
        ) : lines.length > 0 && <>
          <textarea className={input} rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder="Note for finance (optional)" />
          <button onClick={confirm} disabled={busy || total <= 0} className="w-full rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-40">
            {busy ? 'Confirming…' : `Confirm ${fmtMoney(total)}`}
          </button>
          <p className="text-center text-xs text-slate-400">You can take it back until finance acts on it.</p>
        </>}
      </div>
    </section>
  )
}
