import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { formatCurrency as fmtMoney, formatDate } from '@/lib/utils'
import { fieldCls } from '@/lib/formStyles'
import { RecordHeader, RecordLayout, Panel, FactList, Pill, Stat, type RecordAction } from '@/components/record/Record'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { FileUpload } from '@/components/shared/FileUpload'
import { DocumentFrame } from '@/components/documents/DocumentFrame'
import { issueDocument } from '@/lib/documents/issue'
import { DocumentActions } from '@/components/documents/DocumentActions'
import { useCompanyProfile, useCompanySignoff } from '@/lib/companyProfile'
import { buildVariationAddendumHtml } from '@/lib/documents/variationDocument'
import {
  useVariation, useVariations, useContractSum, useVoSettings, VO_STATUS, VO_ORIGIN, VO_MANAGE_ROLES, VO_APPROVER_ROLES, BASE_SOURCE_LABEL,
} from '@/lib/variations'
import { Pencil, Send, CheckCircle2, XCircle, FileSignature, ShieldCheck, Undo2, Ban, Gift, ExternalLink, Link2, Copy, Check, MessageCircle, Mail } from 'lucide-react'

const formatCurrency = (n: number) => fmtMoney(n).replace(/\.00$/, '')

// One variation order: what changed and its price, where it stands —
// to price → (executive) → ready → with the client → agreed — the addendum
// to print and send, and the signed copy once it's back (migration 459).
// The client can also accept or decline it online with a link (585).

type Dialog = null | 'submit' | 'approve' | 'reject' | 'sent' | 'agreed' | 'declined' | 'absorbed' | 'cancelled'

interface ClientAnswer {
  client_token: string | null
  client_response: 'accepted' | 'declined' | null
  client_signed_name: string | null
  client_signed_title: string | null
  client_signature: string | null
  client_response_note: string | null
  client_responded_at: string | null
}

export default function VariationDetailPage() {
  const { id } = useParams<{ id: string }>()
  const { hasRole, role } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const canManage = hasRole(...VO_MANAGE_ROLES)
  const canApprove = hasRole(...VO_APPROVER_ROLES)
  const canLink = canManage || role === 'finance'
  const { data, isLoading } = useVariation(id)
  const vo = data?.vo
  const lines = useMemo(() => data?.lines ?? [], [data])
  const { data: sum } = useContractSum(vo?.project_id)
  const { data: projectVos = [] } = useVariations(vo?.project_id)
  const { data: settings } = useVoSettings()
  const { data: company } = useCompanyProfile()
  const { data: signoff } = useCompanySignoff()
  const [dialog, setDialog] = useState<Dialog>(null)
  const [link, setLink] = useState<string | null>(null)
  const [linking, setLinking] = useState(false)

  // The client's online answer and the link it came through (585).
  const { data: answer } = useQuery({
    queryKey: ['variation-client', id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase.from('variation_orders')
        .select('client_token, client_response, client_signed_name, client_signed_title, client_signature, client_response_note, client_responded_at')
        .eq('id', id!).maybeSingle()
      if (error) throw error
      return data as ClientAnswer | null
    },
  })
  const acceptUrl = answer?.client_token && !answer.client_response ? `${window.location.origin}/vo/${answer.client_token}` : null

  const { data: client } = useQuery({
    queryKey: ['client-for-doc', vo?.client_id],
    enabled: !!vo?.client_id,
    queryFn: async () => {
      const { data, error } = await supabase.from('clients').select('client_name, tin, address, phone_number, email').eq('id', vo!.client_id!).maybeSingle()
      if (error) throw error
      return data as { client_name: string; tin: string | null; address: string | null; phone_number: string | null; email: string | null } | null
    },
  })

  // The contract the addendum amends: the client's own on this project
  // (each payer has theirs, 447), else the one the contract sum names.
  const { data: contract } = useQuery({
    queryKey: ['vo-contract', vo?.project_id, vo?.client_id],
    enabled: !!vo?.project_id,
    queryFn: async () => {
      const { data, error } = await supabase.from('contracts')
        .select('id, contract_no, client_id, signed_date, contract_value, contract_value_includes_vat, completion_date, payment_terms, status')
        .eq('project_id', vo!.project_id).neq('status', 'terminated').order('signed_date', { ascending: true, nullsFirst: false })
      if (error) throw error
      const rows = (data ?? []) as { id: string; contract_no: string | null; client_id: string | null; signed_date: string | null; contract_value: number | null; contract_value_includes_vat: boolean | null; completion_date: string | null; payment_terms: string | null }[]
      const c = rows.find(r => vo!.client_id && r.client_id === vo!.client_id) ?? rows.find(r => r.contract_no && r.contract_no === sum?.base_ref) ?? rows[0] ?? null
      return c ? {
        no: c.contract_no, signedOn: c.signed_date, value: c.contract_value == null ? null : Number(c.contract_value),
        includesVat: !!c.contract_value_includes_vat, completionDate: c.completion_date, paymentTerms: c.payment_terms,
      } : null
    },
  })
  const previous = useMemo(() => projectVos
    .filter(v => v.status === 'agreed' && v.id !== vo?.id && v.vo_number < (vo?.vo_number ?? 0))
    .sort((a, b) => a.vo_number - b.vo_number)
    .map(v => ({ no: v.vo_number, code: v.vo_code, title: v.title, agreedOn: v.agreed_on, amount: v.amount, total: v.total, days: v.time_extension_days })), [projectVos, vo])

  // The contract sum before this VO: the original plus the VOs agreed ahead of it.
  const earlierAgreed = projectVos.filter(v => v.status === 'agreed' && v.id !== vo?.id && v.vo_number < (vo?.vo_number ?? 0)).reduce((s, v) => s + v.total, 0)
  const original = sum?.base_value ?? null
  const sumBefore = original != null ? original + earlierAgreed : null
  const agreementRef = sum?.base_source === 'contract' || sum?.base_source === 'proforma' ? sum.base_ref : null

  const docInput = useMemo(() => (vo ? {
    code: vo.vo_code, date: vo.submitted_at?.slice(0, 10) ?? vo.instructed_on, projectName: vo.project_name, client: client ?? (vo.client_name ? { client_name: vo.client_name } : null),
    agreementRef, title: vo.title, description: vo.description, origin: VO_ORIGIN[vo.origin], instructedBy: vo.instructed_by, instructedOn: vo.instructed_on,
    contract: contract ?? null, previous,
    lines, amount: vo.amount, vatRate: vo.vat_rate, total: vo.total, timeExtensionDays: vo.time_extension_days,
    sumBefore, original, signoff, draft: !['ready', 'sent', 'agreed'].includes(vo.status), voNumber: vo.vo_number,
    acceptance: answer?.client_response === 'accepted' && answer.client_signed_name
      ? { name: answer.client_signed_name, title: answer.client_signed_title, date: (answer.client_responded_at ?? vo.agreed_on ?? '').slice(0, 10), signature: answer.client_signature }
      : null,
    acceptUrl: (vo.status === 'ready' || vo.status === 'sent') ? acceptUrl : null,
  } : null), [vo, client, agreementRef, lines, sumBefore, original, signoff, answer, acceptUrl, contract, previous])
  // The company profile reaches the letterhead through setDocumentProfile,
  // so the preview is rebuilt when it loads.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const preview = useMemo(() => (docInput ? buildVariationAddendumHtml({ ...docInput, preview: true }) : ''), [docInput, company])

  function refresh() { for (const k of ['variations', 'variation', 'contract-sum', 'variation-client']) qc.invalidateQueries({ queryKey: [k] }) }
  async function run(fn: () => PromiseLike<{ error: { message: string } | null; data?: unknown }>, ok: string) {
    const { error, data: res } = await fn()
    if (error) { toast(error.message, 'error'); return false }
    toast(typeof res === 'string' && res === 'awaiting_exec' ? 'Submitted — it is large against the contract, so an executive approves it first' : ok, 'success')
    refresh(); setDialog(null); return true
  }

  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  if (!vo) return <p className="py-12 text-center text-sm text-slate-500">Variation not found. <Link to="/variations" className="text-brand">All variations</Link></p>

  const st = VO_STATUS[vo.status]
  const editable = vo.status === 'draft' || vo.status === 'rejected'
  const sendable = vo.status === 'ready' || vo.status === 'sent'
  const open = !['agreed', 'declined', 'absorbed', 'cancelled'].includes(vo.status)
  const party = client?.client_name ?? vo.client_name

  // The link for the client: it files the addendum (with the link printed on
  // it) so the client sees exactly this copy, and moves a ready VO to sent.
  async function getLink() {
    if (!vo || !docInput) return
    setLinking(true)
    try {
      const { data: token, error } = await supabase.rpc('variation_client_link', { p_id: vo.id })
      if (error) throw error
      const url = `${window.location.origin}/vo/${token as string}`
      await issueDocument({
        type: 'variation', sourceId: vo.id, number: vo.vo_code, title: 'Contract addendum', party, total: vo.total,
        build: verify => buildVariationAddendumHtml({ ...docInput, draft: false, acceptUrl: url, verify }),
      })
      qc.invalidateQueries({ queryKey: ['issued-documents', 'variation', vo.id] })
      refresh(); setLink(url)
    } catch (e) { toast((e as Error).message, 'error') } finally { setLinking(false) }
  }

  const actions: RecordAction[] = [
    { label: vo.amount === 0 ? 'Price it' : 'Edit', icon: Pencil, to: `/variations/${vo.id}/edit`, primary: editable && vo.amount === 0, hidden: !canManage || !editable },
    { label: 'Submit', icon: Send, primary: true, onClick: () => setDialog('submit'), hidden: !canManage || !editable || vo.amount === 0 },
    { label: 'Approve', icon: ShieldCheck, primary: true, onClick: () => setDialog('approve'), hidden: !canApprove || vo.status !== 'awaiting_exec' },
    { label: 'Send back', icon: Undo2, onClick: () => setDialog('reject'), hidden: !canApprove || vo.status !== 'awaiting_exec' },
    { label: linking ? 'Preparing…' : 'Get acceptance link', icon: Link2, primary: vo.status === 'ready', onClick: getLink, hidden: !canLink || !sendable || linking },
    { label: 'Mark sent to client', icon: Send, onClick: () => setDialog('sent'), hidden: !canManage || vo.status !== 'ready' },
    { label: 'Client agreed', icon: FileSignature, primary: vo.status === 'sent', onClick: () => setDialog('agreed'), hidden: !canManage || !sendable },
    { label: 'Client declined', icon: XCircle, onClick: () => setDialog('declined'), hidden: !canManage || !sendable },
    { label: 'Do it free', icon: Gift, onClick: () => setDialog('absorbed'), hidden: !canManage || !open || (vo.amount !== 0 && !canApprove) },
    { label: 'Cancel', icon: Ban, danger: true, onClick: () => setDialog('cancelled'), hidden: !canManage || !open },
  ]

  const steps = [
    { label: 'Recorded', at: vo.created_at, done: true },
    { label: 'Priced & submitted', at: vo.submitted_at, done: !!vo.submitted_at && vo.status !== 'rejected' && vo.status !== 'draft' },
    ...(vo.needs_exec || vo.status === 'awaiting_exec' ? [{ label: 'Executive approved', at: vo.exec_decided_at, done: ['ready', 'sent', 'agreed'].includes(vo.status) }] : []),
    { label: 'Sent to client', at: vo.sent_at, done: !!vo.sent_at || vo.status === 'agreed' },
    { label: 'Client agreed', at: vo.agreed_at, done: vo.status === 'agreed' },
  ]

  return (
    <div className="space-y-4">
      <RecordHeader
        back={{ to: `/projects/${vo.project_id}?tab=variations`, label: vo.project_name }}
        code={vo.vo_code}
        title={vo.title}
        subtitle={`${vo.project_name}${vo.client_name ? ` · ${vo.client_name}` : ''}`}
        pills={<>
          <Pill tone={st.tone}>{st.label}</Pill>
          {vo.recorded_late && <Pill tone="amber">Recorded late</Pill>}
          {vo.origin === 'site_report' && <Pill>From a site report</Pill>}
        </>}
        actions={actions}
      />

      <RecordLayout
        main={<>
          <div className={`rounded-xl border px-4 py-3 text-sm ${vo.status === 'rejected' ? 'border-red-200 bg-red-50 text-red-800 dark:border-red-800/50 dark:bg-red-900/15 dark:text-red-200' : 'border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-900/30 dark:text-slate-300'}`}>
            <b>{st.label}.</b> {st.hint}.
            {vo.status === 'rejected' && vo.exec_note && <> Executive's note: “{vo.exec_note}”</>}
            {vo.status === 'draft' && vo.amount === 0 && ' Nothing is priced yet.'}
          </div>

          <ol className="flex flex-wrap gap-2">
            {steps.map((s, i) => (
              <li key={s.label} className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${s.done ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200' : 'text-slate-500 dark:border-slate-700'}`}>
                {s.done ? <CheckCircle2 className="h-3.5 w-3.5" /> : <span className="tabular-nums">{i + 1}</span>}
                {s.label}{s.done && s.at ? <span className="opacity-70">· {formatDate(s.at)}</span> : null}
              </li>
            ))}
          </ol>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="This variation" value={formatCurrency(vo.total)} sub={vo.vat_rate ? `${formatCurrency(vo.amount)} + VAT` : 'no VAT'} />
            <Stat label="Share of contract" value={vo.share_of_contract_pct != null ? `${vo.share_of_contract_pct}%` : original ? `${Math.round(Math.abs(vo.total) / original * 1000) / 10}%` : '—'} sub={`executive from ${settings?.exec_threshold_pct ?? 10}%`} />
            <Stat label="Contract before" value={sumBefore != null ? formatCurrency(sumBefore) : '—'} sub={sum?.base_source ? `from the ${BASE_SOURCE_LABEL[sum.base_source]}` : 'no contract value on record'} tone={sumBefore == null ? 'amber' : undefined} />
            <Stat label="Contract after" value={sumBefore != null ? formatCurrency(sumBefore + vo.total) : '—'} sub={vo.time_extension_days ? `+${vo.time_extension_days} days` : 'no time added'} />
          </div>

          <Panel title="The change">
            {vo.description ? <p className="whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">{vo.description}</p> : <p className="text-sm text-slate-400">No details written.</p>}
            {lines.length > 0 && (
              <table className="mt-3 w-full text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500"><tr><th className="py-1">Line</th><th className="py-1 text-right">Qty</th><th className="py-1 pl-2">Unit</th><th className="py-1 text-right">Rate</th><th className="py-1 text-right">Amount</th></tr></thead>
                <tbody className="divide-y dark:divide-slate-700/60">
                  {lines.map(l => (
                    <tr key={l.id}><td className="py-1.5 text-slate-700 dark:text-slate-200">{l.description}</td><td className="py-1.5 text-right tabular-nums">{l.quantity}</td><td className="py-1.5 pl-2 text-slate-500">{l.unit}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatCurrency(l.rate)}</td><td className={`py-1.5 text-right font-medium tabular-nums ${l.amount < 0 ? 'text-red-600' : ''}`}>{formatCurrency(l.amount)}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          {(vo.status !== 'draft' || vo.amount !== 0) && (
            <Panel title={vo.vo_number ? `Addendum No. ${vo.vo_number}` : 'Addendum'} icon={FileSignature} padded={false}>
              {(sendable || vo.status === 'agreed') && docInput && (
                <div className="flex flex-wrap gap-2 border-b px-4 py-3 dark:border-slate-700">
                  <DocumentActions compact type="variation" sourceId={vo.id} number={vo.vo_code} title="Contract addendum" party={party}
                    partyEmail={client?.email} partyPhone={client?.phone_number} total={vo.total}
                    build={verify => buildVariationAddendumHtml({ ...docInput, verify })}
                    // Emailing a VO that is ready to go is sending it to the client.
                    onEmailed={async to => {
                      if (vo.status === 'ready' && canManage) await supabase.rpc('mark_variation_sent', { p_id: vo.id, p_sent_to: `Emailed to ${to.join(', ')}` })
                      refresh()
                    }} />
                </div>
              )}
              <div className="h-[34rem]"><DocumentFrame html={preview} title="Variation addendum" /></div>
            </Panel>
          )}
        </>}
        rail={<>
          <Panel title="Details">
            <FactList facts={[
              { label: 'Project', value: <Link to={`/projects/${vo.project_id}?tab=variations`} className="text-brand hover:underline">{vo.project_name}</Link> },
              { label: 'Asked by', value: `${VO_ORIGIN[vo.origin]}${vo.instructed_by ? ` · ${vo.instructed_by}` : ''}` },
              { label: 'Instructed', value: formatDate(vo.instructed_on) },
              { label: 'Agreement', value: agreementRef ?? (sum?.base_source === 'project' ? 'Project value (no contract on record)' : 'None on record'), tone: agreementRef ? undefined : 'amber' },
              ...(vo.sent_to ? [{ label: 'Sent to', value: vo.sent_to }] : []),
              ...(vo.agreed_on ? [{ label: 'Agreed on', value: formatDate(vo.agreed_on) }] : []),
            ]} />
          </Panel>
          {answer?.client_response ? (
            <Panel title={answer.client_response === 'accepted' ? 'Accepted online' : 'Declined online'}>
              <p className="text-sm text-slate-700 dark:text-slate-200"><b>{answer.client_signed_name ?? 'The client'}</b>{answer.client_signed_title ? `, ${answer.client_signed_title}` : ''}</p>
              {answer.client_responded_at && <p className="text-xs text-slate-500">{formatDate(answer.client_responded_at)}</p>}
              {answer.client_signature && <img src={answer.client_signature} alt="Client's signature" className="mt-2 h-16 rounded border bg-white p-1 dark:border-slate-600" />}
              {answer.client_response_note && <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">“{answer.client_response_note}”</p>}
            </Panel>
          ) : acceptUrl && sendable ? (
            <Panel title="Waiting for the client">
              <p className="text-sm text-slate-600 dark:text-slate-300">The acceptance link is out. The client's answer shows here and the VO updates itself.</p>
              <button onClick={() => setLink(acceptUrl)} className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline"><Link2 className="h-3.5 w-3.5" /> Show the link</button>
            </Panel>
          ) : null}
          {(vo.agreement_evidence_url || vo.agreement_note) && !answer?.client_response && (
            <Panel title="Client's agreement">
              {vo.agreement_evidence_url && <a href={vo.agreement_evidence_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-brand hover:underline">Signed addendum <ExternalLink className="h-3 w-3" /></a>}
              {vo.agreement_note && <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">{vo.agreement_note}</p>}
            </Panel>
          )}
          {vo.close_note && <Panel title="Closed"><p className="text-sm text-slate-600 dark:text-slate-300">{vo.close_note}</p></Panel>}
        </>}
      />

      {dialog === 'submit' && (
        <ActionDialog title={`Submit ${vo.vo_code}`} confirmLabel="Submit" onClose={() => setDialog(null)}
          onConfirm={() => run(() => supabase.rpc('submit_variation', { p_id: vo.id }), 'Submitted — ready to send to the client')}
          description={original
            ? `${formatCurrency(vo.total)} is ${Math.round(Math.abs(vo.total) / original * 1000) / 10}% of the contract. From ${settings?.exec_threshold_pct ?? 10}% an executive approves it before it goes to the client.`
            : 'There is no contract value on record for this project, so an executive approves it before it goes to the client.'} />
      )}
      {dialog === 'approve' && (
        <NoteDialog title={`Approve ${vo.vo_code}`} label="Note (optional)" confirm="Approve" optional onClose={() => setDialog(null)}
          onConfirm={note => run(() => supabase.rpc('decide_variation', { p_id: vo.id, p_approve: true, p_note: note || null }), 'Approved — ready to send to the client')} />
      )}
      {dialog === 'reject' && (
        <NoteDialog title={`Send ${vo.vo_code} back`} label="What to change" confirm="Send back" onClose={() => setDialog(null)}
          onConfirm={note => run(() => supabase.rpc('decide_variation', { p_id: vo.id, p_approve: false, p_note: note }), 'Sent back to the PM')} />
      )}
      {dialog === 'sent' && (
        <NoteDialog title="Sent to the client" label="To whom / how" placeholder="e.g. Emailed to Ato Bereket" confirm="Mark sent" optional onClose={() => setDialog(null)}
          onConfirm={note => run(() => supabase.rpc('mark_variation_sent', { p_id: vo.id, p_sent_to: note || null }), 'Marked sent')} />
      )}
      {link && <LinkDialog url={link} code={vo.vo_code} project={vo.project_name} party={party} email={client?.email} phone={client?.phone_number} onClose={() => setLink(null)} />}
      {dialog === 'agreed' && <AgreedDialog code={vo.vo_code} onClose={() => setDialog(null)}
        onConfirm={(url, note, on) => run(() => supabase.rpc('record_variation_agreement', { p_id: vo.id, p_evidence_url: url, p_note: note, p_agreed_on: on }), `${vo.vo_code} agreed — the contract sum is updated`)} />}
      {(dialog === 'declined' || dialog === 'absorbed' || dialog === 'cancelled') && (
        <NoteDialog title={dialog === 'declined' ? 'Client declined' : dialog === 'absorbed' ? 'Do it free' : `Cancel ${vo.vo_code}`} label="Why" confirm="Confirm" onClose={() => setDialog(null)}
          onConfirm={note => run(() => supabase.rpc('close_variation', { p_id: vo.id, p_outcome: dialog, p_note: note }), 'Closed')} />
      )}
    </div>
  )
}

function NoteDialog({ title, label, placeholder, confirm, optional, onClose, onConfirm }: {
  title: string; label: string; placeholder?: string; confirm: string; optional?: boolean; onClose: () => void; onConfirm: (note: string) => Promise<boolean>
}) {
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <ActionDialog title={title} confirmLabel={confirm} onClose={onClose} busy={busy} canConfirm={optional || !!note.trim()}
      onConfirm={async () => { setBusy(true); await onConfirm(note.trim()); setBusy(false) }}>
      <label className="block text-xs text-slate-500">{label}
        <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} className={fieldCls} placeholder={placeholder} />
      </label>
    </ActionDialog>
  )
}

function AgreedDialog({ code, onClose, onConfirm }: { code: string; onClose: () => void; onConfirm: (url: string | null, note: string | null, on: string) => Promise<boolean> }) {
  const [file, setFile] = useState<{ url: string; name: string } | null>(null)
  const [note, setNote] = useState('')
  const [on, setOn] = useState(() => new Date().toISOString().slice(0, 10))
  const [busy, setBusy] = useState(false)
  return (
    <ActionDialog title={`Client agreed ${code}`} description="Attach the signed addendum. If the client agreed another way (email, WhatsApp, a meeting), say how." confirmLabel="Record agreement"
      onClose={onClose} busy={busy} canConfirm={!!file || !!note.trim()}
      onConfirm={async () => { setBusy(true); await onConfirm(file?.url ?? null, note.trim() || null, on); setBusy(false) }}>
      <div className="space-y-2">
        <FileUpload bucket="documents" folder="variation-agreements" fileUrl={file?.url ?? null} fileName={file?.name ?? null}
          onUpload={(url, name) => setFile({ url, name })} onClear={() => setFile(null)} accept="image/*,application/pdf" label="Signed addendum" />
        <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} className={fieldCls} placeholder="e.g. Agreed by email from the client's PM, 26 Oct" />
        <label className="block text-xs text-slate-500">Agreed on<input type="date" value={on} onChange={e => setOn(e.target.value)} className={fieldCls} /></label>
      </div>
    </ActionDialog>
  )
}

function LinkDialog({ url, code, project, party, email, phone, onClose }: {
  url: string; code: string; project: string; party: string | null; email?: string | null; phone?: string | null; onClose: () => void
}) {
  const { toast } = useToast()
  const [copied, setCopied] = useState<null | 'link' | 'message'>(null)
  const message = `Dear ${party ?? 'Sir / Madam'},\n\nPlease find variation order ${code} for ${project} at the link below. It is an addendum to our agreement. You can read it, then accept it with your name and signature, or decline it and tell us why.\n\n${url}\n\nKind regards`
  const wa = (phone ?? '').replace(/[^\d]/g, '').replace(/^0/, '251')
  async function copy(what: 'link' | 'message') {
    try { await navigator.clipboard.writeText(what === 'link' ? url : message); setCopied(what); setTimeout(() => setCopied(null), 1500) } catch { toast('Copy failed — select the text and copy it', 'error') }
  }
  const btn = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'
  return (
    <ActionDialog title={`Acceptance link for ${code}`} confirmLabel="Done" onClose={onClose} onConfirm={onClose}
      description="The client opens it, reads the addendum, and accepts with their name and a signature drawn on screen, or declines with a reason. You are notified either way.">
      <div className="flex gap-2">
        <input readOnly value={url} onFocus={e => e.target.select()} className={`${fieldCls} font-mono text-xs`} aria-label="Acceptance link" />
        <button onClick={() => copy('link')} className={btn} aria-label="Copy link">{copied === 'link' ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}</button>
      </div>
      <div className="flex flex-wrap gap-2">
        <button onClick={() => copy('message')} className={btn}>{copied === 'message' ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />} Copy message</button>
        <a href={`https://wa.me/${wa}?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer" className={btn}><MessageCircle className="h-4 w-4 text-emerald-600" /> WhatsApp</a>
        <a href={`mailto:${encodeURIComponent(email ?? '')}?subject=${encodeURIComponent(`Variation order ${code} — ${project}`)}&body=${encodeURIComponent(message)}`} className={btn}><Mail className="h-4 w-4 text-brand" /> Email</a>
        <a href={url} target="_blank" rel="noreferrer" className={btn}><ExternalLink className="h-4 w-4" /> Open</a>
      </div>
    </ActionDialog>
  )
}
