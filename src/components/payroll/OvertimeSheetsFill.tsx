// Filling an Overtime run from the overtime sheets HR approved (593): every
// approved line in the run's dates not yet paid, one row per person. Same
// result as the other fill ways (dated hours on each person's sheet); the
// run marks the lines as paid when it is saved.
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { supabase } from '@/lib/supabase'
import type { GroupFill } from '@/lib/overtimeFill'
import type { OtLine } from '@/lib/overtimeSheets'

export type SheetLineRef = { id: string; staff_id: string; work_date: string }

export function OvertimeSheetsFill({ minDate, maxDate, onApply }: {
  minDate: string
  maxDate: string
  onApply: (fill: GroupFill, used: SheetLineRef[]) => void
}) {
  const { data: lines = [], isLoading } = useQuery({
    queryKey: ['overtime-lines-unpaid', minDate, maxDate],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_overtime_lines').select('*')
        .eq('decision', 'approved').is('payroll_id', null).gte('work_date', minDate).lte('work_date', maxDate)
        .order('employee_name').order('work_date')
      if (error) throw error
      return (data ?? []) as OtLine[]
    },
  })
  const people = useMemo(() => {
    const m = new Map<string, { name: string; lines: OtLine[] }>()
    for (const l of lines) {
      const p = m.get(l.staff_id) ?? { name: l.employee_name ?? '—', lines: [] }
      p.lines.push(l); m.set(l.staff_id, p)
    }
    return [...m.entries()]
  }, [lines])
  const [off, setOff] = useState<Set<string>>(new Set())

  function apply() {
    const fill: GroupFill = new Map()
    const used: SheetLineRef[] = []
    for (const [sid, p] of people) {
      if (off.has(sid)) continue
      const byDate = new Map<string, { hours: number; night: number }>()
      for (const l of p.lines) {
        const h = Number(l.approved_hours ?? l.hours)
        const n = Math.min(Number(l.night_hours), h)
        const d = byDate.get(l.work_date) ?? { hours: 0, night: 0 }
        byDate.set(l.work_date, { hours: Math.min(d.hours + h, 24), night: Math.min(d.night + n, 24) })
        used.push({ id: l.id, staff_id: sid, work_date: l.work_date })
      }
      fill.set(sid, [...byDate.entries()].map(([work_date, v]) => ({ work_date, hours: v.hours, night_hours: Math.min(v.night, v.hours) })))
    }
    onApply(fill, used)
  }

  if (isLoading) return <p className="p-3 text-xs text-slate-500">Reading the approved sheets…</p>
  if (!people.length) return (
    <p className="p-3 text-xs text-slate-500">
      No approved overtime waiting to be paid between these dates. Sheets are approved by HR on <Link to="/overtime-sheets" className="text-blue-600 underline">Overtime Sheets</Link>.
    </p>
  )
  const picked = people.filter(([sid]) => !off.has(sid))
  return (
    <div className="space-y-2 p-3">
      <p className="text-xs text-slate-500">Overtime HR approved on the overtime sheets, not paid yet. Hours on the same date are added together; night hours (22:00–06:00) are kept.</p>
      <div className="max-h-56 overflow-y-auto rounded border dark:border-slate-700">
        <table className="w-full text-xs">
          <tbody className="divide-y dark:divide-slate-700">
            {people.map(([sid, p]) => {
              const h = p.lines.reduce((t, l) => t + Number(l.approved_hours ?? l.hours), 0)
              const n = p.lines.reduce((t, l) => t + Number(l.night_hours), 0)
              const sheets = Array.from(new Set(p.lines.map(l => l.ref))).join(', ')
              return (
                <tr key={sid}>
                  <td className="px-2 py-1"><input type="checkbox" checked={!off.has(sid)} onChange={e => setOff(s => { const x = new Set(s); if (e.target.checked) x.delete(sid); else x.add(sid); return x })} /></td>
                  <td className="px-2 py-1 font-medium text-slate-700 dark:text-slate-200">{p.name}</td>
                  <td className="px-2 py-1 text-slate-500">{p.lines.length} line{p.lines.length === 1 ? '' : 's'} · {sheets}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{h} h{n > 0 ? <span className="text-violet-600"> ({n} night)</span> : ''}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-between">
        <p className="text-[11px] text-slate-500">{picked.length} {picked.length === 1 ? 'person' : 'people'}. Saving the run marks these lines as paid.</p>
        <button type="button" disabled={!picked.length} onClick={apply}
          className="rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-brand-foreground disabled:opacity-40">Fill their sheets</button>
      </div>
    </div>
  )
}
