import { useState, useMemo } from 'react'
import { useParams, Link, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { TrainerHintBanner } from '@/components/shared/TrainerHintBanner'
import { resolveHint } from '@/lib/trainerHints'
import { documentBaseCss, renderLetterhead, renderFooter, renderSignoff, renderParty, renderHeading, renderWords, bi, amOf, esc, escLines, docDate, docMoney, docProfile, companyName,
  DOCUMENT_GRADIENTS, type CompanySignoff, type VerifyInfo } from '@/lib/documentTheme'
import { amountInWords } from '@/lib/amountInWords'
import { useCompanyProfile, useCompanySignoff } from '@/lib/companyProfile'
import { printHtml } from '@/lib/documents/issue'
import { DocumentActions } from '@/components/documents/DocumentActions'
import type { SourcingBundleStatus, TransportJobStatus, VehicleCapacityClass, SuggestedVehicle, SourcingBundlePaymentPattern, SourcingBundleDiscountKind, BundleLineReceipt, SdnStatus } from '@/types/database'
import { SDN_STATUS } from '@/lib/siteDeliveries'
import { useVariantsForItems } from '@/hooks/useItemVariants'
import { useCategories, useStaff } from '@/hooks/useLookups'
import { ActionButton, FactList, Panel, Pill, RecordHeader, type RecordAction, type Tone } from '@/components/record/Record'
import { PoTimeline, type TimelineStep } from '@/components/purchasing/PoTimeline'
import { priceVerdict, usePriceCompare, type PriceVerdict } from '@/lib/poPriceCheck'
import {
  Pencil, FileText, Clock, CheckCircle2, Building2, Trash2,
  Package, TruckIcon, XCircle, Send, Check, AlertCircle, Printer, Receipt, Link2Off, Plus, ClipboardCheck, Undo2, HardHat, Scissors, TrendingUp, PackageCheck
} from 'lucide-react'
import { DELIVERY_MODES, deliveryWords, setPoDelivery, type DeliveryMode } from '@/lib/receiving'
import { OpenAdvancesWarning } from '@/components/purchasing/OpenAdvancesWarning'
import { fetchPoDetail } from '@/lib/poDetail'
import { VendorOrdersToCollect } from '@/components/purchasing/VendorOrdersToCollect'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { PRICE_CHECK_PERCENT, priceOverEstimate } from '@/lib/purchasing'
import { VAT_RATE, WHT_RATE, WHT_SUBTOTAL_THRESHOLD } from '@/lib/poTax'
import { PickupAdvice } from '@/components/transport/PickupAdvice'
import { canSeePoVatGoal, usePoVatGoal, usePoVatToggle } from '@/lib/poVatGoal'
import { PoVatPanel } from '@/components/purchasing/PoVatGoal'
import { useTaxImpact } from '@/lib/taxImpact'
import { TaxTag } from '@/components/tax/TaxTag'
import { useMarkEntityRead } from '@/lib/notifications'
import { ExpensePaymentsPanel } from '@/components/payments/ExpensePaymentsPanel'
import { PoPaymentPanel } from '@/components/purchasing/PoPaymentPanel'
import { usePoPaymentStatus } from '@/lib/poPayment'
import { subLedgerOptions, useLedgerGroups } from '@/lib/ledgerGroups'
import { PaymentPlanEditor } from '@/components/payments/PaymentPlanEditor'
import { PART_KIND_LABEL, WHT_MODE_LABEL, newRowKey, savePoPlan } from '@/lib/expensePayments'
import type { ExpenseWhtMode, PoPlanPart } from '@/types/database'

const CARGO_SIZES: { value: VehicleCapacityClass; label: string }[] = [
  { value: 'motorbike', label: 'Motorbike load' },
  { value: 'light',     label: 'Light (pickup/van)' },
  { value: 'medium',    label: 'Medium (truck)' },
  { value: 'heavy',     label: 'Heavy (full truck+)' },
]

type BundleDetail = {
  id: string
  bundle_code: string
  vendor_id: string | null
  vendor_name: string | null
  status: SourcingBundleStatus
  procurement_officer_id: string | null
  submitted_at: string | null
  approved_by: string | null
  approved_at: string | null
  ordered_at: string | null
  fulfilled_at: string | null
  expected_delivery_date: string | null
  delivery_mode: DeliveryMode | null
  notes: string | null
  finance_notes: string | null
  expense_id: string | null
  total_value: number
  discount_kind: SourcingBundleDiscountKind
  discount_value: number
  discount_reason: string | null
  discount_etb: number
  items_subtotal_etb: number
  payment_pattern: SourcingBundlePaymentPattern
  payment_plan: PoPlanPart[] | null
  plan_wht_mode: ExpenseWhtMode
  created_at: string
  closed_short_at: string | null
  closed_short_reason: string | null
  vendors: { vendor_name: string; wth_eligible: boolean | null } | null
  procurement_officer: { full_name: string } | null
  approver: { full_name: string } | null
  expenses: {
    id: string; expense_code: string | null; item_service_description: string | null; amount_etb: number | null
    approval_status: string; payment_state: string
    in_parts: boolean; paid_to_date_etb: number; wht_mode: ExpenseWhtMode; credit_applied_etb: number | null
    wht_amount: number | null; finance_approved_by: string | null; account_id: string | null; payment_method: string | null
    sourcing_bundle_id: string | null; expense_type: string | null
  } | null
  sourcing_bundle_items: {
    id: string
    order_item_id: string
    quantity_actual: number | null
    unit_price_actual: number | null
    notes: string | null
    sort_order: number
    variant_id: string | null
    order_items: {
      id: string
      stock_item_id: string | null
      item_name: string
      specifications: string | null
      unit: string | null
      quantity: number
      unit_price_est: number | null
      order_id: string
      orders: {
        request_code: string
        order_name: string
        projects: { project_name: string } | null
      } | null
    } | null
  }[]
}

const STATUS_STEPS: { status: SourcingBundleStatus; label: string; icon: React.ReactNode }[] = [
  { status: 'drafting',  label: 'Drafting',         icon: <FileText className="h-3.5 w-3.5" /> },
  { status: 'submitted', label: 'Awaiting Finance',  icon: <Clock className="h-3.5 w-3.5" /> },
  { status: 'approved',  label: 'Finance Approved',  icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
  { status: 'ordered',   label: 'Ordered',           icon: <TruckIcon className="h-3.5 w-3.5" /> },
  { status: 'fulfilled', label: 'Fulfilled',         icon: <Package className="h-3.5 w-3.5" /> },
]

const STATUS_ORDER: SourcingBundleStatus[] = ['drafting', 'submitted', 'approved', 'ordered', 'fulfilled', 'cancelled']



function buildPoHtml(p: {
  bundle: BundleDetail
  vendorDisplay: string
  sortedItems: BundleDetail['sourcing_bundle_items']
  itemsSubtotal: number
  discountEtb: number
  grandTotal: number
  vatAmount: number
  grossTotal: number
  whtAmount: number
  whtEligible: boolean
  netPayable: number
  vendorTin?: string | null
  vendorPhone?: string | null
  payTo?: string | null
  signoff?: CompanySignoff | null
  verify?: VerifyInfo | null
  draft?: boolean
  variantLabels?: Record<string, string>
}): string {
  const { bundle, vendorDisplay, sortedItems, itemsSubtotal, discountEtb, grandTotal, vatAmount, grossTotal, whtAmount, whtEligible, netPayable } = p
  const prof = docProfile()
  const lbl = (en: string) => `${en}${amOf(en) ? `<span class="am">${amOf(en)}</span>` : ''}`

  const rows = sortedItems.map((item, i) => {
    const oi = item.order_items
    const lineTotal = (item.quantity_actual ?? 0) * (item.unit_price_actual ?? 0)
    return `
    <tr>
      <td class="c">${i + 1}</td>
      <td>
        <div style="font-weight:600">${esc(oi?.item_name ?? '—')}${p.variantLabels?.[item.id] ? ` <span style="font-weight:400">— ${esc(p.variantLabels[item.id])}</span>` : ''}</div>
        ${oi?.specifications ? `<div style="font-size:8.4pt;color:#6b6453;margin-top:2px">${escLines(oi.specifications)}</div>` : ''}
      </td>
      <td style="font-size:8.6pt;color:#6b6453">${esc(oi?.orders?.request_code ?? '—')}</td>
      <td class="r">${esc(item.quantity_actual ?? oi?.quantity ?? '—')}</td>
      <td class="c">${esc(oi?.unit ?? '—')}</td>
      <td class="r">${item.unit_price_actual != null ? docMoney(item.unit_price_actual, '') : '—'}</td>
      <td class="r">${lineTotal > 0 ? docMoney(lineTotal, '') : '—'}</td>
    </tr>`
  }).join('')

  const people = `<div class="lbl">${lbl('Procurement officer')}</div><div style="font-weight:600">${esc(bundle.procurement_officer?.full_name ?? '—')}</div>
    ${bundle.approver ? `<div class="lbl" style="margin-top:8px">${lbl('Approved by')}</div><div style="font-weight:600">${esc(bundle.approver.full_name)}</div>` : ''}`

  const terms = [
    `Please quote <b>${esc(bundle.bundle_code)}</b> on your delivery note and on your invoice.`,
    bundle.expected_delivery_date ? `Deliver by <b>${esc(docDate(bundle.expected_delivery_date))}</b>, or tell us straight away if that date can't be met.` : null,
    'Goods are counted and checked on arrival; anything short, damaged or not to specification may be returned.',
    `Invoice ${esc(companyName())}${prof.tin ? `, TIN ${esc(prof.tin)}` : ''}, for the amounts on this order.`,
    whtEligible ? 'Withholding tax is deducted from payment as the law requires; we send you the withholding receipt.' : null,
  ].filter(Boolean)

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>${esc(bundle.bundle_code)} - ${esc(companyName())}</title>
<style>
${documentBaseCss}
@page{margin:12mm 12mm 15mm}
body{padding:0;font-size:10pt;line-height:1.5;position:relative}
.doc-totals tr.disc td{color:#1f6a4d}
.doc-totals tr.wht td{color:#8a5a12}
.doc-totals tr.gross td{border-top:1px solid #dccfa9;font-weight:600}
</style>
</head>
<body>
${p.draft ? '<div class="doc-watermark">DRAFT</div>' : ''}
${renderLetterhead({
  docTitle: 'PURCHASE ORDER',
  docCode: bundle.bundle_code,
  meta: [
    ['Date', esc(docDate(bundle.approved_at ?? bundle.created_at))],
    ...(bundle.expected_delivery_date ? [['Expected delivery', esc(docDate(bundle.expected_delivery_date))] as [string, string]] : []),
  ],
  gradient: 'purchaseOrder',
  date: bundle.approved_at ?? bundle.created_at,
})}
${renderParty({ label: 'Vendor', name: vendorDisplay, tin: p.vendorTin, lines: [p.vendorPhone, p.payTo], right: people })}
<table class="doc-table">
  <thead>
    <tr>
      <th class="c" style="width:40px">${bi('#')}</th>
      <th>${bi('Description')}</th>
      <th style="width:92px">${bi('Reference')}</th>
      <th class="r" style="width:58px">${bi('Qty')}</th>
      <th class="c" style="width:58px">${bi('Unit')}</th>
      <th class="r" style="width:104px">${bi('Unit price')} <span style="font-weight:400;opacity:.8">(ETB)</span></th>
      <th class="r" style="width:116px">${bi('Amount')} <span style="font-weight:400;opacity:.8">(ETB)</span></th>
    </tr>
  </thead>
  <tbody>${rows}</tbody>
</table>
<table class="doc-totals">
  ${discountEtb > 0 ? `<tr><td>Subtotal before discount</td><td style="text-align:right">${docMoney(itemsSubtotal)}</td></tr>
  <tr class="disc"><td>Vendor discount${bundle.discount_kind === 'percent' ? ` (${Number(bundle.discount_value)}%)` : ''}${bundle.discount_reason ? ` · ${esc(bundle.discount_reason)}` : ''}</td><td style="text-align:right">−${docMoney(discountEtb)}</td></tr>` : ''}
  <tr><td>${lbl('Subtotal')}</td><td style="text-align:right">${docMoney(grandTotal)}</td></tr>
  <tr><td>VAT (15%)${amOf('VAT') ? `<span class="am">${amOf('VAT')}</span>` : ''}</td><td style="text-align:right">${docMoney(vatAmount)}</td></tr>
  ${whtEligible ? `<tr class="gross"><td>Gross total (before WHT)</td><td style="text-align:right">${docMoney(grossTotal)}</td></tr>
  <tr class="wht"><td>Withholding tax (3%)</td><td style="text-align:right">−${docMoney(whtAmount)}</td></tr>` : ''}
  <tr class="grand"><td>${lbl('Net payable')}</td><td style="text-align:right">${docMoney(netPayable)}</td></tr>
</table>
${renderWords(amountInWords(netPayable))}
${bundle.notes ? `${renderHeading('Notes')}<div style="font-size:9.3pt">${escLines(bundle.notes)}</div>` : ''}
${renderHeading('Terms')}
<ol class="doc-terms">${terms.map(t => `<li>${t}</li>`).join('')}</ol>
${renderSignoff({ signoff: p.signoff, verify: p.verify, receivedBy: true })}
${renderFooter(bundle.bundle_code, DOCUMENT_GRADIENTS.purchaseOrder.from, bundle.approved_at ?? bundle.created_at)}
</body>
</html>`
}

/** A line's price against the best paid lately for the same item (lib/poPriceCheck). */
function PriceTag({ v, align = 'left' }: { v: PriceVerdict | null; align?: 'left' | 'right' }) {
  if (!v || v.kind === 'near') return null
  const cls = `mt-0.5 text-[11px] font-medium ${align === 'right' ? 'text-right' : ''}`
  return v.kind === 'best'
    ? <p className={`${cls} text-emerald-600 dark:text-emerald-400`} title={`The lowest of ${v.buys} buys in the last 180 days`}>Best price</p>
    : <p className={`${cls} text-amber-600 dark:text-amber-400`} title={`${v.vendor} sold it at ${formatCurrency(v.best)}${v.at ? ` on ${formatDate(v.at)}` : ''}`}>
        {v.pct}% above best · {formatCurrency(v.extra)} more
      </p>
}

function ReceivedCell({ r }: { r: BundleLineReceipt | undefined }) {
  if (!r) return <td className="px-4 py-3" />
  const out = Number(r.outstanding)
  return (
    <td className="px-4 py-3 text-right tabular-nums">
      <span className={out > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'}>{Number(r.received)}</span>
      {out > 0 && <span className="block text-[10px] text-slate-400">{out} to come</span>}
      {Number(r.rejected) > 0 && <span className="block text-[10px] text-red-500">{Number(r.rejected)} refused</span>}
    </td>
  )
}

export default function PurchaseOrderPage() {
  const { id } = useParams<{ id: string }>()
  // Opening the purchase order reads its notifications.
  useMarkEntityRead(id)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const { role, profile, isOpsManager } = useAuth()
  // Admin toggle (shared with the PO list): this PO's effect on the month's VAT goal.
  const vatAllowed = canSeePoVatGoal(role)
  const [vatOn, setVatOn] = usePoVatToggle()
  const { data: vatGoal } = usePoVatGoal(vatAllowed && vatOn, null)
  // Its T-tag, shared with the expense raised from it (migration 423).

  const [financeNotes, setFinanceNotes] = useState<string>('')
  const [showRejectPanel, setShowRejectPanel] = useState(false)
  // 574: an approved PO goes back to drafting (before it's ordered) to be fixed and approved again.
  const [sendBackOpen, setSendBackOpen] = useState(false)
  const [sendBackReason, setSendBackReason] = useState('')
  // Finance picks the general ledger as they approve, so the bill is cleared to pay when it's made (538).
  const [approveLedger, setApproveLedger] = useState<string | null>(null)
  const { data: ledgerCats = [] } = useCategories()
  const { data: payStatus } = usePoPaymentStatus(id, ['admin', 'finance', 'procurement_officer', 'operations_manager', 'executive'].includes(role ?? ''))
  // Sub ledgers inside procurement's general ledger come first (547).
  const { groups: ledgerGroups } = useLedgerGroups()
  const procurementGl = payStatus?.general_ledger ?? null
  const ledgerOptions = useMemo(() => subLedgerOptions(ledgerGroups, ledgerCats as { id: string; category_name: string }[], procurementGl?.id),
    [ledgerGroups, ledgerCats, procurementGl?.id])
  const [transitioning, setTransitioning] = useState(false)
  const [closingAdvance, setClosingAdvance] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const { data: signoff } = useCompanySignoff()
  useCompanyProfile()

  // Queue-pickup panel (C3) — raising the transport job right at PO
  // placement instead of only offering a click-through to a separate form.
  const [showQueuePanel, setShowQueuePanel] = useState(false)
  // How the goods come (520): asked when the order is placed, changeable
  // while it waits for them.
  const [deliveryPanel, setDeliveryPanel] = useState<null | 'order' | 'change'>(null)
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>('hired')
  const [deliveryDate, setDeliveryDate] = useState(() => new Date().toISOString().slice(0, 10))
  const [queueDriverId, setQueueDriverId] = useState<string | null>(null)
  const [queueVehicleId, setQueueVehicleId] = useState<string | null>(null)
  const [queueCargoSize, setQueueCargoSize] = useState<VehicleCapacityClass | ''>('')
  const [queueDurationHours, setQueueDurationHours] = useState('')
  const [queuing, setQueuing] = useState(false)

  const { data: allStaff = [] } = useStaff()
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const driverOptions = (() => {
    const drivers = (allStaff as any[]).filter(s => s.role === 'Driver')
    return (drivers.length > 0 ? drivers : (allStaff as any[])).map(s => ({ id: s.id, label: s.employee_name, sub: s.role ?? undefined }))
  })()
  /* eslint-enable @typescript-eslint/no-explicit-any */

  // Dedicated vehicle per driver (migration 166) — how the fleet
  // actually operates, so picking a driver here should default straight
  // to their own vehicle rather than making someone re-pick it from a
  // ranked list every time. Still overridable (e.g. their vehicle is in
  // maintenance) — this only sets the initial value.
  const { data: fleetVehicles = [] } = useQuery({
    queryKey: ['vehicles-for-dedicated-lookup'],
    queryFn: async () => {
      const { data, error } = await supabase.from('vehicles').select('id, name, status, assigned_driver_id').eq('active', true)
      if (error) throw error
      return data as { id: string; name: string; status: string; assigned_driver_id: string | null }[]
    },
    enabled: showQueuePanel,
  })
  const vehicleByDriver = new Map(fleetVehicles.filter(v => v.assigned_driver_id).map(v => [v.assigned_driver_id as string, v]))

  function pickQueueDriver(driverId: string | null) {
    setQueueDriverId(driverId)
    const dedicated = driverId ? vehicleByDriver.get(driverId) : null
    if (dedicated) setQueueVehicleId(dedicated.id)
  }

  const { data: suggestedVehicles = [] } = useQuery({
    queryKey: ['suggest-vehicles', queueCargoSize],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('suggest_vehicles_for_transport', { p_cargo_size: queueCargoSize || null })
      if (error) throw error
      return data as SuggestedVehicle[]
    },
    enabled: showQueuePanel,
  })

  const { data: bundle, isLoading, error: bundleError } = useQuery({
    queryKey: ['sourcing-bundle-detail', id],
    retry: false,
    queryFn: async () => (await fetchPoDetail(id!)) as unknown as BundleDetail,
  })

  // The tax tag reads a large list; fetch it once the order itself is in.
  const { data: impact, byPo: impactByPo } = useTaxImpact(!!bundle)

  const { data: expenseOptions = [] } = useQuery({
    queryKey: ['expenses-lookup-for-bundle'],
    // Only a PO without an expense shows "link an existing expense".
    enabled: !!bundle && !bundle.expense_id,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('expenses')
        .select('id, expense_code, item_service_description, amount_etb')
        .order('created_at', { ascending: false })
        .limit(500)
      if (error) throw error
      return (data ?? []).map(e => ({
        id: e.id,
        label: e.expense_code ?? '(no code)',
        sub: [e.item_service_description, e.amount_etb != null ? formatCurrency(e.amount_etb) : null].filter(Boolean).join(' · '),
      }))
    },
  })

  const { data: transportJob } = useQuery({
    queryKey: ['transport-job-for-bundle', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('transportation_requests')
        .select('id, request_name, job_status')
        .eq('sourcing_bundle_id', id!)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (error) throw error
      return data as { id: string; request_name: string | null; job_status: TransportJobStatus } | null
    },
    enabled: !!id,
  })

  // An order can arrive in several deliveries (371), each its own GRN.
  const { data: grns } = useQuery({
    queryKey: ['grns-for-bundle', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('goods_received_notes')
        .select('id, grn_code, received_at, notes, site_delivery_note_id')
        .eq('sourcing_bundle_id', id!)
        .order('received_at', { ascending: false })
      if (error) throw error
      return data as { id: string; grn_code: string; received_at: string; notes: string | null; site_delivery_note_id: string | null }[]
    },
    enabled: !!id,
  })
  const grn = grns === undefined ? undefined : (grns[0] ?? null)

  const { data: receipts = [] } = useQuery({
    queryKey: ['bundle-line-receipts', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_bundle_line_receipts').select('*').eq('bundle_id', id!)
      if (error) throw error
      return data as BundleLineReceipt[]
    },
    enabled: !!id,
  })

  const { data: sdns = [] } = useQuery({
    queryKey: ['sdns-for-bundle', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('site_delivery_notes')
        .select('id, sdn_code, status, project_name, issued_at, signed_at')
        .eq('sourcing_bundle_id', id!)
        .order('issued_at', { ascending: false })
      if (error) throw error
      return data as { id: string; sdn_code: string; status: SdnStatus; project_name: string | null; issued_at: string; signed_at: string | null }[]
    },
    enabled: !!id,
  })

  const { data: variantsByItem } = useVariantsForItems((bundle?.sourcing_bundle_items ?? []).map(i => i.order_items?.stock_item_id))

  const bundleHint = useMemo(() => {
    if (!bundle || grn === undefined) return null
    return resolveHint({
      entityType: 'purchase_order',
      id: bundle.id,
      status: bundle.status,
      orderedAt: bundle.ordered_at,
      hasGrn: !!grn,
      hasExpense: !!bundle.expense_id,
    })
  }, [bundle, grn])

  // Each line against the best price paid for the item lately (v_vendor_price_compare).
  const { data: priceRows } = usePriceCompare()

  if (isLoading) return <div className="py-16 text-center text-sm text-slate-400">Loading…</div>
  if (bundleError) {
    return (
      <div className="py-16 text-center">
        <p className="text-sm font-medium text-red-500">Couldn't load this bundle</p>
        <p className="text-xs text-slate-400 mt-1 max-w-md mx-auto">{(bundleError as { message?: string }).message ?? String(bundleError)}</p>
      </div>
    )
  }
  if (!bundle) return <div className="py-16 text-center text-sm text-slate-400">Purchase order not found.</div>

  const status = bundle.status
  const statusIdx = STATUS_ORDER.indexOf(status)
  const vendorDisplay = bundle.vendors?.vendor_name ?? bundle.vendor_name ?? '—'

  const isAdmin = role === 'admin'
  const isManager = role === 'executive'
  const isFinance = role === 'finance'
  const isProcurement = role === 'procurement_officer'
  const isStockOrLogistics = role === 'stock_manager' || role === 'logistics_officer'
  const isOperationsManager = isOpsManager

  // The PO approval ladder, per Operations Manual v0.1 §6:
  //   Procurement Officer -> 30,000 -> Operations Manager -> 500,000 -> CEO/MD
  // Both caps are enforced server-side in RLS off the same total_value
  // column (ops_manager in 133, procurement_officer capped at 30,000 in
  // 255, originally 50,000 in 149/163); these constants only keep the
  // buttons honest about what the database will actually allow.
  // `executive` is the CEO/MD tier and admin remains uncapped.
  const PROCUREMENT_APPROVAL_CAP = 30000
  const OPS_MANAGER_APPROVAL_CAP = 500000
  const bundleValue = bundle.total_value ?? 0
  const isOpsManagerWithinCap = isOperationsManager && bundleValue <= OPS_MANAGER_APPROVAL_CAP
  const isProcurementWithinCap = isProcurement && bundleValue <= PROCUREMENT_APPROVAL_CAP

  const canEdit = (isProcurement || isAdmin || isManager) && status === 'drafting'
  const canSubmit = (isProcurement || isAdmin || isManager) && status === 'drafting'
  const canApprove = ((isFinance || isAdmin) || isOpsManagerWithinCap || isProcurementWithinCap) && status === 'submitted'
  const canReject = ((isFinance || isAdmin || isManager) || isOpsManagerWithinCap || isProcurementWithinCap) && (status === 'submitted')
  const canMarkOrdered = (isProcurement || isAdmin || isManager) && status === 'approved'
  // The figures are frozen once approved; a change agreed before ordering
  // (a vendor discount, a wrong line) means sending it back, not editing it.
  const canSendBack = status === 'approved' && !bundle.ordered_at && !bundle.expense_id
    && (isFinance || isAdmin || isManager || (!!profile?.id && bundle.approved_by === profile.id))
  const canCancel = (isAdmin || isManager) && !['fulfilled', 'cancelled'].includes(status)

  // Fulfillment is no longer a self-service click — it only happens as a
  // side effect of a stock_manager/logistics_officer recording a real GRN.
  // How the goods travel (531): a hired truck (found on the day, recorded
  // with its fare when marking collected; big loads booked ahead), our own
  // truck (booked ahead here), or the vendor delivers. 'collect' reads as hired.
  const mode: DeliveryMode = bundle.delivery_mode === 'vendor_delivers' || bundle.delivery_mode === 'own_truck' ? bundle.delivery_mode : 'hired'
  const fetched = mode !== 'vendor_delivers'
  const canRequestTransport = (isProcurement || isAdmin || isManager) && status === 'ordered' && !transportJob && fetched
  // Receiving stays open until every line is accounted for — a delivery
  // can come in parts (371). We fetch it: Mark collected. It's brought: receipt form / site note.
  const canRecordGrn = (isStockOrLogistics || isAdmin) && status === 'ordered' && !fetched
  // Whoever holds the goods records them; only the buyer signs (531).
  const canCollect = (isStockOrLogistics || isAdmin || isProcurement || !!profile?.is_logistics_officer) && status === 'ordered' && fetched
  const canChangeDelivery = (isProcurement || isAdmin || isManager || bundle.procurement_officer_id === profile?.id) && ['approved', 'ordered'].includes(status)
  const receiptByItem = new Map(receipts.map(r => [r.bundle_item_id, r]))
  const receivedAny = receipts.some(r => Number(r.received) > 0)
  const outstandingLines = receipts.filter(r => Number(r.outstanding) > 0)
  const openSdns = sdns.filter(s => s.status === 'issued' || s.status === 'exceptions')
  const isIssuer = isProcurement || isAdmin || isManager || role === 'logistics_officer' || !!profile?.is_logistics_officer
  const canIssueSdn = isIssuer && status === 'ordered' && !fetched && outstandingLines.some(r => !!r.project_id)
  const canCloseShort = (isProcurement || isAdmin || isManager) && status === 'ordered' && (grns?.length ?? 0) > 0 && openSdns.length === 0
  const transportClearForExpense = !transportJob || transportJob.job_status === 'in_progress' || transportJob.job_status === 'completed'
  // Pay on delivery: the expense is prepared when the whole order has
  // arrived (or is closed short), not at the first delivery.
  const canCreateExpense = !!grn && status === 'fulfilled' && transportClearForExpense

  // Advance payment (pattern B, migration 110): the vendor demands
  // payment before goods arrive, so the expense has to exist before a
  // GRN does — the opposite gate from canCreateExpense above, and only
  // for bundles that actually declared this pattern. Since 342 the
  // database prepares it the moment the PO is marked ordered, so this
  // button is only the fallback for one whose expense was unlinked.
  // Creating the expense does NOT itself send money; it still goes
  // through the normal finance-approval and to-pay-queue flow, landing in
  // payment_state = 'advance' instead of the usual 'sent'/'paid'.
  const isPayInAdvance = bundle.payment_pattern === 'pay_in_advance'
  const canCreateAdvanceExpense = isPayInAdvance && ['ordered', 'fulfilled'].includes(status) && !grn && !bundle.expense_id
  const canCloseAdvance = (isFinance || isAdmin) && !!grn && bundle.expenses?.payment_state === 'advance'

  const sortedItems = [...(bundle.sourcing_bundle_items ?? [])].sort((a, b) => a.sort_order - b.sort_order)
  const verdicts = new Map(sortedItems.map(it => [it.id, priceVerdict({
    stock_item_id: it.order_items?.stock_item_id, variant_id: (it as { variant_id?: string | null }).variant_id ?? null,
    unit: it.order_items?.unit, price: it.unit_price_actual, qty: it.quantity_actual,
  }, bundle.vendor_id, priceRows)]))
  const dearLines = [...verdicts.values()].filter((v): v is Extract<PriceVerdict, { kind: 'dear' }> => v?.kind === 'dear')
  const dearExtra = dearLines.reduce((t, v) => t + v.extra, 0)
  // Lines priced well above the request's own estimate (the price check).
  const overByItem = new Map<string, number>()
  for (const it of sortedItems) {
    const pct = priceOverEstimate(it.order_items?.unit_price_est, it.unit_price_actual)
    if (pct != null) overByItem.set(it.id, pct)
  }
  const variantLabel = (item: BundleDetail['sourcing_bundle_items'][number]) =>
    item.variant_id ? variantsByItem?.get(item.order_items?.stock_item_id ?? '')?.find(v => v.id === item.variant_id)?.label ?? null : null
  // The buyer confirms which product was bought (372): a line whose stock
  // item has variants can't go for approval without one.
  const linesMissingVariant = sortedItems.filter(i => !i.variant_id && (variantsByItem?.get(i.order_items?.stock_item_id ?? '')?.length ?? 0) > 0)

  const itemsSubtotal = sortedItems.reduce((sum, item) =>
    sum + (item.quantity_actual ?? 0) * (item.unit_price_actual ?? 0), 0)

  // The vendor discount comes from the bundle, already resolved to birr and
  // clamped by the database (299) — it is not recomputed here, so the PO
  // shows the same figure the approval caps were checked against.
  const discountEtb = Number(bundle.discount_etb ?? 0)
  // grandTotal is the discounted subtotal from here down: it is what the
  // vendor invoices, so VAT is charged on it and withholding is measured
  // against it.
  const grandTotal = Math.max(itemsSubtotal - discountEtb, 0)

  // Vendor must be tax-registered AND the PO subtotal must clear the
  // withholding bracket floor — either alone is not sufficient.
  const whtEligible = !!bundle.vendors?.wth_eligible && grandTotal > WHT_SUBTOTAL_THRESHOLD
  const vatAmount = grandTotal * VAT_RATE
  // Gross = what the vendor invoices. WHT is withheld from this at payment
  // and remitted to ERCA, so it is the figure the vendor's own invoice and
  // the withholding receipt are both written against — not netPayable.
  const grossTotal = grandTotal + vatAmount
  const whtAmount = whtEligible ? grandTotal * WHT_RATE : 0
  const netPayable = grossTotal - whtAmount

  const vendorRow = (bundle as unknown as { vendors: { tin?: string | null; phone_contact?: string | null; email?: string | null } | null }).vendors
  const poInput = { bundle, vendorDisplay, sortedItems, itemsSubtotal, discountEtb, grandTotal, vatAmount, grossTotal, whtAmount, whtEligible, netPayable,
    vendorTin: vendorRow?.tin ?? null, vendorPhone: vendorRow?.phone_contact ?? null, signoff: signoff ?? null,
    payTo: payStatus?.pay_to?.account ? `Pay to: ${[payStatus.pay_to.bank, payStatus.pay_to.account].filter(Boolean).join(' · ')}` : null,
    variantLabels: Object.fromEntries(sortedItems.map(i => [i.id, variantLabel(i)]).filter((e): e is [string, string] => !!e[1])) }
  // An approved order is what goes to the vendor; before that it's a draft.
  const poIssuable = ['approved', 'ordered', 'fulfilled'].includes(status)
  const bundleCode = bundle.bundle_code

  // Group by project for cost allocation. A discount is negotiated on the
  // order as a whole, so each project carries it in proportion to what it
  // contributed — otherwise these would add up to the undiscounted total
  // and read as more than 100% of the PO.
  const discountRatio = itemsSubtotal > 0 ? grandTotal / itemsSubtotal : 1
  const projectAllocations = sortedItems.reduce<Record<string, { name: string; total: number }>>((acc, item) => {
    const project = item.order_items?.orders?.projects?.project_name ?? 'No project'
    const lineTotal = (item.quantity_actual ?? 0) * (item.unit_price_actual ?? 0) * discountRatio
    if (!acc[project]) acc[project] = { name: project, total: 0 }
    acc[project].total += lineTotal
    return acc
  }, {})

  async function transition(nextStatus: SourcingBundleStatus, extra?: Record<string, any>) {
    setTransitioning(true)
    try {
      const patch: Record<string, any> = { status: nextStatus, ...extra }
      if (nextStatus === 'submitted') patch.submitted_at = new Date().toISOString()
      if (nextStatus === 'approved') { patch.approved_by = profile?.id; patch.approved_at = new Date().toISOString() }
      if (nextStatus === 'ordered') patch.ordered_at = new Date().toISOString()
      if (nextStatus === 'fulfilled') patch.fulfilled_at = new Date().toISOString()

      const { error } = await supabase.from('sourcing_bundles').update(patch).eq('id', id!)
      if (error) throw error

      if (nextStatus === 'cancelled') {
        // Release this bundle's line items so they can be re-sourced:
        // delete the bundle_items rows (allowed once cancelled — see
        // migration 056) and revert their order_items back to pending.
        const itemIds = (bundle?.sourcing_bundle_items ?? []).map(i => i.order_item_id)
        const { error: delErr } = await supabase.from('sourcing_bundle_items').delete().eq('bundle_id', id!)
        if (delErr) throw delErr
        if (itemIds.length > 0) {
          const { error: revertErr } = await supabase.from('order_items').update({ status: 'pending' }).in('id', itemIds)
          if (revertErr) throw revertErr
        }
      }

      qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] })
      qc.invalidateQueries({ queryKey: ['sourcing-bundles'] })
      qc.invalidateQueries({ queryKey: ['order-item-counts'] })
      // Ordering a pay-in-advance PO prepares its expense in the database
      // (342), and cancelling removes one nobody has touched yet.
      if (nextStatus === 'ordered' || nextStatus === 'cancelled') qc.invalidateQueries({ queryKey: ['expenses'] })
      toast(
        nextStatus === 'ordered' && bundle?.payment_pattern === 'pay_in_advance' && !bundle?.expense_id
          ? 'Marked as ordered — the advance expense is prepared and waiting for finance approval'
          : `Bundle moved to ${nextStatus}`,
        'success',
      )
      setShowRejectPanel(false)
      setFinanceNotes('')
    } catch (err: any) {
      toast(err.message, 'error')
    } finally {
      setTransitioning(false)
    }
  }

  // C3: raise the pickup job directly at PO placement, pre-assigned to
  // a driver, tied to this bundle — instead of only offering a
  // click-through to a blank transport form later.
  async function handleQueuePickup() {
    if (!bundle) return
    setQueuing(true)
    try {
      const { error } = await supabase.from('transportation_requests').insert([{
        request_name: `Pickup — ${bundle.bundle_code}`,
        job_type: 'purchase_pickup',
        transport_mode: 'own_fleet',
        job_status: queueDriverId || queueVehicleId ? 'assigned' : 'requested',
        priority: 'normal',
        sourcing_bundle_id: id,
        vendor_id: bundle.vendor_id,
        vendor_name: bundle.vendor_id ? null : (bundle.vendors?.vendor_name ?? bundle.vendor_name),
        requested_by_id: profile?.id,
        requested_date: new Date().toISOString().slice(0, 10),
        assigned_staff_id: queueDriverId,
        vehicle_id: queueVehicleId,
        cargo_size_estimate: queueCargoSize || null,
        expected_duration_hours: queueDurationHours ? parseFloat(queueDurationHours) : null,
      }])
      if (error) throw error
      if (queueVehicleId) await supabase.from('vehicles').update({ status: 'on_job' }).eq('id', queueVehicleId)
      qc.invalidateQueries({ queryKey: ['transport-job-for-bundle', id] })
      qc.invalidateQueries({ queryKey: ['transportation'] })
      qc.invalidateQueries({ queryKey: ['vehicles'] })
      toast('Pickup queued', 'success')
      setShowQueuePanel(false)
      setQueueDriverId(null); setQueueVehicleId(null); setQueueCargoSize(''); setQueueDurationHours('')
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), 'error')
    } finally {
      setQueuing(false)
    }
  }

  async function linkExpense(expenseId: string | null) {
    const { error } = await supabase.from('sourcing_bundles').update({ expense_id: expenseId }).eq('id', id!)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] })
    toast(expenseId ? 'Linked to expense' : 'Expense link removed', 'success')
  }

  async function handleCloseAdvance() {
    const expenseId = bundle?.expenses?.id
    if (!expenseId) return
    setClosingAdvance(true)
    const { error } = await supabase.rpc('close_vendor_advance', { p_expense_id: expenseId })
    setClosingAdvance(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] })
    qc.invalidateQueries({ queryKey: ['v-open-vendor-advances'] })
    toast('Advance closed — expense is now paid', 'success')
  }

  async function handleDelete() {
    if (!window.confirm('Delete this purchase order? This cannot be undone.')) return
    const { error } = await supabase.from('sourcing_bundles').delete().eq('id', id!)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['sourcing-bundles'] })
    navigate('/sourcing')
    toast('Bundle deleted', 'success')
  }

  function refreshReceipts() {
    qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] })
    qc.invalidateQueries({ queryKey: ['grns-for-bundle', id] })
    qc.invalidateQueries({ queryKey: ['bundle-line-receipts', id] })
    qc.invalidateQueries({ queryKey: ['sdns-for-bundle', id] })
    qc.invalidateQueries({ queryKey: ['sourcing-bundles'] })
    qc.invalidateQueries({ queryKey: ['grn-register'] })
  }

  async function handleUndoGrn(g: { id: string; grn_code: string; site_delivery_note_id: string | null }) {
    if (!window.confirm(`Delete GRN ${g.grn_code}? What it received goes back to outstanding, and the PO returns to "Ordered" if anything is then still to come.${g.site_delivery_note_id ? ' It was signed on site, so its delivery note goes back to procurement to confirm.' : ''} This cannot be undone.`)) return
    const { error } = await supabase.rpc('undo_grn_fulfillment', { p_grn_id: g.id })
    if (error) { toast(error.message, 'error'); return }
    refreshReceipts()
    toast(`GRN ${g.grn_code} deleted`, 'success')
  }

  async function handleCloseShort() {
    const missing = outstandingLines.map(r => `${Number(r.outstanding)} ${r.unit ?? ''} ${r.item_name}`.trim()).join(', ')
    const reason = window.prompt(`Close ${bundleCode} without the rest?\n\nStill to come: ${missing}\n\nWhat never arrives isn't billed${isPayInAdvance ? ' — this order was paid in advance, so ask the vendor for a credit' : ''}. Say why:`)
    if (reason === null) return
    const { error } = await supabase.rpc('close_po_short', { p_bundle_id: id, p_reason: reason })
    if (error) { toast(error.message, 'error'); return }
    refreshReceipts()
    qc.invalidateQueries({ queryKey: ['expenses'] })
    toast('Order closed short — fulfilled with what arrived', 'success')
  }

  async function handleRevertLegacyFulfillment() {
    if (!window.confirm(`Revert ${bundleCode} to "Ordered"? This PO was fulfilled before GRN tracking existed, so there's no goods received record behind it — reverting it lets you record a real GRN. This cannot be undone.`)) return
    const { error } = await supabase.rpc('revert_legacy_fulfillment', { p_bundle_id: id! })
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] })
    qc.invalidateQueries({ queryKey: ['grns-for-bundle', id] })
    qc.invalidateQueries({ queryKey: ['sourcing-bundles'] })
    toast('Reverted to Ordered — you can now record a GRN', 'success')
  }

  const STATUS_TONE: Record<SourcingBundleStatus, Tone> = { drafting: 'slate', submitted: 'amber', approved: 'blue', ordered: 'violet', fulfilled: 'green', cancelled: 'red' }
  const statusLabel = STATUS_STEPS.find(s => s.status === status)?.label ?? status
  const projectNames = [...new Set(sortedItems.map(i => i.order_items?.orders?.projects?.project_name).filter(Boolean))] as string[]
  const stepDates: Record<string, string | null> = {
    drafting: bundle.created_at, submitted: bundle.submitted_at, approved: bundle.approved_at, ordered: bundle.ordered_at, fulfilled: bundle.fulfilled_at,
  }
  const lateDelivery = status === 'ordered' && !!bundle.expected_delivery_date && bundle.expected_delivery_date < new Date().toISOString().slice(0, 10)

  // What happens next, in one sentence, for whoever is looking.
  const nextStep = status === 'drafting' ? (canSubmit ? 'Check the items and prices, then submit it for approval.' : 'Procurement is still preparing this order.')
    : status === 'submitted' ? (canApprove ? 'Review it and approve, or send it back with what to change.'
      : `Waiting for approval — up to ${formatCurrency(PROCUREMENT_APPROVAL_CAP)} procurement, up to ${formatCurrency(OPS_MANAGER_APPROVAL_CAP)} operations manager, above that the CEO.`)
    : status === 'approved' ? (canMarkOrdered ? 'Place the order with the vendor, then mark it ordered.' : 'Approved — waiting for procurement to place the order.')
    : status === 'ordered' ? (
        openSdns.some(s => s.status === 'exceptions') ? 'A site signed for less than was sent — procurement needs to confirm the delivery note.'
        : openSdns.length ? 'On its way to site — the project manager signs for it on arrival.'
        : receivedAny ? `Part received — ${outstandingLines.length} line${outstandingLines.length === 1 ? '' : 's'} still to come.${lateDelivery ? ' Delivery is late — follow up with the vendor, or close the order short.' : ''}`
        : lateDelivery ? (bundle.delivery_mode === 'vendor_delivers'
            ? `The vendor was to deliver on ${formatDate(bundle.expected_delivery_date)}. Check with the site, then mark what came collected, or follow up with the vendor.`
            : `Bought on ${formatDate(bundle.expected_delivery_date)} and not marked collected yet. Mark it collected — the buyer signs — or cancel it.`)
        : mode === 'vendor_delivers'
          ? 'Waiting for the vendor to deliver. The site signs the delivery note, or the store records what came.'
          : 'Waiting for the goods. Mark them collected at the vendor: the buyer signs, and a hired truck is recorded with its fare. The site is told they are on their way.')
    : status === 'fulfilled' ? (bundle.closed_short_at
        ? `Closed short on ${formatDate(bundle.closed_short_at)}${bundle.closed_short_reason ? ` — ${bundle.closed_short_reason}` : ''}.`
        : `Received${bundle.fulfilled_at ? ` on ${formatDate(bundle.fulfilled_at)}` : ''}.`)
    : 'This purchase order was cancelled.'

  // The step's own actions go in the timeline, under the step the order is at;
  // the rest stay in the header and its menu.
  const allActions: RecordAction[] = [
          { label: 'Submit for approval', icon: Send, primary: true, disabled: transitioning, hidden: !canSubmit,
            onClick: () => linesMissingVariant.length
              ? toast(`Pick which variant was bought for: ${linesMissingVariant.map(i => i.order_items?.item_name ?? 'line').join(', ')} — edit the order`, 'error')
              : transition('submitted') },
          { label: 'Approve', icon: Check, onClick: () => (isFinance || isAdmin) && !approveLedger
              ? toast('Pick the sub ledger — the payment is cleared with the approval', 'error')
              : transition('approved', { finance_notes: financeNotes || null, ...((isFinance || isAdmin) ? { ledger_category_id: approveLedger } : {}) }),
            primary: true, disabled: transitioning, hidden: !canApprove || showRejectPanel },
          { label: 'Mark as ordered', icon: TruckIcon, onClick: () => { setDeliveryMode('hired'); setDeliveryDate(new Date().toISOString().slice(0, 10)); setDeliveryPanel('order') }, primary: true, disabled: transitioning, hidden: !canMarkOrdered || deliveryPanel === 'order' },
          { label: 'Mark collected', icon: PackageCheck, to: `/sourcing/${id}/collected`, primary: true, hidden: !canCollect },
          { label: 'Send to site', icon: HardHat, to: `/sourcing/${id}/sdn/new`, primary: !canCollect, hidden: !canIssueSdn },
          { label: 'Full receipt form', icon: ClipboardCheck, to: `/sourcing/${id}/grn/new`, hidden: !canRecordGrn },
          { label: 'Close short', icon: Scissors, onClick: handleCloseShort, hidden: !canCloseShort },
          { label: 'Request changes', icon: Undo2, onClick: () => setShowRejectPanel(true), hidden: !canReject || showRejectPanel },
          { label: 'Send back to drafting', icon: Undo2, onClick: () => setSendBackOpen(true), hidden: !canSendBack },
          { label: 'Edit', icon: Pencil, to: `/sourcing/${id}/edit`, hidden: !canEdit },
          { label: 'Book our truck', icon: TruckIcon, onClick: () => setShowQueuePanel(true), hidden: !canRequestTransport || mode !== 'own_truck' || showQueuePanel },
          { label: 'Print draft', icon: Printer, onClick: () => printHtml(buildPoHtml({ ...poInput, draft: true }), `${bundle.bundle_code} draft`), hidden: poIssuable },
          { label: 'Cancel purchase order', icon: XCircle, onClick: () => { if (window.confirm('Cancel this purchase order? Its items go back to their requests to be sourced again.')) transition('cancelled') }, danger: true, disabled: transitioning, hidden: !canCancel },
          { label: 'Delete', icon: Trash2, onClick: handleDelete, danger: true, hidden: !((isAdmin || isManager) && status === 'drafting') },
  ]
  const STEP_ACTIONS = new Set(['Submit for approval', 'Approve', 'Request changes', 'Mark as ordered', 'Mark collected', 'Send to site', 'Full receipt form', 'Close short'])
  const stepActions = allActions.filter(a => STEP_ACTIONS.has(a.label) && !a.hidden)
  const headerActions = allActions.filter(a => !STEP_ACTIONS.has(a.label)).map(a => ({ ...a, primary: false }))

  // The order's story for the timeline. A step is done once it has happened;
  // the first one that hasn't is where the order is now, and carries the buttons.
  const pay = bundle.expenses?.payment_state ?? null
  const paid = pay === 'paid' || pay === 'advance' || pay === 'sent'
  const daysLate = lateDelivery ? Math.max(1, Math.round((new Date(`${new Date().toISOString().slice(0, 10)}T00:00:00`).getTime() - new Date(`${bundle.expected_delivery_date}T00:00:00`).getTime()) / 86_400_000)) : 0
  // From the status, not the dates: an order sent back to drafting keeps its old dates.
  // A cancelled order shows the steps it had reached before it was cancelled.
  const stepIdx = (k: SourcingBundleStatus) => STATUS_ORDER.indexOf(k)
  const happened: Record<string, boolean> = Object.fromEntries(STATUS_STEPS.map(st => [st.status,
    status === 'cancelled' ? !!stepDates[st.status] && st.status !== 'fulfilled'
      : st.status === 'fulfilled' ? status === 'fulfilled' : stepIdx(st.status) <= statusIdx]))
  const nowKey = status === 'cancelled' || status === 'fulfilled' ? null : STATUS_STEPS.find(st => !happened[st.status])?.status ?? null
  const LABEL: Record<string, [string, string]> = {   // [done, now]
    drafting: ['Drafted', 'Drafting'],
    submitted: ['Sent for approval', 'To send for approval'],
    approved: ['Approved', 'Waiting for approval'],
    ordered: ['Ordered', 'To order from the supplier'],
    fulfilled: ['Received', receivedAny ? 'Part received' : lateDelivery ? `Received: ${daysLate} day${daysLate === 1 ? '' : 's'} late` : 'Waiting for the goods'],
  }
  const orderSteps: TimelineStep[] = STATUS_STEPS.map(st => {
    const now = st.status === nowKey
    return {
      key: st.status,
      label: LABEL[st.status][happened[st.status] ? 0 : 1],
      when: happened[st.status] && stepDates[st.status] ? formatDate(stepDates[st.status]!)
        : st.status === 'fulfilled' && bundle.expected_delivery_date && status !== 'cancelled' ? `due ${formatDate(bundle.expected_delivery_date)}` : null,
      state: happened[st.status] ? 'done' : now ? (st.status === 'fulfilled' && lateDelivery ? 'late' : 'current') : 'todo',
    }
  })
  const payStep: TimelineStep = {
    key: 'paid',
    label: paid ? (pay === 'advance' ? 'Paid in advance' : pay === 'sent' ? 'Sent to the bank' : 'Paid')
      : pay === 'approved_to_pay' ? 'Approved to pay, not paid yet' : isPayInAdvance ? 'To pay in advance' : 'To pay',
    state: paid ? 'done' : 'todo',
    note: bundle.expenses ? `${formatCurrency(Number(bundle.expenses.amount_etb ?? netPayable))}${bundle.expenses.in_parts ? `, in parts: ${formatCurrency(Number(bundle.expenses.paid_to_date_etb ?? 0))} paid so far` : ''}`
      : 'Prepared once the order is approved',
  }
  // Paid in advance comes before the goods; otherwise after they are received.
  const timeline: TimelineStep[] = status === 'cancelled'
    ? [...orderSteps.filter(st => st.state === 'done'), { key: 'cancelled', label: 'Cancelled', state: 'cancelled' }]
    : isPayInAdvance ? [...orderSteps.slice(0, 3), payStep, ...orderSteps.slice(3)] : [...orderSteps, payStep]

  return (
    <div className="pb-20 sm:pb-0">

      <RecordHeader
        back={{ to: '/sourcing', label: 'Purchase orders' }}
        code={bundle.bundle_code}
        title={vendorDisplay}
        pills={<>
          {id && <TaxTag item={impactByPo.get(id)} periodLabel={impact?.period.label} size="md" />}
          <Pill tone={STATUS_TONE[status]}>{status === 'cancelled' ? 'Cancelled' : statusLabel}</Pill>
          {isPayInAdvance && <Pill tone="amber">Pay in advance</Pill>}
          {lateDelivery && <Pill tone="red" icon={AlertCircle}>Delivery late</Pill>}
          {status === 'ordered' && receivedAny && <Pill tone="amber">Part received</Pill>}
          {bundle.closed_short_at && <Pill tone="amber" icon={Scissors}>Closed short</Pill>}
        </>}
        meta={[
          { icon: Receipt, value: <span className="font-semibold text-slate-700 dark:text-slate-200">{formatCurrency(netPayable)}</span>, label: 'Net' },
          ...(bundle.expected_delivery_date ? [{ icon: TruckIcon, value: `Delivery ${formatDate(bundle.expected_delivery_date)}`, tone: lateDelivery ? 'red' as const : undefined }] : []),
          ...(projectNames.length ? [{ icon: Building2, value: projectNames.length === 1 ? projectNames[0] : `${projectNames.length} projects` }] : []),
        ]}
        actions={headerActions}
      />

      {sendBackOpen && (
        <ActionDialog title="Send back to drafting" confirmLabel="Send back" busy={transitioning} canConfirm={!!sendBackReason.trim()}
          description="To change an approved order — a discount the vendor agreed, a wrong line — before it's ordered. It goes back to procurement to edit, then it is submitted and approved again. The printed copy is voided, so its QR code no longer vouches for the old figures."
          onClose={() => { setSendBackOpen(false); setSendBackReason('') }}
          onConfirm={async () => {
            setTransitioning(true)
            const { error } = await supabase.rpc('po_send_back_to_drafting', { p_bundle: id, p_reason: sendBackReason })
            setTransitioning(false)
            if (error) { toast(error.message, 'error'); return }
            for (const k of ['sourcing-bundle-detail', 'sourcing-bundles', 'issued-documents']) qc.invalidateQueries({ queryKey: [k] })
            toast('Sent back to drafting — procurement has been told', 'success')
            setSendBackOpen(false); setSendBackReason('')
          }}>
          <textarea value={sendBackReason} onChange={e => setSendBackReason(e.target.value)} rows={3} autoFocus
            placeholder="What needs to change, e.g. Vendor agreed ETB 20,300 off"
            className="w-full resize-none rounded-md border bg-white px-3 py-2 text-sm text-slate-700 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-brand/40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200" />
        </ActionDialog>
      )}

      <div className="space-y-4">
        {poIssuable && (
          <div className="flex flex-wrap items-center gap-2">
            <DocumentActions type="purchase_order" sourceId={bundle.id} number={bundle.bundle_code} title="Purchase order" party={vendorDisplay}
              partyEmail={vendorRow?.email} partyPhone={vendorRow?.phone_contact} total={netPayable} build={verify => buildPoHtml({ ...poInput, verify })} />
          </div>
        )}
        <TrainerHintBanner entityType="purchase_order" entityId={bundle.id} hint={bundleHint} />

        {dearLines.length > 0 && status !== 'cancelled' && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800/40 dark:bg-amber-900/10">
            <TrendingUp className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p className="text-sm text-amber-800 dark:text-amber-300">
              <b>{dearLines.length === 1 ? '1 line is' : `${dearLines.length} lines are`} above the best price paid lately: {formatCurrency(dearExtra)} more on this order.</b>{' '}
              {dearLines.length === 1 ? `${dearLines[0].vendor} sold it at ${formatCurrency(dearLines[0].best)}${dearLines[0].at ? ` on ${formatDate(dearLines[0].at)}` : ''}.` : 'Each line says who sold it for less.'}
              {(status === 'drafting' || status === 'submitted') && ' Worth a word with the supplier before it is approved.'}
            </p>
          </div>
        )}


        {bundle.finance_notes && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800/40 dark:bg-amber-900/10">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <p className="text-xs font-semibold text-amber-700 dark:text-amber-400">Notes from approval</p>
              <p className="mt-0.5 text-sm text-amber-700 dark:text-amber-300">{bundle.finance_notes}</p>
            </div>
          </div>
        )}

        {overByItem.size > 0 && (status === 'drafting' || status === 'submitted') && (
          <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 dark:border-amber-800/40 dark:bg-amber-900/10">
            <TrendingUp className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <p className="text-sm text-amber-800 dark:text-amber-300">
              <b>{overByItem.size} line{overByItem.size === 1 ? ' is' : 's are'} priced {PRICE_CHECK_PERCENT}% or more above what the request estimated.</b>{' '}
              Check the line notes before approving.
            </p>
          </div>
        )}

        {/* Timeline first: on a wide screen the order's story is on the left with the
            rest of the side panels under it, and the lines on the right; on a phone
            the story comes first, then the lines, then the rest. */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(320px,400px)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
          <div className="min-w-0 lg:col-start-1 lg:row-start-1">
            <PoTimeline steps={timeline}>
              <p className={`text-sm ${lateDelivery ? 'font-medium text-red-600 dark:text-red-400' : 'text-slate-700 dark:text-slate-200'}`}>{nextStep}</p>

              {(isFinance || isAdmin || isManager || canApprove) && isPayInAdvance && ['submitted', 'approved', 'ordered'].includes(status) && !bundle.expense_id && (
                <div className="mt-3"><OpenAdvancesWarning vendorId={bundle.vendor_id} exceptBundleId={bundle.id} /></div>
              )}

              {['drafting', 'submitted', 'approved'].includes(status) && (
                <div className="mt-3"><VendorOrdersToCollect vendorId={bundle.vendor_id} exceptBundleId={bundle.id} /></div>
              )}

              {status === 'ordered' && !deliveryPanel && (
                <p className="mt-3 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                  <TruckIcon className="h-3.5 w-3.5" /> {deliveryWords(bundle.delivery_mode, bundle.expected_delivery_date)}
                  {canChangeDelivery && (
                    <button onClick={() => { setDeliveryMode(mode); setDeliveryDate(bundle.expected_delivery_date ?? new Date().toISOString().slice(0, 10)); setDeliveryPanel('change') }}
                      className="font-medium text-brand">Change</button>
                  )}
                </p>
              )}
              {deliveryPanel && (
                <ActionDialog title={deliveryPanel === 'order' ? 'Mark as ordered' : 'How the goods come'} confirmLabel={deliveryPanel === 'order' ? 'Mark as ordered' : 'Save'}
                  description="So the buyer is reminded on the right day, and the site knows when to expect it."
                  busy={transitioning} canConfirm={!!deliveryDate} onClose={() => setDeliveryPanel(null)}
                  onConfirm={async () => {
                    if (deliveryPanel === 'order') {
                      await transition('ordered', { delivery_mode: deliveryMode, expected_delivery_date: deliveryDate })
                    } else {
                      try { await setPoDelivery(bundle.id, deliveryMode, deliveryDate); qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] }); qc.invalidateQueries({ queryKey: ['goods-to-collect'] }); toast('Saved', 'success') }
                      catch (e) { toast((e as Error).message, 'error'); return }
                    }
                    setDeliveryPanel(null)
                  }}>
                  <div className="flex flex-wrap gap-1.5">
                    {DELIVERY_MODES.map(m => (
                      <button key={m.value} onClick={() => setDeliveryMode(m.value)}
                        className={`rounded-full border px-3 py-1.5 text-sm ${deliveryMode === m.value || (m.value === 'hired' && deliveryMode === 'collect') ? 'border-brand bg-brand/10 font-semibold text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
                        {m.label}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-500">{DELIVERY_MODES.find(m => m.value === (deliveryMode === 'collect' ? 'hired' : deliveryMode))?.hint}</p>
                  <label className="block text-xs font-medium text-slate-500">{deliveryMode === 'vendor_delivers' ? 'Delivered on' : 'Collected on'}
                    <input type="date" value={deliveryDate} onChange={e => setDeliveryDate(e.target.value)}
                      className="mt-1 block w-full rounded-md border px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
                  </label>
                </ActionDialog>
              )}

              {canApprove && !showRejectPanel && (isFinance || isAdmin) && (
                <div className="mt-3 space-y-1">
                  <label className="text-xs font-medium text-slate-500 dark:text-slate-400">Sub ledger</label>
                  {procurementGl && <p className="text-[11px] text-slate-500">Procurement's general ledger: <b>{procurementGl.code} · {procurementGl.name}</b> — its sub ledgers are listed first.</p>}
                  <SearchableSelect value={approveLedger} onChange={setApproveLedger} options={ledgerOptions} placeholder="Pick the sub ledger…" />
                  <p className="text-[11px] text-slate-500">Approving also clears the payment: the bill is ready to pay when it's made, to the account under Pay to. Someone else in finance pays it.</p>
                </div>
              )}
              {canApprove && !showRejectPanel && !(isFinance || isAdmin) && (
                <p className="mt-3 text-[11px] text-slate-500">You approve the order within your limit; finance approves the payment before the cashier pays it.</p>
              )}

              {canApprove && !showRejectPanel && (
                <div className="mt-3 space-y-1">
                  <label className="text-xs font-medium text-slate-500 dark:text-slate-400">Note with the approval (optional)</label>
                  <textarea value={financeNotes} onChange={e => setFinanceNotes(e.target.value)} rows={2} placeholder="Add a note when approving…"
                    className="w-full resize-none rounded-md border bg-slate-50 px-3 py-2 text-sm text-slate-700 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-brand/40 dark:border-slate-600 dark:bg-slate-700/50 dark:text-slate-200" />
                </div>
              )}

              {showRejectPanel && (
                <div className="mt-3 space-y-2 rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-800/40 dark:bg-red-900/10">
                  <p className="text-sm font-medium text-red-700 dark:text-red-400">Send back to drafting</p>
                  <textarea value={financeNotes} onChange={e => setFinanceNotes(e.target.value)} rows={3} placeholder="What needs to be corrected…" autoFocus
                    className="w-full resize-none rounded-md border border-red-200 bg-white px-3 py-2 text-sm text-slate-700 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-red-400/40 dark:border-red-700/50 dark:bg-slate-800 dark:text-slate-200" />
                  <div className="flex items-center gap-2">
                    <button onClick={() => transition('drafting', { finance_notes: financeNotes || null })} disabled={transitioning || !financeNotes.trim()}
                      className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700 disabled:opacity-60">{transitioning ? 'Sending…' : 'Send back'}</button>
                    <button onClick={() => { setShowRejectPanel(false); setFinanceNotes('') }} className="rounded-md px-3 py-1.5 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700">Cancel</button>
                  </div>
                </div>
              )}

              {isStockOrLogistics && !isAdmin && status !== 'ordered' && status !== 'fulfilled' && (
                <p className="mt-2 text-xs text-slate-400">A GRN can be recorded once this purchase order is marked ordered.</p>
              )}
              {stepActions.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {stepActions.map(a => <ActionButton key={a.label} a={a} />)}
                </div>
              )}
            </PoTimeline>
          </div>
          <div className="min-w-0 space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <Panel title="Lines" icon={Package} count={sortedItems.length} padded={false}>
              {/* Wide screens: a table */}
              <div className="hidden overflow-x-auto md:block">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-slate-50 dark:border-slate-700 dark:bg-slate-900/30">
                      <th className="w-8 px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-slate-400">#</th>
                      <th className="px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-slate-400">Item</th>
                      <th className="hidden px-4 py-2 text-left text-[10px] font-semibold uppercase tracking-wider text-slate-400 lg:table-cell">Request · project</th>
                      <th className="px-4 py-2 text-right text-[10px] font-semibold uppercase tracking-wider text-slate-400">Qty</th>
                      {receivedAny && <th className="px-4 py-2 text-right text-[10px] font-semibold uppercase tracking-wider text-slate-400">Received</th>}
                      <th className="px-4 py-2 text-right text-[10px] font-semibold uppercase tracking-wider text-slate-400">Unit price</th>
                      <th className="px-4 py-2 text-right text-[10px] font-semibold uppercase tracking-wider text-slate-400">Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y dark:divide-slate-700">
                    {sortedItems.map((item, i) => {
                      const oi = item.order_items
                      const lineTotal = (item.quantity_actual ?? 0) * (item.unit_price_actual ?? 0)
                      return (
                        <tr key={item.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-700/20">
                          <td className="px-4 py-3 text-xs text-slate-400">{i + 1}</td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-slate-800 dark:text-slate-100">{oi?.item_name ?? '—'}</p>
                            {variantLabel(item) && <p className="mt-0.5 text-xs font-medium text-violet-600 dark:text-violet-400">{variantLabel(item)}</p>}
                            {oi?.specifications && <p className="mt-0.5 text-xs text-slate-400">{oi.specifications}</p>}
                            {item.notes && <p className="mt-0.5 text-xs italic text-slate-400">{item.notes}</p>}
                            {oi?.order_id && <Link to={`/purchase-requests/${oi.order_id}`} className="mt-0.5 block font-mono text-[11px] text-brand hover:underline lg:hidden">{oi.orders?.request_code ?? 'Request'}</Link>}
                          </td>
                          <td className="hidden px-4 py-3 lg:table-cell">
                            {oi?.order_id ? <Link to={`/purchase-requests/${oi.order_id}`} className="font-mono text-xs text-brand hover:underline">{oi.orders?.request_code ?? '—'}</Link> : '—'}
                            <p className="text-xs text-slate-500 dark:text-slate-400">{oi?.orders?.projects?.project_name ?? ''}</p>
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-200">
                            {item.quantity_actual ?? oi?.quantity ?? '—'} <span className="text-xs text-slate-400">{oi?.unit ?? ''}</span>
                          </td>
                          {receivedAny && <ReceivedCell r={receiptByItem.get(item.id)} />}
                          <td className="px-4 py-3 text-right tabular-nums text-slate-700 dark:text-slate-200">
                            {item.unit_price_actual != null ? formatCurrency(item.unit_price_actual) : '—'}
                            {overByItem.has(item.id) && (
                              <p className="mt-0.5 flex items-center justify-end gap-0.5 whitespace-nowrap text-[11px] font-medium text-amber-600 dark:text-amber-400" title={`The request estimated ${formatCurrency(oi?.unit_price_est ?? 0)} each`}>
                                <TrendingUp className="h-3 w-3" />{overByItem.get(item.id)}% over estimate
                              </p>
                            )}
                            <PriceTag v={verdicts.get(item.id) ?? null} align="right" />
                          </td>
                          <td className="px-4 py-3 text-right font-semibold tabular-nums text-slate-800 dark:text-slate-100">{lineTotal > 0 ? formatCurrency(lineTotal) : '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              {/* Phones: one card per item */}
              <ul className="divide-y md:hidden dark:divide-slate-700">
                {sortedItems.map((item, i) => {
                  const oi = item.order_items
                  const qty = item.quantity_actual ?? oi?.quantity
                  const lineTotal = (item.quantity_actual ?? 0) * (item.unit_price_actual ?? 0)
                  return (
                    <li key={item.id} className="px-4 py-3">
                      <div className="flex items-start justify-between gap-3">
                        <p className="min-w-0 text-sm font-medium text-slate-800 dark:text-slate-100"><span className="mr-1 text-xs text-slate-400">{i + 1}.</span>{oi?.item_name ?? '—'}{variantLabel(item) && <span className="ml-1 text-xs font-normal text-violet-600 dark:text-violet-400">· {variantLabel(item)}</span>}</p>
                        <p className="shrink-0 text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{lineTotal > 0 ? formatCurrency(lineTotal) : '—'}</p>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {qty ?? '—'} {oi?.unit ?? ''} × {item.unit_price_actual != null ? formatCurrency(item.unit_price_actual) : '—'}
                        {overByItem.has(item.id) && <span className="font-medium text-amber-600 dark:text-amber-400"> · {overByItem.get(item.id)}% over estimate</span>}
                        {receivedAny && receiptByItem.get(item.id) && (
                          <span className={Number(receiptByItem.get(item.id)!.outstanding) > 0 ? ' text-amber-600 dark:text-amber-400' : ' text-emerald-600 dark:text-emerald-400'}>
                            {' · '}{Number(receiptByItem.get(item.id)!.received)} received{Number(receiptByItem.get(item.id)!.outstanding) > 0 ? `, ${Number(receiptByItem.get(item.id)!.outstanding)} to come` : ''}
                          </span>
                        )}
                      </p>
                      {oi?.specifications && <p className="mt-0.5 text-xs text-slate-400">{oi.specifications}</p>}
                      <PriceTag v={verdicts.get(item.id) ?? null} />
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        {oi?.order_id && <Link to={`/purchase-requests/${oi.order_id}`} className="font-mono text-brand">{oi.orders?.request_code}</Link>}
                        {oi?.orders?.projects?.project_name ? ` · ${oi.orders.projects.project_name}` : ''}
                      </p>
                    </li>
                  )
                })}
              </ul>

              {/* Totals */}
              <div className="border-t bg-slate-50 px-4 py-3 dark:border-slate-700 dark:bg-slate-900/30">
                <dl className="ml-auto max-w-sm space-y-1 text-sm">
                  {discountEtb > 0 && (
                    <>
                      <div className="flex justify-between text-slate-500 dark:text-slate-400"><dt>Before discount</dt><dd className="tabular-nums">{formatCurrency(itemsSubtotal)}</dd></div>
                      <div className="flex justify-between text-emerald-600 dark:text-emerald-400">
                        <dt>Vendor discount{bundle.discount_kind === 'percent' ? ` (${Number(bundle.discount_value)}%)` : ''}{bundle.discount_reason ? ` — ${bundle.discount_reason}` : ''}</dt>
                        <dd className="tabular-nums">−{formatCurrency(discountEtb)}</dd>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between text-slate-600 dark:text-slate-300"><dt>Subtotal</dt><dd className="tabular-nums">{formatCurrency(grandTotal)}</dd></div>
                  <div className="flex justify-between text-slate-600 dark:text-slate-300"><dt>VAT (15%)</dt><dd className="tabular-nums">{formatCurrency(vatAmount)}</dd></div>
                  {whtEligible && (
                    <>
                      <div className="flex justify-between font-medium text-slate-700 dark:text-slate-200"><dt>Gross (before WHT)</dt><dd className="tabular-nums">{formatCurrency(grossTotal)}</dd></div>
                      <div className="flex justify-between text-amber-600 dark:text-amber-400"><dt>WHT (3%, withheld)</dt><dd className="tabular-nums">−{formatCurrency(whtAmount)}</dd></div>
                    </>
                  )}
                  {!whtEligible && bundle.vendors?.wth_eligible && grandTotal <= WHT_SUBTOTAL_THRESHOLD && (
                    <p className="text-right text-[11px] italic text-slate-400">No WHT — subtotal is at or below the {formatCurrency(WHT_SUBTOTAL_THRESHOLD)} floor.</p>
                  )}
                  <div className="flex justify-between border-t pt-1.5 text-base font-bold text-slate-900 dark:border-slate-600 dark:text-slate-50"><dt>Net payable</dt><dd className="tabular-nums">{formatCurrency(netPayable)}</dd></div>
                </dl>
              </div>
            </Panel>

            {/* Payments in parts (migration 430): the bill's parts as they go out. */}
            {bundle.expenses && (isAdmin || isFinance || bundle.expenses.in_parts) && (
              <ExpensePaymentsPanel
                expense={bundle.expenses}
                baseDocument={null}
                canAct={isAdmin || isFinance}
                isAdmin={isAdmin}
                canIssue={false}
              />
            )}

            {Object.keys(projectAllocations).length > 1 && (
              <Panel title="Split by project" icon={Building2}>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {Object.values(projectAllocations).map(proj => (
                    <div key={proj.name} className="rounded-lg border px-3 py-2 dark:border-slate-700">
                      <p className="truncate text-xs text-slate-500 dark:text-slate-400">{proj.name}</p>
                      <p className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(proj.total)}</p>
                      <p className="text-[10px] text-slate-400">{grandTotal > 0 ? Math.round((proj.total / grandTotal) * 100) : 0}% of total</p>
                    </div>
                  ))}
                </div>
              </Panel>
            )}

            {bundle.notes && (
              <Panel title="Notes" icon={FileText}>
                <p className="whitespace-pre-wrap text-sm text-slate-600 dark:text-slate-300">{bundle.notes}</p>
              </Panel>
            )}
          </div>
          <aside className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-2">
            {vatAllowed && id && (vatOn
              ? <PoVatPanel data={vatGoal} poId={id} onHide={() => setVatOn(false)} />
              : (
                <button type="button" onClick={() => setVatOn(true)}
                  className="w-full rounded-xl border border-dashed px-4 py-2.5 text-left text-xs font-medium text-slate-500 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-400">
                  Show what this PO could do for the VAT goal
                </button>
              ))}

            {(status === 'ordered' || status === 'fulfilled' || transportJob || showQueuePanel) && (
              <Panel title="Delivery" icon={TruckIcon}>
                <div className="space-y-3 text-sm">
                  {transportJob ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/transportation/${transportJob.id}/edit`} className="text-brand hover:underline">{transportJob.request_name ?? 'Transport job'}</Link>
                      <Pill>{transportJob.job_status.replace('_', ' ')}</Pill>
                    </div>
                  ) : status === 'ordered' && mode === 'vendor_delivers' ? (
                    <p className="text-xs text-slate-500">The vendor delivers — no truck from us. The site signs the delivery note, or the store records what came.</p>
                  ) : canRequestTransport && !showQueuePanel && mode === 'hired' ? (
                    <div className="space-y-2">
                      <p className="text-xs text-slate-500">A truck is hired on the day. When the goods are collected, {bundle.procurement_officer?.full_name ?? 'the buyer'} records the driver and the fare and signs — that is the trip, and the driver is paid after.</p>
                      <PickupAdvice bundleId={id} />
                      <Link to={`/transportation/new?bundle_id=${id}`} className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-brand dark:text-slate-300">
                        <TruckIcon className="h-3.5 w-3.5" /> Book a truck ahead (big loads)
                      </Link>
                    </div>
                  ) : canRequestTransport && !showQueuePanel && mode === 'own_truck' ? (
                    <div className="space-y-2">
                      <PickupAdvice bundleId={id} />
                      <button type="button" onClick={() => setShowQueuePanel(true)} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
                        <TruckIcon className="h-3.5 w-3.5" /> Book our truck
                      </button>
                    </div>
                  ) : !transportJob && status === 'ordered' && <p className="text-xs text-slate-400">No transport arranged.</p>}

                  {canRequestTransport && showQueuePanel && (
                    <div className="space-y-2.5 rounded-lg border border-violet-200 bg-violet-50/40 p-3 dark:border-violet-800/40 dark:bg-violet-900/10">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">Driver</label>
                        <SearchableSelect value={queueDriverId} onChange={pickQueueDriver} options={driverOptions} placeholder="Select driver…" />
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">Cargo size</label>
                        <select className="w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                          value={queueCargoSize} onChange={e => {
                            setQueueCargoSize(e.target.value as VehicleCapacityClass | '')
                            if (!queueDriverId || !vehicleByDriver.has(queueDriverId)) setQueueVehicleId(null)
                          }}>
                          <option value="">— Not specified —</option>
                          {CARGO_SIZES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">Vehicle</label>
                        <select className="w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                          value={queueVehicleId ?? ''} onChange={e => setQueueVehicleId(e.target.value || null)}>
                          <option value="">— Select vehicle —</option>
                          {suggestedVehicles.map(v => (
                            <option key={v.vehicle_id} value={v.vehicle_id} disabled={v.status === 'maintenance' || v.status === 'offline'}>
                              {v.name} — {v.status.replace('_', ' ')}
                              {queueDriverId && vehicleByDriver.get(queueDriverId)?.id === v.vehicle_id ? ' (their dedicated vehicle)' : ''}
                              {v.fit_rank === 0 ? ' ✓ good fit' : v.fit_rank === 1 ? ' (larger than needed)' : v.fit_rank === 3 ? ' ⚠ may be too small' : ''}
                            </option>
                          ))}
                        </select>
                        {queueDriverId && vehicleByDriver.get(queueDriverId) && vehicleByDriver.get(queueDriverId)!.status !== 'available' && (
                          <p className="mt-1 text-[11px] text-amber-600 dark:text-amber-400">
                            Their dedicated vehicle is {vehicleByDriver.get(queueDriverId)!.status.replace('_', ' ')} — pick another or leave it for now.
                          </p>
                        )}
                      </div>
                      <div>
                        <label className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-300">Expected duration (hours)</label>
                        <input type="number" step="0.5" min="0.1" value={queueDurationHours} onChange={e => setQueueDurationHours(e.target.value)} placeholder="e.g. 4"
                          className="w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
                      </div>
                      <div className="flex items-center gap-2">
                        <button type="button" onClick={handleQueuePickup} disabled={queuing}
                          className="rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand/90 disabled:opacity-60">{queuing ? 'Queuing…' : 'Book our truck'}</button>
                        <button type="button" onClick={() => setShowQueuePanel(false)} className="rounded-md border px-3 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-700">Cancel</button>
                      </div>
                      <p className="text-[11px] text-slate-400">Driver and vehicle can be left blank and dispatched later from Transportation.</p>
                    </div>
                  )}

                  {sdns.length > 0 && (
                    <div className="space-y-1.5 border-t pt-3 dark:border-slate-700">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Sent to site</p>
                      {sdns.map(s => (
                        <Link key={s.id} to={`/site-deliveries/${s.id}`} className="flex items-center justify-between gap-2 rounded-md px-1 py-0.5 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                          <span className="min-w-0 truncate text-xs"><span className="font-mono font-semibold text-violet-700 dark:text-violet-300">{s.sdn_code}</span> <span className="text-slate-500">{s.project_name}</span></span>
                          <Pill tone={SDN_STATUS[s.status].tone}>{SDN_STATUS[s.status].label}</Pill>
                        </Link>
                      ))}
                    </div>
                  )}

                  {grns && grns.length > 0 ? (
                    <div className="space-y-1.5 border-t pt-3 dark:border-slate-700">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">Goods received</p>
                      {grns.map(g => (
                        <div key={g.id} className="flex flex-wrap items-center gap-2">
                          <ClipboardCheck className="h-4 w-4 text-emerald-600" />
                          <Link to={`/goods-received/${g.id}`} className="font-mono text-xs font-semibold text-emerald-700 hover:underline dark:text-emerald-300">{g.grn_code}</Link>
                          <span className="text-xs text-slate-500 dark:text-slate-400">{formatDate(g.received_at)}{g.site_delivery_note_id ? ' · signed on site' : ''}</span>
                          {(isAdmin || isStockOrLogistics) && (
                            <button onClick={() => handleUndoGrn(g)} title="Delete this GRN" className="ml-auto text-slate-400 hover:text-amber-600">
                              <Undo2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : status === 'fulfilled' ? (
                    <div className="border-t pt-3 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                      Fulfilled before goods-received tracking existed — there's no GRN behind it.
                      {(isAdmin || isStockOrLogistics) && (
                        <button onClick={handleRevertLegacyFulfillment} className="mt-1.5 flex items-center gap-1.5 rounded-md border border-amber-200 px-3 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-50 dark:border-amber-800/40 dark:text-amber-400 dark:hover:bg-amber-900/20">
                          <Undo2 className="h-3.5 w-3.5" /> Revert to ordered
                        </button>
                      )}
                    </div>
                  ) : null}

                  {(canIssueSdn || canRecordGrn || canCloseShort) && (
                    <div className="flex flex-wrap gap-2 border-t pt-3 dark:border-slate-700">
                      {canIssueSdn && (
                        <Link to={`/sourcing/${id}/sdn/new`} className="inline-flex items-center gap-1.5 rounded-md bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-700">
                          <HardHat className="h-3.5 w-3.5" /> Send to site
                        </Link>
                      )}
                      {canRecordGrn && (
                        <Link to={`/sourcing/${id}/grn/new`} className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700">
                          <ClipboardCheck className="h-3.5 w-3.5" /> {receivedAny ? 'Record another delivery' : 'Record goods received'}
                        </Link>
                      )}
                      {canCloseShort && (
                        <button onClick={handleCloseShort} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
                          <Scissors className="h-3.5 w-3.5" /> Close short
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </Panel>
            )}

            {status !== 'cancelled' && (isAdmin || isManager || isFinance || isProcurement) && (
              <Panel title="Payment plan" icon={Receipt}>
                {bundle.payment_plan?.length ? (
                  <ol className="space-y-1 text-sm">
                    {bundle.payment_plan.map((p, i) => (
                      <li key={i} className="flex items-baseline justify-between gap-2">
                        <span className="text-slate-700 dark:text-slate-200">
                          <b className="tabular-nums">{p.pct}%</b> {p.label || PART_KIND_LABEL[p.kind]}
                        </span>
                        <span className="text-xs text-slate-500">
                          {p.due_on === 'delivery' ? (p.days ? `${p.days} days after delivery` : 'on delivery') : 'when ordered'}
                        </span>
                      </li>
                    ))}
                    <li className="pt-1 text-[11px] text-slate-500">WHT {WHT_MODE_LABEL[bundle.plan_wht_mode].short.toLowerCase()}. Approved once as a whole.</li>
                  </ol>
                ) : (
                  <p className="text-sm text-slate-600 dark:text-slate-300">Paid in one go, {isPayInAdvance ? 'in advance' : 'on delivery'}.</p>
                )}
                {(isAdmin || isFinance || isProcurement) && (
                  <button onClick={() => setPlanOpen(true)} className="mt-2 text-xs font-semibold text-brand hover:underline">
                    {bundle.payment_plan?.length ? 'Change the plan' : 'Pay in parts instead'}
                  </button>
                )}
              </Panel>
            )}
            {planOpen && (
              <PaymentPlanEditor mode="po" title={`Payment plan · ${bundle.bundle_code}`} total={grossTotal} wht={whtAmount}
                allowDelivery initialWhtMode={bundle.plan_wht_mode ?? 'last'}
                initialRows={bundle.payment_plan?.map(p => ({ key: newRowKey(), value: p.pct, kind: p.kind, due_on: p.due_on, due_date: null, days: p.days ?? null, label: p.label ?? '' }))}
                canClear={!!bundle.payment_plan?.length}
                onSave={async (rows, mode) => {
                  await savePoPlan(bundle.id, rows, mode); setPlanOpen(false)
                  toast(bundle.expense_id ? 'Plan saved — the bill\'s parts follow it' : 'Plan saved — the bill takes it when it is prepared', 'success')
                  qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] }); qc.invalidateQueries({ queryKey: ['expense-parts'] })
                }}
                onClear={async () => {
                  await savePoPlan(bundle.id, null, bundle.plan_wht_mode ?? 'last'); setPlanOpen(false)
                  toast('Back to paying in one go', 'success')
                  qc.invalidateQueries({ queryKey: ['sourcing-bundle-detail', id] }); qc.invalidateQueries({ queryKey: ['expense-parts'] })
                }}
                onClose={() => setPlanOpen(false)} />
            )}

            {status === 'approved' && (isAdmin || isManager || isFinance || isProcurement || isOperationsManager) && (
              <Panel title="Pay to" icon={Receipt}>
                <PoPaymentPanel bundleId={bundle.id} poStatus={status} payInAdvance={isPayInAdvance} />
              </Panel>
            )}

            {['ordered', 'fulfilled'].includes(status) && (isAdmin || isManager || isFinance || isProcurement || isOperationsManager) && (
              <Panel title="Payment" icon={Receipt}>
                {bundle.expenses ? (
                  <div className="space-y-2">
                    <PoPaymentPanel bundleId={bundle.id} poStatus={status} payInAdvance={isPayInAdvance} />
                    <div className="flex flex-wrap items-center gap-2">
                      <button onClick={() => linkExpense(null)} className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-red-500">
                        <Link2Off className="h-3 w-3" /> Unlink
                      </button>
                    </div>
                    {canCloseAdvance && (
                      <button onClick={handleCloseAdvance} disabled={closingAdvance}
                        className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">
                        <CheckCircle2 className="h-3.5 w-3.5" /> {closingAdvance ? 'Closing…' : 'Close advance — mark paid'}
                      </button>
                    )}
                    {isPayInAdvance && bundle.expenses.payment_state === 'advance' && !grn && (
                      <p className="text-[11px] text-amber-600 dark:text-amber-400">Waiting on a GRN before this advance can be closed.</p>
                    )}
                  </div>
                ) : canCreateExpense || canCreateAdvanceExpense ? (
                  <div className="space-y-2">
                    {canCreateAdvanceExpense && <p className="text-[11px] text-amber-600 dark:text-amber-400">No GRN yet — this records the advance now; closing it needs a GRN once goods arrive.</p>}
                    <Link to={`/expenses/new?bundle_id=${id}`} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand/90">
                      <Plus className="h-3.5 w-3.5" /> {canCreateAdvanceExpense ? 'Record advance payment' : 'Create expense for this PO'}
                    </Link>
                    <div>
                      <p className="mb-1 text-[11px] text-slate-400">or link an existing expense:</p>
                      <SearchableSelect value={null} onChange={linkExpense} options={expenseOptions} placeholder="Search expenses…" />
                    </div>
                  </div>
                ) : (
                  <p className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    {!grn ? "Payment can't be created until a GRN confirms the goods arrived."
                      : status !== 'fulfilled' ? 'Payment is prepared once everything on the order has arrived, or the order is closed short.'
                      : 'The transport job needs to start before payment can be created.'}
                  </p>
                )}
              </Panel>
            )}

            <Panel title="Details" icon={FileText}>
              <FactList facts={[
                { label: 'Vendor', value: bundle.vendor_id ? <Link to={`/vendors/${bundle.vendor_id}`} className="text-brand hover:underline">{vendorDisplay}</Link> : vendorDisplay },
                { label: 'Procurement officer', value: bundle.procurement_officer?.full_name ?? '—' },
                ...(bundle.approver ? [{ label: 'Approved by', value: bundle.approver.full_name, hint: bundle.approved_at ? formatDate(bundle.approved_at) : undefined }] : []),
                { label: 'Created', value: formatDate(bundle.created_at) },
                { label: 'Expected delivery', value: bundle.expected_delivery_date ? formatDate(bundle.expected_delivery_date) : '—', tone: lateDelivery ? 'red' as const : undefined },
                { label: 'Payment', value: bundle.payment_plan?.length ? `In ${bundle.payment_plan.length} parts` : isPayInAdvance ? 'In advance' : 'On delivery' },
                { label: 'Projects', value: projectNames.length ? projectNames.join(', ') : '—' },
              ]} />
            </Panel>
          </aside>
        </div>
      </div>
    </div>
  )
}
