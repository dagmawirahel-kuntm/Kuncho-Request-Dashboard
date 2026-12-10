import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { dropRecordCache } from '@/lib/queryCache'
import { useToast } from '@/contexts/ToastContext'
import { useAccounts } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { BankGuessHint } from '@/lib/bankGuess'
import { useVendorTypes, useVendorMatches, MATCH_REASON, PARTY, RECEIPT_LABEL, VENDOR_DETAIL_KEYS } from '@/lib/vendors'
import { AlertTriangle, ExternalLink, Plus } from 'lucide-react'

// A vendor added from a typed-in name (562), on the spot: the same record and
// rules as the vendor form — a look-alike already on file is offered first,
// and its bank details go to the other department to verify before money is
// sent. The rest of the record (TIN, address…) can be filled in later.

export interface AddedVendor { id: string; vendor_name: string }

const input = 'w-full rounded-md border px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

export function QuickAddVendor({ initialName, initialAccount, defaultType, onAdded, onUseExisting, onCancel }: {
  initialName: string
  initialAccount?: string | null
  defaultType?: string
  /** Called with the new vendor once saved. */
  onAdded: (v: AddedVendor) => void | Promise<void>
  /** Called when a vendor already on file is picked instead. */
  onUseExisting: (v: AddedVendor) => void | Promise<void>
  onCancel: () => void
}) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const [name, setName] = useState(initialName)
  const [type, setType] = useState(defaultType ?? '')
  const [account, setAccount] = useState(initialAccount ?? '')
  const [bankId, setBankId] = useState<string | null>(null)
  const [phone, setPhone] = useState('')
  const [different, setDifferent] = useState(false)
  const [busy, setBusy] = useState(false)

  const { data: types = [] } = useVendorTypes()
  const { data: accounts = [] } = useAccounts()
  const bankOptions = useMemo(() => (accounts as { id: string; account_name: string }[]).map(a => ({ id: a.id, label: a.account_name })), [accounts])
  const { data: matches = [] } = useVendorMatches(name, '', account)
  const strong = matches.some(m => m.reasons.includes('same_bank_account') || m.reasons.includes('same_tin') || m.reasons.includes('same_name'))

  async function save() {
    if (!name.trim()) { toast('Give the vendor a name', 'error'); return }
    if (strong && !different) { toast('This looks like a vendor already on file — use it, or tick that it’s a different one', 'error'); return }
    setBusy(true)
    const { data, error } = await supabase.from('vendors').insert([{
      vendor_name: name.trim(),
      vendor_type: type || null,
      bank_account: account.trim() || null,
      bank_id: bankId,
      phone_contact: phone.trim() || null,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } as any]).select('id, vendor_name').single()
    if (error) { setBusy(false); toast(error.message, 'error'); return }
    dropRecordCache(qc, 'vendor')
    for (const k of VENDOR_DETAIL_KEYS) qc.invalidateQueries({ queryKey: [k] })
    await onAdded(data as AddedVendor)
    setBusy(false)
  }

  return (
    <div className="space-y-2 rounded-lg border border-brand/30 bg-brand/5 p-3 dark:border-brand/40">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="text-[11px] text-slate-500">Name
          <input value={name} onChange={e => setName(e.target.value)} className={input} />
        </label>
        <label className="text-[11px] text-slate-500">Type
          <select value={type} onChange={e => setType(e.target.value)} className={input}>
            <option value="">Pick a type…</option>
            {PARTY.filter(p => types.some(t => t.party === p.value)).map(p => (
              <optgroup key={p.value} label={p.label}>
                {types.filter(t => t.party === p.value).map(t => (
                  <option key={t.code} value={t.code} title={t.hint}>
                    {t.party === 'business' && t.receipt ? `Business: ${RECEIPT_LABEL[t.receipt]}` : p.label}
                  </option>
                ))}
              </optgroup>
            ))}
            {types.filter(t => !t.party).map(t => <option key={t.code} value={t.code} title={t.hint}>{t.code}</option>)}
          </select>
        </label>
        <label className="text-[11px] text-slate-500">Bank account number
          <input value={account} onChange={e => setAccount(e.target.value)} inputMode="numeric" placeholder="If they're paid by transfer" className={input} />
        </label>
        <div className="text-[11px] text-slate-500">Bank
          <SearchableSelect value={bankId} onChange={setBankId} options={bankOptions} placeholder="Their bank…" />
          <BankGuessHint number={account} bankId={bankId} onUse={setBankId} />
        </div>
        <label className="text-[11px] text-slate-500 sm:col-span-2">Phone
          <input value={phone} onChange={e => setPhone(e.target.value)} className={input} />
        </label>
      </div>

      {matches.length > 0 && (
        <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:border-amber-800/50 dark:bg-amber-900/20 dark:text-amber-200">
          <p className="flex items-center gap-1 font-semibold"><AlertTriangle className="h-3.5 w-3.5" /> Already on file?</p>
          {matches.map(m => (
            <div key={m.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{m.vendor_name} <span className="text-amber-700/80 dark:text-amber-300/80">· {m.reasons.map(r => MATCH_REASON[r] ?? r).join(', ')}{m.active ? '' : ' · inactive'}</span></span>
              <Link to={`/vendors/${m.id}`} target="_blank" className="text-amber-700 hover:underline dark:text-amber-300"><ExternalLink className="h-3 w-3" /></Link>
              <button type="button" disabled={busy} onClick={async () => { setBusy(true); await onUseExisting({ id: m.id, vendor_name: m.vendor_name }); setBusy(false) }}
                className="rounded border border-amber-300 bg-white px-2 py-0.5 font-medium hover:bg-amber-100 dark:border-amber-700 dark:bg-slate-800">
                Use this one
              </button>
            </div>
          ))}
          {strong && (
            <label className="flex items-center gap-1.5 pt-1">
              <input type="checkbox" checked={different} onChange={e => setDifferent(e.target.checked)} className="accent-brand" /> It’s a different vendor
            </label>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={save} disabled={busy || !name.trim() || (strong && !different)}
          className="inline-flex items-center gap-1 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50">
          <Plus className="h-3.5 w-3.5" /> {busy ? 'Adding…' : 'Add vendor'}
        </button>
        <button type="button" onClick={onCancel} className="text-xs text-slate-500 hover:text-slate-700">Cancel</button>
        <span className="text-[11px] text-slate-400">
          {account.trim() ? 'Their bank details go to the other department to verify before money is sent.' : 'TIN, address and the rest can be added on the vendor’s page later.'}
        </span>
      </div>
    </div>
  )
}
