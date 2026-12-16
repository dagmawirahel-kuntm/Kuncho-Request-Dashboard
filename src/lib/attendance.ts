import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { toEthiopian, toGregorian, ecMonthLength, ETHIOPIAN_MONTHS } from '@/lib/ethiopianCalendar'

// Daily staff attendance (migration 400). One row per person per day;
// leave, Sundays and public holidays aren't stored — they come from
// leave_requests and calendar_holidays and are shown alongside.

export type AttendanceStatus = 'present' | 'late' | 'half_day' | 'field' | 'excused' | 'absent'

export interface StatusInfo {
  value: AttendanceStatus
  label: string
  code: string
  // How much of a working day it counts as.
  worked: number
  hint: string
  chip: string
  cell: string
}

export const STATUSES: StatusInfo[] = [
  { value: 'present', label: 'Present', code: 'P', worked: 1, hint: 'Came in on time',
    chip: 'bg-emerald-600 text-white', cell: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' },
  { value: 'late', label: 'Late', code: 'L', worked: 1, hint: 'Came in after the start time',
    chip: 'bg-amber-500 text-white', cell: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' },
  { value: 'half_day', label: 'Half day', code: '½', worked: 0.5, hint: 'Worked half the day',
    chip: 'bg-sky-600 text-white', cell: 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200' },
  { value: 'field', label: 'Out on work', code: 'F', worked: 1, hint: 'Working away — client, supplier, another site',
    chip: 'bg-violet-600 text-white', cell: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200' },
  { value: 'excused', label: 'Excused', code: 'E', worked: 0, hint: 'Away with permission, not on leave',
    chip: 'bg-slate-500 text-white', cell: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200' },
  { value: 'absent', label: 'Absent', code: 'A', worked: 0, hint: 'Did not come, no permission',
    chip: 'bg-red-600 text-white', cell: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200' },
]
export const STATUS: Record<string, StatusInfo> = Object.fromEntries(STATUSES.map(s => [s.value, s]))

// The after-lunch roll-call (migration 401). Half day doesn't apply —
// it is already a half.
export type PmStatus = 'present' | 'late' | 'field' | 'excused' | 'absent'
export const PM_STATUSES: (StatusInfo & { value: PmStatus })[] = [
  { ...STATUS.present, value: 'present', label: 'Back', hint: 'Back from lunch on time' },
  { ...STATUS.late, value: 'late', label: 'Back late', hint: 'Back after lunch ended' },
  { ...STATUS.field, value: 'field' },
  { ...STATUS.excused, value: 'excused', hint: 'Left with permission' },
  { ...STATUS.absent, value: 'absent', label: "Didn't come back", hint: 'Left without permission' },
]
export const PM_STATUS: Record<string, StatusInfo> = Object.fromEntries(PM_STATUSES.map(s => [s.value, s]))

/**
 * How much of a working day a record counts as. Until the after-lunch
 * roll-call is taken the morning mark decides the whole day; once it
 * is, each half counts half.
 */
export function dayCredit(r: Pick<AttendanceRow, 'status' | 'pm_status'>) {
  if (!r.pm_status) return STATUS[r.status]?.worked ?? 0
  const am = r.status === 'half_day' ? 0.5 : (STATUS[r.status]?.worked ?? 0) > 0 ? 0.5 : 0
  const pm = (PM_STATUS[r.pm_status]?.worked ?? 0) > 0 ? 0.5 : 0
  return r.status === 'half_day' ? Math.max(am, pm) : am + pm
}

export const PLACES = [
  { value: 'office', label: 'Office' },
  { value: 'workshop', label: 'Workshop' },
  { value: 'leather_workshop', label: 'Leather workshop' },
  { value: 'site', label: 'Site' },
  { value: 'field', label: 'Out' },
] as const
export const PLACE_LABEL: Record<string, string> = Object.fromEntries(PLACES.map(p => [p.value, p.label]))

// How a time was recorded on Telegram (migration 438): the person scanned the
// place's QR poster, checked in from the bot's menu, or whoever minds the gate
// tapped them in. Empty means typed in Kuncho.
export type Via = 'qr' | 'bot' | 'gate'
export const VIA_LABEL: Record<Via, string> = { qr: 'Scanned the QR', bot: 'On Telegram', gate: 'Tapped in at the gate' }

/** '40 m' / '1.2 km'. */
export function distLabel(m: number | null | undefined) {
  if (m == null) return ''
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${m} m`
}

// Marked automatically on a check-in made on Telegram (migration 439): a point
// picked on the map instead of read from the phone's GPS, or exactly the same
// spot as someone else's within three minutes — one phone used for both?
export interface AttendanceHint { k: 'map' | 'pair'; part: 'in' | 'pm' | 'out'; with?: string; secs?: number }
const PART: Record<AttendanceHint['part'], string> = { in: '', pm: ' (back from lunch)', out: ' (leaving)' }

export function hintText(h: AttendanceHint, staffNames?: Map<string, string>) {
  return h.k === 'map'
    ? `Picked on the map, not the phone's GPS${PART[h.part]}`
    : `Same spot as ${staffNames?.get(h.with ?? '') ?? 'someone else'}, ${h.secs ?? 0} s apart — one phone for both?${PART[h.part]}`
}

/** A day the supervisor or the checks say needs a look. */
export function needsLook(r: Pick<AttendanceRow, 'seen' | 'hints'> | undefined) {
  return !!r && (r.seen === false || (r.hints ?? []).length > 0)
}

/** A log entry made on Telegram rather than by someone in Kuncho. */
export function byTelegram(h: AttendanceLogRow) {
  const o = h.old_row ?? {}, n = h.new_row ?? {}
  if (h.action === 'insert') return !!n.in_via
  return (['in_via', 'pm_via', 'out_via', 'seen', 'hints'] as const)
    .some(k => JSON.stringify(o[k] ?? null) !== JSON.stringify(n[k] ?? null))
}

/** staff.staff_type (where they normally work) → the usual place. */
export function usualPlace(staffType: string | null | undefined): string | null {
  switch (staffType) {
    case 'Office': return 'office'
    case 'Work Shop': return 'workshop'
    case 'Leather Workshop': return 'leather_workshop'
    case 'Site': return 'site'
    case 'Field': return 'field'
    default: return null
  }
}

export interface AttendanceRow {
  id: string
  staff_id: string
  work_date: string
  status: AttendanceStatus
  check_in_at: string | null
  check_out_at: string | null
  place: string | null
  project_id: string | null
  /** Set when a PM recorded the day on a site (601): which halves, and by whom. */
  site_info?: { am?: boolean; pm?: boolean; by?: string } | null
  note: string | null
  source: 'self' | 'register'
  pm_status: PmStatus | null
  pm_at: string | null
  pm_recorded_by: string | null
  pm_recorded_at: string | null
  from_paper: boolean
  in_lat: number | null
  in_lng: number | null
  out_lat: number | null
  out_lng: number | null
  /** Migration 438: how each part of the day was recorded, and how far from the place. */
  in_via: Via | null
  in_dist_m: number | null
  in_by_staff: string | null
  pm_via: Via | null
  pm_dist_m: number | null
  out_via: Via | null
  out_dist_m: number | null
  out_by_staff: string | null
  /** Migration 439: how sure the phone was of where it was (empty: picked on the map). */
  in_acc_m: number | null
  pm_acc_m: number | null
  out_acc_m: number | null
  pm_lat: number | null
  pm_lng: number | null
  /** What to look at, and the supervisor's check (true here, false not here). */
  hints: AttendanceHint[]
  seen: boolean | null
  seen_by_staff: string | null
  seen_at: string | null
  recorded_by: string | null
  recorded_at: string
  updated_by: string | null
  updated_at: string | null
}

export interface AttendancePerson {
  staff_id: string
  employee_name: string
  role: string | null
  staff_type: string | null
  department_id: string | null
  department_name: string | null
  reports_to_id: string | null
  can_record: boolean
  is_me: boolean
}

export interface AttendanceLogRow {
  id: number
  attendance_id: string | null
  staff_id: string | null
  work_date: string | null
  action: 'insert' | 'update' | 'delete' | 'lock' | 'unlock'
  old_row: Partial<AttendanceRow> & { label?: string; start_date?: string; end_date?: string } | null
  new_row: Partial<AttendanceRow> & { label?: string; start_date?: string; end_date?: string } | null
  reason: string | null
  changed_by: string | null
  changed_at: string
}

export interface AttendanceLock { id: string; start_date: string; end_date: string; label: string; locked_by: string | null; locked_at: string }
export interface AttendanceSettings {
  day_starts: string; late_after_minutes: number; day_ends: string; lunch_ends: string
  /** Migration 439: when supervisors are asked who's really there; null is off. */
  check_at: string | null
}

// ── Time ─────────────────────────────────────────────────────────────
// Everything is shown in Addis Ababa time (UTC+3, no daylight saving).
const ADDIS_MS = 3 * 3600 * 1000

export function addisToday() {
  return new Date(Date.now() + ADDIS_MS).toISOString().slice(0, 10)
}

/** '08:42' for a stored timestamp. */
export function addisTime(ts: string | null | undefined) {
  if (!ts) return ''
  return new Date(new Date(ts).getTime() + ADDIS_MS).toISOString().slice(11, 16)
}

/** '1 Oct, 08:42' in Addis time, whatever the browser's zone. */
export function addisDateTime(ts: string | null | undefined, withYear = false) {
  if (!ts) return ''
  return new Date(ts).toLocaleString('en-GB', { timeZone: 'Africa/Addis_Ababa', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' })
}

/** A typed '08:42' on a given day → timestamp to store. */
export function addisTimestamp(date: string, hhmm: string) {
  return hhmm ? `${date}T${hhmm}:00+03:00` : null
}

export function hoursWorked(r: Pick<AttendanceRow, 'check_in_at' | 'check_out_at'>) {
  if (!r.check_in_at || !r.check_out_at) return null
  return Math.max(0, (new Date(r.check_out_at).getTime() - new Date(r.check_in_at).getTime()) / 3600000)
}

export function fmtHours(h: number | null) {
  if (h == null) return ''
  const m = Math.round(h * 60)
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

// ── Ethiopian months (payroll runs on them) ──────────────────────────
function iso(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export interface EcMonth { year: number; month: number }

export function ecMonthOf(isoDate: string): EcMonth {
  const e = toEthiopian(isoDate)
  return { year: e.year, month: e.month }
}

export function ecMonthRange(m: EcMonth) {
  return { start: iso(toGregorian(m.year, m.month, 1)), end: iso(toGregorian(m.year, m.month, ecMonthLength(m.year, m.month))) }
}

export function ecMonthLabel(m: EcMonth) {
  return `${ETHIOPIAN_MONTHS[m.month - 1]} ${m.year}`
}

export function shiftEcMonth(m: EcMonth, by: number): EcMonth {
  let { year, month } = m
  month += by
  while (month > 13) { month -= 13; year++ }
  while (month < 1) { month += 13; year-- }
  return { year, month }
}

export function daysBetween(start: string, end: string) {
  const out: string[] = []
  const d = new Date(start + 'T00:00:00')
  const last = new Date(end + 'T00:00:00')
  while (d <= last) { out.push(iso(d)); d.setDate(d.getDate() + 1) }
  return out
}

export function isSunday(isoDate: string) {
  return new Date(isoDate + 'T00:00:00').getDay() === 0
}

/**
 * Working days in a row checked in on time (present, or out on work),
 * counting back from today. Sundays, public holidays, approved leave and
 * excused days are stepped over, not counted and not breaking it. Today
 * still blank doesn't break it either — the day isn't over. Anything else
 * (late, half day, absent, a working day with nothing recorded) ends it.
 */
export function onTimeStreak(
  rows: Pick<AttendanceRow, 'work_date' | 'status'>[],
  today: string,
  isOff: (date: string) => boolean,
  from: string,
) {
  const byDate = new Map(rows.map(r => [r.work_date, r.status]))
  let n = 0
  for (const d of daysBetween(from, today).reverse()) {
    const status = byDate.get(d)
    if (status === 'present' || status === 'field') { n++; continue }
    if (status === 'excused' || (!status && (isOff(d) || d === today))) continue
    break
  }
  return n
}

// ── Data ─────────────────────────────────────────────────────────────
export function useAttendancePeople() {
  return useQuery({
    queryKey: ['attendance-people'],
    staleTime: 120_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('attendance_people')
      if (error) throw error
      return (data ?? []) as AttendancePerson[]
    },
  })
}

export function useAttendance(from: string, to: string, staffId?: string | null) {
  return useQuery({
    queryKey: ['staff-attendance', from, to, staffId ?? 'all'],
    enabled: !!from && !!to,
    queryFn: async () => {
      let q = supabase.from('staff_attendance').select('*').gte('work_date', from).lte('work_date', to)
      if (staffId) q = q.eq('staff_id', staffId)
      const { data, error } = await q.order('work_date')
      if (error) throw error
      return (data ?? []) as AttendanceRow[]
    },
  })
}

export function useAttendanceLocks() {
  return useQuery({
    queryKey: ['attendance-locks'],
    queryFn: async () => {
      const { data, error } = await supabase.from('attendance_locks').select('*').order('start_date', { ascending: false })
      if (error) throw error
      return (data ?? []) as AttendanceLock[]
    },
  })
}

export function useAttendanceSettings() {
  return useQuery({
    queryKey: ['attendance-settings'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('attendance_settings').select('day_starts, late_after_minutes, day_ends, lunch_ends, check_at').maybeSingle()
      if (error) throw error
      return (data ?? { day_starts: '08:30:00', late_after_minutes: 15, day_ends: '17:30:00', lunch_ends: '13:30:00', check_at: '09:30:00' }) as AttendanceSettings
    },
  })
}

/** Names for the user ids stamped on records (recorded_by, changed_by…). */
export function useUserNames() {
  return useQuery({
    queryKey: ['user-names'],
    staleTime: 600_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('user_profiles').select('id, full_name')
      if (error) throw error
      return new Map(((data ?? []) as { id: string; full_name: string | null }[]).map(u => [u.id, u.full_name ?? 'Someone']))
    },
  })
}

// ── QR places (migration 438) ────────────────────────────────────────
export interface AttendancePlace {
  id: string
  code: string
  name: string
  place: 'office' | 'workshop' | 'leather_workshop' | 'site'
  project_id: string | null
  latitude: number | null
  longitude: number | null
  radius_m: number
  active: boolean
  /** Migration 439: its supervisor is asked each morning who's really there. */
  daily_check: boolean
  /** t.me link the QR code opens; null until the company bot is set up. */
  url: string | null
  in_today: number
  expected: number
}

/** Every place with a QR poster — HR, operations, admin and executives only. */
export function useAttendancePlaces(enabled = true) {
  return useQuery({
    queryKey: ['attendance-places'],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('attendance_places_list')
      if (error) throw error
      return (data ?? []) as AttendancePlace[]
    },
  })
}

/** How far from each place still counts as being there, for flagging distances on the roll-call. */
export function usePlaceRadii() {
  return useQuery({
    queryKey: ['attendance-place-radii'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('attendance_places').select('place, project_id, radius_m')
      if (error) throw error
      const rows = (data ?? []) as { place: string; project_id: string | null; radius_m: number }[]
      return (place: string | null, projectId: string | null) =>
        rows.find(r => r.place === place && r.project_id === projectId)?.radius_m ?? 300
    },
  })
}

/** Names for staff ids stamped on records (who tapped someone in at the gate). */
export function useStaffNames(ids: string[]) {
  const key = [...new Set(ids)].sort()
  return useQuery({
    queryKey: ['staff-names', key],
    enabled: key.length > 0,
    staleTime: 600_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('staff').select('id, employee_name').in('id', key)
      if (error) throw error
      return new Map(((data ?? []) as { id: string; employee_name: string }[]).map(s => [s.id, s.employee_name.trim()]))
    },
  })
}

export const ATTENDANCE_KEYS = [['staff-attendance'], ['attendance-log'], ['attendance-locks']]

export function lockFor(date: string, locks: AttendanceLock[]) {
  return locks.find(l => date >= l.start_date && date <= l.end_date) ?? null
}

// One line saying what a log entry changed, for the history lists.
export function describeChange(h: AttendanceLogRow): string {
  if (h.action === 'lock') return `Locked ${h.new_row?.label ?? ''}`
  if (h.action === 'unlock') return `Unlocked ${h.old_row?.label ?? ''}`
  if (h.action === 'delete') return `Deleted (was ${STATUS[h.old_row?.status ?? '']?.label ?? '—'})`
  if (h.action === 'insert') {
    const n = h.new_row
    const how = n?.in_via ? ` (${VIA_LABEL[n.in_via].toLowerCase()})` : n?.source === 'self' ? ' (self check-in)' : ''
    const marked = (n?.hints ?? []).map(x => ` · marked: ${hintText(x).toLowerCase()}`).join('')
    return `Recorded ${STATUS[n?.status ?? '']?.label ?? ''}${n?.check_in_at ? ` · in ${addisTime(n.check_in_at)}` : ''}${n?.pm_status ? ` · after lunch ${PM_STATUS[n.pm_status]?.label ?? ''}` : ''}${how}${n?.from_paper ? ' (from paper)' : ''}${marked}`
  }
  const o = h.old_row ?? {}, n = h.new_row ?? {}
  const parts: string[] = []
  if (o.status !== n.status) parts.push(`${STATUS[o.status ?? '']?.label ?? '—'} → ${STATUS[n.status ?? '']?.label ?? '—'}`)
  const via = (v: Via | null | undefined, was: Via | null | undefined) => v && v !== was ? ` (${VIA_LABEL[v].toLowerCase()})` : ''
  if (o.check_in_at !== n.check_in_at) parts.push(`in ${addisTime(o.check_in_at) || '—'} → ${addisTime(n.check_in_at) || '—'}${via(n.in_via, o.in_via)}`)
  if (o.pm_status !== n.pm_status) parts.push(`after lunch ${PM_STATUS[o.pm_status ?? '']?.label ?? '—'} → ${PM_STATUS[n.pm_status ?? '']?.label ?? '—'}${via(n.pm_via, o.pm_via)}`)
  if (o.check_out_at !== n.check_out_at) parts.push(`out ${addisTime(o.check_out_at) || '—'} → ${addisTime(n.check_out_at) || '—'}${via(n.out_via, o.out_via)}`)
  if (o.note !== n.note) parts.push('note changed')
  if (o.place !== n.place) parts.push('place changed')
  if (o.seen !== n.seen && n.seen != null) parts.push(n.seen ? 'supervisor saw them at work' : 'supervisor says they weren\'t there')
  const before = new Set((o.hints ?? []).map(x => JSON.stringify(x)))
  for (const x of n.hints ?? []) if (!before.has(JSON.stringify(x))) parts.push(`marked: ${hintText(x).toLowerCase()}`)
  return parts.join(' · ') || 'Saved with no visible change'
}
