import { useMemo } from 'react'
import { PARTY, RECEIPT, useVendorTypes, type Party, type Receipt } from '@/lib/vendors'

// Vendor type as two plain questions (migration 587): who they are, then —
// for a business — what tax receipt they give. Both answers map back onto the
// existing vendor_types codes, which the tax functions read by name.

const chip = (on: boolean) =>
  `rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${on
    ? 'border-brand bg-brand text-white'
    : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300'}`

export function VendorTypePicker({ value, onChange, compact = false }: {
  value: string | null | undefined
  onChange: (code: string | null) => void
  /** Smaller: the common choices as chips, the rest in "More…". */
  compact?: boolean
}) {
  const { data: types = [] } = useVendorTypes()
  const current = types.find(t => t.code === value) ?? null
  const party = current?.party ?? null
  const receipt = current?.receipt ?? null

  // Parties that have a type on file, in the order they are asked.
  const parties = useMemo(() => PARTY.filter(p => types.some(t => t.party === p.value)), [types])
  const shown = compact ? parties.filter(p => ['business', 'service', 'contractor', 'labour', 'person'].includes(p.value) || p.value === party) : parties
  const more = compact ? parties.filter(p => !shown.includes(p)) : []

  function pickParty(p: Party) {
    if (p === 'business') {
      // Keep the receipt answer if they were already a business; else "not checked yet".
      const keep = party === 'business' ? current : types.find(t => t.party === 'business' && t.receipt === 'unknown')
      onChange(keep?.code ?? null)
    } else {
      onChange(types.find(t => t.party === p)?.code ?? null)
    }
  }
  function pickReceipt(r: Receipt) {
    onChange(types.find(t => t.party === 'business' && t.receipt === r)?.code ?? null)
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {shown.map(p => (
          <button key={p.value} type="button" title={p.hint} onClick={() => pickParty(p.value)} className={chip(party === p.value)}>
            {p.label}
          </button>
        ))}
        {more.length > 0 && (
          <select
            aria-label="More types"
            value=""
            onChange={e => e.target.value && pickParty(e.target.value as Party)}
            className="rounded-full border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300">
            <option value="">More…</option>
            {more.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        )}
      </div>
      {party === 'business' && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">Tax receipt:</span>
          {RECEIPT.map(r => (
            <button key={r.value} type="button" onClick={() => pickReceipt(r.value)}
              className={receipt === r.value && r.value === 'unknown'
                ? 'rounded-full border border-amber-500 bg-amber-500 px-2.5 py-1 text-xs font-medium text-white'
                : chip(receipt === r.value)}>
              {r.label}
            </button>
          ))}
        </div>
      )}
      {value && !current && types.length > 0 && (
        <p className="text-[11px] text-amber-600">Saved as “{value}”, which isn't on the list any more. Pick again.</p>
      )}
      {current?.hint && <p className="text-[11px] text-slate-400">{current.hint}</p>}
    </div>
  )
}

/** "Business · VAT receipt", "Labour broker"… for lists and headers. */
export function useVendorTypeLabel() {
  const { data: types = [] } = useVendorTypes()
  return useMemo(() => {
    const by = new Map(types.map(t => [t.code, t]))
    return (code: string | null | undefined): string | null => {
      if (!code) return null
      const t = by.get(code)
      if (!t?.party) return code
      const who = PARTY.find(p => p.value === t.party)?.label ?? code
      if (t.party !== 'business' || !t.receipt) return who
      return `${who} · ${RECEIPT.find(r => r.value === t.receipt)?.short ?? ''}`
    }
  }, [types])
}
