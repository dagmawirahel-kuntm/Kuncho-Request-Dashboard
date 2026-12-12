import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Hammer, Loader2, Printer, Save } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useProjects } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { WorkerTicks } from '@/components/shared/WorkerTicks'
import { useOtCrew, printHtml } from '@/lib/overtimeSheets'
import { addisToday } from '@/lib/attendance'
import { COMPANY_NAME } from '@/lib/documentTheme'
import { toEthiopian, ETHIOPIAN_MONTHS } from '@/lib/ethiopianCalendar'

const input = 'w-full rounded border px-2 py-1.5 text-sm outline-none focus:ring-1 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
const label = 'mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400'
const addDays = (n: number) => { const d = new Date(addisToday() + 'T00:00:00'); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10) }

/**
 * A workshop job, laid out like the overtime sheet: what the job is, the
 * project, when it's due, who leads it, a note explaining the work, and the
 * crew ticked on a list. It becomes a work order with its crew; the printed
 * job card goes to the lead, who ticks how it stands at the end of each day.
 */
export default function WorkshopJobPage() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const { user } = useAuth()
  const { data: projects = [] } = useProjects()
  const { data: crew = [] } = useOtCrew()

  const [title, setTitle] = useState('')
  const [projectId, setProjectId] = useState<string | null>(null)
  const [due, setDue] = useState('')
  const [lead, setLead] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [staff, setStaff] = useState<string[]>([])
  const [saving, setSaving] = useState(false)

  const projectOptions = useMemo(() => (projects as { id: string; project_name: string; is_internal: boolean; costing_closed_at: string | null }[])
    .filter(p => !p.costing_closed_at && (!p.is_internal || p.project_name.trim() === 'Workshop'))
    .map(p => ({ id: p.id, label: p.is_internal ? 'Workshop — general work' : p.project_name.trim() })), [projects])
  const leadOptions = useMemo(() => crew.filter(c => c.staff_type === 'Work Shop' || c.staff_type === 'Leather Workshop' || staff.includes(c.id))
    .map(c => ({ id: c.id, label: c.employee_name, sub: c.role ?? undefined })), [crew, staff])
  const nameOf = useMemo(() => new Map(crew.map(c => [c.id, c.employee_name])), [crew])

  const problem = !title.trim() ? 'Say what the job is' : !projectId ? 'Pick the project' : !note.trim() ? 'Explain the work in the note' : !staff.length ? 'Tick who will work on it' : null

  function card(ref: string | null) {
    const p = projectOptions.find(o => o.id === projectId)?.label ?? ''
    return jobCardHtml({ ref, title: title.trim(), project: p, due, lead: lead ? nameOf.get(lead) ?? '' : '', note: note.trim(), crew: staff.map(s => nameOf.get(s) ?? '') })
  }

  async function save(andPrint: boolean) {
    if (problem) { toast(problem, 'error'); return }
    setSaving(true)
    const { data, error } = await supabase.from('work_orders').insert([{
      work_type: 'workshop', project_id: projectId, title: title.trim(), scope_of_work: note.trim(), status: 'requested',
      requested_by: user?.id ?? null, assigned_lead_staff_id: lead, target_completion_date: due || null,
    }]).select('id').single()
    if (error) { setSaving(false); toast(error.message, 'error'); return }
    const woId = (data as { id: string }).id
    const { data: me } = await supabase.rpc('current_staff_id')
    const crewRows = staff.filter(s => s !== lead).map(s => ({ work_order_id: woId, staff_id: s, assigned_by_staff_id: (me as string | null) ?? null }))
    const res = crewRows.length ? await supabase.from('work_order_crew').insert(crewRows) : { error: null }
    setSaving(false)
    if (res.error) toast(`Job saved, but the crew wasn't: ${res.error.message}`, 'error')
    for (const k of ['work-orders', 'work-order-board', 'work-order-crew', 'open-work-orders']) qc.invalidateQueries({ queryKey: [k] })
    toast('Workshop job registered', 'success')
    if (andPrint && !printHtml(card(null))) toast('Allow pop-ups to print the job card', 'error')
    navigate(`/work-orders/${woId}`)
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
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs text-slate-700 dark:border-slate-600 dark:text-slate-200"><Printer className="h-3.5 w-3.5" /> Print the job card</button>
      </div>

      <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem_14rem]">
          <div>
            <span className={label}>Job</span>
            <input className={input} value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Reception desk, 2 pcs" />
          </div>
          <div>
            <span className={label}>Project</span>
            <SearchableSelect value={projectId} onChange={setProjectId} options={projectOptions} placeholder="Which project?" />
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
        <WorkerTicks crew={crew} picked={staff} onChange={setStaff} title="Crew" />
      </section>

      <div className="flex flex-wrap items-center justify-end gap-2">
        {problem && <span className="mr-auto text-xs text-amber-600">{problem}</span>}
        <button onClick={() => save(false)} disabled={saving} className="inline-flex items-center gap-1.5 rounded-md border px-3.5 py-1.5 text-sm text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200">
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />} Register the job</button>
        <button onClick={() => save(true)} disabled={saving} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3.5 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
          <Printer className="h-4 w-4" /> Register and print the job card</button>
      </div>
    </div>
  )
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}
const ec = (d: string) => { const e = toEthiopian(d); return `${e.day} ${ETHIOPIAN_MONTHS[e.month - 1]} ${e.year}` }

/**
 * The job card for the lead: the job, the note explaining it, the crew (each
 * with a box to tick for the day and a signature), and a row for each day
 * where the lead ticks how it stands and writes what was done or what is
 * holding it up.
 */
export function jobCardHtml(j: { ref: string | null; title: string; project: string; due: string; lead: string; note: string; crew: string[] }) {
  const box = '<span class="cb"></span>'
  const names = [...j.crew, '', '']
  const half = Math.ceil(names.length / 2)
  const table = (list: string[], start: number) => `<table><thead><tr><th class="num">#</th><th>Crew</th><th class="sig">Signature</th></tr></thead>
    <tbody>${list.map((n, i) => `<tr><td class="num">${start + i + 1}</td><td>${n ? esc(n) : '<span class="faint">Name</span>'}</td><td></td></tr>`).join('')}</tbody></table>`
  return `<!doctype html><html><head><meta charset="utf-8"><title>Job card ${esc(j.title)}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font-family: Arial, "Noto Sans Ethiopic", sans-serif; color: #111; margin: 0; }
    header { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 10px; }
    header .t { font-size: 16px; font-weight: bold; } .right { text-align: right; }
    label { display: block; font-size: 9px; color: #555; text-transform: uppercase; letter-spacing: .04em; margin-bottom: 2px; }
    .field { border: 1px solid #555; min-height: 24px; padding: 4px 6px; font-size: 12px; box-sizing: border-box; }
    .grid { display: grid; grid-template-columns: 1fr 1fr 130px 170px; gap: 8px; }
    .note { margin-top: 8px; } .note .field { min-height: 70px; white-space: pre-wrap; }
    h3 { font-size: 11px; margin: 12px 0 4px; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: start; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #555; font-size: 10px; height: 24px; padding: 1px 4px; vertical-align: middle; }
    th { height: auto; padding: 3px; background: #f3f3f3; }
    .num { width: 20px; text-align: center; } .sig { width: 90px; } .d { width: 70px; } .st { width: 230px; font-size: 10px; } .ls { width: 80px; }
    .cb { display: inline-block; width: 11px; height: 11px; border: 1.2px solid #333; vertical-align: -1px; margin-right: 3px; }
    .faint { color: #aaa; font-size: 9px; }
    .days td { height: 34px; }
    footer { font-size: 9px; margin-top: 8px; color: #444; }
  </style></head><body>
    <header>
      <div><b>${COMPANY_NAME}</b><br><span class="t">Workshop job card</span></div>
      <div class="right">${j.ref ? `<b>${esc(j.ref)}</b><br>` : ''}Printed ${new Date(addisToday() + 'T00:00:00').toLocaleDateString('en-GB')} · ${ec(addisToday())}</div>
    </header>
    <div class="grid">
      <div><label>Job</label><div class="field">${esc(j.title)}</div></div>
      <div><label>Project</label><div class="field">${esc(j.project)}</div></div>
      <div><label>Due</label><div class="field">${j.due ? `${new Date(j.due + 'T00:00:00').toLocaleDateString('en-GB')}` : ''}</div></div>
      <div><label>Lead</label><div class="field">${esc(j.lead)}</div></div>
    </div>
    <div class="note"><label>Note: the work</label><div class="field">${esc(j.note)}</div></div>
    <h3>Crew</h3>
    <div class="two">${table(names.slice(0, half), 0)}${table(names.slice(half), half)}</div>
    <h3>End of each day: the lead ticks how it stands and writes what was done, or what is holding it up</h3>
    <table class="days"><thead><tr><th class="d">Date</th><th class="st">How it stands</th><th>Note: done today / holding it up</th><th class="ls">Lead signature</th></tr></thead>
      <tbody>${Array.from({ length: 8 }).map(() => `<tr><td></td><td class="st">${box}Started ${box}Going ${box}Finished ${box}Held up</td><td></td><td></td></tr>`).join('')}</tbody></table>
    <footer>Keep the card with the job. The office types each day's line into the Workshop Day Sheet; the card goes back to the office when the job is finished.</footer>
  </body></html>`
}
