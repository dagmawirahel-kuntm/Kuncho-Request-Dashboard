import { useVendorBankAccounts } from '@/lib/vendors'
import { ShieldAlert } from 'lucide-react'

// Which of a vendor's accounts a bill is paid into (migration 588). Only shown
// when the vendor has more than one active account; the main one is the
// default the form fills in. The choice goes into expenses.vendors_bank_account,
// which payment sheets print.

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')

export function VendorAccountChoice({ vendorId, value, onChange }: {
  vendorId: string | null
  value: string | null
  onChange: (accountNumber: string) => void
}) {
  const { data: accounts = [] } = useVendorBankAccounts(vendorId)
  const active = accounts.filter(a => a.is_active)
  if (!vendorId || active.length < 2) return null
  const current = active.find(a => digits(a.account_number) === digits(value))
  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-2.5 dark:border-slate-700 dark:bg-slate-800/60">
      <p className="mb-1.5 text-[11px] font-medium text-slate-600 dark:text-slate-300">Pay into which account?</p>
      <div className="space-y-1">
        {active.map(a => (
          <label key={a.id} className="flex cursor-pointer items-center gap-2 text-xs">
            <input type="radio" name={`vendor-acct-${vendorId}`} checked={current?.id === a.id} onChange={() => onChange(a.account_number)} />
            <span className="font-mono text-slate-800 dark:text-slate-100">{a.account_number}</span>
            <span className="text-slate-500">{a.bank?.account_name ?? 'bank not set'}{a.label ? ` · ${a.label}` : ''}{a.is_primary ? ' · main' : ''}</span>
            {a.verification_status === 'pending_verification' && (
              <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-red-600 dark:text-red-400"><ShieldAlert className="h-3 w-3" />not checked</span>
            )}
          </label>
        ))}
      </div>
      {value && !current && <p className="mt-1 text-[11px] text-amber-600">The account on this bill ({value}) isn't one of the vendor's accounts.</p>}
    </div>
  )
}
