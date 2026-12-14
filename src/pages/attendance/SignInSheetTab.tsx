import { useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Printer, Save, CheckCircle2, Info, Lock, RotateCcw, Users } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Segmented } from '@/components/shared/Segmented'
import { SheetPhotos } from '@/components/shared/SheetPhotos'
import {
  ATTENDANCE_KEYS, addisToday, daysBetween, ecMonthLabel, ecMonthOf, ecMonthRange, isSunday, lockFor, usualPlace, useAttendance, useAttendanceLocks,
  type AttendancePerson, type AttendanceRow, type AttendanceStatus, type PmStatus,
} from '@/lib/attendance'
import { useHolidays, useTeamLeave } from '@/lib/leave'
import { toEthiopian, ETHIOPIAN_MONTHS } from '@/lib/ethiopianCalendar'
import { COMPANY_NAME } from '@/lib/documentTheme'

type Group = 'all' | 'Office' | 'Work Shop' | 'Leather Workshop' | 'Site'
/** What the paper says for one half of the day. */
type Mark = '' | 'signed' | 'late' | 'absent' | 'field' | 'excused'
type Half = 'am' | 'pm'

const GROUP_CODE: Record<string, string> = { all: 'ALL', Office: 'OFF', 'Work Shop': 'WSH', 'Leather Workshop': 'LTH', Site: 'SIT' }
const MISSING: { value: Mark; label: string }[] = [
  { value: 'absent', label: 'Absent' }, { value: 'field', label: 'Out on work' }, { value: 'excused', label: 'Permission' },
]

interface Sheet {
  id: string; ref: string; group_name: string; week_start: string; kind: string; people: number | null
  printed_at: string | null; entered_at: string | null; approved_at: string | null; approved_by: string | null
  photo_paths: string[]
}

function iso(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const shift = (date: string, days: number) => { const d = new Date(date + 'T00:00:00'); d.setDate(d.getDate() + days); return iso(d) }
const ecLong = (d: string) => { const e = toEthiopian(d); return `${e.day} ${ETHIOPIAN_MONTHS[e.month - 1]} ${e.year}` }
function mondayOf(date: string) {
  const d = new Date(date + 'T00:00:00'); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d)
}
/** The weekly page's reference: group + Ethiopian date of its Monday. */
function weekRef(group: string, monday: string) {
  const e = toEthiopian(monday)
  return `SIGN-${GROUP_CODE[group] ?? 'GRP'}-W${e.year}${String(e.month).padStart(2, '0')}${String(e.day).padStart(2, '0')}`
}
function sheetRef(group: string, day: string) {
  const e = toEthiopian(day)
  return `SIGN-${GROUP_CODE[group] ?? 'GRP'}-${e.year}${String(e.month).padStart(2, '0')}${String(e.day).padStart(2, '0')}`
}

// A saved day, read back as the two marks on the paper.
function marksOf(r: AttendanceRow | undefined): { am: Mark; pm: Mark } {
  if (!r) return { am: '', pm: '' }
  const am: Mark = r.status === 'present' ? 'signed' : r.status === 'late' ? 'late' : r.status === 'half_day' ? 'absent' : r.status
  const pm: Mark = !r.pm_status ? '' : r.pm_status === 'present' ? 'signed' : r.pm_status
  return { am, pm }
}
// …and the marks written back as a day.
function dayOf(am: Mark, pm: Mark): { status: AttendanceStatus; pm_status: PmStatus | null } {
  const pmStatus: PmStatus | null = pm === '' ? null : pm === 'signed' ? 'present' : pm
  const cameAfterLunch = pm === 'signed' || pm === 'late'
  if (am === 'signed') return { status: 'present', pm_status: pmStatus }
  if (am === 'late') return { status: 'late', pm_status: pmStatus }
  if ((am === 'absent' || am === '') && cameAfterLunch) return { status: 'half_day', pm_status: pmStatus }
  return { status: (am || 'absent') as AttendanceStatus, pm_status: pmStatus }
}

/**
 * The daily sign-in sheet, kept on paper as always: people sign in the
 * morning and after lunch, and HR marks who was late. The signed pages are
 * photographed onto the day, HR marks each person from them, and approves
 * the day; each person's record then counts days, absences and late
 * mornings / afternoons, linked back to the page (593).
 */
export function SignInSheetTab({ people }: { people: AttendancePerson[] }) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const { role } = useAuth()
  const isHr = role === 'admin' || role === 'hr_officer'
  const today = addisToday()
  const [day, setDay] = useState(today)
  const [group, setGroup] = useState<Group>('all')
  const { data: rows = [] } = useAttendance(day, day)
  const { data: leave = [] } = useTeamLeave(day, day)
  const { data: holidays = [] } = useHolidays()
  const { data: locks = [] } = useAttendanceLocks()
  const holiday = holidays.find(h => h.holiday_date === day)?.name ?? null
  const ref = sheetRef(group, day)

  const { data: sheet = null } = useQuery({
    queryKey: ['sign-in-sheet', group, day],
    queryFn: async () => {
      const { data, error } = await supabase.from('attendance_sheets').select('*')
        .eq('kind', 'day').eq('group_name', group).eq('week_start', day).maybeSingle()
      if (error) throw error
      return data as Sheet | null
    },
  })
  const { data: approver } = useQuery({
    queryKey: ['user-name', sheet?.approved_by],
    enabled: !!sheet?.approved_by,
    queryFn: async () => (await supabase.rpc('ot_user_name', { p_user: sheet!.approved_by })).data as string | null,
  })

  const recordable = people.filter(p => p.can_record)
  const shown = recordable.filter(p => group === 'all' || p.staff_type === group)
  const groups: { value: Group; label: string }[] = [
    { value: 'all', label: 'All' },
    ...(['Office', 'Work Shop', 'Leather Workshop', 'Site'] as const).filter(g => recordable.some(p => p.staff_type === g))
      .map(g => ({ value: g as Group, label: g === 'Work Shop' ? 'Workshop' : g })),
  ]
  const saved = useMemo(() => new Map(rows.map(r => [r.staff_id, r])), [rows])
  const onLeave = (sid: string) => leave.some(l => l.staff_id === sid && l.status === 'approved' && day >= l.start_date && day <= l.end_date)

  const [typed, setTyped] = useState<Record<string, Mark>>({})
  useEffect(() => { setTyped({}) }, [day, group])
  const markOf = (sid: string, h: Half): Mark => typed[`${sid}|${h}`] ?? marksOf(saved.get(sid))[h]
  const set = (sid: string, h: Half, m: Mark) => setTyped(t => ({ ...t, [`${sid}|${h}`]: m }))

  const approved = !!sheet?.approved_at
  const locked = !!lockFor(day, locks)
  const editable = !locked && day <= today && (!approved || isHr)

  const changes = shown.filter(p => {
    const s = marksOf(saved.get(p.staff_id))
    const am = markOf(p.staff_id, 'am'), pm = markOf(p.staff_id, 'pm')
    return (am !== s.am || pm !== s.pm) && (am || pm)
  })
  const unmarked = shown.filter(p => !onLeave(p.staff_id) && !markOf(p.staff_id, 'am'))
  const counts = useMemo(() => {
    let inn = 0, lateAm = 0, latePm = 0, away = 0
    for (const p of shown) {
      const am = markOf(p.staff_id, 'am'), pm = markOf(p.staff_id, 'pm')
      if (am === 'signed' || am === 'late' || pm === 'signed' || pm === 'late') inn++
      if (am === 'late') lateAm++
      if (pm === 'late') latePm++
      if (am === 'absent' && pm !== 'signed' && pm !== 'late') away++
    }
    return { inn, lateAm, latePm, away }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed, shown, saved])

  function everyoneSigned() {
    const next: Record<string, Mark> = {}
    for (const p of shown) {
      if (onLeave(p.staff_id)) continue
      if (!markOf(p.staff_id, 'am')) next[`${p.staff_id}|am`] = 'signed'
      if (!markOf(p.staff_id, 'pm')) next[`${p.staff_id}|pm`] = 'signed'
    }
    setTyped(t => ({ ...t, ...next }))
  }

  async function ensureSheet(patch: Partial<Sheet> = {}): Promise<Sheet | null> {
    if (sheet) {
      if (Object.keys(patch).length) {
        const { error } = await supabase.from('attendance_sheets').update(patch).eq('id', sheet.id)
        if (error) { toast(error.message, 'error'); return null }
      }
      qc.invalidateQueries({ queryKey: ['sign-in-sheet', group, day] })
      return { ...sheet, ...patch }
    }
    const { data, error } = await supabase.from('attendance_sheets')
      .insert([{ ref, kind: 'day', group_name: group, week_start: day, people: shown.length, ...patch }]).select().single()
    if (error) { toast(error.message, 'error'); return null }
    qc.invalidateQueries({ queryKey: ['sign-in-sheet', group, day] })
    return data as Sheet
  }

  const [saving, setSaving] = useState(false)
  async function save() {
    if (!changes.length) return
    const s = await ensureSheet()
    if (!s) return
    setSaving(true)
    const why = `Sign-in sheet ${ref}`
    let failed = 0
    const inserts = changes.filter(p => !saved.get(p.staff_id)).map(p => ({
      staff_id: p.staff_id, work_date: day, ...dayOf(markOf(p.staff_id, 'am'), markOf(p.staff_id, 'pm')),
      place: usualPlace(p.staff_type), from_paper: true, source: 'register', sheet_id: s.id, change_reason: why,
    }))
    if (inserts.length) {
      const { error } = await supabase.from('staff_attendance').insert(inserts)
      if (error) { failed += inserts.length; toast(error.message, 'error') }
    }
    const updates = changes.filter(p => saved.get(p.staff_id))
    for (let i = 0; i < updates.length; i += 8) {
      const res = await Promise.all(updates.slice(i, i + 8).map(p => supabase.from('staff_attendance')
        .update({ ...dayOf(markOf(p.staff_id, 'am'), markOf(p.staff_id, 'pm')), from_paper: true, sheet_id: s.id, change_reason: why })
        .eq('id', saved.get(p.staff_id)!.id)))
      for (const r of res) if (r.error) { failed++; toast(r.error.message, 'error') }
    }
    for (const k of ATTENDANCE_KEYS) qc.invalidateQueries({ queryKey: k })
    if (!failed) {
      await ensureSheet({ entered_at: new Date().toISOString(), people: shown.length })
      setTyped({})
      toast(`${changes.length} ${changes.length === 1 ? 'person' : 'people'} saved from ${ref}`, 'success')
    }
    setSaving(false)
  }

  async function approve(on: boolean) {
    if (!sheet) return
    const { error } = on
      ? await supabase.rpc('approve_attendance_sheet', { p_sheet: sheet.id, p_note: null })
      : await supabase.rpc('unapprove_attendance_sheet', { p_sheet: sheet.id })
    if (error) { toast(error.message, 'error'); return }
    toast(on ? `${ref} approved: it's on each person's record` : `${ref} reopened`, 'success')
    qc.invalidateQueries({ queryKey: ['sign-in-sheet', group, day] })
  }

  // Power cuts: the whole Ethiopian month printed ahead, one sheet a working
  // day (Sundays left out). Each day is still uploaded and marked on the day.
  const month = useMemo(() => ecMonthRange(ecMonthOf(day)), [day])
  const { data: monthLeave = [] } = useTeamLeave(month.start, month.end)
  // The week on one page: Monday–Saturday, a signature box for the morning
  // and after lunch of each day, with HR's late box in its corner.
  const monday = mondayOf(day)
  const weekDays = useMemo(() => daysBetween(monday, shift(monday, 5)), [monday])
  const { data: weekLeave = [] } = useTeamLeave(monday, weekDays[5])
  function printWeek() {
    const w = window.open('', '_blank')
    if (!w) { toast('Allow pop-ups to print the week', 'error'); return }
    const label = groups.find(g => g.value === group)?.label ?? 'All'
    const leaveOn = (sid: string, d: string) => weekLeave.some(l => l.staff_id === sid && l.status === 'approved' && d >= l.start_date && d <= l.end_date)
    w.document.write(weekSheetHtml(shown, weekDays, label, weekRef(group, monday), leaveOn, d => holidays.find(h => h.holiday_date === d)?.name ?? null))
    w.document.close(); w.focus()
    setTimeout(() => w.print(), 500)
  }

  // A weekly page is photographed once: put its photos on every day of the
  // week that has come (each day is still marked and approved on its own).
  const [copying, setCopying] = useState(false)
  async function photosToWeek() {
    if (!sheet?.photo_paths.length) return
    setCopying(true)
    const targets = weekDays.filter(d => d !== day && d <= today)
    const { data: existing, error } = await supabase.from('attendance_sheets').select('id, week_start, photo_paths, approved_at')
      .eq('kind', 'day').eq('group_name', group).in('week_start', targets)
    if (error) { toast(error.message, 'error'); setCopying(false); return }
    let done = 0, skipped = 0
    for (const d of targets) {
      const ex = (existing ?? []).find(x => x.week_start === d) as { id: string; photo_paths: string[]; approved_at: string | null } | undefined
      if (ex?.approved_at && !isHr) { skipped++; continue }
      const paths = [...new Set([...(ex?.photo_paths ?? []), ...sheet.photo_paths])]
      const { error: e } = ex
        ? await supabase.from('attendance_sheets').update({ photo_paths: paths }).eq('id', ex.id)
        : await supabase.from('attendance_sheets').insert([{ ref: sheetRef(group, d), kind: 'day', group_name: group, week_start: d, people: shown.length, photo_paths: paths, printed_at: null }])
      if (e) toast(`${d}: ${e.message}`, 'error'); else done++
    }
    for (const d of targets) qc.invalidateQueries({ queryKey: ['sign-in-sheet', group, d] })
    toast(`The photo is on ${done} more day${done === 1 ? '' : 's'} of this week${skipped ? ` (${skipped} already approved, left as they are)` : ''}`, done ? 'success' : 'info')
    setCopying(false)
  }

  // Printed as weekly pages (a week to a page, Sundays left out), which
  // takes a fraction of the paper of a sheet a day.
  function printMonth() {
    const w = window.open('', '_blank')
    if (!w) { toast('Allow pop-ups to print the month', 'error'); return }
    const label = groups.find(g => g.value === group)?.label ?? 'All'
    const workDays = daysBetween(month.start, month.end).filter(d => !isSunday(d))
    const weeks = new Map<string, string[]>()
    for (const d of workDays) { const m = mondayOf(d); weeks.set(m, [...(weeks.get(m) ?? []), d]) }
    const leaveOn = (sid: string, d: string) => monthLeave.some(l => l.staff_id === sid && l.status === 'approved' && d >= l.start_date && d <= l.end_date)
    const holidayOn = (d: string) => holidays.find(h => h.holiday_date === d)?.name ?? null
    const sections = [...weeks].map(([m, days]) => weekSections(shown, days, label, weekRef(group, m), leaveOn, holidayOn)).join('')
    w.document.write(weekDoc(`Sign-in sheets ${ecMonthLabel(ecMonthOf(day))}`, sections))
    w.document.close(); w.focus()
    setTimeout(() => w.print(), 600)
  }

  function print() {
    const w = window.open('', '_blank')
    if (!w) { toast('Allow pop-ups to print the sheet', 'error'); return }
    w.document.write(sheetHtml(shown.filter(p => !onLeave(p.staff_id)), shown.filter(p => onLeave(p.staff_id)), day, groups.find(g => g.value === group)?.label ?? 'All', ref, holiday))
    w.document.close(); w.focus()
    setTimeout(() => w.print(), 400)
    if (!sheet) void ensureSheet({ printed_at: new Date().toISOString() })
  }

  const chip = (on: boolean, tone: string) => `rounded px-2 py-1 text-[11px] font-semibold transition ${on ? tone : 'border border-slate-200 text-slate-400 hover:text-slate-700 dark:border-slate-600 dark:hover:text-slate-200'}`

  return (
    <div className="space-y-3">
      <div className="flex gap-2 rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900 dark:border-sky-900/50 dark:bg-sky-900/20 dark:text-sky-200">
        <Info className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          <b>Same paper as always.</b> Print the day's sheet; everyone signs when they come in and again after lunch, and HR writes <b>L</b> in the late box for whoever came late.
          Then photograph the signed pages onto the day, mark each person here from the paper, and approve. Each person's record counts their days, absences and how many times they were late.
          {' '}<b>Weekly sheet:</b> one page for Monday to Saturday; photograph it and put the photo on the whole week in one go.
          {' '}<b>Power cuts:</b> print the whole month ahead, a week to a page; each day's sheet is uploaded and marked on that day or after, never before.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1">
          <button aria-label="Previous day" onClick={() => setDay(d => shift(d, -1))} className="rounded-md border p-1.5 text-slate-500 dark:border-slate-600"><ChevronLeft className="h-4 w-4" /></button>
          <div className="min-w-[11rem] text-center">
            <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{new Date(day + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })}</p>
            <p className="text-[11px] text-slate-400">{ecLong(day)} E.C.{holiday ? ` · ${holiday}` : ''}{isSunday(day) ? ' · Sunday' : ''}</p>
          </div>
          <button aria-label="Next day" disabled={day >= today} onClick={() => setDay(d => shift(d, 1))} className="rounded-md border p-1.5 text-slate-500 disabled:opacity-40 dark:border-slate-600"><ChevronRight className="h-4 w-4" /></button>
        </div>
        <Segmented value={group} onChange={setGroup} size="sm" ariaLabel="Where they work" options={groups} />
        <button onClick={print} className="ml-auto inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200">
          <Printer className="h-3.5 w-3.5" /> Print the day's sheet
        </button>
        <button onClick={printWeek} title="One page for the whole week, Monday to Saturday: each person signs in that day's column, morning and after lunch."
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200">
          <Printer className="h-3.5 w-3.5" /> Print the week
        </button>
        <button onClick={printMonth} title="For power cuts: the whole month printed ahead, a week to a page. Each day is uploaded and marked on the day or after."
          className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200">
          <Printer className="h-3.5 w-3.5" /> Print the month ({ecMonthLabel(ecMonthOf(day))})
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-white px-4 py-2.5 text-xs shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <span className="font-semibold text-slate-700 dark:text-slate-200">{ref}</span>
        <span className={approved ? 'text-emerald-600' : sheet?.entered_at ? 'text-sky-600' : 'text-slate-400'}>
          {approved ? <><CheckCircle2 className="-mt-0.5 mr-1 inline h-3.5 w-3.5" />Approved by HR{approver ? ` (${approver})` : ''}</>
            : sheet?.entered_at ? 'Marked, waiting for HR to approve' : sheet?.printed_at ? 'Printed, not marked yet' : 'Not printed yet'}
        </span>
        <SheetPhotos paths={sheet?.photo_paths ?? []} folder="attendance-sheets" name={ref} canAdd={!approved || isHr}
          onAdded={async all => { await ensureSheet({ photo_paths: all }) }} />
        {!!sheet?.photo_paths.length && (!approved || isHr) && weekDays.some(d => d !== day && d <= today) && (
          <button onClick={photosToWeek} disabled={copying} title="A weekly sheet? Put this photo on the other days of the week that have come, so each can be marked from it."
            className="text-xs text-blue-600 hover:underline disabled:opacity-50">{copying ? 'Adding…' : 'Weekly sheet: use for the whole week'}</button>
        )}
        {isHr && sheet?.entered_at && (
          approved
            ? <button onClick={() => approve(false)} className="ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs text-slate-600 dark:border-slate-600 dark:text-slate-300"><RotateCcw className="h-3.5 w-3.5" /> Reopen</button>
            : <button onClick={() => approve(true)} disabled={changes.length > 0 || !sheet.photo_paths.length}
                title={!sheet.photo_paths.length ? 'Add the photo of the signed sheet first' : changes.length ? 'Save the marks first' : ''}
                className="ml-auto inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1 text-xs font-semibold text-white disabled:opacity-40"><CheckCircle2 className="h-3.5 w-3.5" /> Approve the day</button>
        )}
      </div>

      {locked && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300"><Lock className="-mt-0.5 mr-1 inline h-3.5 w-3.5" />This day is in a locked period.</p>}
      {approved && !isHr && <p className="rounded-md bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300">HR has approved this day. Ask HR for any change.</p>}

      <div className="overflow-x-auto rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="flex flex-wrap items-center gap-3 border-b px-4 py-2 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
          <span><b className="text-slate-700 dark:text-slate-200">{counts.inn}</b> in</span>
          <span><b className="text-amber-600">{counts.lateAm}</b> late in the morning</span>
          <span><b className="text-amber-600">{counts.latePm}</b> late after lunch</span>
          <span><b className="text-red-600">{counts.away}</b> absent</span>
          {editable && unmarked.length > 0 && (
            <button onClick={everyoneSigned} className="ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300">
              <Users className="h-3.5 w-3.5" /> Everyone else signed both
            </button>
          )}
        </div>
        <table className="min-w-full text-sm">
          <thead className="text-xs text-slate-500 dark:text-slate-400">
            <tr className="border-b dark:border-slate-700">
              <th className="px-4 py-2 text-left font-medium">#  Name</th>
              <th className="px-2 py-2 text-left font-medium">Morning</th>
              <th className="px-2 py-2 text-left font-medium">After lunch</th>
            </tr>
          </thead>
          <tbody className="divide-y dark:divide-slate-700/60">
            {shown.map((p, i) => {
              const leaveDay = onLeave(p.staff_id) && !markOf(p.staff_id, 'am')
              return (
                <tr key={p.staff_id}>
                  <td className="px-4 py-1.5">
                    <span className="mr-1.5 tabular-nums text-slate-400">{i + 1}</span>
                    <span className="font-medium text-slate-700 dark:text-slate-200">{p.employee_name}</span>
                    {p.role && <span className="ml-1.5 text-xs text-slate-400">{p.role}</span>}
                  </td>
                  {leaveDay ? (
                    <td colSpan={2} className="px-2 py-1.5 text-xs text-sky-600">On approved leave</td>
                  ) : (['am', 'pm'] as Half[]).map(h => {
                    const m = markOf(p.staff_id, h)
                    const missing = m === 'absent' || m === 'field' || m === 'excused'
                    return (
                      <td key={h} className="px-2 py-1.5">
                        <div className="flex items-center gap-1">
                          <button disabled={!editable} onClick={() => set(p.staff_id, h, 'signed')} className={chip(m === 'signed', 'bg-emerald-600 text-white')}>Signed</button>
                          <button disabled={!editable} onClick={() => set(p.staff_id, h, 'late')} className={chip(m === 'late', 'bg-amber-500 text-white')}>Late</button>
                          <button disabled={!editable} onClick={() => set(p.staff_id, h, missing ? m : 'absent')} className={chip(missing, 'bg-red-600 text-white')}>Not signed</button>
                          {missing && (
                            <select disabled={!editable} value={m} onChange={e => set(p.staff_id, h, e.target.value as Mark)}
                              className="rounded border px-1 py-0.5 text-[11px] dark:border-slate-600 dark:bg-slate-900 dark:text-slate-200">
                              {MISSING.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </select>
                          )}
                        </div>
                      </td>
                    )
                  })}
                </tr>
              )
            })}
            {shown.length === 0 && <tr><td colSpan={3} className="py-10 text-center text-sm text-slate-400">Nobody you can record</td></tr>}
          </tbody>
        </table>
      </div>

      {editable && (
        <div className="sticky bottom-3 z-10 flex flex-col gap-2 rounded-xl border bg-white/95 px-4 py-2.5 shadow-lg backdrop-blur sm:flex-row sm:items-center dark:border-slate-700 dark:bg-slate-800/95">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            <b className="tabular-nums">{changes.length}</b> {changes.length === 1 ? 'person' : 'people'} to save
            {unmarked.length > 0 && <span className="ml-2 text-amber-600">· {unmarked.length} not marked yet</span>}
          </p>
          <div className="flex gap-2 sm:ml-auto">
            <button onClick={() => setTyped({})} disabled={!changes.length} className="rounded-md border px-3 py-1.5 text-xs text-slate-600 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300">Clear</button>
            <button onClick={save} disabled={saving || !changes.length} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50">
              <Save className="h-3.5 w-3.5" /> {saving ? 'Saving…' : 'Save from the sheet'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}

// The printed sheet: portrait, 28 names a page, a signature and a late box
// for each half of the day, and a line for HR.
function sheetHtml(people: AttendancePerson[], away: AttendancePerson[], day: string, group: string, ref: string, holiday: string | null) {
  return sheetDoc(ref, daySections(people, away, day, group, ref, holiday))
}

function daySections(people: AttendancePerson[], away: AttendancePerson[], day: string, group: string, ref: string, holiday: string | null) {
  const per = 28
  const pages: AttendancePerson[][] = []
  for (let i = 0; i < Math.max(people.length, 1); i += per) pages.push(people.slice(i, i + per))
  const dt = new Date(day + 'T00:00:00')
  const when = `${dt.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} · ${ecLong(day)} E.C.${holiday ? ' · ' + esc(holiday) : ''}`
  const page = (list: AttendancePerson[], start: number, n: number) => `
    <section>
      <header>
        <div><b>${COMPANY_NAME}</b><br>Daily sign-in sheet · ${esc(group)}</div>
        <div class="right"><b>${esc(ref)}</b><br>${when}<br>Page ${n} of ${pages.length}</div>
      </header>
      <table>
        <thead>
          <tr><th rowspan="2" class="num">#</th><th rowspan="2" class="name">Name</th><th colspan="2">Morning</th><th colspan="2">After lunch</th><th rowspan="2" class="rem">Remark</th></tr>
          <tr><th class="sig">Signature</th><th class="late">Late<br><span>(HR)</span></th><th class="sig">Signature</th><th class="late">Late<br><span>(HR)</span></th></tr>
        </thead>
        <tbody>
          ${list.map((p, i) => `<tr><td class="num">${start + i + 1}</td><td class="name">${esc(p.employee_name)}<span>${esc(p.role ?? '')}</span></td><td></td><td></td><td></td><td></td><td></td></tr>`).join('')}
          ${n === pages.length ? Array.from({ length: 3 }).map(() => '<tr><td class="num"></td><td class="name"><span>Not on the list</span></td><td></td><td></td><td></td><td></td><td></td></tr>').join('') : ''}
        </tbody>
      </table>
      ${n === pages.length && away.length ? `<p class="away">On approved leave today: ${away.map(p => esc(p.employee_name)).join(', ')}</p>` : ''}
      <footer>
        <span>Sign in your own hand when you arrive and again after lunch. HR writes <b>L</b> in the late box.</span>
        <span>Checked by HR: ____________________ Signature: __________</span>
      </footer>
    </section>`
  return pages.map((l, i) => page(l, i * per, i + 1)).join('')
}

function sheetDoc(title: string, sections: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font-family: Arial, "Noto Sans Ethiopic", sans-serif; color: #111; margin: 0; }
    section { page-break-after: always; }
    header { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 6px; }
    .right { text-align: right; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #555; font-size: 10px; height: 29px; padding: 1px 4px; }
    thead th { height: auto; padding: 3px; } th span { font-weight: normal; font-size: 8px; color: #555; }
    .num { width: 20px; text-align: center; } .name { width: 150px; text-align: left; }
    .sig { width: 105px; } .late { width: 34px; } .rem { width: 90px; }
    td.name span { display: block; font-size: 8px; color: #666; }
    .away { font-size: 9px; color: #444; margin: 6px 0 0; }
    footer { display: flex; justify-content: space-between; font-size: 9px; margin-top: 8px; }
  </style></head><body>${sections}</body></html>`
}

/**
 * The weekly page (landscape): one row per person, a column per day
 * (Monday–Saturday), each split into a morning and an after-lunch signature
 * box with a small corner box where HR writes L. Approved leave and holidays
 * are shaded in.
 */
function weekSheetHtml(people: AttendancePerson[], days: string[], group: string, ref: string,
  leaveOn: (staffId: string, day: string) => boolean, holidayOn: (day: string) => string | null) {
  return weekDoc(ref, weekSections(people, days, group, ref, leaveOn, holidayOn))
}

function weekSections(people: AttendancePerson[], days: string[], group: string, ref: string,
  leaveOn: (staffId: string, day: string) => boolean, holidayOn: (day: string) => string | null) {
  const per = 18
  const pages: AttendancePerson[][] = []
  for (let i = 0; i < Math.max(people.length, 1); i += per) pages.push(people.slice(i, i + per))
  const first = new Date(days[0] + 'T00:00:00'), last = new Date(days[days.length - 1] + 'T00:00:00')
  const span = `${first.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${last.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} · ${ecLong(days[0])} – ${ecLong(days[days.length - 1])} E.C.`
  const dayHead = days.map(d => {
    const dt = new Date(d + 'T00:00:00'), e = toEthiopian(d), hol = holidayOn(d)
    return `<th colspan="2" class="st${hol ? ' hol' : ''}">${dt.toLocaleDateString('en-GB', { weekday: 'long' })}<br><span>${dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} · ${e.day} ${ETHIOPIAN_MONTHS[e.month - 1].slice(0, 4)}${hol ? `<br><b>${esc(hol)}</b>` : ''}</span></th>`
  }).join('')
  const halves = days.map(d => `<th class="h st${holidayOn(d) ? ' hol' : ''}">Morning</th><th class="h${holidayOn(d) ? ' hol' : ''}">After lunch</th>`).join('')
  const row = (p: AttendancePerson | null, n: number) => `<tr><td class="num">${p ? n : ''}</td><td class="name">${p ? `${esc(p.employee_name)}<span>${esc(p.role ?? '')}</span>` : '<span>Not on the list</span>'}</td>${days.map(d =>
    p && leaveOn(p.staff_id, d) ? '<td colspan="2" class="leave st">Leave</td>' : `<td class="s st${holidayOn(d) ? ' hol' : ''}"></td><td class="s${holidayOn(d) ? ' hol' : ''}"></td>`).join('')}</tr>`
  const page = (list: AttendancePerson[], start: number, n: number) => `
    <section>
      <header>
        <div><b>${COMPANY_NAME}</b><br><span class="t">Weekly sign-in sheet · ${esc(group)}</span></div>
        <div class="right"><b>${esc(ref)}</b><br>${span}<br>Page ${n} of ${pages.length}</div>
      </header>
      <table>
        <thead><tr><th rowspan="2" class="num">#</th><th rowspan="2" class="name">Name</th>${dayHead}</tr><tr>${halves}</tr></thead>
        <tbody>${list.map((p, i) => row(p, start + i + 1)).join('')}${n === pages.length && list.length <= per - 2 ? row(null, 0) + row(null, 0) : ''}</tbody>
      </table>
      <footer>
        <span>Sign in your own hand in today's column when you arrive and again after lunch. HR writes <b>L</b> in the small corner box for anyone late.</span>
        <span>Checked by HR: ____________________ Signature: __________</span>
      </footer>
    </section>`
  return pages.map((l, i) => page(l, i * per, i + 1)).join('')
}

function weekDoc(title: string, sections: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
  <style>
    @page { size: A4 landscape; margin: 8mm; }
    body { font-family: Arial, "Noto Sans Ethiopic", sans-serif; color: #111; margin: 0; }
    section { page-break-after: always; }
    header { display: flex; justify-content: space-between; font-size: 10px; margin-bottom: 5px; }
    header .t { font-size: 13px; font-weight: bold; } .right { text-align: right; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #555; font-size: 9px; padding: 1px 3px; }
    thead th { padding: 2px; font-size: 9.5px; } th span { font-weight: normal; font-size: 8px; color: #444; }
    th.h { font-size: 7.5px; font-weight: normal; color: #333; }
    .st { border-left: 1.8px solid #111; }
    .num { width: 6mm; text-align: center; } .name { width: 42mm; text-align: left; }
    td { height: 8.3mm; } td.name span { display: block; font-size: 7.5px; color: #666; }
    td.s { position: relative; }
    td.s::after { content: ''; position: absolute; top: 1px; right: 1px; width: 3.2mm; height: 3.2mm; border: .6px solid #888; }
    .hol { background: #eee; } .leave { background: #f1f1f1; color: #666; text-align: center; font-size: 8px; font-style: italic; }
    footer { display: flex; justify-content: space-between; font-size: 8.5px; margin-top: 5px; }
  </style></head><body>${sections}</body></html>`
}
