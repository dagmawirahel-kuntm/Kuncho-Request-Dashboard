import { useRef, useState } from 'react'
import { Camera, Image as ImageIcon, Loader2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'

/**
 * The paper behind a record: photos or scans of a signed sheet, one per
 * page, kept in the staff-documents bucket under `folder/`. Adding returns
 * the full list of paths for the caller to save on its record.
 */
export function SheetPhotos({ paths, folder, name, canAdd, onAdded, compact = false }: {
  paths: string[]
  folder: 'attendance-sheets' | 'overtime-sheets'
  /** The sheet's reference, used in the file names. */
  name: string
  canAdd: boolean
  onAdded: (all: string[]) => Promise<void> | void
  compact?: boolean
}) {
  const { toast } = useToast()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  async function add(files: FileList) {
    setBusy(true)
    const added: string[] = []
    for (const f of Array.from(files)) {
      const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '')
      const path = `${folder}/${name}-${Date.now()}-${added.length + 1}.${ext}`
      const up = await supabase.storage.from('staff-documents').upload(path, f)
      if (up.error) { toast(up.error.message, 'error'); continue }
      added.push(path)
    }
    if (added.length) {
      await onAdded([...paths, ...added])
      toast(`${added.length} page${added.length === 1 ? '' : 's'} of ${name} kept`, 'success')
    }
    setBusy(false)
  }

  async function open(path: string) {
    const { data, error } = await supabase.storage.from('staff-documents').createSignedUrl(path, 300)
    if (error) { toast(error.message, 'error'); return }
    window.open(data.signedUrl, '_blank')
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <input ref={input} type="file" accept="image/*,application/pdf" multiple className="hidden"
        onChange={e => { const f = e.target.files; if (f?.length) void add(f); e.target.value = '' }} />
      {paths.map((p, i) => (
        <button key={p} type="button" onClick={() => open(p)} title="Open this page"
          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300">
          <ImageIcon className="h-3.5 w-3.5" /> {compact ? i + 1 : `Page ${i + 1}`}
        </button>
      ))}
      {canAdd && (
        <button type="button" onClick={() => input.current?.click()} disabled={busy}
          className="inline-flex items-center gap-1 rounded-md border border-dashed px-2 py-1 text-xs text-slate-600 hover:border-brand hover:text-brand disabled:opacity-50 dark:border-slate-600 dark:text-slate-300">
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
          {paths.length ? 'Add a page' : 'Photo or scan of the signed sheet'}
        </button>
      )}
      {!canAdd && paths.length === 0 && <span className="text-xs text-slate-400">No photo of the paper yet</span>}
    </div>
  )
}
