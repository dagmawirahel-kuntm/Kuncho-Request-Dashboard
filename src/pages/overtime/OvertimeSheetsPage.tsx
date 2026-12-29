import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Clock4, FilePlus2, Printer, Image as ImageIcon } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { Segmented } from '@/components/shared/Segmented'
import { Pill } from '@/components/record/Record'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { addisToday } from '@/lib/attendance'
import { formatDate } from '@/lib/utils'
import { OT_STATUS, kindsLabel, overtimeFormHtml, printHtml, useOtCrew, useOtRates, useOvertimeLines, type OtSheet } from '@/lib/overtimeSheets'

type View = 'todo' | 'all' | 'mine' | 'me'
type SheetRow = OtSheet & { overtime_lines: { hours: number; decision: string; approved_hours: number | null }[] }

/**
 * Overtime sheets (593). The paper form PMs and the workshop lead fill;
 * typed in here with a photo of the paper, then HR approves each line.
 */
export default function OvertimeSheetsPage() {
  const { profile, hasRole } = useAuth()
  const { toast } = useToast()
  const navigate = useNavigate()
  const isHr = hasRole('admin', 'hr_officer')
  const seesAll = hasRole('admin', 'hr_officer', 'executive', 'operations_manager', 'finance')
  const { data: canFile = false } = useQuery({
    queryKey: ['can-file-overtime'],
    queryFn: async () => !!(await supabase.rpc('can_file_overtime')).data,
  })
  const { data: myStaffId = null } = useQuery({
    queryKey: ['my-staff-id'],
    queryFn: async () => (await supabase.rpc('current_staff_id')).data as string | null,
  })
  const { data: crew = [] } = useOtCrew()
  const { data: rates } = useOtRates()
  const [blankFor, setBlankFor] = useState('Work Shop')
  // A blank form for one work order: its code, project and crew printed on it.
  const { data: openJobs = [] } = useQuery({
    queryKey: ['overtime-open-jobs'],
    enabled: canFile,
    queryFn: async () => {
      const { data, error } = await supabase.from('work_orders').select('id, code, title, scope_of_work, projects(project_name, costing_closed_at)')
        .in('status', ['requested', 'in_progress']).order('created_at', { ascending: false }).limit(300)
      if (error) throw error
      return ((data ?? []) as unknown as { id: string; code: string | null; title: string | null; scope_of_work: string | null; projects: { project_name: string; costing_closed_at: string | null } | null }[])
        .filter(j => !j.projects?.costing_closed_at)
    },
  })
  async function printForJob(id: string) {
    const j = openJobs.find(x => x.id === id)
    if (!j) return
    const w = window.open('', '_blank') // opened now, while the click still counts, so pop-up blockers allow it
    if (!w) { toast('Allow pop-ups to print', 'error'); return }
    const { data } = await supabase.rpc('work_order_people', { p_wo: id })
    const people = ((data as { people?: { name: string; is_lead: boolean | null; on_crew: boolean }[] } | null)?.people ?? []).filter(p => p.on_crew)
    const names = [...people.filter(p => p.is_lead), ...people.filter(p => !p.is_lead)].map(p => p.name)
    w.document.write(overtimeFormHtml(null, null, names, rates, { code: j.code, title: j.title || j.scope_of_work || '', project: j.projects?.project_name ?? '' }))
    w.document.close(); w.focus()
    setTimeout(() => w.print(), 400)
  }
  const [view, setView] = useState<View | null>(null)
  const active: View = view ?? (isHr ? 'todo' : canFile ? 'mine' : seesAll ? 'all' : 'me')

  const { data: sheets = [], isLoading } = useQuery({
    queryKey: ['overtime-sheets'],
    enabled: canFile || seesAll,
    queryFn: async () => {
      const { data, error } = await supabase.from('overtime_sheets')
        .select('*, overtime_lines(hours, decision, approved_hours)').order('created_at', { ascending: false }).limit(300)
      if (error) throw error
      return (data ?? []) as SheetRow[]
    },
  })
  const { data: mine = [] } = useOvertimeLines({ staffId: myStaffId ?? undefined, enabled: !!myStaffId && active === 'me' })

  const shown = useMemo(() => sheets.filter(s =>
    active === 'todo' ? s.status === 'submitted' : active === 'mine' ? s.filled_by === profile?.id : true), [sheets, active, profile?.id])
  const waiting = sheets.filter(s => s.status === 'submitted').length

  async function newSheet() {
    const { data, error } = await supabase.from('overtime_sheets')
      .insert([{ sheet_date: addisToday(), written_by_name: profile?.full_name ?? null }]).select('id').single()
    if (error) { toast(error.message, 'error'); return }
    navigate(`/overtime-sheets/${data.id}`)
  }

  const views = [
    ...(isHr ? [{ value: 'todo' as View, label: `To approve${waiting ? ` · ${waiting}` : ''}` }] : []),
    ...(canFile ? [{ value: 'mine' as View, label: 'My sheets' }] : []),
    ...(seesAll ? [{ value: 'all' as View, label: 'All sheets' }] : []),
    ...(myStaffId ? [{ value: 'me' as View, label: 'My overtime' }] : []),
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Clock4 className="h-5 w-5 text-brand" /> Overtime sheets</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">The paper overtime sheet, kept with a photo of the paper. HR approves each line; it goes on each person's record and can fill the overtime payroll.</p>
        </div>
        <div className="flex gap-2">
          <div className="inline-flex items-center overflow-hidden rounded-md border text-xs dark:border-slate-600">
            <button onClick={() => {
              const names = crew.filter(c => blankFor === 'all' || c.staff_type === blankFor).map(c => c.employee_name)
              if (!printHtml(overtimeFormHtml(null, null, names, rates))) toast('Allow pop-ups to print', 'error')
            }} className="inline-flex items-center gap-1.5 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-700">
              <Printer className="h-3.5 w-3.5" /> Print a blank form for
            </button>
            <select value={blankFor} onChange={e => setBlankFor(e.target.value)} aria-label="Whose names to list on the form"
              className="border-l bg-transparent px-2 py-1.5 text-slate-700 outline-none dark:border-slate-600 dark:text-slate-200">
              <option value="Work Shop">Workshop crew</option><option value="Leather Workshop">Leather workshop</option>
              <option value="Site">Site crew</option><option value="Office">Office</option><option value="all">Everyone</option>
            </select>
          </div>
          {canFile && openJobs.length > 0 && (
            <SearchableSelect value={null} onChange={v => { if (v) void printForJob(v) }} placeholder="Print for a work order…" className="w-56 text-xs"
              options={openJobs.map(j => ({ id: j.id, label: `${j.code ?? ''} · ${j.title || j.scope_of_work || ''}`, sub: j.projects?.project_name }))} />
          )}
          {canFile && (
            <button onClick={newSheet} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white">
              <FilePlus2 className="h-3.5 w-3.5" /> Type in a sheet
            </button>
          )}
        </div>
      </div>

      {views.length > 1 && <Segmented value={active} onChange={setView} ariaLabel="View" options={views} />}

      {active === 'me' ? (
        <div className="overflow-x-auto rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <table className="min-w-full text-sm">
            <thead className="text-xs text-slate-500 dark:text-slate-400">
              <tr className="border-b dark:border-slate-700">
                <th className="px-4 py-2 text-left font-medium">Date</th><th className="px-4 py-2 text-left font-medium">Project · where</th>
                <th className="px-4 py-2 text-left font-medium">Work</th><th className="px-4 py-2 text-right font-medium">Hours</th><th className="px-4 py-2 text-left font-medium">HR</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700/60">
              {mine.map(l => (
                <tr key={l.id}>
                  <td className="px-4 py-2 whitespace-nowrap">{formatDate(l.work_date)}</td>
                  <td className="px-4 py-2">{[l.project_name, l.place].filter(Boolean).join(' · ')}{l.kinds?.length ? <span className="ml-1.5 text-xs text-slate-400">{kindsLabel(l.kinds)}</span> : ''}</td>
                  <td className="px-4 py-2 text-slate-500">{l.task}</td>
                  <td className="px-4 py-2 text-right tabular-nums">{l.decision === 'approved' && l.approved_hours != null && Number(l.approved_hours) !== Number(l.hours) ? <><s className="text-slate-400">{Number(l.hours)}</s> {Number(l.approved_hours)}</> : Number(l.hours)}</td>
                  <td className="px-4 py-2"><Pill tone={l.decision === 'approved' ? 'green' : l.decision === 'rejected' ? 'red' : 'amber'}>{l.decision === 'pending' ? 'Waiting' : l.decision === 'approved' ? (l.payroll_id ? 'Paid' : 'Approved') : 'Not approved'}</Pill></td>
                </tr>
              ))}
              {mine.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-sm text-slate-400">No overtime written for you yet.</td></tr>}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <table className="min-w-full text-sm">
            <thead className="text-xs text-slate-500 dark:text-slate-400">
              <tr className="border-b dark:border-slate-700">
                <th className="px-4 py-2 text-left font-medium">Sheet</th><th className="px-4 py-2 text-left font-medium">Written by</th>
                <th className="px-4 py-2 text-right font-medium">People</th><th className="px-4 py-2 text-right font-medium">Hours</th>
                <th className="px-4 py-2 text-left font-medium">Paper</th><th className="px-4 py-2 text-left font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700/60">
              {shown.map(s => {
                const hours = s.overtime_lines.reduce((t, l) => t + Number(l.hours), 0)
                const ok = s.overtime_lines.filter(l => l.decision === 'approved').reduce((t, l) => t + Number(l.approved_hours ?? l.hours), 0)
                return (
                  <tr key={s.id} className="hover:bg-slate-50 dark:hover:bg-slate-700/40">
                    <td className="px-4 py-2"><Link to={`/overtime-sheets/${s.id}`} className="font-medium text-slate-800 hover:text-brand dark:text-slate-100">{s.ref}</Link>
                      <span className="ml-2 text-xs text-slate-400">{formatDate(s.sheet_date)}</span></td>
                    <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{s.written_by_name ?? '—'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{s.overtime_lines.length}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{s.status === 'decided' ? <>{ok}<span className="text-slate-400"> / {hours}</span></> : hours}</td>
                    <td className="px-4 py-2 text-xs text-slate-500">{s.photo_paths.length ? <span className="inline-flex items-center gap-1"><ImageIcon className="h-3.5 w-3.5" />{s.photo_paths.length}</span> : <span className="text-amber-600">No photo</span>}</td>
                    <td className="px-4 py-2"><Pill tone={OT_STATUS[s.status].tone}>{OT_STATUS[s.status].label}</Pill></td>
                  </tr>
                )
              })}
              {!isLoading && shown.length === 0 && (
                <tr><td colSpan={6} className="py-10 text-center text-sm text-slate-400">
                  {active === 'todo' ? 'Nothing waiting for HR.' : canFile ? 'No sheets yet. Print a blank form, or type one in.' : 'No sheets yet.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
