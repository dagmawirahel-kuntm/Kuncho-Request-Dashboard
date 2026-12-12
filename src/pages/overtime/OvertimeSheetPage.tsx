import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CheckCheck, Plus, Printer, RotateCcw, Save, Send, Trash2, Loader2, Moon, Search, AlertTriangle, Info } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useProjects } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { SheetPhotos } from '@/components/shared/SheetPhotos'
import { Segmented } from '@/components/shared/Segmented'
import { Pill } from '@/components/record/Record'
import { addisToday, isSunday } from '@/lib/attendance'
import { useHolidays } from '@/lib/leave'
import { formatDate } from '@/lib/utils'
import {
  OT_KINDS, OT_STATUS, otKindInfo, overtimeFormHtml, printHtml, useOtCrew, useOtRates, useOvertimeLines,
  type CrewMember, type OtDecision, type OtKind, type OtLine, type OtSheet,
} from '@/lib/overtimeSheets'

type Group = {
  key: string; no: number; work_date: string; project_id: string | null; kinds: OtKind[]; hours: string; task: string
  staff: string[]
  /** Saved line per ticked person, to update rather than add again. */
  lineOf: Record<string, string>
}
type Decision = { decision: OtDecision; approved_hours: string; note: string }
type Crew = 'Work Shop' | 'Leather Workshop' | 'Site' | 'Office' | 'all'

let seq = 0
const NO_LINES: OtLine[] = []
const newGroup = (no: number, p: Partial<Group> = {}): Group => ({
  key: `g${++seq}`, no, work_date: addisToday(), project_id: null, kinds: [], hours: '', task: '', staff: [], lineOf: {}, ...p,
})
const input = 'w-full rounded border px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
const label = 'mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400'

/**
 * One overtime sheet, laid out as PMs fill the paper (593d): groups of
 * workers ticked on a list, each group with its date, project, kind of time
 * and hours. Each ticked worker is one line HR approves or cuts.
 */
export default function OvertimeSheetPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const { profile, hasRole } = useAuth()
  const isHr = hasRole('admin', 'hr_officer')

  const { data: sheet, isLoading } = useQuery({
    queryKey: ['overtime-sheet', id],
    queryFn: async () => {
      const { data, error } = await supabase.from('overtime_sheets').select('*').eq('id', id!).maybeSingle()
      if (error) throw error
      return data as OtSheet | null
    },
  })
  const { data: saved = NO_LINES } = useOvertimeLines({ sheetId: id })
  const { data: crew = [] } = useOtCrew()
  const { data: projects = [] } = useProjects()
  const { data: holidays = [] } = useHolidays()
  const { data: rates } = useOtRates()
  const holidayOn = (d: string) => holidays.find(h => h.holiday_date === d)?.name ?? null

  const mine = sheet?.filled_by === profile?.id
  const editable = !!sheet && sheet.status === 'draft' && (mine || isHr)
  const deciding = !!sheet && isHr && sheet.status !== 'draft'
  const showHr = !!sheet && sheet.status !== 'draft'

  const [groups, setGroups] = useState<Group[]>([])
  const [writtenBy, setWrittenBy] = useState('')
  const [dirty, setDirty] = useState(false)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!sheet) return
    setWrittenBy(sheet.written_by_name ?? '')
    const byNo = new Map<number, OtLine[]>()
    for (const l of [...saved].sort((a, b) => a.sort_order - b.sort_order)) {
      const list = byNo.get(l.group_no) ?? []; list.push(l); byNo.set(l.group_no, list)
    }
    const next = [...byNo.entries()].sort((a, b) => a[0] - b[0]).map(([no, ls]) => newGroup(no, {
      work_date: ls[0].work_date, project_id: ls[0].project_id, kinds: ls[0].kinds ?? [], hours: String(Number(ls[0].hours)), task: ls[0].task ?? '',
      staff: ls.map(l => l.staff_id), lineOf: Object.fromEntries(ls.map(l => [l.staff_id, l.id])),
    }))
    setGroups(next.length ? next : sheet.status === 'draft' ? [newGroup(1, { work_date: sheet.sheet_date })] : [])
    setDecisions(Object.fromEntries(saved.map(l => [l.id, {
      decision: l.decision, approved_hours: l.approved_hours != null ? String(Number(l.approved_hours)) : '', note: l.decision_note ?? '',
    }])))
    setDirty(false)
  }, [sheet, saved])

  const projectOptions = useMemo(() => (projects as { id: string; project_name: string; is_internal: boolean; costing_closed_at: string | null }[])
    .filter(p => !p.costing_closed_at && (!p.is_internal || p.project_name.trim() === 'Workshop'))
    .map(p => ({ id: p.id, label: p.is_internal ? 'Workshop — general work' : p.project_name.trim() })), [projects])
  const projectName = (pid: string | null) => projectOptions.find(o => o.id === pid)?.label ?? '—'
  const nameOf = useMemo(() => new Map(crew.map(c => [c.id, c.employee_name])), [crew])
  const savedById = useMemo(() => new Map(saved.map(l => [l.id, l])), [saved])

  const edit = (key: string, patch: Partial<Group>) => { setGroups(gs => gs.map(g => g.key === key ? { ...g, ...patch } : g)); setDirty(true) }
  function setDate(g: Group, d: string) {
    // Sunday and Holiday follow the date (payroll prices them from the date).
    let kinds: OtKind[] = g.kinds.filter(k => k !== 'sunday' && k !== 'holiday')
    if (d && isSunday(d)) kinds = [...kinds, 'sunday']
    if (d && holidayOn(d)) kinds = [...kinds, 'holiday']
    edit(g.key, { work_date: d, kinds })
  }

  const problems = groups.flatMap((g, i) => {
    const h = Number(g.hours)
    const out: string[] = []
    if (!g.work_date || g.work_date > addisToday()) out.push(`Group ${i + 1}: the date`)
    if (!g.project_id) out.push(`Group ${i + 1}: which project?`)
    if (!g.kinds.length) out.push(`Group ${i + 1}: tick morning, evening, night, Sunday or holiday`)
    if (!(h > 0 && h <= 16)) out.push(`Group ${i + 1}: how many hours?`)
    if (!g.staff.length) out.push(`Group ${i + 1}: tick who worked`)
    return out
  })

  async function saveAll(): Promise<boolean> {
    if (!sheet) return false
    if (problems.length) { toast(problems[0], 'error'); return false }
    setBusy('save')
    const fail = (m: string) => { toast(m, 'error'); setBusy(null); qc.invalidateQueries({ queryKey: ['overtime-lines'] }); return false }
    if ((sheet.written_by_name ?? '') !== writtenBy.trim()) {
      const { error } = await supabase.from('overtime_sheets').update({ written_by_name: writtenBy.trim() || null }).eq('id', sheet.id)
      if (error) return fail(error.message)
    }
    const keep = new Set(groups.flatMap(g => g.staff.map(s => g.lineOf[s]).filter(Boolean)))
    const gone = saved.filter(l => !keep.has(l.id)).map(l => l.id)
    if (gone.length) {
      const { error } = await supabase.from('overtime_lines').delete().in('id', gone)
      if (error) return fail(error.message)
    }
    let order = 0
    for (const [gi, g] of groups.entries()) {
      const base = {
        sheet_id: sheet.id, group_no: gi + 1, work_date: g.work_date, project_id: g.project_id, kinds: g.kinds, hours: Number(g.hours),
        task: g.task.trim() || null, start_time: null, end_time: null, place: null,
      }
      const inserts = []
      for (const sid of g.staff) {
        const row = { ...base, staff_id: sid, sort_order: order++ }
        if (g.lineOf[sid]) {
          const { error } = await supabase.from('overtime_lines').update(row).eq('id', g.lineOf[sid])
          if (error) return fail(`Group ${gi + 1}, ${nameOf.get(sid) ?? ''}: ${error.message}`)
        } else inserts.push(row)
      }
      if (inserts.length) {
        const { error } = await supabase.from('overtime_lines').insert(inserts)
        if (error) return fail(`Group ${gi + 1}: ${error.message}`)
      }
    }
    setBusy(null); setDirty(false)
    for (const k of ['overtime-lines', 'overtime-sheet', 'overtime-sheets']) qc.invalidateQueries({ queryKey: [k] })
    return true
  }

  async function submit() {
    if (!sheet) return
    if (dirty && !(await saveAll())) return
    if (!sheet.photo_paths.length && !window.confirm('There is no photo of the paper sheet yet. Send it to HR anyway?')) return
    setBusy('submit')
    const { error } = await supabase.rpc('submit_overtime_sheet', { p_sheet: sheet.id })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    toast(`${sheet.ref} sent to HR`, 'success')
    for (const k of ['overtime-sheet', 'overtime-sheets']) qc.invalidateQueries({ queryKey: [k] })
  }

  async function decide(all?: OtDecision) {
    if (!sheet) return
    const payload = saved.filter(l => !l.payroll_id).map(l => {
      const d = decisions[l.id] ?? { decision: 'pending', approved_hours: '', note: '' }
      return { id: l.id, decision: all ?? d.decision, approved_hours: all ? '' : d.decision === 'approved' ? d.approved_hours : '', note: d.note }
    })
    setBusy('decide')
    const { data, error } = await supabase.rpc('decide_overtime_lines', { p_sheet: sheet.id, p_lines: payload })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { approved: number; rejected: number; pending: number }
    toast(`${r.approved} approved, ${r.rejected} not approved${r.pending ? `, ${r.pending} still to decide` : ''}`, 'success')
    for (const k of ['overtime-lines', 'overtime-sheet', 'overtime-sheets']) qc.invalidateQueries({ queryKey: [k] })
  }

  async function reopen() {
    if (!sheet || !window.confirm(`Send ${sheet.ref} back to draft? HR's decisions on it are cleared.`)) return
    const { error } = await supabase.rpc('reopen_overtime_sheet', { p_sheet: sheet.id })
    if (error) { toast(error.message, 'error'); return }
    for (const k of ['overtime-lines', 'overtime-sheet', 'overtime-sheets']) qc.invalidateQueries({ queryKey: [k] })
  }

  async function remove() {
    if (!sheet || !window.confirm(`Delete ${sheet.ref}? This can't be undone.`)) return
    const { error } = await supabase.from('overtime_sheets').delete().eq('id', sheet.id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['overtime-sheets'] })
    navigate('/overtime-sheets')
  }

  function print() {
    if (!sheet) return
    const html = overtimeFormHtml({ ref: sheet.ref, written_by: writtenBy }, groups.map(g => ({
      work_date: g.work_date, project: projectName(g.project_id), kinds: g.kinds, hours: Number(g.hours) || 0, task: g.task,
      names: g.staff.map(s => nameOf.get(s) ?? savedById.get(g.lineOf[s])?.employee_name ?? ''),
    })), [], rates)
    if (!printHtml(html)) toast('Allow pop-ups to print', 'error')
  }

  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  if (!sheet) return <p className="py-12 text-center text-sm text-slate-400">This sheet isn't there, or isn't yours to see.</p>

  const people = groups.reduce((t, g) => t + g.staff.length, 0)
  const total = groups.reduce((t, g) => t + g.staff.length * (Number(g.hours) || 0), 0)
  const okHours = saved.filter(l => (decisions[l.id]?.decision ?? l.decision) === 'approved')
    .reduce((t, l) => t + (Number(decisions[l.id]?.approved_hours) || Number(l.hours)), 0)

  return (
    <div className="space-y-4">
      <Link to="/overtime-sheets" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Overtime sheets</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100">{sheet.ref} <Pill tone={OT_STATUS[sheet.status].tone}>{OT_STATUS[sheet.status].label}</Pill></h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{people} {people === 1 ? 'worker' : 'workers'} · {total} hours{saved[0]?.filled_by_name ? ` · typed in by ${saved[0].filled_by_name}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={print} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-slate-700 dark:border-slate-600 dark:text-slate-200"><Printer className="h-3.5 w-3.5" /> Print for signatures</button>
          {isHr && sheet.status !== 'draft' && <button onClick={reopen} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-slate-700 dark:border-slate-600 dark:text-slate-200"><RotateCcw className="h-3.5 w-3.5" /> Back to draft</button>}
          {sheet.status === 'draft' && (mine || isHr) && <button onClick={remove} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-red-600 dark:border-slate-600"><Trash2 className="h-3.5 w-3.5" /> Delete</button>}
        </div>
      </div>

      <div className="grid gap-3 rounded-xl border bg-white p-4 shadow-sm sm:grid-cols-2 dark:border-slate-700 dark:bg-slate-800">
        <div>
          <span className={label}>Written on paper by (PM or workshop lead)</span>
          {editable ? <input className={input} value={writtenBy} onChange={e => { setWrittenBy(e.target.value); setDirty(true) }} placeholder="Name on the paper" />
            : <p className="pt-1 text-sm text-slate-700 dark:text-slate-200">{writtenBy || '—'}</p>}
        </div>
        <div>
          <span className={label}>The paper, photographed or scanned</span>
          <SheetPhotos paths={sheet.photo_paths} folder="overtime-sheets" name={sheet.ref} canAdd={editable}
            onAdded={async all => {
              const { error } = await supabase.from('overtime_sheets').update({ photo_paths: all }).eq('id', sheet.id)
              if (error) toast(error.message, 'error')
              for (const k of ['overtime-sheet', 'overtime-sheets']) qc.invalidateQueries({ queryKey: [k] })
            }} />
        </div>
      </div>

      {groups.map((g, gi) => (
        <section key={g.key} className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <div className="flex items-center justify-between border-b px-4 py-2 dark:border-slate-700">
            <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Group {gi + 1}
              <span className="ml-2 font-normal text-slate-400">{g.staff.length} {g.staff.length === 1 ? 'worker' : 'workers'} × {Number(g.hours) || 0} h</span></h2>
            {editable && groups.length > 1 && (
              <button onClick={() => { setGroups(gs => gs.filter(x => x.key !== g.key)); setDirty(true) }} className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /> Remove group</button>
            )}
          </div>
          <div className="grid gap-4 p-4 lg:grid-cols-[10rem_minmax(0,1fr)_auto_7rem]">
            <div>
              <span className={label}>Date</span>
              {editable ? <input type="date" className={input} value={g.work_date} max={addisToday()} onChange={e => setDate(g, e.target.value)} />
                : <p className="pt-1 text-sm">{formatDate(g.work_date)}</p>}
            </div>
            <div>
              <span className={label}>Project</span>
              {editable ? <SearchableSelect value={g.project_id} onChange={v => edit(g.key, { project_id: v })} options={projectOptions} placeholder="Which project?" />
                : <p className="pt-1 text-sm font-medium">{projectName(g.project_id)}</p>}
            </div>
            <div>
              <span className={label}>Time <span className="normal-case tracking-normal text-slate-400">· point at a box to see what it means</span></span>
              <div className="flex flex-wrap gap-1.5">
                {OT_KINDS.map(k => {
                  const on = g.kinds.includes(k.value)
                  return (
                    <span key={k.value} className="group relative">
                      <label className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-sm ${on ? 'border-brand bg-brand/5 font-medium text-slate-800 dark:text-slate-100' : 'text-slate-500 dark:border-slate-600'} ${editable ? 'cursor-pointer' : ''}`}>
                        <input type="checkbox" checked={on} disabled={!editable}
                          onChange={e => edit(g.key, { kinds: e.target.checked ? [...g.kinds, k.value] : g.kinds.filter(x => x !== k.value) })} />
                        {k.value === 'night' && <Moon className="h-3.5 w-3.5 text-violet-500" />}{k.label}
                        <Info className="h-3 w-3 text-slate-300" />
                      </label>
                      <span role="tooltip" className="pointer-events-none absolute left-0 top-full z-20 mt-1.5 hidden w-64 rounded-lg bg-slate-900 px-3 py-2 text-xs font-normal leading-relaxed text-white shadow-lg group-hover:block group-focus-within:block">
                        <b className="mb-0.5 block">{k.label}</b>{otKindInfo(k.value, rates)}
                      </span>
                    </span>
                  )
                })}
              </div>
              {g.work_date && g.kinds.includes('sunday') && !isSunday(g.work_date) && <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-600"><AlertTriangle className="h-3 w-3" /> That date isn't a Sunday</p>}
              {g.work_date && g.kinds.includes('holiday') && !holidayOn(g.work_date) && <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-600"><AlertTriangle className="h-3 w-3" /> That date isn't a holiday in the calendar</p>}
            </div>
            <div>
              <span className={label}>Hours</span>
              {editable ? <input type="number" min={0.5} max={16} step={0.5} className={`${input} text-center text-base font-semibold`} value={g.hours} onChange={e => edit(g.key, { hours: e.target.value })} placeholder="0" />
                : <p className="pt-1 text-center text-base font-semibold">{Number(g.hours)}</p>}
            </div>
            <div className="lg:col-span-4">
              <span className={label}>Work done</span>
              {editable ? <input className={input} value={g.task} onChange={e => edit(g.key, { task: e.target.value })} placeholder="What they did (e.g. booth wall panels, assembly)" />
                : <p className="pt-1 text-sm text-slate-600 dark:text-slate-300">{g.task || '—'}</p>}
            </div>
          </div>

          {editable
            ? <WorkerTicks crew={crew} picked={g.staff} onChange={staff => edit(g.key, { staff })} />
            : <WorkerDecisions g={g} savedById={savedById} nameOf={nameOf} showHr={showHr} deciding={deciding} decisions={decisions} setDecisions={setDecisions} />}
        </section>
      ))}

      {editable && (
        <button onClick={() => { const last = groups[groups.length - 1]; setGroups(gs => [...gs, newGroup(gs.length + 1, last ? { work_date: last.work_date, project_id: last.project_id, kinds: last.kinds } : {})]); setDirty(true) }}
          className="inline-flex items-center gap-1.5 rounded-md border border-dashed px-3 py-1.5 text-sm text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300">
          <Plus className="h-4 w-4" /> Add another group (other hours or project)
        </button>
      )}

      {problems.length > 0 && dirty && <p className="text-xs text-amber-600">{problems[0]}{problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}</p>}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {showHr && <span className="mr-auto text-sm text-slate-500">{people} workers · <b className="tabular-nums text-emerald-600">{okHours}</b> of {total} hours approved</span>}
        {editable && <button onClick={() => void saveAll().then(ok => ok && toast('Saved', 'success'))} disabled={!dirty || !!busy}
          className="inline-flex items-center gap-1.5 rounded-md border px-3.5 py-1.5 text-sm text-slate-700 disabled:opacity-40 dark:border-slate-600 dark:text-slate-200">
          {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save</button>}
        {editable && <button onClick={submit} disabled={!!busy || people === 0}
          className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3.5 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
          {busy === 'submit' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send to HR</button>}
        {deciding && sheet.status !== 'decided' && <button onClick={() => decide('approved')} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600 px-3.5 py-1.5 text-sm text-emerald-700 disabled:opacity-50 dark:text-emerald-400">
          <CheckCheck className="h-4 w-4" /> Approve all as written</button>}
        {deciding && <button onClick={() => decide()} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
          {busy === 'decide' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save HR's decisions</button>}
      </div>
    </div>
  )
}

/** The tick list: everyone on staff, by where they work, with a search. */
function WorkerTicks({ crew, picked, onChange }: { crew: CrewMember[]; picked: string[]; onChange: (ids: string[]) => void }) {
  const [where, setWhere] = useState<Crew>('Work Shop')
  const [q, setQ] = useState('')
  const set = new Set(picked)
  const lists: { value: Crew; label: string }[] = ([
    { value: 'Work Shop', label: 'Workshop' }, { value: 'Leather Workshop', label: 'Leather' }, { value: 'Site', label: 'Site' }, { value: 'Office', label: 'Office' }, { value: 'all', label: 'Everyone' },
  ] as { value: Crew; label: string }[]).filter(g => g.value === 'all' || crew.some(c => c.staff_type === g.value))
  const shown = crew.filter(c => (where === 'all' || c.staff_type === where) && (!q || c.employee_name.toLowerCase().includes(q.toLowerCase())))
  const elsewhere = picked.filter(id => !shown.some(c => c.id === id)).length
  const toggle = (id: string, on: boolean) => onChange(on ? [...picked, id] : picked.filter(x => x !== id))
  return (
    <div className="border-t px-4 py-3 dark:border-slate-700">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-medium uppercase tracking-wide text-slate-400">Workers · {picked.length} ticked</span>
        <Segmented value={where} onChange={setWhere} size="sm" ariaLabel="Where they work" options={lists} />
        <div className="relative">
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a name" className="w-40 rounded-md border py-1 pl-7 pr-2 text-xs outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900" />
        </div>
        <button onClick={() => onChange([...new Set([...picked, ...shown.map(c => c.id)])])} className="text-xs text-blue-600 hover:underline">Tick all shown</button>
        {picked.length > 0 && <button onClick={() => onChange([])} className="text-xs text-slate-500 hover:underline">Clear</button>}
        {elsewhere > 0 && <span className="text-xs text-slate-400">+{elsewhere} ticked in another list</span>}
      </div>
      <div className="grid max-h-72 grid-cols-2 gap-x-3 gap-y-0.5 overflow-y-auto sm:grid-cols-3 lg:grid-cols-4">
        {shown.map(c => (
          <label key={c.id} className={`flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm ${set.has(c.id) ? 'bg-brand/5 font-medium text-slate-800 dark:text-slate-100' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700/40'}`}>
            <input type="checkbox" checked={set.has(c.id)} onChange={e => toggle(c.id, e.target.checked)} />
            <span className="truncate">{c.employee_name}</span>
            {c.role && <span className="truncate text-[11px] font-normal text-slate-400">{c.role}</span>}
          </label>
        ))}
        {shown.length === 0 && <p className="col-span-full py-3 text-center text-xs text-slate-400">No one here</p>}
      </div>
    </div>
  )
}

/** A saved group's workers, with HR's decision on each. */
function WorkerDecisions({ g, savedById, nameOf, showHr, deciding, decisions, setDecisions }: {
  g: Group; savedById: Map<string, OtLine>; nameOf: Map<string, string>; showHr: boolean; deciding: boolean
  decisions: Record<string, Decision>; setDecisions: (f: (x: Record<string, Decision>) => Record<string, Decision>) => void
}) {
  return (
    <table className="w-full border-t text-sm dark:border-slate-700">
      <tbody className="divide-y dark:divide-slate-700/60">
        {g.staff.map((sid, i) => {
          const lid = g.lineOf[sid]
          const sv = lid ? savedById.get(lid) : undefined
          const d = lid ? decisions[lid] : undefined
          return (
            <tr key={sid}>
              <td className="w-10 px-4 py-2 text-xs text-slate-400">{i + 1}</td>
              <td className="px-2 py-2 font-medium text-slate-700 dark:text-slate-200">{sv?.employee_name ?? nameOf.get(sid)}</td>
              <td className="w-20 px-2 py-2 text-right tabular-nums">{Number(sv?.hours ?? g.hours)} h</td>
              {showHr && (
                <td className="w-[28rem] px-4 py-2">
                  {sv?.payroll_id ? <Pill tone="green">Paid{sv.payroll_record ? ` · ${sv.payroll_record}` : ''}</Pill>
                    : deciding && lid ? (
                      <div className="flex items-center gap-1.5">
                        {(['approved', 'rejected'] as OtDecision[]).map(v => (
                          <button key={v} onClick={() => setDecisions(x => ({ ...x, [lid]: { ...(d ?? { approved_hours: '', note: '' }), decision: v } }))}
                            className={`rounded px-2 py-1 text-[11px] font-semibold ${d?.decision === v ? (v === 'approved' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white') : 'border border-slate-200 text-slate-500 dark:border-slate-600'}`}>
                            {v === 'approved' ? 'Approve' : 'Reject'}
                          </button>
                        ))}
                        {d?.decision === 'approved' && (
                          <input type="number" min={0} step={0.5} max={Number(sv?.hours)} value={d.approved_hours} placeholder={String(Number(sv?.hours ?? 0))} title="Hours HR approves, if fewer"
                            onChange={e => setDecisions(x => ({ ...x, [lid]: { ...d, approved_hours: e.target.value } }))} className="w-16 rounded border px-1.5 py-0.5 text-right text-xs dark:border-slate-600 dark:bg-slate-900" />
                        )}
                        <input value={d?.note ?? ''} placeholder="Note" onChange={e => setDecisions(x => ({ ...x, [lid]: { ...(d ?? { decision: 'pending', approved_hours: '' }), note: e.target.value } }))}
                          className="min-w-0 flex-1 rounded border px-1.5 py-0.5 text-xs dark:border-slate-600 dark:bg-slate-900" />
                      </div>
                    ) : (
                      <span className="text-xs">
                        <Pill tone={sv?.decision === 'approved' ? 'green' : sv?.decision === 'rejected' ? 'red' : 'amber'}>
                          {sv?.decision === 'approved' ? `Approved ${Number(sv.approved_hours ?? sv.hours)} h` : sv?.decision === 'rejected' ? 'Not approved' : 'Waiting for HR'}
                        </Pill>
                        {sv?.decision_note && <span className="ml-1 text-slate-500">{sv.decision_note}</span>}
                      </span>
                    )}
                </td>
              )}
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
