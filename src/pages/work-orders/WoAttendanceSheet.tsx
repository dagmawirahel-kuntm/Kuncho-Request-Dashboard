import { useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Camera, CheckCircle2, ClipboardSignature, Eye, Printer } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Pill } from '@/components/record/Record'
import { addDays, isoDay } from '@/lib/labour'
import { useWorkOrderPeople } from '@/lib/workOrders'
import { SHEET_DAYS, crewForSheet } from '@/lib/siteWeekSheets'
import { mondayOf, printWoAttendance, useCanSignWoAttendance, useWoSheetSigner, woSheetPhotoPath } from '@/lib/woAttendance'
import { formatDate } from '@/lib/utils'

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const short = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
type Half = { am: boolean; pm: boolean }
type Sheet = { days: { staff_id: string; date: string; am: boolean; pm: boolean }[]; photo_path: string; signed_at: string; signed_by_name: string | null; skipped: { staff_id: string; date: string; why: string }[] }

/**
 * A site work order's attendance sheet (609), like its overtime sheet: printed
 * on Monday with our staff on its crew, ticked on site morning and afternoon,
 * and signed by the PM, who enters the week here with a photo of the signed
 * sheet. Each day goes to the site attendance. Our staff are on a site only
 * through a site work order.
 */
export function WoAttendanceCard({ wo }: { wo: { id: string; code?: string | null; title?: string | null; scope_of_work: string; project_id: string; status: string; projects?: { project_name: string } | null } }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const canSign = useCanSignWoAttendance(wo.id)
  const { data: supportSigner } = useWoSheetSigner(wo.id)
  const today = isoDay(new Date())
  const thisWeek = mondayOf(today)
  const [week, setWeek] = useState(thisWeek)
  const dates = SHEET_DAYS.map((_, i) => addDays(week, i))
  const { data: peopleData } = useWorkOrderPeople(wo.id)
  const crew = useMemo(() => crewForSheet(peopleData?.people ?? []), [peopleData])
  const { data: sheet } = useQuery({
    queryKey: ['wo-attendance-sheet', wo.id, week],
    queryFn: async () => {
      const { data, error } = await supabase.from('wo_attendance_sheets').select('days, photo_path, signed_at, signed_by_name, skipped').eq('work_order_id', wo.id).eq('week_of', week).maybeSingle()
      if (error) throw error
      return data as Sheet | null
    },
  })
  // Start from what was signed for that week; edits hold until the week or the sheet changes.
  const sig = `${week}|${sheet?.signed_at ?? ''}`
  const base = useMemo(() => {
    const g: Record<string, Half> = {}
    for (const x of sheet?.days ?? []) g[`${x.staff_id}|${x.date}`] = { am: x.am, pm: x.pm }
    return g
  }, [sheet])
  const [edit, setEdit] = useState<{ sig: string; grid: Record<string, Half>; photo: File | null } | null>(null)
  const grid = edit?.sig === sig ? edit.grid : base
  const photo = edit?.sig === sig ? edit.photo : null
  const setPhoto = (f: File | null) => setEdit({ sig, grid, photo: f })
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const key = (sid: string, d: string) => `${sid}|${d}`

  const project = wo.projects?.project_name?.trim() ?? ''
  const title = (wo.title || wo.scope_of_work || '').trim()
  const toggle = (sid: string, d: string, half: 'am' | 'pm') => {
    const cur = grid[key(sid, d)] ?? { am: false, pm: false }
    setEdit({ sig, photo, grid: { ...grid, [key(sid, d)]: { ...cur, [half]: !cur[half] } } })
  }
  const daysOf = (sid: string) => dates.reduce((t, d) => t + (grid[key(sid, d)]?.am ? 0.5 : 0) + (grid[key(sid, d)]?.pm ? 0.5 : 0), 0)
  const nameOf = (sid: string) => crew.find(c => c.staff_id === sid)?.name ?? 'Someone'

  async function print() {
    try {
      const ok = await printWoAttendance({ id: wo.id, code: wo.code ?? null, title, project, pm: null }, week)
      if (!ok) toast('Allow pop-ups to print', 'error')
    } catch (e) { toast((e as Error).message, 'error') }
  }
  async function view() {
    if (!sheet?.photo_path) return
    const { data, error } = await supabase.storage.from('staff-documents').createSignedUrl(sheet.photo_path, 300)
    if (error) { toast(error.message, 'error'); return }
    window.open(data.signedUrl, '_blank')
  }
  async function sign() {
    if (!photo && !sheet?.photo_path) { toast('Add the photo of the signed sheet', 'error'); return }
    setBusy(true)
    let path = sheet?.photo_path ?? ''
    if (photo) {
      const ext = (photo.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
      path = woSheetPhotoPath(wo.project_id, wo.code ?? wo.id, week, ext)
      const up = await supabase.storage.from('staff-documents').upload(path, photo)
      if (up.error) { setBusy(false); toast(up.error.message, 'error'); return }
    }
    const days = Object.entries(grid).filter(([, v]) => v.am || v.pm).map(([k, v]) => { const [staff_id, date] = k.split('|'); return { staff_id, date, am: v.am, pm: v.pm } })
      .filter(x => crew.some(c => c.staff_id === x.staff_id) && dates.includes(x.date))
    const { data, error } = await supabase.rpc('sign_wo_attendance_sheet', { p_wo: wo.id, p_week: week, p_days: days, p_photo: path })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    const skipped = ((data as { skipped?: unknown[] })?.skipped ?? []).length
    toast(skipped ? `Signed; ${skipped} day${skipped === 1 ? '' : 's'} didn't go to attendance (see below)` : `Signed: ${days.length} day${days.length === 1 ? '' : 's'} on site for our staff`, skipped ? 'error' : 'success')
    for (const k of ['wo-attendance-sheet', 'wo-attendance-status', 'site-staff-day', 'staff-attendance']) qc.invalidateQueries({ queryKey: [k] })
  }

  return (
    <section className={card}>
      <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
        <ClipboardSignature className="h-4 w-4 text-slate-400" />
        <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Attendance sheet · our staff</h2>
        {sheet ? <Pill tone="green" icon={CheckCircle2}>Signed by {sheet.signed_by_name ?? 'the PM'} · {formatDate(sheet.signed_at.slice(0, 10))}</Pill> : <Pill tone="amber">Not signed</Pill>}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <select value={week} onChange={e => setWeek(e.target.value)} aria-label="Week" className="rounded-md border px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-900">
            {[0, 1, 2].map(n => { const w = addDays(thisWeek, -7 * n); return <option key={w} value={w}>{n === 0 ? 'This week' : n === 1 ? 'Last week' : 'Week of'} · {short(w)} – {short(addDays(w, 5))}</option> })}
          </select>
          <button onClick={print} disabled={!crew.length} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200"><Printer className="h-3.5 w-3.5" /> Print</button>
          {sheet?.photo_path && <button onClick={view} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200"><Eye className="h-3.5 w-3.5" /> The signed sheet</button>}
        </div>
      </header>
      {crew.length === 0 ? (
        <p className="p-4 text-sm text-slate-500">None of our staff is on this work order's crew. Our staff are on a site only through a site work order: add them to the crew, then print the sheet.</p>
      ) : (
        <div className="space-y-3 p-4">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-[11px] text-slate-500">
                  <th className="py-1 pr-2 text-left font-semibold">Our staff on the crew</th>
                  {dates.map((d, i) => <th key={d} className="px-1 font-semibold">{SHEET_DAYS[i]} {short(d)}<span className="block font-normal">AM · PM</span></th>)}
                  <th className="px-1 text-right font-semibold">Days</th>
                </tr>
              </thead>
              <tbody>
                {crew.map(c => (
                  <tr key={c.staff_id} className="border-t dark:border-slate-700">
                    <td className="py-1.5 pr-2 text-slate-700 dark:text-slate-200">{c.name}{c.trade && <span className="ml-1.5 text-xs text-slate-400">{c.trade}</span>}</td>
                    {dates.map(d => {
                      const v = grid[key(c.staff_id, d)] ?? { am: false, pm: false }
                      const future = d > today
                      return (
                        <td key={d} className="px-1 text-center">
                          <span className="inline-flex gap-1">
                            {(['am', 'pm'] as const).map(h => (
                              <button key={h} type="button" disabled={!canSign || future} onClick={() => toggle(c.staff_id, d, h)} aria-pressed={v[h]}
                                aria-label={`${c.name} ${d} ${h.toUpperCase()}`}
                                className={`h-7 w-7 rounded border text-[10px] font-semibold disabled:opacity-40 ${v[h] ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 text-slate-400 dark:border-slate-600'}`}>
                                {h.toUpperCase()}
                              </button>
                            ))}
                          </span>
                        </td>
                      )
                    })}
                    <td className="px-1 text-right font-semibold tabular-nums text-slate-700 dark:text-slate-200">{daysOf(c.staff_id) || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {sheet && sheet.skipped.length > 0 && (
            <ul className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              {sheet.skipped.map((x, i) => <li key={i}>{nameOf(x.staff_id)}, {short(x.date)}: {x.why}</li>)}
            </ul>
          )}
          {canSign ? (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => fileRef.current?.click()} className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm text-slate-700 dark:border-slate-600 dark:text-slate-200">
                <Camera className="h-4 w-4" /> {photo ? photo.name : sheet?.photo_path ? 'Replace the photo' : 'Photo of the signed sheet'}
              </button>
              <button type="button" disabled={busy || (!photo && !sheet?.photo_path)} onClick={sign} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
                <ClipboardSignature className="h-4 w-4" /> {busy ? 'Signing…' : sheet ? 'Sign again' : 'Sign the week'}
              </button>
              <span className="text-xs text-slate-500">Tick from the paper sheet, add its photo, and sign. The days go to our staff's site attendance.</span>
              <input ref={fileRef} type="file" accept="image/*,application/pdf" capture="environment" className="hidden" onChange={e => { setPhoto(e.target.files?.[0] ?? null); e.target.value = '' }} />
            </div>
          ) : <p className="text-xs text-slate-500">{supportSigner
            ? `This is a supporting department's part, so ${supportSigner.name ?? 'its department head'} signs this sheet.`
            : "The project's PM signs this sheet."}</p>}
        </div>
      )}
    </section>
  )
}
