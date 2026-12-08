import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClipboardList, Copy, Link2, Send, Check, Undo2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { useAccounts } from '@/hooks/useLookups'
import type { Staff } from '@/types/database'

// The employee's details link (577). HR sends it; the employee fills in what
// is missing on their phone; HR applies it here, field by field, or sends it
// back with a note. A bank account applied by HR still waits for finance or
// admin to confirm it (see StaffBankAccountsSection).

type Link = {
  id: string
  token: string
  status: 'open' | 'submitted' | 'applied' | 'cancelled'
  created_at: string
  created_by_name: string | null
  expires_at: string
  submitted_at: string | null
  submission: Record<string, string> | null
  returned_note: string | null
  reviewed_at: string | null
  reviewed_by_name: string | null
}

const FIELD_LABEL: Record<string, string> = {
  phone: 'Phone', tin: 'TIN', pension_no: 'Pension number', national_id: 'National ID', birth_date: 'Birthday', bank: 'Bank account',
}
const FIELDS = ['phone', 'tin', 'pension_no', 'national_id', 'birth_date', 'bank'] as const

const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

export function StaffDetailsLinkSection({ staff }: { staff: Staff }) {
  const { role } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: accounts = [] } = useAccounts()
  const canManage = role === 'admin' || role === 'hr_officer'
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const [returning, setReturning] = useState(false)
  const [note, setNote] = useState('')

  const key = ['staff-detail-link', staff.id]
  const { data: link } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('staff_detail_links')
        .select('id, token, status, created_at, created_by_name, expires_at, submitted_at, submission, returned_note, reviewed_at, reviewed_by_name')
        .eq('staff_id', staff.id).neq('status', 'cancelled')
        .order('created_at', { ascending: false }).limit(1).maybeSingle()
      if (error) throw error
      return data as Link | null
    },
  })
  const refresh = () => {
    setPicked(null); setReturning(false); setNote('')
    qc.invalidateQueries({ queryKey: key })
    qc.invalidateQueries({ queryKey: ['staff'] })
    qc.invalidateQueries({ queryKey: ['staff-member', staff.id] })
    qc.invalidateQueries({ queryKey: ['staff-bank-accounts'] })
  }

  const url = (token: string) => `${window.location.origin}/my-details/${token}`
  const message = (token: string) => {
    const first = staff.employee_name.trim().split(/\s+/)[0]
    return `Hello ${first}, please fill in your details for payroll here: ${url(token)}\n` +
      `ሰላም ${first}፣ ለደመወዝ ክፍያ የሚያስፈልጉ መረጃዎችዎን እዚህ ይሙሉ፦ ${url(token)}`
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); toast('Message copied — paste it in SMS or Telegram', 'success') }
    catch { toast('Could not copy — select the link and copy it', 'error') }
  }

  const makeLink = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc('staff_details_link', { p_staff: staff.id })
      if (error) throw new Error(error.message)
      return data as string
    },
    onSuccess: token => { void copy(message(token)); refresh() },
    onError: (e: Error) => toast(e.message, 'error'),
  })
  const apply = useMutation({
    mutationFn: async (fields: string[] | null) => {
      const { error } = await supabase.rpc('staff_details_apply', { p_link: link!.id, p_fields: fields })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => { toast('Details saved to the record', 'success'); refresh() },
    onError: (e: Error) => toast(e.message, 'error'),
  })
  const sendBack = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('staff_details_return', { p_link: link!.id, p_note: note })
      if (error) throw new Error(error.message)
    },
    onSuccess: () => { toast('Sent back — the same link opens again with your note', 'success'); refresh() },
    onError: (e: Error) => toast(e.message, 'error'),
  })

  const sub = link?.submission ?? {}
  const bankName = (id?: string) => (accounts as { id: string; account_name: string }[]).find(a => a.id === id)?.account_name ?? 'Bank'
  const current: Record<string, string | null | undefined> = {
    phone: staff.phone_number, tin: staff.tin, pension_no: staff.pension_no,
    national_id: staff.national_id, birth_date: staff.birth_date,
  }
  const given = FIELDS.filter(f => (f === 'bank' ? !!sub.account_number : !!sub[f]))
  const chosen = picked ?? new Set(given)
  const expired = link?.status === 'open' && new Date(link.expires_at) <= new Date()

  return (
    <div className="rounded-xl border bg-white dark:bg-slate-800 dark:border-slate-700 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b dark:border-slate-700">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
            <ClipboardList className="h-4 w-4 text-slate-400" /> Details from the employee
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            A link they open on their phone, no sign-in, in English and Amharic. What they send waits here for HR to apply.
          </p>
        </div>
        {canManage && link?.status !== 'submitted' && (
          <button
            onClick={() => makeLink.mutate()} disabled={makeLink.isPending}
            className="flex items-center gap-1 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Link2 className="h-3.5 w-3.5" /> {link?.status === 'open' && !expired ? 'Copy link again' : 'Send details link'}
          </button>
        )}
      </div>

      <div className="px-4 py-3 text-sm">
        {!link && <p className="text-xs text-slate-500 dark:text-slate-400">No link sent yet.</p>}

        {link?.status === 'open' && (
          <div className="space-y-2">
            <p className="text-xs text-slate-600 dark:text-slate-300">
              {expired ? 'Link expired' : 'Waiting for the employee'} · sent {day(link.created_at)}{link.created_by_name ? ` by ${link.created_by_name}` : ''}
              {!expired && ` · open until ${day(link.expires_at)}`}
            </p>
            {link.returned_note && (
              <p className="rounded bg-amber-50 px-2 py-1 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">Sent back: {link.returned_note}</p>
            )}
            {canManage && !expired && (
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-slate-100 px-2 py-1 text-[11px] text-slate-600 dark:bg-slate-900 dark:text-slate-300">{url(link.token)}</code>
                <button onClick={() => copy(message(link.token))} title="Copy the message with the link" className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700">
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {link?.status === 'applied' && (
          <p className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
            <Check className="h-3.5 w-3.5 text-emerald-500" />
            Applied {link.reviewed_at ? day(link.reviewed_at) : ''}{link.reviewed_by_name ? ` by ${link.reviewed_by_name}` : ''}.
          </p>
        )}

        {link?.status === 'submitted' && (
          <div className="space-y-3">
            <p className="text-xs font-semibold text-blue-700 dark:text-blue-300">
              Sent by the employee {link.submitted_at ? day(link.submitted_at) : ''} — check and apply
            </p>
            <div className="divide-y rounded-lg border dark:divide-slate-700 dark:border-slate-700">
              {given.map(f => (
                <label key={f} className="flex items-start gap-3 px-3 py-2">
                  {canManage && (
                    <input
                      type="checkbox" className="mt-0.5" checked={chosen.has(f)}
                      onChange={e => { const n = new Set(chosen); if (e.target.checked) n.add(f); else n.delete(f); setPicked(n) }}
                    />
                  )}
                  <span className="w-28 shrink-0 text-xs text-slate-500 dark:text-slate-400">{FIELD_LABEL[f]}</span>
                  <span className="min-w-0 flex-1 text-xs">
                    {f === 'bank' ? (
                      <span className="font-medium text-slate-800 dark:text-slate-100">
                        {bankName(sub.bank_id)} · <span className="font-mono">{sub.account_number}</span>
                        {sub.account_holder && <span className="text-slate-500"> · {sub.account_holder}</span>}
                      </span>
                    ) : (
                      <span className="font-medium text-slate-800 dark:text-slate-100">{sub[f]}</span>
                    )}
                    {f !== 'bank' && current[f] && current[f] !== sub[f] && (
                      <span className="block text-[11px] text-amber-700 dark:text-amber-400">replaces {current[f]}</span>
                    )}
                    {f === 'bank' && <span className="block text-[11px] text-slate-400">becomes the primary account; finance or admin confirms it</span>}
                  </span>
                </label>
              ))}
              {sub.note && (
                <p className="px-3 py-2 text-xs text-slate-600 dark:text-slate-300"><span className="text-slate-400">Note:</span> {sub.note}</p>
              )}
            </div>

            {canManage && !returning && (
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => apply.mutate([...chosen])} disabled={apply.isPending || chosen.size === 0}
                  className="flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Check className="h-3.5 w-3.5" /> Apply {chosen.size === given.length ? 'all' : `${chosen.size} ticked`}
                </button>
                <button
                  onClick={() => setReturning(true)}
                  className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700"
                >
                  <Undo2 className="h-3.5 w-3.5" /> Send back
                </button>
              </div>
            )}
            {canManage && returning && (
              <div className="space-y-2">
                <textarea
                  rows={2} value={note} onChange={e => setNote(e.target.value)} autoFocus
                  placeholder="What needs fixing — the employee sees this on the same link"
                  className="w-full rounded-lg border px-3 py-2 text-xs dark:border-slate-600 dark:bg-slate-900"
                />
                <div className="flex gap-2">
                  <button
                    onClick={() => sendBack.mutate()} disabled={sendBack.isPending || !note.trim()}
                    className="flex items-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" /> Send back
                  </button>
                  <button onClick={() => setReturning(false)} className="rounded-lg px-3 py-1.5 text-xs text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700">Cancel</button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
