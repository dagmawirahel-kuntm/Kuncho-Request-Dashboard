// Condition log: dated, tagged photos of one vehicle (migration 595), with a
// before/after slider for the latest damage and its repair.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatDateGC } from '@/lib/utils'
import { FileUpload } from '@/components/shared/FileUpload'
import type { VehiclePhoto, VehiclePhotoKind } from '@/types/database'
import { Images, ImagePlus, MoveHorizontal, Trash2, Star } from 'lucide-react'

const KIND_META: Record<VehiclePhotoKind, { label: string; chip: string; hint: string }> = {
  handover:     { label: 'Handover',     chip: 'bg-blue-700 text-white',    hint: 'Condition when a driver takes it' },
  damage:       { label: 'Damage',       chip: 'bg-red-600 text-white',     hint: 'A dent, scratch or fault as found' },
  after_repair: { label: 'After repair', chip: 'bg-emerald-700 text-white', hint: 'The same spot once fixed' },
  routine:      { label: 'Routine',      chip: 'bg-slate-500 text-white',   hint: 'A regular check-up photo' },
}
const KINDS = Object.keys(KIND_META) as VehiclePhotoKind[]

type MaintenanceRow = { id: string; issue_description: string | null; status: string; created_at: string }

const today = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const inputCls = 'w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100'

/** The latest damage photo, and the repair photo that answers it (same maintenance record first, else the next one taken). */
function comparePair(photos: VehiclePhoto[]) {
  const byDate = [...photos].sort((a, b) => a.taken_on.localeCompare(b.taken_on) || a.created_at.localeCompare(b.created_at))
  const damages = byDate.filter(p => p.kind === 'damage')
  for (let i = damages.length - 1; i >= 0; i--) {
    const d = damages[i]
    const repairs = byDate.filter(p => p.kind === 'after_repair' && (p.taken_on > d.taken_on || (p.taken_on === d.taken_on && p.created_at > d.created_at)))
    const after = (d.maintenance_id && repairs.find(r => r.maintenance_id === d.maintenance_id)) || repairs[0]
    if (after) return { before: d, after }
  }
  return null
}

function BeforeAfter({ before, after }: { before: VehiclePhoto; after: VehiclePhoto }) {
  const [pos, setPos] = useState(50)
  return (
    <div className="mx-auto max-w-3xl space-y-2">
      <div className="relative aspect-[16/9] w-full select-none overflow-hidden rounded-xl bg-slate-900">
        <img src={before.photo_url} alt={`Damage, ${formatDateGC(before.taken_on)}`} className="absolute inset-0 h-full w-full object-cover" draggable={false} />
        <img src={after.photo_url} alt={`After repair, ${formatDateGC(after.taken_on)}`} className="absolute inset-0 h-full w-full object-cover"
          style={{ clipPath: `inset(0 0 0 ${pos}%)` }} draggable={false} />
        <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-[0_0_8px_rgba(0,0,0,.5)]" style={{ left: `${pos}%` }}>
          <span className="absolute left-1/2 top-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-white text-slate-700 shadow-lg">
            <MoveHorizontal className="h-4 w-4" />
          </span>
        </div>
        <span className="pointer-events-none absolute left-3 top-3 rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-bold text-white shadow">
          Damage · {formatDateGC(before.taken_on)}
        </span>
        <span className="pointer-events-none absolute right-3 top-3 rounded-md bg-emerald-700 px-2 py-0.5 text-[11px] font-bold text-white shadow">
          After repair · {formatDateGC(after.taken_on)}
        </span>
        {/* The range input covers the picture so it can be dragged anywhere, and stays keyboard-usable */}
        <input type="range" min={0} max={100} value={pos} onChange={e => setPos(Number(e.target.value))}
          aria-label="Compare damage and repair photos"
          className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0" />
      </div>
      {(before.note || after.note) && (
        <p className="text-xs text-slate-500 dark:text-slate-400">
          {before.note && <><b className="text-red-600 dark:text-red-400">Damage:</b> {before.note}</>}
          {before.note && after.note && ' · '}
          {after.note && <><b className="text-emerald-700 dark:text-emerald-400">Repair:</b> {after.note}</>}
        </p>
      )}
    </div>
  )
}

export function VehicleConditionLog({ vehicleId, canManage, coverUrl, onMakeCover }: {
  vehicleId: string
  canManage: boolean
  coverUrl: string | null
  onMakeCover: (url: string) => void
}) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState<string | null>(null)
  const [kind, setKind] = useState<VehiclePhotoKind>('routine')
  const [takenOn, setTakenOn] = useState(today())
  const [note, setNote] = useState('')
  const [maintenanceId, setMaintenanceId] = useState('')
  const [saving, setSaving] = useState(false)

  const { data: photos = [], isLoading, error } = useQuery({
    queryKey: ['vehicle-photos', vehicleId],
    queryFn: async () => {
      const { data, error } = await supabase.from('vehicle_photos').select('*').eq('vehicle_id', vehicleId)
        .order('taken_on', { ascending: false }).order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as VehiclePhoto[]
    },
    retry: false,
  })

  const { data: maintenance = [] } = useQuery({
    queryKey: ['vehicle-maintenance-list', vehicleId],
    queryFn: async () => {
      const { data, error } = await supabase.from('vehicle_maintenance_requests')
        .select('id, issue_description, status, created_at').eq('vehicle_id', vehicleId).order('created_at', { ascending: false }).limit(30)
      if (error) throw error
      return (data ?? []) as MaintenanceRow[]
    },
    retry: false,
  })
  const maintenanceById = new Map(maintenance.map(m => [m.id, m]))

  const pair = comparePair(photos)

  function reset() {
    setAdding(false); setUrl(null); setKind('routine'); setTakenOn(today()); setNote(''); setMaintenanceId('')
  }

  async function save() {
    if (!url) { toast('Add the photo first', 'error'); return }
    setSaving(true)
    const { error } = await supabase.from('vehicle_photos').insert([{
      vehicle_id: vehicleId, photo_url: url, kind, taken_on: takenOn || today(),
      note: note.trim() || null,
      maintenance_id: (kind === 'damage' || kind === 'after_repair') && maintenanceId ? maintenanceId : null,
    }])
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['vehicle-photos', vehicleId] })
    toast('Added to the condition log', 'success')
    reset()
  }

  async function remove(p: VehiclePhoto) {
    if (!window.confirm(`Remove this ${KIND_META[p.kind].label.toLowerCase()} photo from ${formatDateGC(p.taken_on)}?`)) return
    const { error } = await supabase.from('vehicle_photos').delete().eq('id', p.id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['vehicle-photos', vehicleId] })
    toast('Photo removed', 'success')
  }

  return (
    <div className="rounded-2xl border dark:border-slate-700 bg-white dark:bg-slate-800 shadow-sm overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b dark:border-slate-700 px-5 py-3.5">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
          <Images className="h-4 w-4 text-slate-400" /> Condition Log
          <span className="text-xs font-normal text-slate-400">{photos.length} photo{photos.length === 1 ? '' : 's'}</span>
        </h2>
        {canManage && !adding && (
          <button type="button" onClick={() => setAdding(true)}
            className="flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">
            <ImagePlus className="h-3.5 w-3.5" /> Add to log
          </button>
        )}
      </div>

      <div className="space-y-4 p-5">
        {adding && (
          <div className="space-y-3 rounded-xl border dark:border-slate-700 bg-slate-50 dark:bg-slate-900/40 p-4">
            <FileUpload bucket="documents" folder="vehicle-photos" fileUrl={url} fileName={url ? 'Photo' : null}
              accept="image/*" label="Take or choose a photo" onUpload={u => setUrl(u)} onClear={() => setUrl(null)} />
            {url && <img src={url} alt="New log photo" className="h-32 w-auto rounded-lg object-cover" />}
            <div role="radiogroup" aria-label="What the photo shows" className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {KINDS.map(k => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} title={KIND_META[k].hint}
                  className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${kind === k
                    ? KIND_META[k].chip
                    : 'border dark:border-slate-600 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800'}`}>
                  {KIND_META[k].label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-400">{KIND_META[kind].hint}</p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="text-xs text-slate-500 dark:text-slate-400">Taken on
                <input type="date" value={takenOn} max={today()} onChange={e => setTakenOn(e.target.value)} className={`${inputCls} mt-1`} />
              </label>
              {(kind === 'damage' || kind === 'after_repair') && (
                <label className="text-xs text-slate-500 dark:text-slate-400">Maintenance record (optional)
                  <select value={maintenanceId} onChange={e => setMaintenanceId(e.target.value)} className={`${inputCls} mt-1`}>
                    <option value="">Not linked</option>
                    {maintenance.map(m => (
                      <option key={m.id} value={m.id}>
                        {formatDateGC(m.created_at)} · {(m.issue_description ?? 'No description').slice(0, 50)} ({m.status})
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note, e.g. scratch on the rear left door" className={inputCls} />
            <div className="flex gap-2">
              <button type="button" onClick={save} disabled={saving || !url}
                className="rounded-md bg-brand px-4 py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50">
                {saving ? 'Saving…' : 'Save to log'}
              </button>
              <button type="button" onClick={reset}
                className="rounded-md border px-4 py-2 text-xs text-slate-500 dark:border-slate-600 dark:text-slate-400 hover:bg-white dark:hover:bg-slate-800">
                Cancel
              </button>
            </div>
          </div>
        )}

        {pair && <BeforeAfter key={pair.before.id + pair.after.id} before={pair.before} after={pair.after} />}

        {error ? (
          <p className="py-6 text-center text-sm text-red-500">Couldn't load the condition log.</p>
        ) : isLoading ? (
          <p className="py-6 text-center text-sm text-slate-400">Loading…</p>
        ) : photos.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-sm text-slate-500 dark:text-slate-400">No photos in the log yet.</p>
            <p className="mt-1 text-xs text-slate-400">Take one at each handover, and when damage is found and fixed, so there is a record of its condition.</p>
          </div>
        ) : (
          <>
            {!pair && photos.length > 0 && (
              <p className="text-xs text-slate-400">Tag a photo as Damage and a later one as After repair to compare them side by side here.</p>
            )}
            <ol className="divide-y dark:divide-slate-700">
              {photos.map(p => {
                const m = p.maintenance_id ? maintenanceById.get(p.maintenance_id) : null
                return (
                  <li key={p.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                    <a href={p.photo_url} target="_blank" rel="noreferrer" className="shrink-0 overflow-hidden rounded-md bg-slate-100 dark:bg-slate-900"
                      title="Open full photo">
                      <img src={p.photo_url} alt={`${KIND_META[p.kind].label} photo`} className="h-12 w-[72px] object-cover" loading="lazy" />
                    </a>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide ${KIND_META[p.kind].chip}`}>{KIND_META[p.kind].label}</span>
                        <span className="text-slate-500 dark:text-slate-400">{formatDateGC(p.taken_on)}</span>
                        {coverUrl === p.photo_url && <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">Cover photo</span>}
                      </p>
                      {p.note && <p className="mt-1 text-sm text-slate-700 dark:text-slate-200">{p.note}</p>}
                      {p.maintenance_id && (
                        <Link to={`/fleet/maintenance/${p.maintenance_id}/edit`} className="mt-1 inline-block text-xs font-medium text-brand hover:underline">
                          Linked to maintenance record{m?.issue_description ? `: ${m.issue_description.slice(0, 40)}` : ''} →
                        </Link>
                      )}
                    </div>
                    {canManage && (
                      <div className="flex shrink-0 items-center gap-1">
                        {coverUrl !== p.photo_url && (
                          <button type="button" onClick={() => onMakeCover(p.photo_url)} title="Use as the cover photo" aria-label="Use as the cover photo"
                            className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-amber-500 dark:hover:bg-slate-700">
                            <Star className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button type="button" onClick={() => remove(p)} title="Remove from log" aria-label="Remove from log"
                          className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-red-500 dark:hover:bg-slate-700">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </li>
                )
              })}
            </ol>
          </>
        )}
      </div>
    </div>
  )
}
