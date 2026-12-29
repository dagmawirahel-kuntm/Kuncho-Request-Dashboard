import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Play, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { FileUpload } from '@/components/shared/FileUpload'
import { PACKAGE_KEYS, addDays, shortDay, todayISO } from '@/lib/workshopPackages'
import type { WorkOrder } from '@/types/database'

// Confirming that a work order has started (629): for work that is under way
// but has nothing to measure yet. On an order already going, the same sheet
// records or corrects the day it began.

type Startable = Pick<WorkOrder, 'id' | 'title' | 'scope_of_work' | 'status' | 'started_on'> & { code?: string | null }

export function useRefreshOrder() {
  const qc = useQueryClient()
  return (id: string) => {
    for (const k of ['work-order-detail', 'wo-updates']) qc.invalidateQueries({ queryKey: [k, id] })
    for (const k of [...PACKAGE_KEYS, 'work-order-board']) qc.invalidateQueries({ queryKey: [k] })
  }
}

export function StartOrderSheet({ wo, onClose }: { wo: Startable; onClose: () => void }) {
  const { toast } = useToast()
  const refresh = useRefreshOrder()
  const today = todayISO()
  const yesterday = addDays(today, -1)
  const fixing = wo.status === 'in_progress'
  const [day, setDay] = useState(wo.started_on ?? today)
  const [other, setOther] = useState(!!wo.started_on && wo.started_on !== today && wo.started_on !== yesterday)
  const [note, setNote] = useState('')
  const [photo, setPhoto] = useState<{ url: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)

  // Meant to come after another order that isn't done: say so, don't stop it.
  const { data: before } = useQuery({
    queryKey: ['work-order-before', wo.id],
    enabled: !fixing,
    queryFn: async () => {
      const { data, error } = await supabase.from('work_orders').select('after_work_order_id').eq('id', wo.id).single()
      if (error) throw error
      const after = (data as { after_work_order_id: string | null }).after_work_order_id
      if (!after) return null
      const { data: b, error: e2 } = await supabase.from('work_orders').select('code, status, current_progress_pct').eq('id', after).maybeSingle()
      if (e2) throw e2
      const o = b as { code: string | null; status: string; current_progress_pct: number | null } | null
      return o && o.status !== 'completed' && o.status !== 'cancelled' && Number(o.current_progress_pct ?? 0) < 100 ? o : null
    },
  })

  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('start_work_order', { p_wo: wo.id, p_on: day, p_note: note.trim() || null, p_photo: photo?.url ?? null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(fixing ? `Start day saved: ${shortDay(day)}` : `${wo.code ?? 'Work order'} started${day === today ? '' : ` ${shortDay(day)}`}`, 'success')
    refresh(wo.id)
    onClose()
  }

  const chip = (on: boolean) => `min-h-11 flex-1 rounded-lg border px-3 text-sm font-semibold ${on ? 'border-brand bg-brand text-white' : 'text-slate-700 dark:border-slate-600 dark:text-slate-200'}`
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={fixing ? 'Start day' : 'Start work'} onClick={e => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 text-left shadow-xl dark:bg-slate-800 sm:rounded-2xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="font-semibold text-slate-800 dark:text-slate-100">{fixing ? 'When did the work start?' : 'Start work'}</h3>
            <p className="text-xs text-slate-500">{wo.code ? `${wo.code} · ` : ''}{wo.title || wo.scope_of_work}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
        </div>
        {before && (
          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-300">
            It is planned after {before.code ?? 'another order'}, which isn't done yet. You can still start it.
          </p>
        )}
        {!fixing && <p className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">When did it start?</p>}
        <div className="flex gap-2" role="group" aria-label="Day it started">
          <button type="button" aria-pressed={!other && day === today} onClick={() => { setOther(false); setDay(today) }} className={chip(!other && day === today)}>Today</button>
          <button type="button" aria-pressed={!other && day === yesterday} onClick={() => { setOther(false); setDay(yesterday) }} className={chip(!other && day === yesterday)}>Yesterday</button>
          <button type="button" aria-pressed={other} onClick={() => setOther(true)} className={chip(other)}>Another day</button>
        </div>
        {other && <input type="date" aria-label="Day it started" value={day} max={today} onChange={e => e.target.value && setDay(e.target.value)}
          className="mt-2 w-full rounded-lg border px-3 py-2 text-base outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100" />}
        <textarea rows={2} value={note} onChange={e => setNote(e.target.value)} placeholder={fixing ? 'Note (optional)' : 'Anything to note? (optional)'}
          className="mt-3 w-full rounded-lg border px-3 py-2 text-base outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 sm:text-sm" />
        {!fixing && (
          <div className="mt-2"><FileUpload bucket="documents" folder="wo-progress-photos" fileUrl={photo?.url ?? null} fileName={photo?.name ?? null}
            onUpload={(url, name) => setPhoto({ url, name })} onClear={() => setPhoto(null)} accept="image/*" label="Photo (optional)" /></div>
        )}
        <button type="button" onClick={save} disabled={busy || day > today || (fixing && day === wo.started_on)}
          className="mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-brand text-sm font-semibold text-white disabled:opacity-50">
          {fixing ? (busy ? 'Saving…' : 'Save the day') : <><Play className="h-4 w-4" /> {busy ? 'Saving…' : 'Confirm the start'}</>}
        </button>
      </div>
    </div>
  )
}

/** A small Start, for a row or card on the plan. */
export function StartOrderButton({ wo, className = '' }: { wo: Startable; className?: string }) {
  const [open, setOpen] = useState(false)
  return <>
    <button type="button" onClick={() => setOpen(true)} aria-label={`Start ${wo.code ?? 'work order'}`}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 ${className}`}>
      <Play className="h-3 w-3" /> Start
    </button>
    {open && <StartOrderSheet wo={wo} onClose={() => setOpen(false)} />}
  </>
}
