import { useEffect, useMemo, useRef, useState } from 'react'
import type { PastedStaff } from '@/components/labour/PasteReportDialog'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { WorkerTicks } from '@/components/shared/WorkerTicks'
import { useOtCrew } from '@/lib/overtimeSheets'
import { WEEKDAYS } from '@/lib/labourDay'
import { AlertTriangle, HardHat, Save, UserPlus, X } from 'lucide-react'

type SiteRow = { staff_id: string; project_id: string; project_name: string; am: boolean; pm: boolean }
type Val = '' | 'full' | 'am' | 'pm'
type Result = { saved: number; removed: number; skipped: { staff_id: string; why: string }[] }
const NEXT: Record<Val, Val> = { '': 'full', full: 'am', am: 'pm', pm: '' }
const SHOW: Record<Val, string> = { '': '', full: '1', am: 'AM', pm: 'PM' }
const valOf = (r: { am: boolean; pm: boolean }): Val => (r.am && r.pm ? 'full' : r.am ? 'am' : r.pm ? 'pm' : '')
const firstWord = (s: string) => s.trim().split(/\s+/)[0]

// Our own (salaried) staff on this project's site, a week at a time, on the
// PM's week sheet (601). A cell is the day on site: 1 = all day, AM = the
// morning, PM = after lunch. Each day saves through record_site_staff, the
// same as Labour → Our staff on site: it shows on the sign-in sheet as on
// site and the salary day goes on the project. Casual day workers stay on
// the grid above.
export function SiteStaffWeek({ project, projectName, dates, today, incoming = null }: {
  project: string; projectName: string; dates: string[]; today: string
  /** Rows read from the PM's Excel report; n changes each time it's read. */
  incoming?: { n: number; rows: PastedStaff[] } | null
}) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: crew = [] } = useOtCrew()
  const days = dates.filter(d => d <= today)
  const results = useQueries({
    queries: days.map(d => ({
      queryKey: ['site-staff-day', project, d],
      queryFn: async () => {
        const { data, error } = await supabase.rpc('site_staff_day', { p_project: project, p_date: d })
        if (error) throw error
        return (data ?? []) as SiteRow[]
      },
    })),
  })
  const loaded = results.every(r => !r.isLoading)
  const byDay = Object.fromEntries(days.map((d, i) => [d, results[i]?.data ?? []])) as Record<string, SiteRow[]>
  const stamp = results.map(r => r.dataUpdatedAt).join(',')

  // Saved: staff → date → value, on this project. Elsewhere: on another site that day.
  const saved = useMemo(() => {
    const m: Record<string, Record<string, Val>> = {}
    for (const d of days) for (const r of byDay[d]) if (r.project_id === project) (m[r.staff_id] ??= {})[d] = valOf(r)
    return m
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, project])
  const elsewhere = (sid: string, d: string) => byDay[d]?.find(r => r.staff_id === sid && r.project_id !== project)?.project_name ?? null

  const [grid, setGrid] = useState<Record<string, Record<string, Val>>>({})
  const [order, setOrder] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [saving, setSaving] = useState(false)
  const [skipped, setSkipped] = useState<Record<string, string>>({})
  useEffect(() => {
    setGrid(JSON.parse(JSON.stringify(saved)))
    setOrder(o => [...new Set([...Object.keys(saved), ...o.filter(id => !saved[id])])])
    setSkipped({})
  }, [saved])

  // A report read in: its days replace these people's days on the grid, unsaved.
  const applied = useRef(0)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!incoming || !loaded || applied.current === incoming.n) return
    applied.current = incoming.n
    setOrder(o => [...new Set([...o, ...incoming.rows.map(r => r.staff_id)])])
    setGrid(g => {
      const n = { ...g }
      for (const r of incoming.rows) {
        const row = { ...(n[r.staff_id] ?? {}) }
        r.days.forEach((d, i) => { if (d !== undefined && dates[i] <= today) row[dates[i]] = d })
        n[r.staff_id] = row
      }
      return n
    })
    box.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming?.n, loaded])

  const name = (id: string) => crew.find(c => c.id === id)?.employee_name ?? 'Someone'
  const rows = [...order].sort((a, b) => name(a).localeCompare(name(b)))
  const at = (sid: string, d: string): Val => grid[sid]?.[d] ?? ''
  const put = (sid: string, d: string, v: Val) => setGrid(g => ({ ...g, [sid]: { ...(g[sid] ?? {}), [d]: v } }))
  const changedDays = days.filter(d => rows.some(sid => at(sid, d) !== (saved[sid]?.[d] ?? '')) || Object.keys(saved).some(sid => !order.includes(sid) && saved[sid][d]))
  const onPick = (ids: string[]) => {
    const add = ids.filter(id => !order.includes(id))
    setOrder(o => [...o.filter(id => ids.includes(id) || saved[id]), ...add])
    // A new name starts with every working day so far this week on site; untick what's wrong.
    setGrid(g => { const n = { ...g }; for (const id of add) n[id] = Object.fromEntries(days.filter((_, i) => i < 6 && !elsewhere(id, days[i])).map(d => [d, 'full' as Val])); return n })
  }
  const dropRow = (sid: string) => { setGrid(g => ({ ...g, [sid]: Object.fromEntries(days.map(d => [d, '' as Val])) })); if (!saved[sid]) setOrder(o => o.filter(x => x !== sid)) }
  const total = rows.reduce((n, sid) => n + days.reduce((m, d) => m + (at(sid, d) === 'full' ? 1 : at(sid, d) ? 0.5 : 0), 0), 0)

  async function save() {
    setSaving(true)
    const skip: Record<string, string> = {}
    let ok = 0, failed = 0
    for (const d of changedDays) {
      const people = rows.filter(sid => at(sid, d)).map(sid => ({ staff_id: sid, am: at(sid, d) !== 'pm', pm: at(sid, d) !== 'am' }))
      const { data, error } = await supabase.rpc('record_site_staff', { p_project: project, p_date: d, p_people: people })
      if (error) { failed++; toast(`${d}: ${error.message}`, 'error'); continue }
      ok++
      for (const s of (data as Result).skipped) skip[`${s.staff_id}|${d}`] = s.why
    }
    setSaving(false)
    qc.invalidateQueries({ queryKey: ['site-staff-day'] })
    qc.invalidateQueries({ queryKey: ['staff-attendance'] })
    setTimeout(() => setSkipped(skip), 400)
    const n = Object.keys(skip).length
    if (ok) toast(n ? `Saved; ${n} day${n === 1 ? '' : 's'} not saved (on another site)` : `Our staff on site saved for ${ok} day${ok === 1 ? '' : 's'}`, n || failed ? 'error' : 'success')
  }

  return (
    <div ref={box} className="scroll-mt-4 rounded-2xl border bg-white dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
        <HardHat className="h-4 w-4 text-brand" />
        <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Our staff on site</h2>
        <span className="text-xs text-slate-500">Workshop and site staff (on salary) who worked at {projectName}. Tap a day: 1 all day · AM morning · PM after lunch.</span>
        <button onClick={() => setAdding(a => !a)} className="ml-auto inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300">
          <UserPlus className="h-3.5 w-3.5" /> {adding ? 'Done adding' : 'Add our staff'}
        </button>
      </div>
      {adding && <WorkerTicks crew={crew} picked={order} onChange={onPick} title="Our staff" />}
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm">
          <thead className="text-[11px] text-slate-500 dark:text-slate-400">
            <tr className="border-b dark:border-slate-700">
              <th className="px-4 py-2 text-left font-medium">Name</th>
              {dates.map((d, i) => <th key={d} className="w-16 px-1 py-2 text-center font-medium">{WEEKDAYS[i] ?? d.slice(5)}<div className="font-normal text-slate-400">{d.slice(8)}</div></th>)}
              <th className="w-10 px-2 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y dark:divide-slate-700/60">
            {!loaded && <tr><td colSpan={9} className="py-6 text-center text-xs text-slate-400">Loading…</td></tr>}
            {loaded && rows.length === 0 && <tr><td colSpan={9} className="py-6 text-center text-xs text-slate-400">None of our staff recorded here this week. Use Add our staff.</td></tr>}
            {loaded && rows.map(sid => (
              <tr key={sid}>
                <td className="whitespace-nowrap px-4 py-1.5 text-slate-700 dark:text-slate-200">{name(sid)}</td>
                {dates.map(d => {
                  const other = elsewhere(sid, d), v = at(sid, d), why = skipped[`${sid}|${d}`]
                  const dirty = d <= today && v !== (saved[sid]?.[d] ?? '')
                  if (d > today) return <td key={d} className="px-1 py-1.5 text-center text-[10px] text-slate-300">·</td>
                  if (other && !v) return <td key={d} className="px-1 py-1.5 text-center text-[10px] text-slate-400" title={`On site at ${other}`}>{firstWord(other)}</td>
                  return (
                    <td key={d} className="px-1 py-1.5 text-center">
                      <button onClick={() => put(sid, d, NEXT[v])} title={why ?? undefined}
                        className={`h-7 w-12 rounded-md border text-xs font-semibold ${why ? 'border-amber-400 bg-amber-50 text-amber-700' : v ? 'border-sky-600 bg-sky-600 text-white' : 'text-slate-300 hover:border-slate-400 dark:border-slate-600'} ${dirty ? 'ring-2 ring-amber-400 ring-offset-1 dark:ring-offset-slate-800' : ''}`}>
                        {why ? <AlertTriangle className="mx-auto h-3.5 w-3.5" /> : SHOW[v] || '–'}
                      </button>
                    </td>
                  )
                })}
                <td className="px-2 py-1.5"><button onClick={() => dropRow(sid)} className="rounded p-1 text-slate-400 hover:text-red-600" aria-label="Take off the week"><X className="h-3.5 w-3.5" /></button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3 text-xs text-slate-500 dark:border-slate-700">
        <span><b className="text-slate-700 dark:text-slate-200">{total}</b> staff-days on site</span>
        {Object.keys(skipped).length > 0 && <span className="text-amber-700"><AlertTriangle className="-mt-0.5 mr-1 inline h-3.5 w-3.5" />Amber days weren't saved: that person was on another site. Hover for which.</span>}
        <span className="text-slate-400">These don't go on the day workers' pay; they're on salary.</span>
        {changedDays.length > 0 && <span className="ml-auto text-amber-600">{changedDays.length} day{changedDays.length === 1 ? '' : 's'} not saved yet</span>}
        <button onClick={save} disabled={saving || !changedDays.length} className={`${changedDays.length ? '' : 'ml-auto'} inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40`}>
          <Save className="h-3.5 w-3.5" /> {saving ? 'Saving…' : 'Save our staff'}
        </button>
      </div>
    </div>
  )
}
