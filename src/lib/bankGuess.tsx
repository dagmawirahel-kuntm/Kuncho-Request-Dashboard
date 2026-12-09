// An account number with no bank picked gets its bank suggested from the
// accounts already saved (582): 13 digits starting 1000 are CBE, 16 digits
// starting 1611 are Zemen, and so on — learned from the data, so a bank's
// pattern is picked up once a few of its accounts are saved.
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Sparkles } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { bankLabel } from '@/lib/bankBrands'

export type BankGuess = { bank_id: string; bank_name: string; examples: number; share: number; basis: string }

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')

/** The bank most saved accounts like this number are with, if they agree. */
export function useBankGuess(number: string | null | undefined, enabled = true) {
  const d = digits(number)
  const [settled, setSettled] = useState(d)
  useEffect(() => { const t = setTimeout(() => setSettled(d), 350); return () => clearTimeout(t) }, [d])
  return useQuery({
    queryKey: ['bank-guess', settled],
    enabled: enabled && settled.length >= 8 && settled.length <= 16,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('bank_guess', { p_number: settled })
      if (error) throw error
      return (data ?? null) as BankGuess | null
    },
  })
}

/** "Looks like CBE · Use it" under an account number whose bank isn't picked. */
export function BankGuessHint({ number, bankId, onUse }: { number: string | null | undefined; bankId: string | null | undefined; onUse: (bankId: string) => void }) {
  const { data: guess } = useBankGuess(number, !bankId)
  if (bankId || !guess) return null
  return (
    <p className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
      <Sparkles className="h-3 w-3 text-sky-500" />
      <span title={guess.basis}>Looks like <b className="text-slate-700 dark:text-slate-200">{bankLabel(guess.bank_name)}</b></span>
      <button type="button" onClick={() => onUse(guess.bank_id)} className="rounded border border-sky-300 px-1.5 py-0.5 font-medium text-sky-700 hover:bg-sky-50 dark:border-sky-700 dark:text-sky-300 dark:hover:bg-sky-900/30">
        Use it
      </button>
    </p>
  )
}

export type MissingBank = { src: 'staff' | 'vendor'; id: string; owner_id: string; owner: string; number: string; bank_id: string | null; bank_name: string | null; basis: string | null }

export function useMissingBanks(scope: 'staff' | 'vendor') {
  return useQuery({
    queryKey: ['bank-missing', scope],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('bank_accounts_missing_bank')
      if (error) throw error
      return ((data ?? []) as MissingBank[]).filter(r => r.src === scope)
    },
  })
}

/** Accounts with a number but no bank, each with its suggestion and a one-tap fix. */
export function MissingBankNames({ scope, canFix, onFilled }: { scope: 'staff' | 'vendor'; canFix: boolean; onFilled?: () => PromiseLike<unknown> | void }) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: rows = [] } = useMissingBanks(scope)
  const [open, setOpen] = useState(false)
  const suggested = rows.filter(r => r.bank_id)

  const fill = useMutation({
    mutationFn: async (list: MissingBank[]) => {
      let n = 0
      for (const r of list) {
        const { data, error } = await supabase.rpc('bank_fill_missing', { p_src: r.src, p_id: r.id, p_bank: r.bank_id })
        if (error) throw error
        if (data) n++
      }
      if (n > 0 && onFilled) await onFilled()
      return n
    },
    onSuccess: n => {
      toast(`${n} account${n === 1 ? '' : 's'} given ${n === 1 ? 'its' : 'their'} bank`
        + (scope === 'vendor' ? ' — the vendors go back to verification, as for any bank change' : ''), 'success')
      qc.invalidateQueries({ queryKey: ['bank-missing'] })
      qc.invalidateQueries({ queryKey: ['payroll-month'] })
      qc.invalidateQueries({ queryKey: ['staff-bank-accounts'] })
      qc.invalidateQueries({ queryKey: ['vendors'] })
      qc.invalidateQueries({ queryKey: ['vendors-lookup'] })
    },
    onError: (e: Error) => toast(e.message, 'error'),
  })

  if (rows.length === 0) return null
  const groups = [...suggested.reduce((m, r) => m.set(r.bank_name!, (m.get(r.bank_name!) ?? 0) + 1), new Map<string, number>())]
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/70 text-sm dark:border-amber-800/50 dark:bg-amber-900/15">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2.5">
        <p className="min-w-0 flex-1 text-amber-900 dark:text-amber-200">
          <b>{rows.length}</b> {scope === 'staff' ? 'staff' : 'vendor'} account{rows.length === 1 ? ' has' : 's have'} a number but no bank
          {scope === 'staff' && ', so a bank transfer list for that bank leaves them blank'}.
          {groups.length > 0 && <> They look like {groups.map(([b, n], i) => <span key={b}>{i ? ', ' : ''}<b>{bankLabel(b)}</b>{groups.length > 1 || n < rows.length ? ` (${n})` : ''}</span>)}.</>}
        </p>
        <button onClick={() => setOpen(o => !o)} className="text-xs font-medium text-amber-800 underline-offset-2 hover:underline dark:text-amber-300">{open ? 'Hide' : 'Show them'}</button>
        {canFix && suggested.length > 0 && (
          <button onClick={() => fill.mutate(suggested)} disabled={fill.isPending}
            className="inline-flex items-center gap-1 rounded-md bg-amber-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50">
            <Check className="h-3.5 w-3.5" />{fill.isPending ? 'Saving…' : `Use the suggested bank${suggested.length === 1 ? '' : 's'}`}
          </button>
        )}
      </div>
      {open && (
        <ul className="divide-y border-t border-amber-200 dark:divide-amber-800/40 dark:border-amber-800/50">
          {rows.map(r => (
            <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
              <span className="min-w-[10rem] font-medium text-slate-800 dark:text-slate-100">{r.owner}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-slate-600 dark:text-slate-300" title={r.number}>{r.number.replace(/\s+/g, ' ')}</span>
              {r.bank_id ? (
                <span className="text-xs text-slate-600 dark:text-slate-300" title={r.basis ?? ''}>
                  looks like <b>{bankLabel(r.bank_name)}</b>
                  {canFix && <button onClick={() => fill.mutate([r])} disabled={fill.isPending} className="ml-2 rounded border border-amber-400 px-1.5 py-0.5 font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:text-amber-300">Use</button>}
                </span>
              ) : (
                <span className="text-xs text-slate-400">{/\d{8,16}\D+\d{8,16}/.test(r.number.replace(/\s/g, ' ')) || digits(r.number).length > 16 ? 'more than one number — pick the bank on the record' : "can't tell from the number"}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
