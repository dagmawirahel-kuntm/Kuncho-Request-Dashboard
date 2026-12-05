import { useRef, useMemo, useState, useEffect } from 'react'
import { useParams, useSearchParams, useNavigate, Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { formatCurrency } from '@/lib/utils'
import { missingTerms, renderContractHtml } from '@/lib/documents/contractLayout'
import { vendorContractSpec } from '@/lib/documents/vendorContract'
import { useCompanyProfile } from '@/lib/companyProfile'
import type { Vendor, SourcingBundle, SourcingBundleItem, Expense } from '@/types/database'
import { AlertTriangle, ArrowLeft, Printer, FileText } from 'lucide-react'
import { DocumentFrame } from '@/components/documents/DocumentFrame'

const inputCls = 'w-full rounded-md border dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand text-slate-800 dark:text-slate-100 transition-colors'
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">{label}</label>
      {children}
    </div>
  )
}

function todayISO() {
  return new Date().toISOString().slice(0, 10)
}

function genRef() {
  const yr = new Date().getFullYear()
  const seq = String(Math.floor(Math.random() * 9000) + 1000)
  return `KCT-${yr}-${seq}`
}

export default function VendorContractPage() {
  const { id } = useParams<{ id: string }>()
  const { data: company } = useCompanyProfile()
  const [searchParams] = useSearchParams()
  const bundleId = searchParams.get('bundle_id')
  const expenseIdsParam = searchParams.get('expense_ids')
  const expenseIds = useMemo(
    () => expenseIdsParam ? expenseIdsParam.split(',').filter(Boolean) : [],
    [expenseIdsParam]
  )
  const navigate = useNavigate()
  const previewRef = useRef<HTMLIFrameElement>(null)

  const { data: vendor } = useQuery<Vendor>({
    queryKey: ['vendor', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('vendors').select('*').eq('id', id!).single()
      if (error) throw error
      return data as Vendor
    },
    enabled: !!id,
  })

  const { data: bundle } = useQuery<SourcingBundle>({
    queryKey: ['sourcing-bundle', bundleId],
    queryFn: async () => {
      const { data, error } = await supabase.from('sourcing_bundles').select('*').eq('id', bundleId!).single()
      if (error) throw error
      return data as SourcingBundle
    },
    enabled: !!bundleId,
  })

  const { data: bundleItems = [] } = useQuery<SourcingBundleItem[]>({
    queryKey: ['sourcing-bundle-items', bundleId],
    queryFn: async () => {
      const { data, error } = await supabase.from('sourcing_bundle_items').select('*').eq('bundle_id', bundleId!)
      if (error) throw error
      return data as SourcingBundleItem[]
    },
    enabled: !!bundleId,
  })

  // The contract is written for what the vendor is actually owed, so this
  // is the bundle's net total_value (line items less any vendor discount,
  // 299) rather than a re-sum of the lines. The fallback keeps a bundle row
  // that arrives without it working as before.
  const bundleTotal = useMemo(
    () => Number(bundle?.total_value
      ?? bundleItems.reduce((s, i) => s + (i.quantity_actual ?? 0) * (i.unit_price_actual ?? 0), 0)),
    [bundle, bundleItems]
  )

  const { data: linkedExpenses = [] } = useQuery<Expense[]>({
    queryKey: ['contract-expenses', expenseIds.join(',')],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('expenses')
        .select('id, expense_code, amount_etb, date, item_service_description, description_of_item')
        .in('id', expenseIds)
      if (error) throw error
      return data as Expense[]
    },
    enabled: expenseIds.length > 0,
  })

  const expenseTotal = useMemo(
    () => linkedExpenses.reduce((s, e) => s + (e.amount_etb ?? 0), 0),
    [linkedExpenses]
  )

  const [contractRef] = useState(genRef)
  const [form, setForm] = useState({
    contractDate: todayISO(),
    kunchoRep: '',
    kunchoTitle: 'General Manager',
    scope: '',
    contractValue: '',
    paymentTerms: '',
    startDate: '',
    endDate: '',
    noticeDays: '14',
    specialConditions: '',
  })

  useEffect(() => {
    if (vendor) {
      setForm(f => ({
        ...f,
        paymentTerms: vendor.payment_terms ?? f.paymentTerms,
      }))
    }
  }, [vendor])

  useEffect(() => {
    if (bundle) {
      setForm(f => ({
        ...f,
        scope: bundle.notes ?? f.scope,
        startDate: bundle.submitted_at ? bundle.submitted_at.slice(0, 10) : f.startDate,
        endDate: bundle.expected_delivery_date ? bundle.expected_delivery_date.slice(0, 10) : f.endDate,
        ...(bundleTotal > 0 ? { contractValue: String(bundleTotal) } : {}),
      }))
    }
  }, [bundle, bundleTotal])

  useEffect(() => {
    if (expenseIds.length > 0 && expenseTotal > 0) {
      setForm(f => ({ ...f, contractValue: String(expenseTotal) }))
    }
  }, [expenseTotal, expenseIds.length])

  function set(k: keyof typeof form, v: string) { setForm(f => ({ ...f, [k]: v })) }

  const linkedExpensesStr = useMemo(() => {
    if (!linkedExpenses.length) return ''
    return linkedExpenses
      .map(e => e.expense_code ?? e.id.slice(0, 8))
      .join(', ')
  }, [linkedExpenses])

  const spec = useMemo(() => vendorContractSpec({
    contractRef,
    contractDate: form.contractDate,
    kunchoRep: form.kunchoRep,
    kunchoTitle: form.kunchoTitle,
    vendorName: vendor?.vendor_name ?? '',
    vendorTin: vendor?.tin ?? '',
    vendorAddress: vendor?.address ?? vendor?.location ?? '',
    vendorPhone: vendor?.phone_contact ?? '',
    contactPerson: vendor?.contact_person ?? '',
    scope: form.scope,
    contractValue: form.contractValue,
    paymentTerms: form.paymentTerms,
    startDate: form.startDate,
    endDate: form.endDate,
    noticeDays: form.noticeDays,
    specialConditions: form.specialConditions,
    bundleCode: bundle?.bundle_code ?? '',
    linkedExpenses: linkedExpensesStr,
    // company: rebuild when the letterhead loads
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [form, vendor, bundle, contractRef, linkedExpensesStr, company])
  const previewDoc = useMemo(() => renderContractHtml(spec), [spec])
  const missing = missingTerms(spec)

  function handlePrint() {
    if (missing.length) return
    previewRef.current?.contentWindow?.print()
  }

  const contractVal = parseFloat(form.contractValue) || 0
  const isHighValue = contractVal >= 100_000

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate(`/vendors/${id}`)}
            className="inline-flex items-center gap-1.5 text-sm text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-white">
            <ArrowLeft className="h-4 w-4" />
            {vendor?.vendor_name ?? 'Vendor'}
          </button>
          <span className="text-slate-300 dark:text-slate-600">/</span>
          <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">Generate Contract</span>
          {isHighValue && (
            <span className="rounded-full bg-amber-100 dark:bg-amber-900/30 px-2.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-400 uppercase tracking-wide">
              Contract Required ≥ ETB 100K
            </span>
          )}
        </div>
        <button
          onClick={handlePrint}
          disabled={missing.length > 0}
          title={missing.length ? `Fill in first: ${missing.join(', ')}` : undefined}
          className="flex items-center gap-1.5 rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-50"
        >
          <Printer className="h-4 w-4" /> Print / Save PDF
        </button>
      </div>

      {missing.length > 0 && (
        <p className="flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800 dark:border-amber-800/50 dark:bg-amber-900/20 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 flex-none" />
          <span>Fill in before printing, so nothing is left blank on the signed copy: <b>{missing.join(', ')}</b>.</span>
        </p>
      )}

      {bundle && (
        <div className="rounded-lg border dark:border-slate-600 bg-blue-50 dark:bg-blue-900/20 px-4 py-3 text-sm">
          <p className="font-medium text-blue-800 dark:text-blue-300">
            Purchase order: {bundle.bundle_code}
            {bundleTotal > 0 && <span className="ml-2 text-blue-600 dark:text-blue-400">— Total: {formatCurrency(bundleTotal)}</span>}
          </p>
          <Link to={`/sourcing/${bundleId}`} className="text-xs text-blue-600 dark:text-blue-400 hover:underline">View bundle →</Link>
        </div>
      )}

      {linkedExpenses.length > 0 && (
        <div className="rounded-lg border dark:border-slate-600 bg-emerald-50 dark:bg-emerald-900/20 px-4 py-3 text-sm space-y-2">
          <p className="font-medium text-emerald-800 dark:text-emerald-300">
            Based on {linkedExpenses.length} selected expense{linkedExpenses.length !== 1 ? 's' : ''}
            {expenseTotal > 0 && <span className="ml-2 text-emerald-700 dark:text-emerald-400">— Contract amount: {formatCurrency(expenseTotal)}</span>}
          </p>
          <div className="space-y-1">
            {linkedExpenses.map(e => (
              <div key={e.id} className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
                <FileText className="h-3 w-3 flex-shrink-0" />
                <span className="font-mono">{e.expense_code ?? e.id.slice(0, 8)}</span>
                {e.amount_etb != null && <span className="text-emerald-600 dark:text-emerald-500">{formatCurrency(e.amount_etb)}</span>}
                {((e as any).description_of_item || e.item_service_description) && (
                  <span className="truncate text-emerald-600/70 dark:text-emerald-500/70">
                    {(e as any).description_of_item || e.item_service_description}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Side-by-side form + preview */}
      <div className="flex gap-5 items-start">
        {/* Form column */}
        <div className="flex-1 min-w-0 space-y-4">

          <div className="rounded-xl border dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm p-5 space-y-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Contract Details</p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Contract Reference">
                <input type="text" className={inputCls} value={contractRef} readOnly />
              </Field>
              <Field label="Date">
                <input type="date" className={inputCls} value={form.contractDate} onChange={e => set('contractDate', e.target.value)} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Kuncho Representative">
                <input type="text" className={inputCls} placeholder="Full name" value={form.kunchoRep} onChange={e => set('kunchoRep', e.target.value)} />
              </Field>
              <Field label="Title / Position">
                <input type="text" className={inputCls} value={form.kunchoTitle} onChange={e => set('kunchoTitle', e.target.value)} />
              </Field>
            </div>
          </div>

          <div className="rounded-xl border dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm p-5 space-y-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Vendor (Party B)</p>
            {vendor ? (
              <div className="rounded-lg bg-slate-50 dark:bg-slate-700/40 px-3 py-2.5 text-sm space-y-0.5">
                <p className="font-semibold text-slate-800 dark:text-slate-100">{vendor.vendor_name}</p>
                {vendor.tin && <p className="text-slate-500 dark:text-slate-400">TIN: {vendor.tin}</p>}
                {vendor.contact_person && <p className="text-slate-500 dark:text-slate-400">Contact: {vendor.contact_person}</p>}
                {vendor.phone_contact && <p className="text-slate-500 dark:text-slate-400">Phone: {vendor.phone_contact}</p>}
                {(vendor.address || vendor.location) && <p className="text-slate-500 dark:text-slate-400">Address: {vendor.address || vendor.location}</p>}
                <Link to={`/vendors/${id}/edit`} className="text-xs text-brand hover:underline">Edit vendor profile →</Link>
              </div>
            ) : (
              <p className="text-sm text-slate-400">Loading vendor…</p>
            )}
          </div>

          <div className="rounded-xl border dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm p-5 space-y-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Scope &amp; Value</p>
            <Field label="Scope of Services / Goods">
              <textarea rows={4} className={inputCls + ' resize-none'} placeholder="Describe the services or goods to be supplied…" value={form.scope} onChange={e => set('scope', e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Contract Value (ETB)">
                <input type="number" step="0.01" className={inputCls} placeholder="0.00" value={form.contractValue} onChange={e => set('contractValue', e.target.value)} />
              </Field>
              <Field label="Payment Terms">
                <input type="text" className={inputCls} placeholder="e.g. Net 30, 50% advance" value={form.paymentTerms} onChange={e => set('paymentTerms', e.target.value)} />
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Start Date">
                <input type="date" className={inputCls} value={form.startDate} onChange={e => set('startDate', e.target.value)} />
              </Field>
              <Field label="End Date">
                <input type="date" className={inputCls} value={form.endDate} onChange={e => set('endDate', e.target.value)} />
              </Field>
              <Field label="Notice to terminate (days)">
                <input type="number" min={1} step={1} className={inputCls} value={form.noticeDays} onChange={e => set('noticeDays', e.target.value)} />
              </Field>
            </div>
          </div>

          <div className="rounded-xl border dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm p-5 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Special Conditions (optional)</p>
            <textarea rows={3} className={inputCls + ' resize-none'} placeholder="Any special terms or conditions…" value={form.specialConditions} onChange={e => set('specialConditions', e.target.value)} />
          </div>
        </div>

        {/* Preview column */}
        <div
          className="hidden lg:block w-[480px] flex-shrink-0 sticky top-0"
          style={{ height: 'min(740px, calc(100vh - 140px))' }}
        >
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Live Preview</p>
            <button onClick={handlePrint} disabled={missing.length > 0} className="text-xs text-brand hover:underline flex items-center gap-1 disabled:opacity-50 disabled:no-underline">
              <Printer className="h-3 w-3" /> Print / PDF
            </button>
          </div>
          <DocumentFrame ref={previewRef} html={previewDoc} title="Contract preview"
            className="h-[calc(100%-1.75rem)] rounded-xl border shadow-sm dark:border-slate-600" />
        </div>
      </div>
    </div>
  )
}
