import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Camera, CheckCircle2, ChevronLeft, ChevronRight, ClipboardList, ClipboardSignature, Eye, Printer } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Pill } from '@/components/record/Record'
import { addDays, isoDay } from '@/lib/labour'
import { printHtml } from '@/lib/overtimeSheets'
import { sheetNames, siteSheetHtml, useJoSheetsStatus, useSiteSheetsStatus, type JoSheetStatus, type SiteSheetStatus } from '@/lib/siteWeekSheets'
import { printWoAttendance } from '@/lib/woAttendance'

const card = 'rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const mondayOf = (iso: string) => { const d = new Date(`${iso}T00:00:00`); return addDays(iso, -((d.getDay() + 6) % 7)) }
const short = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/**
 * The week's paper sheets for site work. Our staff: one attendance sheet per
 * site work order with them on its crew (609), printed on Monday and signed by
 * the PM on the work order's page; a day counts on site only from a signed
 * sheet. Tier 2 workers: the optional site week sheet (608), its photo, and
 * the week entered on the week sheet. The office prints them all at once;
 * each PM sees their own sites.
 */
export default function SiteSheetsPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [params, setParams] = useSearchParams()
  const today = isoDay(new Date())
  const week = mondayOf(params.get('week') ?? today)
  const setWeek = (w: string) => setParams(p => { const n = new URLSearchParams(p); n.set('week', w); return n }, { replace: true })
  const { data: sites = [], isLoading, error } = useSiteSheetsStatus(week)
  const { data: jos = [], isLoading: josLoading, error: josError } = useJoSheetsStatus(week)
  const [busy, setBusy] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [photoFor, setPhotoFor] = useState<SiteSheetStatus | null>(null)

  const refresh = () => qc.invalidateQueries({ queryKey: ['site-week-sheets'] })

  async function print(list: SiteSheetStatus[]) {
    if (!list.length) return
    setBusy(list.length === 1 ? list[0].project_id : 'all')
    try {
      const sheets = await Promise.all(list.map(async s => ({ project: s.project_name, pm: s.pm_name, week, names: await sheetNames(s.project_id, week) })))
      if (!printHtml(siteSheetHtml(sheets))) { toast('Allow pop-ups to print the sheets', 'error'); return }
      await Promise.all(list.filter(s => !s.printed_at).map(s => supabase.rpc('mark_site_week_sheet', { p_project: s.project_id, p_week: week, p_event: 'printed', p_photo: null })))
      refresh()
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally { setBusy(null) }
  }

  async function printJos(list: JoSheetStatus[]) {
    if (!list.length) return
    setBusy(list.length === 1 ? list[0].work_order_id : 'all-jo')
    try {
      const ok = await printWoAttendance(list.map(j => ({ id: j.work_order_id, code: j.code, title: j.title, project: j.project_name, pm: j.pm_name })), week)
      if (!ok) toast('Allow pop-ups to print the sheets', 'error')
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally { setBusy(null) }
  }

  async function upload(file: File) {
    const s = photoFor
    if (!s) return
    setBusy(s.project_id)
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg'
    const path = `site-week-sheets/${s.project_id}/${week}-${Date.now()}.${ext}`
    const up = await supabase.storage.from('staff-documents').upload(path, file)
    if (up.error) { setBusy(null); toast(up.error.message, 'error'); return }
    const { error } = await supabase.rpc('mark_site_week_sheet', { p_project: s.project_id, p_week: week, p_event: 'returned', p_photo: path })
    setBusy(null); setPhotoFor(null)
    if (error) { toast(error.message, 'error'); return }
    toast(`${s.project_name}: the filled sheet is kept. Enter the week so the workers are paid.`, 'success')
    refresh()
  }

  async function view(s: SiteSheetStatus) {
    if (!s.photo_path) return
    const { data, error } = await supabase.storage.from('staff-documents').createSignedUrl(s.photo_path, 300)
    if (error) { toast(error.message, 'error'); return }
    window.open(data.signedUrl, '_blank')
  }

  const signed = jos.filter(j => j.signed_at).length
  const back = sites.filter(s => s.returned_at).length
  const printed = sites.filter(s => s.printed_at).length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-[999_1_320px]">
          <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><ClipboardList className="h-5 w-5 text-brand" /> Site week sheets</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">Monday: print the sheets and send them to the sites. Our staff are on a site only through a work order: its attendance sheet comes back signed by the PM, who enters it on the work order. Tier 2 workers can go on the site's week sheet.</p>
        </div>
        <div className="flex items-center gap-1 rounded-lg border bg-white px-1 dark:border-slate-700 dark:bg-slate-800">
          <button onClick={() => setWeek(addDays(week, -7))} aria-label="Week before" className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700"><ChevronLeft className="h-4 w-4" /></button>
          <span className="px-2 text-sm font-medium text-slate-700 dark:text-slate-200">{short(week)} – {short(addDays(week, 5))}</span>
          <button onClick={() => setWeek(addDays(week, 7))} aria-label="Week after" className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700"><ChevronRight className="h-4 w-4" /></button>
        </div>
      </div>

      <section className={`${card} overflow-hidden`}>
        <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
          <ClipboardSignature className="h-4 w-4 text-slate-400" />
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Our staff · work order attendance</h2>
          {jos.length > 0 && <Pill tone={signed === jos.length ? 'green' : signed ? 'amber' : 'red'}>{signed} of {jos.length} signed</Pill>}
          <button disabled={!jos.length || busy !== null} onClick={() => printJos(jos)} className="ml-auto inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50">
            <Printer className="h-4 w-4" /> {busy === 'all-jo' ? 'Preparing…' : `Print all ${jos.length || ''}`}
          </button>
        </header>
        {josLoading ? <p className="p-5 text-sm text-slate-500">Loading…</p>
          : josError ? <p className="p-5 text-sm text-red-600">{(josError as Error).message}</p>
          : jos.length === 0 ? <p className="p-5 text-sm text-slate-500">No site work order has our staff on its crew this week. Put them on the crew of the site's work order; until then their site days don't count.</p> : (
          <ul className="divide-y dark:divide-slate-700">
            {jos.map(j => (
              <li key={j.work_order_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-[999_1_240px]">
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{j.code ? `${j.code} · ` : ''}{j.title}</p>
                  <p className="text-xs text-slate-500">{j.project_name} · {j.pm_name ? `PM ${j.pm_name}` : 'No PM set'} · {j.staff_on_crew} of our staff on the crew</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {j.signed_at
                    ? <Pill tone={j.skipped ? 'amber' : 'green'} icon={CheckCircle2}>Signed {short(j.signed_at.slice(0, 10))}{j.signed_by_name ? ` · ${j.signed_by_name}` : ''}{j.skipped ? ` · ${j.skipped} skipped` : ''}</Pill>
                    : <Pill tone="slate">Not signed</Pill>}
                  <button disabled={busy !== null} onClick={() => printJos([j])} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200"><Printer className="h-3.5 w-3.5" /> {busy === j.work_order_id ? 'Preparing…' : 'Print'}</button>
                  <Link to={`/work-orders/${j.work_order_id}`} className="inline-flex items-center rounded-md bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white dark:bg-slate-600">{j.signed_at ? 'Open' : 'Sign the week'}</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={`${card} overflow-hidden`}>
        <header className="flex flex-wrap items-center gap-2 border-b px-4 py-3 dark:border-slate-700">
          <ClipboardList className="h-4 w-4 text-slate-400" />
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Tier 2 workers · site week sheet</h2>
          <span className="text-xs text-slate-500">Optional. If a site uses it, days not on the sheet aren't paid.</span>
          {sites.length > 0 && <>
            <Pill tone={printed === sites.length ? 'green' : 'amber'}>{printed} of {sites.length} printed</Pill>
            <Pill tone={back === sites.length ? 'green' : back ? 'amber' : 'slate'}>{back} of {sites.length} back</Pill>
          </>}
          <button disabled={!sites.length || busy !== null} onClick={() => print(sites)} className="ml-auto inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm font-medium text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200">
            <Printer className="h-4 w-4" /> {busy === 'all' ? 'Preparing…' : `Print all ${sites.length || ''}`}
          </button>
        </header>
        {isLoading ? <p className="p-5 text-sm text-slate-500">Loading…</p>
          : error ? <p className="p-5 text-sm text-red-600">{(error as Error).message}</p>
          : sites.length === 0 ? <p className="p-5 text-sm text-slate-500">No sites with people on them this week.</p> : (
          <ul className="divide-y dark:divide-slate-700">
            {sites.map(s => (
              <li key={s.project_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
                <div className="min-w-0 flex-[999_1_240px]">
                  <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{s.project_name}</p>
                  <p className="text-xs text-slate-500">{s.pm_name ? `PM ${s.pm_name}` : 'No PM set'}{s.days_entered ? ` · ${s.days_entered} day${s.days_entered === 1 ? '' : 's'} entered (${Number(s.casual_days)} casual days, ${s.staff_days} staff days)` : ' · nothing entered yet'}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {s.returned_at
                    ? <Pill tone="green" icon={CheckCircle2}>Back {short(s.returned_at.slice(0, 10))}{s.returned_by_name ? ` · ${s.returned_by_name}` : ''}</Pill>
                    : s.printed_at ? <Pill tone="amber">Printed, not back</Pill> : <Pill tone="slate">Not printed</Pill>}
                  <button disabled={busy !== null} onClick={() => print([s])} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200"><Printer className="h-3.5 w-3.5" /> Print</button>
                  {s.photo_path
                    ? <button onClick={() => view(s)} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"><Eye className="h-3.5 w-3.5" /> The sheet</button>
                    : <button disabled={busy !== null} onClick={() => { setPhotoFor(s); fileRef.current?.click() }} className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200"><Camera className="h-3.5 w-3.5" /> {busy === s.project_id ? 'Saving…' : 'Add the filled sheet'}</button>}
                  <Link to={`/labour/week-sheet?project=${s.project_id}&week=${week}`} className="inline-flex items-center rounded-md bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-white dark:bg-slate-600">Enter the week</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <input ref={fileRef} type="file" accept="image/*,application/pdf" capture="environment" className="hidden"
        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f) }} />
    </div>
  )
}
