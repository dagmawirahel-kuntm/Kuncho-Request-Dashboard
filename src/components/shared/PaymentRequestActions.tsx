// Payment Request toolbar — preview, print, download, and issue.
//
// Shared by ExpenseDetailPage (a single labor draft) and
// BatchPaymentDetailPage (a batch), which previously each carried their
// own `hidden print:block` copy of the document plus a bare
// `window.print()` button. That approach printed whatever the page state
// happened to be, kept no record, and pulled the surrounding dashboard
// chrome into the browser's print stylesheet.
//
// Printing now goes through an iframe holding only the document, so what
// comes out of the printer is exactly what is previewed — and exactly
// what gets frozen into payment_requests.document_html when it is issued.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { shareHtmlFile } from '@/lib/documents/shareFile'
import { FileText, Printer, Smartphone, Save, X, ExternalLink, History } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency, formatDateTime } from '@/lib/utils'
import { amountInWords } from '@/lib/amountInWords'
import {
  buildLaborPaymentRequestHtml, buildPaymentRequestSnapshot, payeesForRequest, totalHeadcount,
  type LaborPaymentRequestInput,
} from '@/lib/laborPaymentRequestDocument'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { DocumentFrame } from '@/components/documents/DocumentFrame'

type SavedPr = {
  id: string
  request_code: string | null
  revision: number
  status: string
  issued_at: string
  issued_by_name: string | null
  total_amount: number | null
}

interface Props {
  sourceType: 'expense' | 'batch_payment' | 'payroll' | 'vrf'
  sourceId: string
  /** Everything the document needs, minus the fields only issuing can fill in. */
  document: Omit<LaborPaymentRequestInput, 'documentCode' | 'status' | 'revision'>
  /** Rendered inline in the page's action row; the preview opens in a modal. */
  compact?: boolean
  /** Which slice of a split payroll run this toolbar issues (migration 300).
   *  A payroll run has one of these per bank plus, where needed, one for the
   *  payees with no account and one run-wide sheet — each with its own code,
   *  its own revision history, and its own live document. Defaults to the
   *  whole source, which is what every non-payroll caller wants. */
  bankScope?: 'all' | 'bank' | 'unassigned'
  /** The accounts row for the bank, when bankScope is 'bank'. */
  bankId?: string | null
  /** The bank's name, used to title the register row. */
  bankLabel?: string | null
  /** Button text. Defaults to "Payment Request"; a payroll run's per-bank
   *  buttons name their bank, since several of them sit on one page. */
  label?: string
  /** One part of a bill paid in parts (migration 430): the request is that
   *  part's, with its own code and revisions. The whole-bill request and
   *  each part's are kept apart. */
  partId?: string | null
  /** One part payment of a batch paid in parts (583): the request is that
   *  payment's, with its own code and revisions, kept apart from the
   *  whole-batch request. */
  batchPartId?: string | null
  /** Arrived from a link that asked for the document (?prq=open|issue):
   *  open the preview at once, and with 'issue' save it too unless one is
   *  already issued — the cashier's voucher after a gate payment. */
  autoOpen?: 'open' | 'issue'
}

export function PaymentRequestActions({
  sourceType, sourceId, document: doc, compact,
  bankScope = 'all', bankId = null, bankLabel = null, label, partId = null, batchPartId = null, autoOpen,
}: Props) {
  const { toast } = useToast()
  const { role } = useAuth()
  const qc = useQueryClient()
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [open, setOpen] = useState(false)
  const [notes, setNotes] = useState('')

  const canIssue = role === 'admin' || role === 'executive' || role === 'finance'

  const { data: saved = [], isSuccess: savedLoaded } = useQuery({
    queryKey: ['payment-requests-for-source', sourceType, sourceId, bankScope, bankId, partId, batchPartId],
    queryFn: async () => {
      const col = sourceType === 'expense'
        ? 'expense_id'
        : sourceType === 'payroll' ? 'payroll_id'
        : sourceType === 'vrf' ? 'vrf_id' : 'batch_payment_id'
      let q = supabase
        .from('v_payment_requests')
        .select('id, request_code, revision, status, issued_at, issued_by_name, total_amount')
        .eq(col, sourceId)
      // A split payroll run has several live requests against the same id, so
      // matching on the source alone would pick whichever came back first and
      // show CBE's code above Awash's button. The scope is part of the key.
      if (sourceType === 'payroll') {
        q = q.eq('bank_scope', bankScope)
        q = bankId ? q.eq('bank_id', bankId) : q.is('bank_id', null)
      }
      if (sourceType === 'expense') q = partId ? q.eq('expense_payment_id', partId) : q.is('expense_payment_id', null)
      if (sourceType === 'batch_payment') q = batchPartId ? q.eq('batch_part_id', batchPartId) : q.is('batch_part_id', null)
      const { data, error } = await q.order('revision', { ascending: false })
      if (error) throw error
      return (data ?? []) as SavedPr[]
    },
    enabled: !!sourceId,
  })

  const live = saved.find(p => p.status === 'issued') ?? null

  // The preview always renders from current data. Once issued, the stored
  // copy is the authority — so a live PR is shown at its own code and
  // revision, and re-issuing after an edit produces revision + 1 rather
  // than quietly redefining what that code meant.
  const input: LaborPaymentRequestInput = useMemo(() => ({
    ...doc,
    documentCode: live?.request_code ?? null,
    status: live ? 'issued' : 'draft',
    revision: live?.revision,
  }), [doc, live])

  const html = useMemo(() => buildLaborPaymentRequestHtml(input), [input])
  const payees = useMemo(() => payeesForRequest(doc), [doc])
  const heads = useMemo(() => totalHeadcount(doc.workers), [doc.workers])

  const issue = useMutation({
    mutationFn: async () => {
      if (batchPartId) {
        const cash = doc.total - Number(doc.whtAmount ?? 0)
        const part = doc.installment
        const { data, error } = await supabase.rpc('save_batch_part_request', {
          p_part_id: batchPartId,
          p_document_html: html,
          p_snapshot: buildPaymentRequestSnapshot(input),
          p_payee_lines: payees,
          p_title: `Batch ${doc.breakdownKind === 'line_items' ? `${doc.typeLabel ?? 'Expense'} ` : 'Labor '}Payment Request — payment ${part?.partNo ?? '?'} of ${part?.partCount ?? '?'}`,
          p_total_amount: cash,
          p_amount_in_words: amountInWords(cash),
          p_worker_count: doc.breakdownKind === 'line_items' ? 0 : heads,
          p_draft_count: doc.drafts.length || 1,
          p_project_names: Array.from(new Set(doc.drafts.map(d => d.projectName).filter(Boolean))),
          p_notes: notes.trim() || null,
        })
        if (error) throw new Error(error.message)
        return data as { request_code: string; revision: number }
      }
      if (partId) {
        const cash = doc.total - Number(doc.whtAmount ?? 0)
        const part = doc.installment
        const { data, error } = await supabase.rpc('save_expense_part_request', {
          p_payment_id: partId,
          p_document_html: html,
          p_snapshot: buildPaymentRequestSnapshot(input),
          p_payee_lines: payees,
          p_title: `${doc.typeLabel ?? 'Expense'} Payment Request — part ${part?.partNo ?? '?'} of ${part?.partCount ?? '?'}`,
          p_total_amount: cash,
          p_amount_in_words: amountInWords(cash),
          p_project_names: Array.from(new Set(doc.drafts.map(d => d.projectName).filter(Boolean))),
          p_notes: notes.trim() || null,
        })
        if (error) throw new Error(error.message)
        return data as { request_code: string; revision: number }
      }
      const { data, error } = await supabase.rpc('save_payment_request', {
        p_source_type: sourceType,
        p_source_id: sourceId,
        p_document_html: html,
        p_snapshot: buildPaymentRequestSnapshot(input),
        p_payee_lines: payees,
        // Which slice of the run this is. The server supersedes per
        // (run, scope, bank), so this is what keeps re-issuing one bank from
        // retiring the documents the other banks already have.
        p_bank_scope: bankScope,
        p_bank_id: bankScope === 'bank' ? bankId : null,
        // The register row is titled after what the request actually is: a
        // fuel or rent request filed as a "Labor Payment Request" is the
        // same mislabelling as the worker-shaped document it came from.
        p_title: sourceType === 'payroll'
          ? bankScope === 'bank'
            ? `Payroll Payment Request — ${bankLabel ?? 'bank'}`
            : bankScope === 'unassigned'
              ? 'Payroll Payment Request — unassigned payees'
              : 'Payroll Payment Request'
          : sourceType === 'vrf'
            ? 'Vendor Receipt Payment Request'
          : doc.kind === 'batch'
            ? doc.breakdownKind === 'line_items'
              ? `Batch ${doc.typeLabel ?? 'Expense'} Payment Request`
              : 'Batch Labor Payment Request'
            : doc.breakdownKind === 'line_items'
              ? `${doc.typeLabel ?? 'Expense'} Payment Request`
              : 'Labor Payment Request',
        // The register records what actually leaves the account: WHT is
        // withheld from the total and remitted separately, so a request
        // carrying it is not a request to send the gross. A vendor credit is
        // the same — money the vendor already holds — and the document's own
        // grand total and amount in words already take it off, so the
        // register has to as well or the two disagree on every credit.
        p_total_amount: doc.total - Number(doc.whtAmount ?? 0) - Number(doc.creditApplied ?? 0),
        p_amount_in_words: amountInWords(doc.total - Number(doc.whtAmount ?? 0) - Number(doc.creditApplied ?? 0)),
        // A vendor billing line items has no workers behind it; the stand-in
        // payee line would otherwise register as a headcount of 1.
        p_worker_count: doc.breakdownKind === 'line_items' ? 0 : heads,
        p_draft_count: doc.drafts.length || 1,
        p_period_start: doc.drafts.map(d => d.periodStart).filter(Boolean).sort()[0] ?? null,
        p_period_end: doc.drafts.map(d => d.periodEnd).filter(Boolean).sort().slice(-1)[0] ?? null,
        p_project_names: Array.from(new Set(doc.drafts.map(d => d.projectName).filter(Boolean))),
        p_notes: notes.trim() || null,
      })
      if (error) throw new Error(error.message)
      return data as { request_code: string; revision: number }
    },
    onSuccess: (row) => {
      toast(
        row.revision > 1
          ? `Issued ${row.request_code} (revision ${row.revision}) — the previous version was superseded`
          : `Payment Request ${row.request_code} saved`,
        'success',
      )
      setNotes('')
      qc.invalidateQueries({ queryKey: ['payment-requests-for-source', sourceType, sourceId, bankScope, bankId, partId, batchPartId] })
      qc.invalidateQueries({ queryKey: ['payment-requests'] })
      if (partId) qc.invalidateQueries({ queryKey: ['expense-parts'] })
      if (batchPartId) qc.invalidateQueries({ queryKey: ['batch-part-prq', sourceId] })
    },
    onError: (e: Error) => toast(e.message, 'error'),
  })

  // Once the issued list is in — so an issued request is never issued twice.
  const autoDone = useRef(false)
  const issueNow = issue.mutate
  useEffect(() => {
    if (!autoOpen || autoDone.current || !savedLoaded) return
    autoDone.current = true
    setOpen(true)
    if (autoOpen === 'issue' && canIssue && !live) issueNow()
  }, [autoOpen, savedLoaded, canIssue, live, issueNow])

  // Print the iframe, not the page: the document carries its own @page
  // rules and none of the dashboard's layout.
  function handlePrint() {
    const win = frameRef.current?.contentWindow
    if (!win) { toast('Preview is still loading', 'error'); return }
    win.focus()
    win.print()
  }

  function handleDownload() {
    shareHtmlFile(html, live?.request_code ?? doc.sourceCode ?? 'payment-request')
  }

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        className={`flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 ${
          compact ? 'px-2 py-1 text-[11px]' : 'px-3 py-1.5 text-sm'
        }`}
      >
        <FileText className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
        {label ?? 'Payment Request'}
        {live?.request_code
          ? <span className="font-mono text-[11px] text-slate-400">{live.request_code}</span>
          // Which banks are still to be sent is the thing you scan for on a
          // half-issued run, so an un-issued group says so rather than
          // looking identical to an issued one.
          : <span className="text-[10px] uppercase tracking-wide text-amber-600 dark:text-amber-400">not issued</span>}
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setOpen(false)}>
          <div
            className="w-full max-w-5xl h-[92vh] supports-[height:100dvh]:h-[92dvh] flex flex-col rounded-xl bg-white dark:bg-slate-800 shadow-xl border dark:border-slate-700 overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-5 py-3 border-b dark:border-slate-700 flex-shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-2">
                  Payment Request
                  {live
                    ? <span className="font-mono text-xs text-brand">{live.request_code} · rev {live.revision}</span>
                    : <span className="text-[11px] uppercase tracking-wide text-slate-400">not yet issued</span>}
                </h3>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {formatCurrency(doc.total)} · {heads} worker{heads === 1 ? '' : 's'} · {payees.length} payee{payees.length === 1 ? '' : 's'}
                </p>
              </div>
              <button onClick={() => setOpen(false)} className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200">
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Preview */}
            <div className="flex-1 min-h-0 bg-slate-100 dark:bg-slate-900">
              <DocumentFrame ref={frameRef} html={html} title="Payment Request preview" />
            </div>

            {/* Prior versions — a re-issue supersedes rather than replaces,
                so the trail belongs where someone is about to re-issue. */}
            {saved.length > 0 && (
              <div className="flex-shrink-0 px-5 py-2 border-t dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40">
                <div className="flex items-center gap-2 flex-wrap text-[11px]">
                  <History className="h-3 w-3 text-slate-400" />
                  <span className="text-slate-500 dark:text-slate-400">Issued:</span>
                  {saved.map(p => (
                    <Link
                      key={p.id}
                      to={`/finance/payment-requests/${p.id}`}
                      className="flex items-center gap-1 rounded-full border dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-0.5 hover:border-brand"
                      title={`${p.issued_by_name ?? 'Unknown'} · ${formatDateTime(p.issued_at)}`}
                    >
                      <span className="font-mono text-slate-600 dark:text-slate-300">{p.request_code}</span>
                      <span className="text-slate-400">rev {p.revision}</span>
                      <StatusBadge status={p.status} />
                      <ExternalLink className="h-2.5 w-2.5 text-slate-300" />
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {/* Actions */}
            <div className="flex-shrink-0 flex items-center justify-between gap-3 flex-wrap px-5 py-3 border-t dark:border-slate-700">
              <div className="flex items-center gap-2">
                <button onClick={handlePrint} className="flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
                  <Printer className="h-3.5 w-3.5" /> Print
                </button>
                <button onClick={handleDownload} className="flex items-center gap-1.5 rounded-md border border-slate-200 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700">
                  <Smartphone className="h-3.5 w-3.5" /> Send file
                </button>
              </div>

              {canIssue && (
                <div className="flex items-center gap-2">
                  <input
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    placeholder={live ? 'Why is this being re-issued?' : 'Note (optional)'}
                    className="w-56 rounded-md border px-2 py-1.5 text-xs outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                  />
                  <button
                    onClick={() => issue.mutate()}
                    disabled={issue.isPending}
                    className="flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-white hover:bg-brand/90 disabled:opacity-60"
                  >
                    <Save className="h-3.5 w-3.5" />
                    {issue.isPending ? 'Saving…' : live ? 'Re-issue (new revision)' : 'Save Payment Request'}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
