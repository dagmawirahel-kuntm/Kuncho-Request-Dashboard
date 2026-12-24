import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Panel, Pill } from '@/components/record/Record'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import { printHtml } from '@/lib/leavePrint'
import {
  n, storeSheetHtml, useFixtureKits, useFixtureTypes, useJobKit, usePaperChecks,
  type JobKit, type JobKitLine,
} from '@/lib/fixtureKits'
import type { DeliveryPhoto } from '@/types/database'
import { Boxes, Camera, FileText, Layers, Minus, Plus, Printer, Puzzle } from 'lucide-react'

const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50'
const field = 'rounded-lg border px-2.5 py-1.5 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

// A job's fixtures as a kit and its differences (625): the job owner picks a
// kit and changes counts by piece type; the store prints the job's sheet,
// fills it in by hand, and the photo plus the lines that differ are typed
// back here. Reused structures carry how they are put together on this job.
export function JobKitPanel({ projectId, onSaved }: { projectId: string; onSaved: () => void }) {
  const { data: k, error } = useJobKit(projectId)
  const qc = useQueryClient()
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['project-fixture-kit', projectId] })
    qc.invalidateQueries({ queryKey: ['fixture-paper-checks', projectId] })
    qc.invalidateQueries({ queryKey: ['fixture-stock'] })
    onSaved()
  }
  if (error) return null // not set up for this login, or the database isn't updated yet
  if (!k) return null
  return (
    <div className="space-y-4">
      <KitAndCounts k={k} projectId={projectId} onSaved={refresh} />
      {k.lines.some(l => l.fixture_id) && <StoreSheet k={k} projectId={projectId} onSaved={refresh} />}
      {k.lines.some(l => l.fixture_id && l.fixture_type_id) && <Assembly k={k} onSaved={refresh} />}
    </div>
  )
}

function KitAndCounts({ k, projectId, onSaved }: { k: JobKit; projectId: string; onSaved: () => void }) {
  const { toast } = useToast()
  const { data: kits = [] } = useFixtureKits()
  const { data: types = [] } = useFixtureTypes()
  const [kitId, setKitId] = useState('')
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [adding, setAdding] = useState('')
  const [busy, setBusy] = useState(false)
  const editable = k.can_edit && !k.closed
  const onJob = new Set(k.lines.filter(l => l.fixture_id).map(l => l.fixture_type_id))
  const dirty = Object.keys(counts).length > 0

  async function applyKit() {
    if (!kitId) return
    setBusy(true)
    const { data, error } = await supabase.rpc('project_fixtures_apply_kit', { p_project: projectId, p_kit: kitId })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(`Kit picked · ${Number(data)} piece type${Number(data) === 1 ? '' : 's'} added`, 'success'); setKitId(''); onSaved()
  }
  async function save(items: unknown[]) {
    setBusy(true)
    const { error } = await supabase.rpc('project_fixtures_save', { p_project: projectId, p_items: items })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return false }
    toast('Counts saved', 'success'); setCounts({}); onSaved(); return true
  }
  function countOf(l: JobKitLine) { return counts[key(l)] ?? Number(l.quantity) }
  const key = (l: JobKitLine) => l.fixture_id ?? `type:${l.fixture_type_id}`
  function bump(l: JobKitLine, d: number) {
    const v = Math.max(0, countOf(l) + d)
    setCounts(c => ({ ...c, [key(l)]: v }))
  }
  async function saveCounts() {
    const items = k.lines.filter(l => counts[key(l)] !== undefined).map(l => {
      const v = counts[key(l)]
      if (l.fixture_id && v === 0) return { id: l.fixture_id, remove: true }
      if (l.fixture_id) return { id: l.fixture_id, fixture_type_id: l.fixture_type_id, name: l.name, unit: l.unit, quantity: v }
      return v > 0 ? { fixture_type_id: l.fixture_type_id, quantity: v } : null
    }).filter(Boolean)
    await save(items)
  }
  async function addPiece() {
    if (!adding) return
    if (await save([{ fixture_type_id: adding, quantity: 1 }])) setAdding('')
  }

  return (
    <Panel title="Kit and counts" icon={Layers} action={k.kit_name ? <Pill tone="blue">{k.kit_name}</Pill> : undefined}>
      <p className="mb-3 rounded-xl bg-slate-50 px-3 py-2 text-sm font-medium text-slate-800 dark:bg-slate-900/40 dark:text-slate-100">
        {k.summary || 'No kit or pieces yet.'}
      </p>
      {editable && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <select value={kitId} onChange={e => setKitId(e.target.value)} className={field} aria-label="Kit">
            <option value="">{k.kit_id ? 'Add pieces from another kit…' : 'Start from a kit…'}</option>
            {kits.filter(x => x.active).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          <button onClick={applyKit} disabled={!kitId || busy} className={`${btn} bg-brand text-white`}><Boxes className="h-3.5 w-3.5" /> Use kit</button>
          {kits.length === 0 && <span className="text-xs text-slate-500">No kits yet. The store sets them up on <Link to="/fixtures" className="font-medium text-brand hover:underline">Fixture stock</Link>.</span>}
        </div>
      )}
      {k.lines.length > 0 && (
        <ul className="divide-y dark:divide-slate-700">
          {k.lines.map(l => {
            const v = countOf(l)
            const changed = l.kit_qty != null && v !== Number(l.kit_qty)
            return (
              <li key={key(l)} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="min-w-[9rem] flex-1 text-slate-800 dark:text-slate-100">
                  {l.name}
                  {l.kind === 'structure' && <span className="ml-1.5 text-xs text-slate-500">structure</span>}
                  {!l.fixture_type_id && <span className="ml-1.5 text-xs text-slate-400">no piece type</span>}
                </span>
                <span className="w-20 text-right text-xs text-slate-500">{l.kit_qty != null ? `kit ${n(l.kit_qty)}` : 'added'}</span>
                {editable && l.fixture_type_id ? (
                  <span className="inline-flex items-center gap-1">
                    <button onClick={() => bump(l, -1)} disabled={busy || v === 0} className="rounded border p-1 dark:border-slate-600" aria-label={`One less ${l.name}`}><Minus className="h-3 w-3" /></button>
                    <input type="number" min={0} value={v} onChange={e => setCounts(c => ({ ...c, [key(l)]: Math.max(0, Number(e.target.value) || 0) }))}
                      className={`${field} w-16 text-right ${changed ? 'font-semibold' : ''}`} aria-label={`${l.name} count`} />
                    <button onClick={() => bump(l, 1)} disabled={busy} className="rounded border p-1 dark:border-slate-600" aria-label={`One more ${l.name}`}><Plus className="h-3 w-3" /></button>
                  </span>
                ) : <span className="w-16 text-right font-semibold tabular-nums">{n(l.quantity)}</span>}
                <span className="w-10 text-xs text-slate-500">{l.unit}</span>
                {Number(l.still_out) > 0 && <Pill tone="amber">{n(l.still_out)} out</Pill>}
              </li>
            )
          })}
        </ul>
      )}
      {editable && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select value={adding} onChange={e => setAdding(e.target.value)} className={field} aria-label="Add a piece">
            <option value="">Add a piece…</option>
            {types.filter(t => t.active && !onJob.has(t.id)).map(t => <option key={t.id} value={t.id}>{t.name}{t.kind === 'structure' ? ' (structure)' : ''}</option>)}
          </select>
          <button onClick={addPiece} disabled={!adding || busy} className={`${btn} border text-slate-700 dark:border-slate-600 dark:text-slate-200`}><Plus className="h-3.5 w-3.5" /> Add</button>
          <span className="flex-1" />
          {dirty && <button onClick={() => setCounts({})} disabled={busy} className={`${btn} border text-slate-600 dark:border-slate-600 dark:text-slate-300`}>Undo</button>}
          {dirty && <button onClick={saveCounts} disabled={busy} className={`${btn} bg-brand text-white`}>{busy ? 'Saving…' : 'Save counts'}</button>}
        </div>
      )}
    </Panel>
  )
}

type Ex = { quantity: string; damaged_qty: string; missing_qty: string; note: string }

function StoreSheet({ k, projectId, onSaved }: { k: JobKit; projectId: string; onSaved: () => void }) {
  const { toast } = useToast()
  const { data: paper = [] } = usePaperChecks(projectId)
  const [busy, setBusy] = useState(false)
  const [kind, setKind] = useState<'dispatch' | 'return' | null>(null)
  const [code, setCode] = useState('')
  const [photos, setPhotos] = useState<DeliveryPhoto[]>([])
  const [ex, setEx] = useState<Record<string, Ex>>({})
  const [note, setNote] = useState('')
  const lines = useMemo(() => k.lines.filter(l => l.fixture_id && (kind === 'dispatch' ? Number(l.quantity) > Number(l.still_out) : Number(l.still_out) > 0)), [k.lines, kind])
  const anyIn = k.lines.some(l => l.fixture_id && Number(l.quantity) > Number(l.still_out))
  const anyOut = k.lines.some(l => Number(l.still_out) > 0)
  const editable = k.can_edit && !k.closed

  async function print() {
    setBusy(true)
    const { data, error } = await supabase.rpc('project_fixture_sheet', { p_project: projectId })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    if (!printHtml(storeSheetHtml(data as JobKit))) toast('Allow pop-ups to print the sheet', 'error')
    onSaved()
  }
  function start(kd: 'dispatch' | 'return') { setKind(kd); setCode(k.sheet_code ?? ''); setPhotos([]); setEx({}); setNote('') }
  const get = (id: string): Ex => ex[id] ?? { quantity: '', damaged_qty: '', missing_qty: '', note: '' }
  const set = (id: string, p: Partial<Ex>) => setEx(e => ({ ...e, [id]: { ...get(id), ...p } }))
  async function save() {
    if (!kind) return
    type Line = { fixture_id: string; quantity?: number; damaged_qty?: number; missing_qty?: number; note: string | null }
    const exceptions: Line[] = Object.entries(ex).map(([fixture_id, x]): Line => kind === 'dispatch'
      ? { fixture_id, ...(x.quantity !== '' ? { quantity: Number(x.quantity) } : {}), note: x.note.trim() || null }
      : { fixture_id, damaged_qty: Number(x.damaged_qty) || 0, missing_qty: Number(x.missing_qty) || 0, note: x.note.trim() || null })
      .filter(x => x.quantity !== undefined || !!x.damaged_qty || !!x.missing_qty || !!x.note)
    setBusy(true)
    const { error } = await supabase.rpc('fixture_sheet_enter', { p_project: projectId, p_kind: kind, p_sheet_code: code, p_photos: photos, p_exceptions: exceptions, p_note: note.trim() || null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(kind === 'dispatch' ? 'Sent out, from the sheet' : 'Back and inspected, from the sheet', 'success'); setKind(null); onSaved()
  }

  return (
    <Panel title="Store sheet" icon={FileText} action={k.sheet_code ? <Pill tone="slate">{k.sheet_code}</Pill> : undefined}>
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">
        The store fills in the printed sheet by hand. Add a photo of it and type only the lines that differ: everything else went out, or came back fine, as printed.
      </p>
      <div className="flex flex-wrap gap-2">
        {editable && <button onClick={print} disabled={busy} className={`${btn} border text-slate-700 dark:border-slate-600 dark:text-slate-200`}><Printer className="h-3.5 w-3.5" /> {k.sheet_code ? 'Print the sheet again' : 'Print store sheet'}</button>}
        {editable && k.sheet_code && !kind && anyIn && <button onClick={() => start('dispatch')} className={`${btn} bg-brand text-white`}><Camera className="h-3.5 w-3.5" /> Went out: add the sheet</button>}
        {editable && k.sheet_code && !kind && anyOut && <button onClick={() => start('return')} className={`${btn} bg-brand text-white`}><Camera className="h-3.5 w-3.5" /> Came back: add the sheet</button>}
      </div>
      {kind && (
        <div className="mt-3 space-y-3 rounded-xl border bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/40">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{kind === 'dispatch' ? 'What went out, from the sheet' : 'What came back, from the sheet'}</p>
          <label className="block text-xs text-slate-500">Code on the sheet
            <input value={code} onChange={e => setCode(e.target.value.toUpperCase())} className={`${field} ml-2 w-36 font-mono`} />
          </label>
          <PhotoUploader photos={photos} onChange={setPhotos} folder={`fixtures/${projectId}/sheets`} label="Photo of the filled sheet" />
          <ul className="divide-y dark:divide-slate-700">
            {lines.map(l => {
              const x = get(l.fixture_id!)
              const printed = kind === 'dispatch' ? Number(l.quantity) - Number(l.still_out) : Number(l.still_out)
              return (
                <li key={l.fixture_id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                  <span className="min-w-[9rem] flex-1">{l.name} <span className="text-xs text-slate-500">· {n(printed)} {kind === 'dispatch' ? 'to go' : 'out'}</span></span>
                  {kind === 'dispatch' ? (
                    <label className="text-xs text-slate-500">Went<input type="number" min={0} placeholder={n(printed)} value={x.quantity} onChange={e => set(l.fixture_id!, { quantity: e.target.value })} className={`${field} ml-1 w-16 text-right`} /></label>
                  ) : (
                    <>
                      <label className="text-xs text-slate-500">Damaged<input type="number" min={0} placeholder="0" value={x.damaged_qty} onChange={e => set(l.fixture_id!, { damaged_qty: e.target.value })} className={`${field} ml-1 w-14 text-right`} /></label>
                      <label className="text-xs text-slate-500">Missing<input type="number" min={0} placeholder="0" value={x.missing_qty} onChange={e => set(l.fixture_id!, { missing_qty: e.target.value })} className={`${field} ml-1 w-14 text-right`} /></label>
                    </>
                  )}
                  <input value={x.note} onChange={e => set(l.fixture_id!, { note: e.target.value })} placeholder="Note from the sheet" className={`${field} min-w-[8rem] flex-1`} />
                </li>
              )
            })}
          </ul>
          <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional)" className={`${field} w-full`} />
          <div className="flex justify-end gap-2">
            <button onClick={() => setKind(null)} className={`${btn} border text-slate-600 dark:border-slate-600 dark:text-slate-300`}>Cancel</button>
            <button onClick={save} disabled={busy || photos.length === 0 || !code.trim()} className={`${btn} bg-brand text-white`}>{busy ? 'Saving…' : 'Save from the sheet'}</button>
          </div>
        </div>
      )}
      {paper.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm">
          {paper.map(p => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 text-slate-600 dark:text-slate-300">
              <span className="font-medium text-slate-800 dark:text-slate-100">{p.code}</span>
              <span>{p.kind === 'dispatch' ? 'went out' : 'came back'} · {new Date(p.checked_at).toLocaleDateString('en-GB')} · {p.checked_by_name ?? ''}</span>
              {(p.photos ?? []).map((ph, i) => <a key={i} href={ph.url} target="_blank" rel="noreferrer" className="text-xs font-medium text-brand hover:underline">sheet photo{(p.photos ?? []).length > 1 ? ` ${i + 1}` : ''}</a>)}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function Assembly({ k, onSaved }: { k: JobKit; onSaved: () => void }) {
  const { toast } = useToast()
  const [open, setOpen] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState<DeliveryPhoto[]>([])
  const [busy, setBusy] = useState(false)
  const editable = k.can_edit && !k.closed
  // Structures first, then the pieces that have been assembled before or here.
  const lines = k.lines.filter(l => l.fixture_id && l.fixture_type_id && (l.kind === 'structure' || l.assembly_note || l.assembly_photos?.length || l.earlier?.length))
  if (lines.length === 0) return null
  function edit(l: JobKitLine) { setOpen(l.fixture_id); setNote(l.assembly_note ?? ''); setPhotos(l.assembly_photos ?? []) }
  async function save(l: JobKitLine) {
    setBusy(true)
    const { error } = await supabase.rpc('project_fixture_assembly_save', { p_fixture: l.fixture_id, p_note: note, p_photos: photos })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Saved how it is assembled', 'success'); setOpen(null); onSaved()
  }
  return (
    <Panel title="How it's assembled on this job" icon={Puzzle} count={lines.length}>
      <ul className="space-y-3">
        {lines.map(l => (
          <li key={l.fixture_id} className="rounded-xl border p-3 text-sm dark:border-slate-700">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex-1 font-semibold text-slate-800 dark:text-slate-100">{l.name}</span>
              {l.details && <span className="text-xs text-slate-500">{l.details}</span>}
              {editable && open !== l.fixture_id && <button onClick={() => edit(l)} className={`${btn} border text-slate-700 dark:border-slate-600 dark:text-slate-200`}>{l.assembly_note || l.assembly_photos?.length ? 'Change' : 'Add how'}</button>}
            </div>
            {open === l.fixture_id ? (
              <div className="mt-2 space-y-2">
                <textarea value={note} onChange={e => setNote(e.target.value)} rows={3} placeholder="Where it stands, which panels face out, what it is fixed to" className={`${field} w-full`} />
                <PhotoUploader photos={photos} onChange={setPhotos} folder={`fixtures/assembly/${l.fixture_id}`} label="Photo or drawing" />
                <div className="flex justify-end gap-2">
                  <button onClick={() => setOpen(null)} className={`${btn} border text-slate-600 dark:border-slate-600 dark:text-slate-300`}>Cancel</button>
                  <button onClick={() => save(l)} disabled={busy} className={`${btn} bg-brand text-white`}>{busy ? 'Saving…' : 'Save'}</button>
                </div>
              </div>
            ) : (l.assembly_note || l.assembly_photos?.length) ? (
              <div className="mt-1 text-slate-600 dark:text-slate-300">
                {l.assembly_note && <p className="whitespace-pre-wrap">{l.assembly_note}</p>}
                <Thumbs photos={l.assembly_photos} />
                {l.assembly_by_name && <p className="text-xs text-slate-400">{l.assembly_by_name}{l.assembly_at ? ` · ${new Date(l.assembly_at).toLocaleDateString('en-GB')}` : ''}</p>}
              </div>
            ) : <p className="mt-1 text-xs text-slate-400">Not written for this job yet.</p>}
            {l.earlier?.length > 0 && (
              <div className="mt-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
                <p className="font-semibold">Before</p>
                {l.earlier.map((e, i) => (
                  <div key={i} className="mt-1">
                    <span className="font-medium">{e.project_name}:</span> {e.note ?? ''}
                    <Thumbs photos={e.photos} />
                  </div>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function Thumbs({ photos }: { photos: DeliveryPhoto[] | null | undefined }) {
  if (!photos?.length) return null
  return (
    <div className="mt-1 flex flex-wrap gap-1.5">
      {photos.map((p, i) => <a key={i} href={p.url} target="_blank" rel="noreferrer"><img src={p.url} alt={p.name ?? 'Photo'} className="h-14 w-14 rounded object-cover" /></a>)}
    </div>
  )
}
