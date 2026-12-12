import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CheckCheck, Copy, Plus, Printer, RotateCcw, Save, Send, Trash2, Loader2, Moon } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useProjects, useStaffDirectory } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { SheetPhotos } from '@/components/shared/SheetPhotos'
import { Pill } from '@/components/record/Record'
import { addisToday } from '@/lib/attendance'
import { formatDate } from '@/lib/utils'
import {
  OT_STATUS, PLACES, hoursFromTimes, overtimeFormHtml, printHtml, shortTime, useOvertimeLines,
  type OtDecision, type OtLine, type OtSheet,
} from '@/lib/overtimeSheets'

type Draft = {
  key: string; id?: string; work_date: string; staff_id: string | null; project_id: string | null; place: string
  start_time: string; end_time: string; hours: string; task: string
}
type Decision = { decision: OtDecision; approved_hours: string; note: string }

let seq = 0
const NO_LINES: OtLine[] = []
const blank = (p: Partial<Draft> = {}): Draft => ({
  key: `n${++seq}`, work_date: addisToday(), staff_id: null, project_id: null, place: '', start_time: '', end_time: '', hours: '', task: '', ...p,
})
const input = 'w-full rounded border px-2 py-1 text-sm outline-none focus:ring-1 focus:ring-brand disabled:bg-slate-50 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 dark:disabled:bg-slate-800'

/** One overtime sheet: typed in from the paper, then HR decides each line (593). */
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
  const { data: staff = [] } = useStaffDirectory()
  const { data: projects = [] } = useProjects()

  const mine = sheet?.filled_by === profile?.id
  const editable = !!sheet && sheet.status === 'draft' && (mine || isHr)
  const deciding = !!sheet && isHr && sheet.status !== 'draft'

  const [lines, setLines] = useState<Draft[]>([])
  const [writtenBy, setWrittenBy] = useState('')
  const [dirty, setDirty] = useState(false)
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const [busy, setBusy] = useState<string | null>(null)

  useEffect(() => {
    if (!sheet) return
    setWrittenBy(sheet.written_by_name ?? '')
    const ordered = [...saved].sort((a, b) => a.sort_order - b.sort_order || a.work_date.localeCompare(b.work_date))
    setLines(ordered.length ? ordered.map(l => blank({
      key: l.id, id: l.id, work_date: l.work_date, staff_id: l.staff_id, project_id: l.project_id, place: l.place ?? '',
      start_time: shortTime(l.start_time), end_time: shortTime(l.end_time), hours: String(Number(l.hours)), task: l.task ?? '',
    })) : sheet.status === 'draft' ? [blank({ work_date: sheet.sheet_date })] : [])
    setDecisions(Object.fromEntries(ordered.map(l => [l.id, {
      decision: l.decision, approved_hours: l.approved_hours != null ? String(Number(l.approved_hours)) : '', note: l.decision_note ?? '',
    }])))
    setDirty(false)
  }, [sheet, saved])

  const staffOptions = useMemo(() => (staff as { id: string; employee_name: string; role: string | null }[])
    .map(s => ({ id: s.id, label: s.employee_name, sub: s.role ?? undefined })), [staff])
  const projectOptions = useMemo(() => (projects as { id: string; project_name: string; is_internal: boolean; costing_closed_at: string | null }[])
    .filter(p => !p.costing_closed_at && (!p.is_internal || p.project_name.trim() === 'Workshop'))
    .map(p => ({ id: p.id, label: p.is_internal ? 'Workshop — general work' : p.project_name.trim() })), [projects])
  const savedById = useMemo(() => new Map(saved.map(l => [l.id, l])), [saved])

  const edit = (key: string, patch: Partial<Draft>) => { setLines(ls => ls.map(l => l.key === key ? { ...l, ...patch } : l)); setDirty(true) }
  const calc = (l: Draft) => (l.start_time && l.end_time ? hoursFromTimes(l.start_time, l.end_time) : null)

  const problems = lines.map((l, i) => {
    const c = calc(l)
    if (!l.staff_id) return `Line ${i + 1}: who worked?`
    if (!l.project_id && !l.place.trim()) return `Line ${i + 1}: which project or where?`
    const h = c ? c.hours : Number(l.hours)
    if (!(h > 0 && h <= 16)) return `Line ${i + 1}: the hours (or the from and to times)`
    if (l.work_date > addisToday()) return `Line ${i + 1}: the date is ahead of today`
    return null
  }).filter(Boolean) as string[]

  async function saveLines(): Promise<boolean> {
    if (!sheet) return false
    if (problems.length) { toast(problems[0], 'error'); return false }
    setBusy('save')
    if ((sheet.written_by_name ?? '') !== writtenBy.trim()) {
      const { error } = await supabase.from('overtime_sheets').update({ written_by_name: writtenBy.trim() || null }).eq('id', sheet.id)
      if (error) { toast(error.message, 'error'); setBusy(null); return false }
    }
    const keep = new Set(lines.filter(l => l.id).map(l => l.id!))
    const gone = saved.filter(l => !keep.has(l.id)).map(l => l.id)
    if (gone.length) {
      const { error } = await supabase.from('overtime_lines').delete().in('id', gone)
      if (error) { toast(error.message, 'error'); setBusy(null); return false }
    }
    for (const [i, l] of lines.entries()) {
      const c = calc(l)
      const row = {
        sheet_id: sheet.id, work_date: l.work_date, staff_id: l.staff_id!, project_id: l.project_id, place: l.place.trim() || null,
        start_time: l.start_time || null, end_time: l.end_time || null, hours: c ? c.hours : Number(l.hours), night_hours: c ? c.night : 0,
        task: l.task.trim() || null, sort_order: i,
      }
      const res = l.id ? await supabase.from('overtime_lines').update(row).eq('id', l.id) : await supabase.from('overtime_lines').insert([row])
      if (res.error) { toast(`Line ${i + 1}: ${res.error.message}`, 'error'); setBusy(null); qc.invalidateQueries({ queryKey: ['overtime-lines'] }); return false }
    }
    setBusy(null)
    setDirty(false)
    qc.invalidateQueries({ queryKey: ['overtime-lines'] })
    qc.invalidateQueries({ queryKey: ['overtime-sheet', id] })
    qc.invalidateQueries({ queryKey: ['overtime-sheets'] })
    return true
  }

  async function submit() {
    if (!sheet) return
    if (dirty && !(await saveLines())) return
    if (!sheet.photo_paths.length && !window.confirm('There is no photo of the paper sheet yet. Send it to HR anyway?')) return
    setBusy('submit')
    const { error } = await supabase.rpc('submit_overtime_sheet', { p_sheet: sheet.id })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    toast(`${sheet.ref} sent to HR`, 'success')
    qc.invalidateQueries({ queryKey: ['overtime-sheet', id] }); qc.invalidateQueries({ queryKey: ['overtime-sheets'] })
  }

  async function decide(all?: OtDecision) {
    if (!sheet) return
    if (dirty && !(await saveLines())) return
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
    qc.invalidateQueries({ queryKey: ['overtime-lines'] }); qc.invalidateQueries({ queryKey: ['overtime-sheet', id] }); qc.invalidateQueries({ queryKey: ['overtime-sheets'] })
  }

  async function reopen() {
    if (!sheet || !window.confirm(`Send ${sheet.ref} back to draft? HR's decisions on it are cleared.`)) return
    const { error } = await supabase.rpc('reopen_overtime_sheet', { p_sheet: sheet.id })
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['overtime-lines'] }); qc.invalidateQueries({ queryKey: ['overtime-sheet', id] }); qc.invalidateQueries({ queryKey: ['overtime-sheets'] })
  }

  async function remove() {
    if (!sheet || !window.confirm(`Delete ${sheet.ref}? This can't be undone.`)) return
    const { error } = await supabase.from('overtime_sheets').delete().eq('id', sheet.id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['overtime-sheets'] })
    navigate('/overtime-sheets')
  }

  if (isLoading) return <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
  if (!sheet) return <p className="py-12 text-center text-sm text-slate-400">This sheet isn't there, or isn't yours to see.</p>

  const total = lines.reduce((t, l) => t + (calc(l)?.hours ?? (Number(l.hours) || 0)), 0)
  const okHours = saved.filter(l => (decisions[l.id]?.decision ?? l.decision) === 'approved')
    .reduce((t, l) => t + (Number(decisions[l.id]?.approved_hours) || Number(l.hours)), 0)

  return (
    <div className="space-y-4">
      <Link to="/overtime-sheets" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Overtime sheets</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100">{sheet.ref} <Pill tone={OT_STATUS[sheet.status].tone}>{OT_STATUS[sheet.status].label}</Pill></h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Started {formatDate(sheet.sheet_date)}{saved[0]?.filled_by_name ? ` · typed in by ${saved[0].filled_by_name}` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => { if (!printHtml(overtimeFormHtml({ ref: sheet.ref, sheet_date: sheet.sheet_date, written_by: writtenBy || '' }, saved))) toast('Allow pop-ups to print', 'error') }}
            className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-slate-700 dark:border-slate-600 dark:text-slate-200"><Printer className="h-3.5 w-3.5" /> Print for signatures</button>
          {isHr && sheet.status !== 'draft' && <button onClick={reopen} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-slate-700 dark:border-slate-600 dark:text-slate-200"><RotateCcw className="h-3.5 w-3.5" /> Back to draft</button>}
          {sheet.status === 'draft' && (mine || isHr) && <button onClick={remove} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-red-600 dark:border-slate-600"><Trash2 className="h-3.5 w-3.5" /> Delete</button>}
        </div>
      </div>

      <div className="grid gap-3 rounded-xl border bg-white p-4 shadow-sm sm:grid-cols-2 dark:border-slate-700 dark:bg-slate-800">
        <label className="text-xs text-slate-500 dark:text-slate-400">Written on paper by (PM or workshop lead)
          <input className={`${input} mt-1`} value={writtenBy} disabled={!editable} onChange={e => { setWrittenBy(e.target.value); setDirty(true) }} placeholder="Name on the paper" />
        </label>
        <div className="text-xs text-slate-500 dark:text-slate-400">The paper, photographed or scanned
          <div className="mt-1.5">
            <SheetPhotos paths={sheet.photo_paths} folder="overtime-sheets" name={sheet.ref} canAdd={editable || (mine && sheet.status === 'draft')}
              onAdded={async all => {
                const { error } = await supabase.from('overtime_sheets').update({ photo_paths: all }).eq('id', sheet.id)
                if (error) toast(error.message, 'error')
                qc.invalidateQueries({ queryKey: ['overtime-sheet', id] }); qc.invalidateQueries({ queryKey: ['overtime-sheets'] })
              }} />
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <table className={`${editable ? 'min-w-[1320px]' : 'min-w-[1180px]'} w-full table-fixed text-sm`}>
          <thead className="text-xs text-slate-500 dark:text-slate-400">
            <tr className="border-b dark:border-slate-700">
              <th className="w-8 px-2 py-2">#</th>
              <th className={`${editable ? 'w-36' : 'w-40'} px-2 py-2 text-left font-medium`}>Date</th>
              <th className={`${editable ? 'w-48' : 'w-40'} px-2 py-2 text-left font-medium`}>Worker</th>
              <th className={`${editable ? 'w-52' : 'w-44'} px-2 py-2 text-left font-medium`}>Project</th>
              <th className={`${editable ? 'w-32' : 'w-28'} px-2 py-2 text-left font-medium`}>Where</th>
              <th className={`${editable ? 'w-32' : 'w-16'} px-2 py-2 text-left font-medium`}>From</th>
              <th className={`${editable ? 'w-32' : 'w-16'} px-2 py-2 text-left font-medium`}>To</th>
              <th className="w-16 px-2 py-2 text-right font-medium">Hours</th>
              <th className="px-2 py-2 text-left font-medium">Work done</th>
              {deciding || sheet.status === 'decided' ? <th className="w-64 px-2 py-2 text-left font-medium">HR</th> : <th className="w-16" />}
            </tr>
          </thead>
          <tbody className="divide-y dark:divide-slate-700/60">
            {lines.map((l, i) => {
              const c = calc(l)
              const sv = l.id ? savedById.get(l.id) : undefined
              const d = l.id ? decisions[l.id] : undefined
              return (
                <tr key={l.key} className="align-top">
                  <td className="px-2 py-1.5 text-center text-xs text-slate-400">{i + 1}</td>
                  <td className="px-2 py-1.5">{editable ? <input type="date" className={input} value={l.work_date} max={addisToday()} onChange={e => edit(l.key, { work_date: e.target.value })} />
                    : <span className="inline-block pt-1 text-slate-600 dark:text-slate-300">{formatDate(l.work_date)}</span>}</td>
                  <td className="px-2 py-1.5">{editable ? <SearchableSelect value={l.staff_id} onChange={v => edit(l.key, { staff_id: v })} options={staffOptions} placeholder="Who?" />
                    : <span className="inline-block pt-1 font-medium text-slate-700 dark:text-slate-200">{sv?.employee_name}</span>}</td>
                  <td className="px-2 py-1.5">{editable ? <SearchableSelect value={l.project_id} onChange={v => edit(l.key, { project_id: v })} options={projectOptions} placeholder="Which project?" />
                    : <span className="inline-block pt-1">{sv?.project_name ?? '—'}</span>}</td>
                  <td className="px-2 py-1.5">{editable ? <input className={input} list="ot-places" value={l.place} onChange={e => edit(l.key, { place: e.target.value })} placeholder="Workshop, site…" />
                    : <span className="inline-block pt-1">{l.place || '—'}</span>}</td>
                  <td className="px-2 py-1.5">{editable ? <input type="time" className={input} value={l.start_time} onChange={e => edit(l.key, { start_time: e.target.value })} />
                    : <span className="inline-block pt-1 tabular-nums">{l.start_time || '—'}</span>}</td>
                  <td className="px-2 py-1.5">{editable ? <input type="time" className={input} value={l.end_time} onChange={e => edit(l.key, { end_time: e.target.value })} />
                    : <span className="inline-block pt-1 tabular-nums">{l.end_time || '—'}</span>}</td>
                  <td className="px-2 py-1.5 text-right">
                    {c ? <span className="inline-block pt-1 tabular-nums font-medium">{c.hours}{c.night > 0 && <span title={`${c.night} h at night (22:00–06:00)`} className="ml-1 inline-flex items-center text-[11px] text-violet-600"><Moon className="h-3 w-3" />{c.night}</span>}</span>
                      : editable ? <input type="number" min={0.5} max={16} step={0.5} className={`${input} text-right`} value={l.hours} onChange={e => edit(l.key, { hours: e.target.value })} />
                      : <span className="inline-block pt-1 tabular-nums font-medium">{l.hours}</span>}
                  </td>
                  <td className="px-2 py-1.5">{editable ? <input className={input} value={l.task} onChange={e => edit(l.key, { task: e.target.value })} placeholder="What they did" />
                    : <span className="inline-block pt-1 text-slate-600 dark:text-slate-300">{l.task || '—'}</span>}</td>
                  {(deciding || sheet.status === 'decided') && l.id ? (
                    <td className="px-2 py-1.5">
                      {sv?.payroll_id ? <Pill tone="green">Paid{sv.payroll_record ? ` · ${sv.payroll_record}` : ''}</Pill> : deciding ? (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1">
                            {(['approved', 'rejected'] as OtDecision[]).map(v => (
                              <button key={v} onClick={() => setDecisions(x => ({ ...x, [l.id!]: { ...(d ?? { approved_hours: '', note: '' }), decision: v } }))}
                                className={`rounded px-2 py-1 text-[11px] font-semibold ${d?.decision === v ? (v === 'approved' ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white') : 'border border-slate-200 text-slate-500 dark:border-slate-600'}`}>
                                {v === 'approved' ? 'Approve' : 'Reject'}
                              </button>
                            ))}
                            {d?.decision === 'approved' && (
                              <input type="number" min={0} step={0.5} max={Number(sv?.hours)} value={d.approved_hours} placeholder={String(Number(sv?.hours ?? 0))} title="Hours HR approves, if fewer"
                                onChange={e => setDecisions(x => ({ ...x, [l.id!]: { ...d, approved_hours: e.target.value } }))} className="w-16 rounded border px-1.5 py-0.5 text-right text-xs dark:border-slate-600 dark:bg-slate-900" />
                            )}
                          </div>
                          <input value={d?.note ?? ''} placeholder="Note (optional)" onChange={e => setDecisions(x => ({ ...x, [l.id!]: { ...(d ?? { decision: 'pending', approved_hours: '' }), note: e.target.value } }))}
                            className="w-full rounded border px-1.5 py-0.5 text-xs dark:border-slate-600 dark:bg-slate-900" />
                        </div>
                      ) : (
                        <span className="text-xs">
                          <Pill tone={sv?.decision === 'approved' ? 'green' : 'red'}>{sv?.decision === 'approved' ? `Approved ${Number(sv.approved_hours ?? sv.hours)} h` : 'Not approved'}</Pill>
                          {sv?.decision_note && <span className="ml-1 text-slate-500">{sv.decision_note}</span>}
                        </span>
                      )}
                    </td>
                  ) : (
                    <td className="px-2 py-1.5 whitespace-nowrap">
                      {editable && <>
                        <button title="Next line, same date, project, place and times" onClick={() => { setLines(ls => { const n = [...ls]; n.splice(i + 1, 0, blank({ work_date: l.work_date, project_id: l.project_id, place: l.place, start_time: l.start_time, end_time: l.end_time, hours: l.hours, task: l.task })); return n }); setDirty(true) }}
                          className="rounded p-1 text-slate-400 hover:text-brand"><Copy className="h-4 w-4" /></button>
                        <button title="Remove" onClick={() => { setLines(ls => ls.filter(x => x.key !== l.key)); setDirty(true) }} className="rounded p-1 text-slate-400 hover:text-red-500"><Trash2 className="h-4 w-4" /></button>
                      </>}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
        <datalist id="ot-places">{PLACES.map(p => <option key={p} value={p} />)}</datalist>
        <div className="flex flex-wrap items-center gap-3 border-t px-4 py-2.5 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          {editable && (
            <button onClick={() => { const last = lines[lines.length - 1]; setLines(ls => [...ls, blank(last ? { work_date: last.work_date, project_id: last.project_id, place: last.place, start_time: last.start_time, end_time: last.end_time } : { work_date: sheet.sheet_date })]); setDirty(true) }}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300"><Plus className="h-3.5 w-3.5" /> Add a line</button>
          )}
          <span><b className="text-slate-700 dark:text-slate-200">{lines.length}</b> lines · <b className="tabular-nums text-slate-700 dark:text-slate-200">{total}</b> hours</span>
          {(deciding || sheet.status === 'decided') && <span>· <b className="tabular-nums text-emerald-600">{okHours}</b> approved</span>}
          <span className="ml-auto">Hours come from the from and to times; 22:00–06:00 counts as night.</span>
        </div>
      </div>

      {problems.length > 0 && dirty && <p className="text-xs text-amber-600">{problems[0]}{problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}</p>}

      <div className="flex flex-wrap justify-end gap-2">
        {editable && <button onClick={() => void saveLines().then(ok => ok && toast('Saved', 'success'))} disabled={!dirty || !!busy}
          className="inline-flex items-center gap-1.5 rounded-md border px-3.5 py-1.5 text-sm text-slate-700 disabled:opacity-40 dark:border-slate-600 dark:text-slate-200">
          {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save</button>}
        {sheet.status === 'draft' && (mine || isHr) && <button onClick={submit} disabled={!!busy || lines.length === 0}
          className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3.5 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
          {busy === 'submit' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send to HR</button>}
        {deciding && <>
          <button onClick={() => decide('approved')} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-md border border-emerald-600 px-3.5 py-1.5 text-sm text-emerald-700 disabled:opacity-50 dark:text-emerald-400">
            <CheckCheck className="h-4 w-4" /> Approve all as written</button>
          <button onClick={() => decide()} disabled={!!busy} className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
            {busy === 'decide' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Save HR's decisions</button>
        </>}
      </div>
    </div>
  )
}
