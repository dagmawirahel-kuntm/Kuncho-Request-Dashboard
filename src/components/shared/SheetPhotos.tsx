import { useRef, useState } from 'react'
import { Camera, Image as ImageIcon, Loader2, RefreshCw, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'

/**
 * The paper behind a record: photos or scans of a signed sheet, one per
 * page, kept in the staff-documents bucket under `folder/`. Adding returns
 * the full list of paths for the caller to save on its record. A page can
 * be removed, and a page the caller flags (unreadable, the wrong sheet) can
 * be replaced with a new photo.
 */
export function SheetPhotos({ paths, folder, name, canAdd, onAdded, compact = false, flags, onRemove, onReplace }: {
  paths: string[]
  folder: 'attendance-sheets' | 'overtime-sheets'
  /** The sheet's reference, used in the file names. */
  name: string
  canAdd: boolean
  onAdded: (all: string[]) => Promise<void> | void
  compact?: boolean
  /** Pages with a problem, by path: shown in red with the reason, with a Replace button. */
  flags?: Record<string, string>
  /** Shows an × on each page (when pages can be added). */
  onRemove?: (path: string) => Promise<void> | void
  /** Called with the new page's path once its photo is uploaded. */
  onReplace?: (oldPath: string, newPath: string) => Promise<void> | void
}) {
  const { toast } = useToast()
  const input = useRef<HTMLInputElement>(null)
  const swapInput = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [swapping, setSwapping] = useState<string | null>(null)

  async function upload(f: File, n: number) {
    const ext = (f.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '')
    const path = `${folder}/${name}-${Date.now()}-${n}.${ext}`
    const up = await supabase.storage.from('staff-documents').upload(path, f)
    if (up.error) { toast(up.error.message, 'error'); return null }
    return path
  }

  async function add(files: FileList) {
    setBusy(true)
    const added: string[] = []
    for (const f of Array.from(files)) {
      const path = await upload(f, added.length + 1)
      if (path) added.push(path)
    }
    if (added.length) {
      await onAdded([...paths, ...added])
      toast(`${added.length} page${added.length === 1 ? '' : 's'} of ${name} kept`, 'success')
    }
    setBusy(false)
  }

  async function replace(file: File) {
    const old = swapping
    setSwapping(null)
    if (!old || !onReplace) return
    setBusy(true)
    const path = await upload(file, 1)
    if (path) await onReplace(old, path)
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
      <input ref={swapInput} type="file" accept="image/*,application/pdf" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; if (f) void replace(f); else setSwapping(null); e.target.value = '' }} />
      {paths.map((p, i) => {
        const bad = flags?.[p]
        return (
          <span key={p} className={`inline-flex items-center rounded-md border text-xs ${bad ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
            <button type="button" onClick={() => open(p)} title={bad ?? 'Open this page'} className="inline-flex items-center gap-1 px-2 py-1 hover:text-brand">
              <ImageIcon className="h-3.5 w-3.5" /> {compact ? i + 1 : `Page ${i + 1}`}{bad && !compact ? ': can\'t be read' : ''}
            </button>
            {canAdd && bad && onReplace && (
              <button type="button" disabled={busy} onClick={() => { setSwapping(p); swapInput.current?.click() }} title="Take or choose a new photo of this page; it replaces this one (on every day it was put on)"
                className="inline-flex items-center gap-1 border-l border-red-200 px-2 py-1 font-medium hover:bg-red-100 disabled:opacity-50 dark:border-red-800 dark:hover:bg-red-900/40">
                <RefreshCw className="h-3 w-3" /> Replace
              </button>
            )}
            {canAdd && onRemove && (
              <button type="button" disabled={busy} onClick={() => onRemove(p)} aria-label={`Remove page ${i + 1}`} title="Remove this photo"
                className={`border-l px-1.5 py-1 hover:text-red-600 disabled:opacity-50 ${bad ? 'border-red-200 dark:border-red-800' : 'dark:border-slate-600'}`}>
                <X className="h-3 w-3" />
              </button>
            )}
          </span>
        )
      })}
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
