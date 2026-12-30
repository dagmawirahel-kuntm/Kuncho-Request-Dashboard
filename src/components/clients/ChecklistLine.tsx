import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Circle, Upload } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import type { SalesChecklistItem, SalesEngagementRow } from '@/types/database'

/**
 * One checklist line, with a file upload that files the document against
 * the deal: its client's private folder, and client_attachments tagged with
 * the document type, the opportunity and the contract.
 */
export function ChecklistLine({ d, item, canUpload }: { d: SalesEngagementRow; item: SalesChecklistItem; canUpload: boolean }) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  async function upload(file: File) {
    if (!d.client_id) return
    setBusy(true)
    const path = `${d.client_id}/${item.type}/${Date.now()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, '_')}`
    const { error: upErr } = await supabase.storage.from('client-documents').upload(path, file, { upsert: false })
    if (upErr) { setBusy(false); toast(`Upload failed: ${upErr.message}`, 'error'); return }
    const { error } = await supabase.from('client_attachments').insert([{
      client_id: d.client_id, file_name: file.name, file_path: path, file_size: file.size, mime_type: file.type || null,
      category: item.type, opportunity_id: d.opportunity_id, contract_id: d.contract_id,
    }])
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['sales-engagements'] })
    for (const k of ['client-attachments', 'client-deals', 'client-relationship', 'client-relationships']) qc.invalidateQueries({ queryKey: [k] })
    toast(`${item.label} filed`, 'success')
  }

  const Icon = item.status === 'have' ? CheckCircle2 : item.status === 'missing' ? AlertTriangle : Circle
  const iconCls = item.status === 'have' ? 'text-green-600' : item.status === 'missing' ? 'text-red-500' : 'text-slate-300 dark:text-slate-600'
  const note = item.status === 'not_yet' ? 'due later' : item.status === 'not_needed' ? 'not needed' : item.status === 'missing' ? 'missing' : 'on file'

  return (
    <li className="flex items-center justify-between gap-2">
      <span className="flex min-w-0 items-center gap-2 text-xs text-slate-700 dark:text-slate-200">
        <Icon className={`h-3.5 w-3.5 shrink-0 ${iconCls}`} />
        <span className="truncate">{item.label}</span>
        <span className="shrink-0 text-[10px] text-slate-400">{note}</span>
      </span>
      {canUpload && d.client_id && item.status !== 'not_needed' && (
        <>
          <input ref={input} type="file" className="hidden" accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx"
            onChange={e => { const f = e.target.files?.[0]; if (f) void upload(f); e.target.value = '' }} />
          <button type="button" onClick={() => input.current?.click()} disabled={busy}
            className="flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-white disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
            <Upload className="h-3 w-3" /> {busy ? 'Uploading…' : item.status === 'have' ? 'Add' : 'Upload'}
          </button>
        </>
      )}
    </li>
  )
}
