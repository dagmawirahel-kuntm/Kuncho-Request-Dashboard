import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { WorkerTicks } from '@/components/shared/WorkerTicks'
import { useOtCrew } from '@/lib/overtimeSheets'
import { addDays, dayLabel, isoDay } from '@/lib/labour'
import { pickProject, projectLabel, useDayPeople, useLabourProjects } from '@/lib/labourDay'
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, HardHat, Save, X } from 'lucide-react'

const card = 'rounded-2xl border bg-white dark:border-slate-700 dark:bg-slate-800'
type SiteRow = { staff_id: string; project_id: string; project_name: string; am: boolean; pm: boolean }
type Half = { am: boolean; pm: boolean }
type Result = { saved: number; removed: number; skipped: { staff_id: string; why: string }[] }

// Our own (salaried) staff who worked on a site: the PM ticks them per day,
// morning and/or after lunch (601). That day shows on the sign-in sheet as
// "On site · <project>" and its salary goes on the project.
export default function LabourSiteStaffPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [params, setParams] = useSearchParams()
  const { me } = useDayPeople()
  const { data: projects = [] } = useLabourProjects()
  const sites = projects.filter(p => !p.internal)
  const today = isoDay(new Date())
  const date = params.get('date') && params.get('date')! <= today ? params.get('date')! : today
  const project = pickProject(params.get('project'), sites, me?.id)
  const setQ = (k: string, v: string) => { const n = new URLSearchParams(params); n.set(k, v); setParams(n, { replace: true }) }

  const { data: crew = [] } = useOtCrew()
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['site-staff-day', project, date],
    enabled: !!project,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('site_staff_day', { p_project: project, p_date: date })
      if (error) throw error
      return (data ?? []) as SiteRow[]
    },
  })

  // What is ticked here, starting from what was saved.
  const [ticked, setTicked] = useState<Map<string, Half>>(new Map())
  const [result, setResult] = useState<Result | null>(null)
  const [saving, setSaving] = useState(false)
  const saved = useMemo(() => new Map(rows.filter(r => r.project_id === project).map(r => [r.staff_id, { am: r.am, pm: r.pm }])), [rows, project])
  useEffect(() => { setTicked(new Map(saved)); setResult(null) }, [saved])
  const elsewhere = new Map(rows.filter(r => r.project_id !== project).map(r => [r.staff_id, r.project_name]))

  const name = (id: string) => crew.find(c => c.id === id)?.employee_name ?? 'Someone'
  const picked = [...ticked.keys()]
  const onPick = (ids: string[]) => setTicked(old => new Map(ids.map(id => [id, old.get(id) ?? { am: true, pm: true }])))
  const flip = (id: string, half: keyof Half) => setTicked(old => {
    const n = new Map(old); const h = { ...(n.get(id) ?? { am: true, pm: true }) }; h[half] = !h[half]
    if (!h.am && !h.pm) n.delete(id); else n.set(id, h)
    return n
  })
  const changed = picked.length !== saved.size || picked.some(id => { const a = ticked.get(id)!, b = saved.get(id); return !b || a.am !== b.am || a.pm !== b.pm })

  async function save() {
    if (!project) return
    setSaving(true)
    try {
      const people = picked.map(id => ({ staff_id: id, ...ticked.get(id)! }))
      const { data, error } = await supabase.rpc('record_site_staff', { p_project: project, p_date: date, p_people: people })
      if (error) throw error
      const r = data as Result
      setResult(r)
      toast(r.skipped.length ? `Saved ${r.saved}; ${r.skipped.length} not saved` : `Saved: ${r.saved} on site`, r.skipped.length ? 'error' : 'success')
      qc.invalidateQueries({ queryKey: ['site-staff-day'] })
      qc.invalidateQueries({ queryKey: ['attendance'] })
    } catch (e) { toast((e as Error).message, 'error') }
    finally { setSaving(false) }
  }

  const half = (on: boolean, label: string, onClick: () => void) => (
    <button onClick={onClick} className={`rounded-md border px-2 py-0.5 text-xs ${on ? 'border-brand bg-brand text-white' : 'text-slate-400 hover:border-slate-400 dark:border-slate-600'}`}>{label}</button>
  )

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-10">
      <Link to="/labour" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Labour</Link>
      <div>
        <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100"><HardHat className="h-5 w-5 text-brand" /> Our staff on site</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Tick the workshop and site staff who worked on this site today. They show on the sign-in sheet as on site, and their day goes on the project.</p>
      </div>

      <div className={`${card} flex flex-wrap items-center gap-2 px-4 py-3`}>
        <div className="flex items-center gap-1">
          <button onClick={() => setQ('date', addDays(date, -1))} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700" aria-label="Day before"><ChevronLeft className="h-4 w-4" /></button>
          <input type="date" value={date} max={today} onChange={e => e.target.value && setQ('date', e.target.value)} className="rounded-md border px-2 py-1 text-sm dark:border-slate-600 dark:bg-slate-900" />
          <button onClick={() => setQ('date', addDays(date, 1))} disabled={date >= today} className="rounded p-1.5 text-slate-500 hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-700" aria-label="Day after"><ChevronRight className="h-4 w-4" /></button>
          <span className="text-sm text-slate-500">{dayLabel(date)}</span>
        </div>
        <SearchableSelect className="min-w-[14rem] flex-1" value={project} onChange={v => v && setQ('project', v)} options={sites.map(p => ({ id: p.project_id, label: projectLabel(p) }))} placeholder="Which site?" />
      </div>

      {!project ? (
        <p className="text-sm text-slate-500">No site to record for. Sites are the projects you manage.</p>
      ) : (
        <div className={card}>
          <div className="px-4 py-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-700 dark:text-slate-200">On site · {picked.length}</span>
              <span className="text-xs text-slate-400">Morning · After lunch</span>
            </div>
            {isLoading ? <p className="text-sm text-slate-400">Loading…</p> : picked.length === 0 ? (
              <p className="text-sm text-slate-400">Nobody yet. Tick names below.</p>
            ) : (
              <ul className="divide-y dark:divide-slate-700">
                {picked.sort((a, b) => name(a).localeCompare(name(b))).map(id => {
                  const h = ticked.get(id)!, other = elsewhere.get(id), why = result?.skipped.find(s => s.staff_id === id)?.why
                  return (
                    <li key={id} className="flex flex-wrap items-center gap-2 py-1.5">
                      <span className="flex-1 text-sm text-slate-700 dark:text-slate-200">{name(id)}
                        {saved.has(id) && <span className="ml-2 text-[11px] text-emerald-600">saved</span>}
                        {(why || other) && <span className="ml-2 inline-flex items-center gap-1 text-[11px] text-amber-600"><AlertTriangle className="h-3 w-3" />{why ?? `on ${other} that day`}</span>}
                      </span>
                      {half(h.am, 'Morning', () => flip(id, 'am'))}
                      {half(h.pm, 'After lunch', () => flip(id, 'pm'))}
                      <button onClick={() => onPick(picked.filter(x => x !== id))} className="rounded p-1 text-slate-400 hover:text-red-600" aria-label="Take off"><X className="h-3.5 w-3.5" /></button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
          <WorkerTicks crew={crew} picked={picked} onChange={onPick} title="Our staff" />
          <div className="flex items-center justify-end gap-3 border-t px-4 py-3 dark:border-slate-700">
            {changed && <span className="text-xs text-amber-600">Not saved yet</span>}
            <button onClick={save} disabled={saving || !changed} className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-40">
              <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      )}
      <p className="text-xs text-slate-400">Day workers hired by the day are still recorded on the day sheet. Days more than a week back go through HR.</p>
    </div>
  )
}
