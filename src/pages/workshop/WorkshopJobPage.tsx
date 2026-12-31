import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Hammer, Loader2, Printer, Save } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useProjects, useStaffDirectory } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { WorkerTicks } from '@/components/shared/WorkerTicks'
import { CasualCrew, type CasualPick } from '@/components/labour/CasualCrew'
import { askLabourFor, useProjectCasuals } from '@/lib/labourCandidates'
import { useOtCrew, printHtml } from '@/lib/overtimeSheets'
import { addisToday } from '@/lib/attendance'
import { jobPrintHtml } from '@/lib/jobSheets'

const input = 'w-full rounded border px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
const label = 'mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400'
const addDays = (n: number) => { const d = new Date(addisToday() + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }

/**
 * A workshop job, laid out like the overtime sheet: what the job is, the
 * project, when it's due, who leads it, a note explaining the work, and the
 * crew ticked on a list. It becomes a work order with its crew; the printed
 * work order card goes to the lead, who ticks how it stands at the end of each day,
 * and the store sheet goes to the store with it.
 */
export default function WorkshopJobPage() {
  const navigate = useNavigate()
  // From a work plan (606): the project, and the piece and stage it is for.
  const [params] = useSearchParams()
  const forPiece = params.get('piece')
  const forStage = params.get('stage')
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: projects = [] } = useProjects()
  const { data: everyone = [] } = useOtCrew()
  const { data: directory = [] } = useStaffDirectory()

  const [title, setTitle] = useState('')
  const [projectId, setProjectId] = useState<string | null>(params.get('project'))
  const [due, setDue] = useState('')
  const [lead, setLead] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [staff, setStaff] = useState<string[]>([])
  const [casuals, setCasuals] = useState<CasualPick[]>([])
  const [saving, setSaving] = useState(false)
  // Our own staff are ticked; casual (tier 2) workers have their own list, by project (640).
  const crew = useMemo(() => {
    const casual = new Set((directory as { id: string; employment_type: string | null }[]).filter(s => s.employment_type === 'tier_2_casual').map(s => s.id))
    return everyone.filter(c => !casual.has(c.id))
  }, [everyone, directory])
  const { data: here = [] } = useProjectCasuals(projectId)
  const joining = casuals.filter(c => here.some(h => h.staff_id === c.id))
  const toAsk = casuals.filter(c => !joining.includes(c))
  const pickProject = (id: string | null) => { setProjectId(id); setCasuals([]) }

  const projectOptions = useMemo(() => (projects as { id: string; project_name: string; is_internal: boolean; costing_closed_at: string | null }[])
    .filter(p => !p.costing_closed_at && (!p.is_internal || p.project_name.trim() === 'Workshop'))
    .map(p => ({ id: p.id, label: p.is_internal ? 'Workshop — general work' : p.project_name.trim() })), [projects])
  const leadOptions = [
    ...crew.filter(c => c.staff_type === 'Work Shop' || c.staff_type === 'Leather Workshop' || staff.includes(c.id)).map(c => ({ id: c.id, label: c.employee_name, sub: c.role ?? undefined })),
    ...joining.map(c => ({ id: c.id, label: c.name, sub: 'Casual worker' })),
  ]
  const nameOf = useMemo(() => new Map(everyone.map(c => [c.id, c.employee_name])), [everyone])

  const problem = !title.trim() ? 'Say what the job is' : !projectId ? 'Pick the project' : !note.trim() ? 'Explain the work in the note' : !staff.length && !casuals.length ? 'Tick who will work on it' : null

  function card(ref: string | null) {
    const p = projectOptions.find(o => o.id === projectId)?.label ?? ''
    return jobPrintHtml({ ref, title: title.trim(), project: p, due, lead: lead ? nameOf.get(lead) ?? '' : '', note: note.trim(), crew: [...staff.map(s => nameOf.get(s) ?? ''), ...casuals.map(c => c.name)] }, { card: true, store: true })
  }

  async function save(andPrint: boolean) {
    if (problem) { toast(problem, 'error'); return }
    setSaving(true)
    const { data, error } = await supabase.rpc('register_workshop_job', {
      p_project: projectId, p_title: title.trim(), p_note: note.trim(), p_due: due || null, p_lead: lead, p_staff: [...staff, ...joining.map(c => c.id)],
    })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    const { id: woId, code } = data as { id: string; code: string | null }
    if (forPiece && (forStage === 'fabrication' || forStage === 'finishing' || forStage === 'repair')) {
      const placed = await supabase.rpc('place_work_order', { p_wo: woId, p_piece: forPiece, p_stage: forStage, p_after: null })
      if (placed.error) toast(`Registered, but not put on the piece: ${placed.error.message}`, 'error')
      for (const k of ['workshop-packages', 'workshop-package']) qc.invalidateQueries({ queryKey: [k] })
    }
    for (const k of ['work-orders', 'work-order-board', 'work-order-crew', 'open-work-orders', 'labour-site-work-orders']) qc.invalidateQueries({ queryKey: [k] })
    toast(`Workshop job ${code ?? ''} registered`, 'success')
    if (andPrint && !printHtml(card(code))) toast('Allow pop-ups to print the work order card and store sheet', 'error')
    if (toAsk.length) navigate(askLabourFor(projectId!, woId), { state: { workers: toAsk, scope: title.trim() } })
    else navigate(`/work-orders/${woId}`)
  }

  return (
    <div className="space-y-4">
      <Link to="/work-orders" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> Work orders</Link>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><Hammer className="h-5 w-5 text-brand" /> New workshop job</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">The work you have in hand for the workshop, and who will work on it. The lead reports on it at the end of each day.</p>
        </div>
        <button onClick={() => { if (!printHtml(card(null))) toast('Allow pop-ups to print', 'error') }}
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-slate-700 dark:border-slate-600 dark:text-slate-200"><Printer className="h-3.5 w-3.5" /> Print work order card + store sheet</button>
      </div>

      <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem_14rem]">
          <div>
            <span className={label}>Job</span>
            <input className={input} value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Reception desk, 2 pcs" />
          </div>
          <div>
            <span className={label}>Project</span>
            <SearchableSelect value={projectId} onChange={pickProject} options={projectOptions} placeholder="Which project?" />
          </div>
          <div>
            <span className={label}>Due</span>
            <input type="date" className={input} value={due} min={addisToday()} onChange={e => setDue(e.target.value)} />
            <div className="mt-1 flex gap-2 text-[11px]">
              {[['3 days', 3], ['1 week', 7], ['2 weeks', 14]].map(([l, n]) => (
                <button key={l} type="button" onClick={() => setDue(addDays(n as number))} className="text-blue-600 hover:underline">{l}</button>
              ))}
            </div>
          </div>
          <div>
            <span className={label}>Lead</span>
            <SearchableSelect value={lead} onChange={setLead} options={leadOptions} placeholder="Who runs it?" />
          </div>
          <div className="lg:col-span-4">
            <span className={label}>Note: explain the work</span>
            <textarea rows={4} className={input} value={note} onChange={e => setNote(e.target.value)}
              placeholder="What to make, sizes and finish, materials to use, where the drawings are, anything the crew must know." />
          </div>
        </div>
        <WorkerTicks crew={crew} picked={staff} onChange={setStaff} title="Our staff" />
        <div className="border-t px-4 py-3 dark:border-slate-700">
          <span className="mb-2 block text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">Casual workers (tier 2) · {casuals.length} picked</span>
          <CasualCrew projectId={projectId} here={here} work={title} picked={casuals} onChange={setCasuals} />
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {problem && <span className="mr-auto text-xs text-amber-600">{problem}</span>}
        <button onClick={() => save(false)} disabled={saving} className="inline-flex items-center gap-1.5 rounded-md border px-3.5 py-1.5 text-sm text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Register the job</button>
        <button onClick={() => save(true)} disabled={saving} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3.5 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
          <Printer className="h-4 w-4" /> Register and print work order card + store sheet</button>
      </div>
    </div>
  )
}
