import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useTabParam } from '@/lib/useTabParam'
import { Panel, Pill } from '@/components/record/Record'
import { PhotoUploader } from '@/components/shared/PhotoUploader'
import {
  KIND_LABEL, n, useFixtureKits, useFixtureStock, useFixtureTypes, useNewStructures,
  type FixtureKind, type FixtureKit, type FixtureStockRow, type NewStructure,
} from '@/lib/fixtureKits'
import type { DeliveryPhoto } from '@/types/database'
import { Boxes, Layers, Package, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'

const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50'
const field = 'rounded-lg border px-2.5 py-1.5 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'
const TABS = ['stock', 'kits', 'pieces', 'new'] as const
const EDITORS = ['stock_manager', 'logistics_officer', 'admin', 'operations_manager', 'project_manager'] as const

// Fixture stock (625): every piece type and structure Kuncho owns, how many
// are out and at which job, waiting for repair or lost; the kits jobs start
// from; and structures newly made in the workshop to register as stock.
export default function FixtureStockPage() {
  const [tab, setTab] = useTabParam(TABS, 'stock')
  const { hasRole } = useAuth()
  const canEdit = EDITORS.some(r => hasRole(r))
  const { data: news = [] } = useNewStructures()
  const label: Record<(typeof TABS)[number], string> = { stock: 'Stock', kits: 'Kits', pieces: 'Pieces and structures', new: `New from the workshop${news.length ? ` (${news.length})` : ''}` }
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Fixture stock</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">What Kuncho has, what is out at events, and the kits jobs start from.</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {TABS.map(t => (
          <button key={t} onClick={() => setTab(t)} className={`${btn} ${tab === t ? 'bg-brand text-white' : 'border text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{label[t]}</button>
        ))}
      </div>
      {tab === 'stock' && <StockTab />}
      {tab === 'kits' && <KitsTab canEdit={canEdit} />}
      {tab === 'pieces' && <PiecesTab canEdit={canEdit} />}
      {tab === 'new' && <NewTab canEdit={canEdit} rows={news} />}
    </div>
  )
}

function StockTab() {
  const { data: rows = [], isLoading, error } = useFixtureStock()
  if (isLoading) return <p className="text-sm text-slate-400">Loading…</p>
  if (error) return <p className="text-sm text-slate-500">{(error as Error).message}</p>
  if (rows.length === 0) return <p className="text-sm text-slate-400">No pieces yet. Add them on Pieces and structures.</p>
  return (
    <Panel title="Where everything is" icon={Package} count={rows.length}>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-slate-500">
            <th className="py-1">Piece</th><th className="py-1 text-right">Kuncho has</th><th className="py-1 text-right">In store</th>
            <th className="py-1 text-right">Out</th><th className="py-1 text-right">To repair</th><th className="py-1 text-right">Lost</th><th className="py-1 pl-3">Out at</th>
          </tr></thead>
          <tbody className="divide-y dark:divide-slate-700">
            {rows.map((r: FixtureStockRow) => (
              <tr key={r.id} className={r.active ? '' : 'opacity-60'}>
                <td className="py-1.5 pr-2 text-slate-800 dark:text-slate-100">{r.name}{r.kind === 'structure' && <span className="ml-1.5 text-xs text-slate-500">structure</span>}</td>
                <td className="py-1.5 text-right tabular-nums">{n(r.owned)}</td>
                <td className="py-1.5 text-right font-semibold tabular-nums">{n(r.in_store)}{r.short > 0 && <span className="ml-1"><Pill tone="red">{n(r.short)} short</Pill></span>}</td>
                <td className="py-1.5 text-right tabular-nums">{n(r.out) || '—'}</td>
                <td className={`py-1.5 text-right tabular-nums ${r.repair > 0 ? 'text-amber-700' : ''}`}>{n(r.repair) || '—'}</td>
                <td className={`py-1.5 text-right tabular-nums ${r.lost > 0 ? 'text-red-600' : ''}`}>{n(r.lost) || '—'}</td>
                <td className="py-1.5 pl-3 text-xs text-slate-600 dark:text-slate-300">
                  {r.at.map(a => <Link key={a.project_id} to={`/projects/${a.project_id}#section-closing`} className="mr-2 hover:underline">{a.project_name} ({n(a.qty)})</Link>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-slate-500">In store is what Kuncho has, less what is out, waiting for repair or lost. To repair counts damaged returns until their repair work order is completed.</p>
    </Panel>
  )
}

function KitsTab({ canEdit }: { canEdit: boolean }) {
  const { data: kits = [] } = useFixtureKits()
  const { data: types = [] } = useFixtureTypes()
  const [editing, setEditing] = useState<FixtureKit | 'new' | null>(null)
  const nameOf = new Map(types.map(t => [t.id, t.name]))
  return (
    <Panel title="Kits" icon={Layers} count={kits.length} action={canEdit && !editing && <button onClick={() => setEditing('new')} className={`${btn} bg-brand text-white`}><Plus className="h-3.5 w-3.5" /> New kit</button>}>
      {editing && <KitForm kit={editing === 'new' ? null : editing} onDone={() => setEditing(null)} />}
      {kits.length === 0 && !editing ? <p className="text-sm text-slate-400">No kits yet. A kit is a starting set, like Stage set A: 12 decks, 2 steps, 4 backdrop frames.</p> : (
        <ul className="divide-y dark:divide-slate-700">
          {kits.map(k => (
            <li key={k.id} className={`flex flex-wrap items-start gap-2 py-2 text-sm ${k.active ? '' : 'opacity-60'}`}>
              <div className="flex-1">
                <p className="font-semibold text-slate-800 dark:text-slate-100">{k.name}{!k.active && <span className="ml-1.5 text-xs font-normal text-slate-500">not in use</span>}</p>
                <p className="text-xs text-slate-600 dark:text-slate-300">{k.lines.map(l => `${n(l.quantity)} ${nameOf.get(l.fixture_type_id) ?? '?'}`).join(', ')}</p>
                {k.note && <p className="text-xs text-slate-400">{k.note}</p>}
              </div>
              {canEdit && <button onClick={() => setEditing(k)} className="rounded p-1 text-slate-400 hover:text-brand" aria-label={`Change ${k.name}`}><Pencil className="h-3.5 w-3.5" /></button>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}

function KitForm({ kit, onDone }: { kit: FixtureKit | null; onDone: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: types = [] } = useFixtureTypes()
  const [name, setName] = useState(kit?.name ?? '')
  const [note, setNote] = useState(kit?.note ?? '')
  const [active, setActive] = useState(kit?.active ?? true)
  const [lines, setLines] = useState<{ fixture_type_id: string; quantity: string }[]>(kit?.lines.map(l => ({ fixture_type_id: l.fixture_type_id, quantity: String(l.quantity) })) ?? [{ fixture_type_id: '', quantity: '1' }])
  const [busy, setBusy] = useState(false)
  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('fixture_kit_save', { p_id: kit?.id ?? null, p_name: name, p_note: note || null, p_active: active,
      p_lines: lines.filter(l => l.fixture_type_id).map(l => ({ fixture_type_id: l.fixture_type_id, quantity: Number(l.quantity) || 0 })) })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Kit saved', 'success'); qc.invalidateQueries({ queryKey: ['fixture-kits'] }); onDone()
  }
  return (
    <div className="mb-3 space-y-2 rounded-xl border bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/40">
      <div className="flex flex-wrap gap-2">
        <input value={name} onChange={e => setName(e.target.value)} placeholder="Kit name, e.g. Stage set A" className={`${field} flex-1`} />
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300"><input type="checkbox" checked={active} onChange={e => setActive(e.target.checked)} /> In use</label>
      </div>
      {lines.map((l, i) => (
        <div key={i} className="flex gap-2">
          <select value={l.fixture_type_id} onChange={e => setLines(ls => ls.map((x, j) => j === i ? { ...x, fixture_type_id: e.target.value } : x))} className={`${field} flex-1`} aria-label="Piece">
            <option value="">Piece…</option>
            {types.filter(t => t.active || t.id === l.fixture_type_id).map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <input type="number" min={1} value={l.quantity} onChange={e => setLines(ls => ls.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} className={`${field} w-20 text-right`} aria-label="How many" />
          <button onClick={() => setLines(ls => ls.filter((_, j) => j !== i))} className="rounded p-1 text-slate-400 hover:text-red-600" aria-label="Remove"><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ))}
      <button onClick={() => setLines(ls => [...ls, { fixture_type_id: '', quantity: '1' }])} className={`${btn} border text-slate-700 dark:border-slate-600 dark:text-slate-200`}><Plus className="h-3.5 w-3.5" /> Piece</button>
      {types.length === 0 && <p className="text-xs text-slate-500">Add the pieces first, on Pieces and structures.</p>}
      <input value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional)" className={`${field} w-full`} />
      <div className="flex justify-end gap-2">
        <button onClick={onDone} className={`${btn} border text-slate-600 dark:border-slate-600 dark:text-slate-300`}>Cancel</button>
        <button onClick={save} disabled={busy || !name.trim()} className={`${btn} bg-brand text-white`}>{busy ? 'Saving…' : 'Save kit'}</button>
      </div>
    </div>
  )
}

type TypeDraft = { id: string | null; name: string; unit: string; owned: string; kind: FixtureKind; details: string; note: string; photos: DeliveryPhoto[]; active: boolean; made_for: string | null }

function PiecesTab({ canEdit }: { canEdit: boolean }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: types = [] } = useFixtureTypes()
  const [d, setD] = useState<TypeDraft | null>(null)
  const [busy, setBusy] = useState(false)
  async function save() {
    if (!d) return
    setBusy(true)
    const { error } = await supabase.rpc('fixture_type_save', { p_id: d.id, p_name: d.name, p_unit: d.unit, p_owned: Number(d.owned) || 0, p_note: d.note || null,
      p_active: d.active, p_kind: d.kind, p_details: d.details || null, p_photos: d.photos, p_made_for: d.made_for })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Saved', 'success'); setD(null)
    qc.invalidateQueries({ queryKey: ['fixture-types'] }); qc.invalidateQueries({ queryKey: ['fixture-stock'] })
  }
  const blank: TypeDraft = { id: null, name: '', unit: 'pcs', owned: '0', kind: 'piece', details: '', note: '', photos: [], active: true, made_for: null }
  return (
    <Panel title="Pieces and structures" icon={Boxes} count={types.length} action={canEdit && !d && <button onClick={() => setD(blank)} className={`${btn} bg-brand text-white`}><Plus className="h-3.5 w-3.5" /> New</button>}>
      {d && (
        <div className="mb-3 space-y-2 rounded-xl border bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/40">
          <div className="flex flex-wrap gap-2">
            <input value={d.name} onChange={e => setD({ ...d, name: e.target.value })} placeholder="Name, e.g. Stage deck 2x1m" className={`${field} min-w-[12rem] flex-1`} />
            <select value={d.kind} onChange={e => setD({ ...d, kind: e.target.value as FixtureKind })} className={field} aria-label="Kind">
              <option value="piece">Piece (deck, step, frame)</option><option value="structure">Structure (stand, arch, stage)</option>
            </select>
            <label className="text-xs text-slate-500">Kuncho has<input type="number" min={0} value={d.owned} onChange={e => setD({ ...d, owned: e.target.value })} className={`${field} ml-1 w-20 text-right`} /></label>
            <input value={d.unit} onChange={e => setD({ ...d, unit: e.target.value })} className={`${field} w-20`} aria-label="Unit" />
          </div>
          <input value={d.details} onChange={e => setD({ ...d, details: e.target.value })} placeholder="Size, material, finish" className={`${field} w-full`} />
          <PhotoUploader photos={d.photos} onChange={p => setD({ ...d, photos: p })} folder="fixtures/types" label="Photo" />
          <input value={d.note} onChange={e => setD({ ...d, note: e.target.value })} placeholder="Note (where it is kept…)" className={`${field} w-full`} />
          <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300"><input type="checkbox" checked={d.active} onChange={e => setD({ ...d, active: e.target.checked })} /> In use</label>
          <div className="flex justify-end gap-2">
            <button onClick={() => setD(null)} className={`${btn} border text-slate-600 dark:border-slate-600 dark:text-slate-300`}>Cancel</button>
            <button onClick={save} disabled={busy || !d.name.trim()} className={`${btn} bg-brand text-white`}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      )}
      <ul className="divide-y dark:divide-slate-700">
        {types.map(t => (
          <li key={t.id} className={`flex flex-wrap items-center gap-2 py-2 text-sm ${t.active ? '' : 'opacity-60'}`}>
            {t.photos?.[0] && <img src={t.photos[0].url} alt="" className="h-10 w-10 rounded object-cover" />}
            <div className="flex-1">
              <p className="font-medium text-slate-800 dark:text-slate-100">{t.name} <span className="text-xs font-normal text-slate-500">· {KIND_LABEL[t.kind]} · {n(t.owned_qty)} {t.unit}</span></p>
              {t.details && <p className="text-xs text-slate-500">{t.details}</p>}
            </div>
            {canEdit && <button onClick={() => setD({ id: t.id, name: t.name, unit: t.unit, owned: String(t.owned_qty), kind: t.kind, details: t.details ?? '', note: t.note ?? '', photos: t.photos ?? [], active: t.active, made_for: t.made_for_project_id })}
              className="rounded p-1 text-slate-400 hover:text-brand" aria-label={`Change ${t.name}`}><Pencil className="h-3.5 w-3.5" /></button>}
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function NewTab({ canEdit, rows }: { canEdit: boolean; rows: NewStructure[] }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [open, setOpen] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [details, setDetails] = useState('')
  const [owned, setOwned] = useState('1')
  const [photos, setPhotos] = useState<DeliveryPhoto[]>([])
  const [busy, setBusy] = useState(false)
  function start(r: NewStructure) { setOpen(r.piece_id); setName(r.name); setDetails(''); setPhotos([]); setOwned(String(r.reuse_qty ?? r.quantity ?? 1)) }
  async function register(r: NewStructure) {
    setBusy(true)
    const { error } = await supabase.rpc('fixture_type_from_piece', { p_piece: r.piece_id, p_name: name, p_details: details || null, p_photos: photos, p_owned: Number(owned) || 1 })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(`${name} is in fixture stock`, 'success'); setOpen(null)
    for (const k of ['fixture-new-structures', 'fixture-types', 'fixture-stock']) qc.invalidateQueries({ queryKey: [k] })
  }
  return (
    <Panel title="Made new in the workshop" icon={Sparkles} count={rows.length}>
      <p className="mb-3 text-sm text-slate-600 dark:text-slate-300">Event pieces made new for a job that aren't in fixture stock yet. Register each one with its details, so the next job can pick it and see how it was assembled.</p>
      {rows.length === 0 ? <p className="text-sm text-slate-400">Nothing waiting.</p> : (
        <ul className="space-y-2">
          {rows.map(r => (
            <li key={r.piece_id} className="rounded-xl border p-3 text-sm dark:border-slate-700">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex-1"><span className="font-semibold text-slate-800 dark:text-slate-100">{r.name}</span>
                  <span className="text-xs text-slate-500"> · made for <Link to={`/projects/${r.project_id}`} className="hover:underline">{r.project_name}</Link>
                    {r.returned_at ? ` · back ${new Date(r.returned_at).toLocaleDateString('en-GB')}` : ' · not back yet'}
                    {r.store_outcome ? ` · store: ${r.store_outcome}` : ''}</span></span>
                {canEdit && open !== r.piece_id && <button onClick={() => start(r)} className={`${btn} bg-brand text-white`}>Register as stock</button>}
              </div>
              {open === r.piece_id && (
                <div className="mt-2 space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <input value={name} onChange={e => setName(e.target.value)} className={`${field} flex-1`} aria-label="Name" />
                    <label className="text-xs text-slate-500">How many<input type="number" min={1} value={owned} onChange={e => setOwned(e.target.value)} className={`${field} ml-1 w-16 text-right`} /></label>
                  </div>
                  <input value={details} onChange={e => setDetails(e.target.value)} placeholder="Size, material, finish" className={`${field} w-full`} />
                  <PhotoUploader photos={photos} onChange={setPhotos} folder="fixtures/types" label="Photo" />
                  <div className="flex justify-end gap-2">
                    <button onClick={() => setOpen(null)} className={`${btn} border text-slate-600 dark:border-slate-600 dark:text-slate-300`}>Cancel</button>
                    <button onClick={() => register(r)} disabled={busy || !name.trim()} className={`${btn} bg-brand text-white`}>{busy ? 'Saving…' : 'Register'}</button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
