import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useProjects, useStaffDirectory } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { Pill } from '@/components/record/Record'
import { formatDate } from '@/lib/utils'
import { Hammer, Plus, Trash2, Copy, Send, Save, Loader2, Lock, UserPlus, Settings2, ChevronLeft, ChevronRight, Split } from 'lucide-react'

// The daily workshop sheet (migration 590). The workshop lead fills it for the
// crew: what each person worked on, how much of the day, and how it stands.
// Submitting it moves the work orders and spreads salaries onto the projects.

type Progress = 'started' | 'going' | 'finished' | 'held_up' | 'no_work' | 'absent'
const PROGRESS: { value: Progress; label: string; tone: string }[] = [
  { value: 'started', label: 'Started', tone: 'bg-sky-600' },
  { value: 'going', label: 'Going', tone: 'bg-brand' },
  { value: 'finished', label: 'Finished', tone: 'bg-emerald-600' },
  { value: 'held_up', label: 'Held up', tone: 'bg-red-600' },
  { value: 'no_work', label: 'No work', tone: 'bg-slate-500' },
  { value: 'absent', label: 'Absent', tone: 'bg-slate-500' },
]
const HELD_UP_KIND: { value: string; label: string }[] = [
  { value: 'materials', label: 'Waiting for materials' }, { value: 'design', label: 'Waiting for design / drawings' },
  { value: 'client', label: 'Waiting for the client' }, { value: 'equipment', label: 'Machine or tool' },
  { value: 'labour', label: 'Not enough hands' }, { value: 'access', label: 'No access / space' },
  { value: 'safety', label: 'Safety' }, { value: 'other', label: 'Other' },
]
const SHARES = [{ v: 1, l: 'Full day' }, { v: 0.75, l: '¾ day' }, { v: 0.5, l: '½ day' }, { v: 0.25, l: '¼ day' }]

interface Line {
  key: string; project_id: string | null; work_order_id: string | null; share: number; task: string
  progress: Progress; held_up_kind: string | null; held_up_reason: string
}
interface Person { id: string; name: string; role: string | null }
interface WorkOrder { id: string; project_id: string; title: string | null; scope_of_work: string; status: string; work_type: string; code: string | null }

const today = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10) // Addis time
const addDays = (d: string, n: number) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10) }
let seq = 0
const newLine = (p?: Partial<Line>): Line => ({ key: `l${++seq}`, project_id: null, work_order_id: null, share: 1, task: '', progress: 'going', held_up_kind: null, held_up_reason: '', ...p })

const input = 'w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

export default function WorkshopDaySheetPage() {
  const { role } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const [date, setDate] = useState(today())
  const [lines, setLines] = useState<Record<string, Line[]>>({})
  const [extra, setExtra] = useState<string[]>([])
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState<'save' | 'submit' | null>(null)
  const [showLead, setShowLead] = useState(false)

  const { data: canFill = false } = useQuery({
    queryKey: ['can-fill-workshop-sheet'],
    queryFn: async () => { const { data } = await supabase.rpc('can_fill_workshop_sheet'); return !!data },
  })
  const { data: crew = [] } = useQuery({
    queryKey: ['workshop-crew'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('staff').select('id, employee_name, role, staff_type, status, termination_date')
        .in('staff_type', ['Work Shop', 'Leather Workshop']).is('termination_date', null).order('employee_name')
      if (error) throw error
      return (data ?? []).filter(s => !s.status || /active/i.test(s.status)).map(s => ({ id: s.id, name: s.employee_name, role: s.role })) as Person[]
    },
  })
  const { data: directory = [] } = useStaffDirectory()
  const { data: projects = [] } = useProjects()
  const { data: workOrders = [] } = useQuery({
    queryKey: ['open-work-orders'],
    queryFn: async () => {
      const { data, error } = await supabase.from('work_orders').select('id, project_id, title, scope_of_work, status, work_type, code')
        .in('status', ['requested', 'in_progress']).order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as WorkOrder[]
    },
  })
  const { data: sheet, isLoading } = useQuery({
    queryKey: ['workshop-sheet', date],
    queryFn: async () => {
      const { data, error } = await supabase.from('workshop_day_sheets').select('*, workshop_day_lines(*)').eq('work_date', date).maybeSingle()
      if (error) throw error
      return data as (null | { id: string; status: 'draft' | 'submitted'; filled_by_name: string | null; submitted_at: string | null
        workshop_day_lines: (Omit<Line, 'key' | 'task' | 'held_up_reason'> & { staff_id: string; sort_order: number; task: string | null; held_up_reason: string | null })[] })
    },
  })
  const { data: settings } = useQuery({
    queryKey: ['labour-day-settings'],
    queryFn: async () => { const { data } = await supabase.from('labour_day_settings').select('workshop_sheet_staff_ids').maybeSingle(); return data },
  })

  // Load the day's sheet into the form.
  useEffect(() => {
    const next: Record<string, Line[]> = {}
    for (const l of [...(sheet?.workshop_day_lines ?? [])].sort((a, b) => a.sort_order - b.sort_order)) {
      (next[l.staff_id] ??= []).push(newLine({
        project_id: l.project_id, work_order_id: l.work_order_id, share: Number(l.share), task: l.task ?? '',
        progress: l.progress, held_up_kind: l.held_up_kind, held_up_reason: l.held_up_reason ?? '',
      }))
    }
    setLines(next)
    setExtra(Object.keys(next).filter(id => !crew.some(c => c.id === id)))
    setDirty(false)
  }, [sheet, crew])

  const locked = sheet?.status === 'submitted'
  const editable = canFill && !locked
  const workshopId = useMemo(() => (projects as { id: string; project_name: string; is_internal: boolean }[]).find(p => p.is_internal && p.project_name.trim() === 'Workshop')?.id ?? null, [projects])
  const projectOptions = useMemo(() => {
    const list = (projects as { id: string; project_name: string; is_internal: boolean; costing_closed_at: string | null }[])
      .filter(p => !p.costing_closed_at && (!p.is_internal || p.id === workshopId))
    return [
      ...list.filter(p => p.id === workshopId).map(p => ({ id: p.id, label: 'Workshop — general work', sub: 'Not for one project' })),
      ...list.filter(p => !p.is_internal).map(p => ({ id: p.id, label: p.project_name.trim() })),
    ]
  }, [projects, workshopId])
  const projectName = (id: string | null) => (projects as { id: string; project_name: string }[]).find(p => p.id === id)?.project_name?.trim() ?? null
  const people: Person[] = useMemo(() => [
    ...crew,
    ...extra.map(id => {
      const d = (directory as { id: string; employee_name: string; role: string | null }[]).find(x => x.id === id)
      return { id, name: d?.employee_name ?? 'Someone', role: d?.role ?? null }
    }),
  ], [crew, extra, directory])

  function update(staffId: string, key: string, patch: Partial<Line>) {
    setDirty(true)
    setLines(prev => ({ ...prev, [staffId]: (prev[staffId] ?? []).map(l => l.key === key ? { ...l, ...patch } : l) }))
  }
  function ensure(staffId: string, patch?: Partial<Line>) {
    setDirty(true)
    setLines(prev => ({ ...prev, [staffId]: prev[staffId]?.length ? prev[staffId] : [newLine(patch)] }))
  }
  function split(staffId: string) {
    setDirty(true)
    setLines(prev => {
      const cur = prev[staffId] ?? []
      const used = cur.reduce((s, l) => s + l.share, 0)
      if (used >= 1) {
        const first = cur[0]
        return { ...prev, [staffId]: [{ ...first, share: 0.5 }, ...cur.slice(1), newLine({ share: 0.5 })] }
      }
      return { ...prev, [staffId]: [...cur, newLine({ share: Math.max(0.25, 1 - used) })] }
    })
  }
  function remove(staffId: string, key: string) {
    setDirty(true)
    setLines(prev => ({ ...prev, [staffId]: (prev[staffId] ?? []).filter(l => l.key !== key) }))
  }

  async function copyFrom(prevDate: string) {
    const { data, error } = await supabase.from('workshop_day_sheets').select('work_date, workshop_day_lines(*)')
      .lt('work_date', prevDate).order('work_date', { ascending: false }).limit(1).maybeSingle()
    if (error || !data) { toast('No earlier sheet to copy', 'error'); return }
    const next: Record<string, Line[]> = {}
    for (const l of (data.workshop_day_lines as { staff_id: string; project_id: string | null; work_order_id: string | null; share: number; task: string | null; progress: Progress }[])) {
      if (l.progress === 'absent' || l.progress === 'no_work') continue
      ;(next[l.staff_id] ??= []).push(newLine({
        project_id: l.project_id, work_order_id: l.progress === 'finished' ? null : l.work_order_id,
        share: Number(l.share), task: l.progress === 'finished' ? '' : (l.task ?? ''), progress: 'going',
      }))
    }
    setLines(next); setDirty(true)
    setExtra(Object.keys(next).filter(id => !crew.some(c => c.id === id)))
    toast(`Copied from ${formatDate(data.work_date)}: change what's different today`, 'success')
  }

  async function save(): Promise<string | null> {
    setBusy('save')
    try {
      let sheetId = sheet?.id ?? null
      if (!sheetId) {
        const { data, error } = await supabase.from('workshop_day_sheets').insert({ work_date: date }).select('id').single()
        if (error) throw error
        sheetId = data.id
      }
      const rows = Object.entries(lines).flatMap(([staff_id, ls]) => ls.map((l, i) => ({
        sheet_id: sheetId, staff_id, project_id: l.project_id, work_order_id: l.work_order_id, share: l.share,
        task: l.task || null, progress: l.progress, held_up_kind: l.progress === 'held_up' ? (l.held_up_kind ?? 'other') : null,
        held_up_reason: l.progress === 'held_up' ? l.held_up_reason : null, sort_order: i,
      })))
      const bad = rows.find(r => r.progress === 'held_up' && !r.held_up_reason?.trim())
      if (bad) throw new Error(`Say what is holding up ${people.find(p => p.id === bad.staff_id)?.name ?? 'the work'}`)
      const del = await supabase.from('workshop_day_lines').delete().eq('sheet_id', sheetId)
      if (del.error) throw del.error
      if (rows.length) {
        const ins = await supabase.from('workshop_day_lines').insert(rows)
        if (ins.error) throw ins.error
      }
      await qc.invalidateQueries({ queryKey: ['workshop-sheet', date] })
      setDirty(false)
      return sheetId
    } catch (e) {
      toast((e as Error).message, 'error')
      return null
    } finally {
      setBusy(null)
    }
  }

  async function submit() {
    const missing = people.filter(p => !(lines[p.id]?.length))
    if (missing.length && !window.confirm(`${missing.length} of the crew have nothing on the sheet (${missing.slice(0, 4).map(p => p.name.split(' ')[0]).join(', ')}${missing.length > 4 ? '…' : ''}). Submit anyway?`)) return
    const id = await save()
    if (!id) return
    setBusy('submit')
    const { data, error } = await supabase.rpc('submit_workshop_sheet', { p_sheet: id })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { finished: number; moving: number; held_up: number }
    toast(`Submitted. Work orders: ${r.finished} finished, ${r.moving} moving, ${r.held_up} held up`, 'success')
    for (const k of ['workshop-sheet', 'open-work-orders', 'work-orders']) qc.invalidateQueries({ queryKey: [k] })
  }

  async function newJob(staffId: string, l: Line) {
    if (!l.project_id || l.project_id === workshopId) { toast('Pick the project first', 'error'); return }
    const title = window.prompt('What is the job? (e.g. "Reception desk carcass")', l.task)
    if (!title?.trim()) return
    const { data, error } = await supabase.rpc('create_workshop_work_order', { p_project: l.project_id, p_title: title.trim() })
    if (error) { toast(error.message, 'error'); return }
    await qc.invalidateQueries({ queryKey: ['open-work-orders'] })
    update(staffId, l.key, { work_order_id: data as string, task: l.task || title.trim() })
    toast('Work order added', 'success')
  }

  const filled = people.filter(p => lines[p.id]?.length).length
  const held = Object.values(lines).flat().filter(l => l.progress === 'held_up').length

  return (
    <div className="space-y-4 pb-24">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Hammer className="h-5 w-5" /> Workshop day sheet</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">What each of the crew worked on today and how it stands. It moves the work orders and puts their salaries on the projects they built for.</p>
        </div>
        <div className="flex gap-2">
        <Link to="/workshop/job/new" className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs text-slate-600 dark:border-slate-600 dark:text-slate-300">
          <Plus className="h-3.5 w-3.5" /> New workshop job
        </Link>
        {(role === 'admin' || role === 'operations_manager') && (
          <button onClick={() => setShowLead(s => !s)} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs text-slate-600 dark:border-slate-600 dark:text-slate-300">
            <Settings2 className="h-3.5 w-3.5" /> Who fills it
          </button>
        )}
        </div>
      </div>

      {showLead && <LeadSetting current={(settings?.workshop_sheet_staff_ids as string[] | undefined) ?? []} />}

      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setDate(addDays(date, -1))} className="rounded-md border p-1.5 dark:border-slate-600" aria-label="Previous day"><ChevronLeft className="h-4 w-4" /></button>
        <input type="date" value={date} max={today()} onChange={e => e.target.value && setDate(e.target.value)} className={`${input} w-auto`} />
        <button onClick={() => setDate(addDays(date, 1))} disabled={date >= today()} className="rounded-md border p-1.5 disabled:opacity-40 dark:border-slate-600" aria-label="Next day"><ChevronRight className="h-4 w-4" /></button>
        {locked ? <Pill tone="green" icon={Lock}>Submitted{sheet?.filled_by_name ? ` by ${sheet.filled_by_name}` : ''}</Pill> : sheet ? <Pill tone="amber">Draft</Pill> : <Pill>Not started</Pill>}
        <span className="text-xs text-slate-500">{filled} of {people.length} on the sheet{held ? ` · ${held} held up` : ''}</span>
        {editable && (
          <button onClick={() => copyFrom(date)} className="ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-600 dark:text-slate-300">
            <Copy className="h-3.5 w-3.5" /> Same as last sheet
          </button>
        )}
        {locked && role === 'admin' && (
          <button onClick={async () => {
            const { error } = await supabase.rpc('reopen_workshop_sheet', { p_sheet: sheet!.id })
            if (error) toast(error.message, 'error'); else { toast('Reopened', 'success'); qc.invalidateQueries({ queryKey: ['workshop-sheet', date] }) }
          }} className="ml-auto rounded-md border px-2.5 py-1.5 text-xs dark:border-slate-600">Reopen</button>
        )}
      </div>

      {!canFill && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">You can read the sheet. The workshop lead, operations or admin fills it.</p>}

      {isLoading ? <p className="py-10 text-center text-sm text-slate-400">Loading…</p> : (
        <div className="divide-y rounded-xl border bg-white shadow-sm dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
          {people.map(p => {
            const ls = lines[p.id] ?? []
            const used = ls.reduce((s, l) => s + l.share, 0)
            return (
              <div key={p.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={`/staff/${p.id}`} className="font-medium text-slate-800 hover:text-brand dark:text-slate-100">{p.name}</Link>
                  {p.role && <span className="text-xs text-slate-400">{p.role}</span>}
                  {editable && ls.length === 0 && (
                    <div className="ml-auto flex gap-1.5">
                      <button onClick={() => ensure(p.id)} className="rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-white">Worked</button>
                      <button onClick={() => ensure(p.id, { progress: 'absent' })} className="rounded-md border px-2.5 py-1 text-xs dark:border-slate-600">Absent</button>
                    </div>
                  )}
                  {editable && ls.length > 0 && used < 1 && ls[0].progress !== 'absent' && (
                    <span className="ml-auto text-[11px] text-amber-600">{Math.round((1 - used) * 100)}% of the day not on the sheet</span>
                  )}
                </div>
                {ls.map(l => {
                  const wos = workOrders.filter(w => w.project_id === l.project_id)
                  const off = l.progress === 'absent' || l.progress === 'no_work'
                  return (
                    <div key={l.key} className="mt-2 space-y-2 rounded-lg bg-slate-50 p-2.5 dark:bg-slate-700/30">
                      <div className="flex flex-wrap gap-1.5">
                        {PROGRESS.map(o => (
                          <button key={o.value} disabled={!editable} onClick={() => update(p.id, l.key, { progress: o.value })}
                            className={`rounded-full px-2.5 py-1 text-xs font-medium ${l.progress === o.value ? `${o.tone} text-white` : 'border border-slate-200 bg-white text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>
                            {o.label}
                          </button>
                        ))}
                        {editable && (
                          <div className="ml-auto flex gap-1">
                            {!off && <button onClick={() => split(p.id)} title="Split the day over two jobs" className="rounded p-1 text-slate-400 hover:text-brand"><Split className="h-4 w-4" /></button>}
                            <button onClick={() => remove(p.id, l.key)} title="Remove" className="rounded p-1 text-slate-400 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
                          </div>
                        )}
                      </div>
                      {!off && (
                        <div className="grid grid-cols-1 gap-2 md:grid-cols-[1.2fr_1.2fr_0.6fr]">
                          {editable ? (
                            <SearchableSelect value={l.project_id} onChange={v => update(p.id, l.key, { project_id: v, work_order_id: null })} options={projectOptions} placeholder="Which project?" />
                          ) : <p className="text-sm">{projectName(l.project_id) ?? '—'}</p>}
                          {editable ? (
                            <div className="flex gap-1">
                              <select className={input} value={l.work_order_id ?? ''} onChange={e => update(p.id, l.key, { work_order_id: e.target.value || null })} disabled={!l.project_id || l.project_id === workshopId}>
                                <option value="">{l.project_id && l.project_id !== workshopId ? (wos.length ? 'Which job (work order)?' : 'No open work order') : '—'}</option>
                                {wos.map(w => <option key={w.id} value={w.id}>{w.code ? `${w.code} · ` : ''}{w.title || w.scope_of_work}{w.work_type === 'site' ? ' (site)' : ''}</option>)}
                              </select>
                              {l.project_id && l.project_id !== workshopId && (
                                <button onClick={() => newJob(p.id, l)} title="New work order" className="shrink-0 rounded-md border px-2 text-slate-500 hover:text-brand dark:border-slate-600"><Plus className="h-4 w-4" /></button>
                              )}
                            </div>
                          ) : <p className="text-sm text-slate-500">{(() => { const w = workOrders.find(x => x.id === l.work_order_id); return w ? `${w.code ? w.code + ' · ' : ''}${w.title ?? ''}` : '' })()}</p>}
                          <select className={input} value={l.share} disabled={!editable} onChange={e => update(p.id, l.key, { share: Number(e.target.value) })}>
                            {SHARES.map(s => <option key={s.v} value={s.v}>{s.l}</option>)}
                          </select>
                        </div>
                      )}
                      {!off && (
                        <input className={input} value={l.task} disabled={!editable} onChange={e => update(p.id, l.key, { task: e.target.value })} placeholder="What did they do? (e.g. cut and edge-band the cabinet doors)" />
                      )}
                      {l.progress === 'held_up' && (
                        <div className="grid grid-cols-1 gap-2 md:grid-cols-[0.8fr_2fr]">
                          <select className={input} value={l.held_up_kind ?? 'other'} disabled={!editable} onChange={e => update(p.id, l.key, { held_up_kind: e.target.value })}>
                            {HELD_UP_KIND.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}
                          </select>
                          <input className={`${input} border-red-300`} value={l.held_up_reason} disabled={!editable} onChange={e => update(p.id, l.key, { held_up_reason: e.target.value })} placeholder="What is holding it up?" />
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          })}
          {editable && (
            <div className="flex items-center gap-2 px-4 py-3">
              <UserPlus className="h-4 w-4 text-slate-400" />
              <div className="w-72">
                <SearchableSelect value={null} placeholder="Add someone else (a day worker…)"
                  options={(directory as { id: string; employee_name: string; role: string | null }[]).filter(d => !people.some(p => p.id === d.id)).map(d => ({ id: d.id, label: d.employee_name, sub: d.role ?? undefined }))}
                  onChange={v => { if (v) { setExtra(e => [...e, v]); ensure(v) } }} />
              </div>
            </div>
          )}
        </div>
      )}

      {editable && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-white/95 px-4 py-3 backdrop-blur dark:border-slate-700 dark:bg-slate-900/95">
          <div className="mx-auto flex max-w-5xl items-center justify-end gap-2">
            {dirty && <span className="mr-auto text-xs text-amber-600">Not saved yet</span>}
            <button onClick={save} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-2 text-sm font-medium dark:border-slate-600">
              {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save draft
            </button>
            <button onClick={submit} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-2 text-sm font-medium text-white">
              {busy === 'submit' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Submit the day
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function LeadSetting({ current }: { current: string[] }) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: directory = [] } = useStaffDirectory()
  const [ids, setIds] = useState<string[]>(current)
  useEffect(() => setIds(current), [current])
  const all = directory as { id: string; employee_name: string; role: string | null }[]
  async function save() {
    const { error } = await supabase.rpc('set_workshop_sheet_staff', { p_staff: ids })
    if (error) { toast(error.message, 'error'); return }
    toast('Saved: they can fill the workshop sheet (they need an app login)', 'success')
    qc.invalidateQueries({ queryKey: ['labour-day-settings'] })
    qc.invalidateQueries({ queryKey: ['can-fill-workshop-sheet'] })
  }
  return (
    <div className="space-y-2 rounded-lg border border-brand/30 bg-brand/5 p-3 dark:border-brand/40">
      <p className="text-xs text-slate-600 dark:text-slate-300">Who fills the workshop sheet, besides admin and operations. They need an app login.</p>
      <div className="flex flex-wrap gap-1.5">
        {ids.map(id => (
          <span key={id} className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-xs dark:bg-slate-800">
            {all.find(d => d.id === id)?.employee_name ?? 'Someone'}
            <button onClick={() => setIds(x => x.filter(y => y !== id))} className="text-slate-400 hover:text-red-500">×</button>
          </span>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <div className="w-72"><SearchableSelect value={null} placeholder="Add the workshop lead…" options={all.filter(d => !ids.includes(d.id)).map(d => ({ id: d.id, label: d.employee_name, sub: d.role ?? undefined }))} onChange={v => v && setIds(x => [...x, v])} /></div>
        <button onClick={save} className="rounded-md bg-brand px-3 py-1.5 text-xs font-medium text-white">Save</button>
      </div>
    </div>
  )
}
