import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Download, Landmark, PackageCheck, Upload, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useQuery } from '@tanstack/react-query'
import { formatCurrency } from '@/lib/utils'
import { money, shortDate } from '@/lib/clientTable'
import { saleTax, taxReceiptsWaiting, type ClientFile, type ClientSale, type PapersPart } from '@/lib/clientPage'
import type { AttachmentCategory, ClientAttachment } from '@/types/database'
import { ChecklistLine } from '@/components/clients/ChecklistLine'
import { ClientFillSheet } from '@/components/clients/ClientFillSheet'
import { panel, smallBtn } from './look'
import { useRefreshClient } from './useClientFile'

const CATEGORIES: { value: AttachmentCategory; label: string }[] = [
  { value: 'receipt', label: 'Bank slip or receipt' },
  { value: 'wht_receipt', label: 'Withholding receipt' },
  { value: 'contract', label: 'Contract' },
  { value: 'tin_licence', label: 'TIN and licence' },
  { value: 'boq', label: 'BOQ or scope' },
  { value: 'proforma', label: 'Proforma' },
  { value: 'bid_bond', label: 'Bid bond' },
  { value: 'invoice', label: 'Invoice' },
  { value: 'handover', label: 'Handover' },
  { value: 'other', label: 'Other' },
]
const TAX: Record<string, string> = { pending_review: 'Waiting for the tax check', tax_reviewed: 'In the tax filing', rejected: 'Rejected' }
const ACCEPT = '.pdf,.png,.jpg,.jpeg,.doc,.docx,.xlsx,.csv'

/** Files the document in the client's private folder and lists it on their page. Returns what went wrong. */
async function fileDocument(clientId: string, file: File, category: AttachmentCategory, extra: { notes?: string | null; amount?: number | null; sale_id?: string | null } = {}) {
  const path = `${clientId}/${category}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
  const { error: up } = await supabase.storage.from('client-documents').upload(path, file, { upsert: false })
  if (up) return `Upload failed: ${up.message}`
  const { error } = await supabase.from('client_attachments').insert([{
    client_id: clientId, file_name: file.name, file_path: path, file_size: file.size, mime_type: file.type || null, category, ...extra,
  }])
  return error?.message ?? null
}

function Section({ part, title, side, children }: { part?: PapersPart; title: string; side?: ReactNode; children: ReactNode }) {
  return (
    <section id={part && `papers-${part}`} className={`${panel} scroll-mt-16`}>
      <header className="flex flex-wrap items-center justify-between gap-x-3 border-b px-4 py-3 dark:border-slate-700">
        <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">{title}</h2>
        {side && <span className="text-[13px] text-slate-500 dark:text-slate-400">{side}</span>}
      </header>
      {children}
    </section>
  )
}

/** The client's papers and details: what is missing, tax receipts to collect, every file, contracts and contact details. */
export function ClientPapers({ file, at, canWrite, canEditClient, canFill, isSalesRole }: {
  file: ClientFile
  /** The part to scroll to when it opens. */
  at: PapersPart | null
  canWrite: boolean
  /** Admin and finance: the full client form. */
  canEditClient: boolean
  canFill: boolean; isSalesRole: boolean
}) {
  const { rel, client, deals, sales, attachments } = file
  const id = rel.client_id
  useEffect(() => {
    if (at) document.getElementById(`papers-${at}`)?.scrollIntoView({ block: 'start' })
  }, [at])
  const waiting = taxReceiptsWaiting(sales, attachments)
  const lacking = deals.filter(d => Number(d.docs_missing) > 0)
  const signed = deals.filter(d => d.contract_id)
  return (
    <div className="space-y-4">
      {lacking.length > 0 && (
        <Section part="missing" title="Missing papers" side={`${rel.docs_missing} on ${lacking.length} deal${lacking.length === 1 ? '' : 's'}`}>
          <ul className="divide-y dark:divide-slate-700">
            {lacking.map(d => (
              <li key={d.engagement_id} className="grid gap-x-6 gap-y-2 px-4 py-3 @2xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
                <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{d.project_name ?? d.title}{d.contract_no && <span className="block text-[13px] font-normal text-slate-500 dark:text-slate-400">{d.contract_no}</span>}</p>
                <ul className="space-y-1.5">{d.checklist.filter(c => c.status === 'missing').map(c => <ChecklistLine key={c.type} d={d} item={c} canUpload={canWrite} />)}</ul>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {waiting.length > 0 && (
        <Section part="tax" title="Withholding receipts to collect" side={`${waiting.length} not in yet`}>
          <ul className="divide-y dark:divide-slate-700">
            {waiting.map(s => <TaxReceiptLine key={s.id} s={s} clientId={id} canWrite={canWrite} />)}
          </ul>
        </Section>
      )}

      <Section part="files" title="Files" side={attachments.length ? `${attachments.length}` : undefined}>
        {canWrite && <UploadBox clientId={id} sales={sales} />}
        {attachments.length === 0
          ? <p className="border-t px-4 py-5 text-sm text-slate-500 dark:border-slate-700 dark:text-slate-400">Nothing filed yet.</p>
          : <ul className="divide-y border-t dark:divide-slate-700 dark:border-slate-700">{attachments.map(a => <FileLine key={a.id} a={a} clientId={id} canWrite={canWrite} />)}</ul>}
      </Section>

      <Section title="Contracts" side={<Link to={`/contracts/new?client_id=${id}`} className="font-medium underline underline-offset-4">New contract</Link>}>
        {signed.length === 0 ? <p className="px-4 py-5 text-sm text-slate-500 dark:text-slate-400">No contract yet.</p> : (
          <ul className="divide-y dark:divide-slate-700">
            {signed.map(d => (
              <li key={d.contract_id}>
                <Link to={`/contracts/${d.contract_id}/edit`} className="flex justify-between gap-3 px-4 py-2.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-700/40">
                  <span className="min-w-0 text-slate-800 dark:text-slate-100"><b className="font-semibold">{d.contract_no ?? 'No number'}</b>{d.project_name ? `, ${d.project_name}` : ''}
                    <span className="block text-[13px] text-slate-500 dark:text-slate-400">{d.signed_date ? `Signed ${shortDate(d.signed_date)}` : 'Not signed yet'}</span></span>
                  <span className="shrink-0 tabular-nums text-slate-700 dark:text-slate-200">{Number(d.contract_value) ? money(Number(d.contract_value)) : ''}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section part="details" title="Client details" side={canEditClient ? <Link to={`/clients/${id}/edit`} className="font-medium underline underline-offset-4">Edit everything</Link> : undefined}>
        <div className="p-4">
          {canFill && client ? <ClientFillSheet single rows={[rel]} total={[rel]} canChangeTin={!isSalesRole} /> : (
            <Facts facts={[['Phone', rel.phone_number], ['TIN', rel.tin], ['Email', rel.email], ['Type', rel.business_type]]} />
          )}
          {client && <Facts facts={[['Second email', client.additional_email], ['Address', client.address], ['Notes', client.notes]]} />}
        </div>
      </Section>
    </div>
  )
}

function Facts({ facts }: { facts: [string, string | null | undefined][] }) {
  const known = facts.filter(f => f[1])
  if (!known.length) return null
  return (
    <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm @2xl:grid-cols-3">
      {known.map(([k, v]) => <div key={k}><dt className="text-[13px] text-slate-500 dark:text-slate-400">{k}</dt><dd className="break-words text-slate-800 dark:text-slate-100">{v}</dd></div>)}
    </dl>
  )
}

function TaxReceiptLine({ s, clientId, canWrite }: { s: ClientSale; clientId: string; canWrite: boolean }) {
  const { toast } = useToast()
  const refresh = useRefreshClient(clientId)
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const { kept, expected } = saleTax(s)
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="min-w-0 flex-1 basis-56 text-sm">
        <p className="font-semibold text-slate-800 dark:text-slate-100">{s.invoice_number ?? 'No number'}, {money(Number(s.amount ?? 0))}</p>
        <p className="text-[13px] text-slate-500 dark:text-slate-400">{kept > 0 ? `They kept back ${money(kept)}` : `Expected ${money(expected)}`}{s.payment_date ? `, paid ${shortDate(s.payment_date)}` : ''}</p>
      </div>
      {canWrite && <>
        <input ref={input} type="file" className="hidden" accept=".pdf,.png,.jpg,.jpeg" onChange={async e => {
          const f = e.target.files?.[0]; e.target.value = ''
          if (!f) return
          setBusy(true)
          const err = await fileDocument(clientId, f, 'wht_receipt', { sale_id: s.id })
          setBusy(false)
          if (err) { toast(err, 'error'); return }
          refresh(); toast('Withholding receipt filed', 'success')
        }} />
        <button type="button" disabled={busy} onClick={() => input.current?.click()} className={smallBtn}>{busy ? 'Uploading…' : 'Upload receipt'}</button>
      </>}
    </li>
  )
}

function UploadBox({ clientId, sales }: { clientId: string; sales: ClientSale[] }) {
  const { toast } = useToast()
  const refresh = useRefreshClient(clientId)
  const input = useRef<HTMLInputElement>(null)
  const [category, setCategory] = useState<AttachmentCategory>('receipt')
  const [saleId, setSaleId] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const field = 'min-h-10 w-full rounded-lg border bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
  const forSale = category === 'receipt' || category === 'wht_receipt'

  async function upload(files: FileList | null) {
    if (!files?.length) return
    setBusy(true)
    let done = 0
    for (const f of Array.from(files)) {
      const err = await fileDocument(clientId, f, category, { notes: notes.trim() || null, sale_id: forSale && saleId ? saleId : null })
      if (err) { toast(`${f.name}: ${err}`, 'error'); break }
      done++
    }
    setBusy(false)
    if (!done) return
    setNotes(''); refresh()
    toast(`${done} file${done > 1 ? 's' : ''} filed`, 'success')
  }

  return (
    <div onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={e => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files) }}
      className={`grid gap-2 p-4 @2xl:grid-cols-[1fr_1fr_1fr_auto] ${over ? 'bg-slate-100 dark:bg-slate-700/50' : ''}`}>
      <select aria-label="What the file is" className={field} value={category} onChange={e => setCategory(e.target.value as AttachmentCategory)}>
        {CATEGORIES.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
      {forSale ? (
        <select aria-label="For which invoice" className={field} value={saleId} onChange={e => setSaleId(e.target.value)}>
          <option value="">Which invoice? (optional)</option>
          {sales.filter(s => !s.is_archived).map(s => <option key={s.id} value={s.id}>{s.invoice_number ?? 'No number'}, {money(Number(s.amount ?? 0))}</option>)}
        </select>
      ) : <span className="hidden @2xl:block" />}
      <input aria-label="Note" className={field} placeholder="Note (optional)" value={notes} onChange={e => setNotes(e.target.value)} />
      <input ref={input} type="file" multiple className="hidden" accept={ACCEPT} onChange={e => { void upload(e.target.files); e.target.value = '' }} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} className={`${smallBtn} inline-flex items-center justify-center gap-1.5`}><Upload className="h-4 w-4" /> {busy ? 'Uploading…' : 'Choose files'}</button>
    </div>
  )
}

/** One file. Receipts also carry the tax steps (migration 158): the paper reaches the office, then the tax officer takes it into the filing. */
function FileLine({ a, clientId, canWrite }: { a: ClientAttachment; clientId: string; canWrite: boolean }) {
  const { toast } = useToast()
  const { role, user } = useAuth()
  const refresh = useRefreshClient(clientId)
  // The tax officer is a mark on the profile, not a role (migration 153).
  const { data: officer = false } = useQuery({
    queryKey: ['my-profile-tax-officer-flag', user?.id],
    enabled: !!user?.id && a.tax_status === 'pending_review',
    queryFn: async () => {
      const { data } = await supabase.from('user_profiles').select('is_tax_officer').eq('id', user!.id).maybeSingle()
      return !!(data as { is_tax_officer: boolean } | null)?.is_tax_officer
    },
  })
  const say = (error: { message: string } | null, ok: string) => { if (error) { toast(error.message, 'error'); return } refresh(); toast(ok, 'success') }
  const icon = 'grid h-10 w-10 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-700'
  const pending = a.tax_status === 'pending_review'

  async function open() {
    const { data, error } = await supabase.storage.from('client-documents').createSignedUrl(a.file_path, 60)
    if (error) { toast(error.message, 'error'); return }
    window.open(data.signedUrl, '_blank')
  }
  async function paperIn() {
    const note = window.prompt('Any note about the paper received? (optional)')
    if (note === null) return
    const { error } = await supabase.rpc('confirm_client_receipt_physical', { p_attachment_id: a.id, p_note: note || null })
    say(error, 'Paper received')
  }
  async function accept() {
    const { error } = await supabase.from('client_attachments').update({ tax_status: 'tax_reviewed' }).eq('id', a.id)
    say(error, 'Taken into the tax filing')
  }
  async function remove() {
    if (!window.confirm(`Delete "${a.file_name}"?`)) return
    // The record first: if it may not go, the file stays too.
    const { data, error } = await supabase.from('client_attachments').delete().eq('id', a.id).select('id')
    if (error || !data?.length) { toast(error?.message ?? 'You cannot delete this file', 'error'); return }
    await supabase.storage.from('client-documents').remove([a.file_path])
    say(null, 'File deleted')
  }

  return (
    <li className="flex flex-wrap items-center gap-x-3 px-4 py-2">
      <div className="min-w-0 flex-1 basis-56 text-sm">
        <button type="button" onClick={() => void open()} className="max-w-full break-all text-left font-medium text-slate-800 hover:underline dark:text-slate-100">{a.file_name}</button>
        <p className="text-[13px] text-slate-500 dark:text-slate-400">
          {[CATEGORIES.find(c => c.value === a.category)?.label ?? a.category, shortDate(a.created_at), a.amount != null && formatCurrency(Number(a.amount)), a.notes,
            a.tax_status && TAX[a.tax_status], a.tax_status && (a.physical_received_at ? 'paper in' : 'paper not received')].filter(Boolean).join(', ')}
        </p>
      </div>
      {pending && !a.physical_received_at && (role === 'admin' || role === 'finance') && <button type="button" onClick={() => void paperIn()} className={`${smallBtn} inline-flex items-center gap-1.5`}><PackageCheck className="h-4 w-4" /> Paper received</button>}
      {pending && (officer || role === 'admin') && a.uploaded_by !== user?.id && <button type="button" onClick={() => void accept()} className={`${smallBtn} inline-flex items-center gap-1.5`}><Landmark className="h-4 w-4" /> Take into tax filing</button>}
      <button type="button" onClick={() => void open()} className={icon} aria-label={`Open ${a.file_name}`}><Download className="h-4 w-4" /></button>
      {canWrite && <button type="button" onClick={() => void remove()} className={icon} aria-label={`Delete ${a.file_name}`}><X className="h-4 w-4" /></button>}
    </li>
  )
}
