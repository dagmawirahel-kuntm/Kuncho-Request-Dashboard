import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Pill } from '@/components/record/Record'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { WorkerAvatar } from '@/components/labour/WorkerPhoto'
import { NewWorkerForm, type NewWorker } from '@/components/labour/NewWorkerForm'
import { SiteStaffWeek } from '@/components/labour/SiteStaffWeek'
import { PasteReportDialog, type AskedJob, type NewJobTerms, type PastedPiece, type PastedStaff, type PastedWorker, type ReportNewWorker } from '@/components/labour/PasteReportDialog'
import { useOtCrew } from '@/lib/overtimeSheets'
import { useAuth } from '@/contexts/AuthContext'
import { autoApproveRequest } from '@/lib/labourGives'
import { downloadWeekDraft } from '@/lib/labourWeekDraft'
import { NEW_NIGHT, NightPayFields, nightFields, nightOf, nightReady, nightTotal, type Night } from '@/components/labour/NightPay'
import { RATE_QUERY_KEYS, rateForDay, rateMessage, setOtherRate, setWorkerRate, useOtherRates, useTradeRates, type OtherRate } from '@/lib/labourRates'
import { addDays, dayLabel, fmtMoney, isoDay } from '@/lib/labour'
import {
  BUCKET_LABEL, BUCKET_SHORT, DAY_STATUS, OTHER_BUCKETS, PROJECT_BUCKETS, WEEKDAYS, halfDays, pickProject, projectLabel, tradeName, useDayPeople, useDaySettings, useLabourProjects, useTrades,
  type Bucket, type DaySheet, type DayStatus, type PieceJob,
} from '@/lib/labourDay'
import { CalendarRange, ChevronLeft, ChevronRight, ClipboardPaste, Copy, FileDown, Moon, Plus, Save, Send, UserPlus, X } from 'lucide-react'

type Col = { key: string; bucket: Bucket; project_id: string | null; project: string | null; label: string; tag: string }
type Cell = { paid: number; alloc: Record<string, number>; ot: number; night: number; note: string | null; amount?: number | null; as?: string | null; asRate?: number | null; shift?: Night | null }
type WRow = { staff_id: string; name: string; trade: string | null; day_rate: number | null; photo_url: string | null; verified: boolean }
type JobDay = { present: string[]; measured: number | null }

const card = 'rounded-2xl border bg-white dark:border-slate-700 dark:bg-slate-800'
const cellKey = (bucket: Bucket, project: string | null) => (project ? `${project}:${bucket}` : bucket)
const mondayOf = (iso: string) => { const d = new Date(`${iso}T00:00:00`); return addDays(iso, -((d.getDay() + 6) % 7)) }
// "Solomon · Build": the project's first word and the column, to fit a cell.
const firstWord = (s: string) => s.trim().split(/\s+/)[0]

// A PM's week on one grid (494): workers down the side, Monday to Sunday
// across. Each cell is the day they were paid (½ or 1) and where it went.
// The week is saved and sent in one go; each day is still its own day sheet,
// so a day split across projects opens on the day sheet.
export default function LabourWeekSheetPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [params, setParams] = useSearchParams()
  const { me, approver } = useDayPeople()
  const { data: projects = [] } = useLabourProjects()
  const { data: settings } = useDaySettings()
  const { data: trades = [] } = useTrades()
  const { profile, hasRole } = useAuth()
  // Admin and operations set rates (above a trade's standard, as an approved raise);
  // HR sets the rate of a trade with no standard; anyone else asks for a raise (545).
  const canSetRate = hasRole('admin', 'operations_manager')
  const { data: tradeRates = [] } = useTradeRates()
  const isHr = hasRole('hr_officer')
  // Another trade's rate for some of their days (631).
  const otherRates = useOtherRates()
  const [rateAdded, setRateAdded] = useState<OtherRate[]>([])
  const othersOf = (staff: string) => { const m = new Map((otherRates.get(staff) ?? []).map(o => [o.trade_tag, o])); for (const o of rateAdded) if (o.staff_id === staff) m.set(o.trade_tag, o); return [...m.values()] }
  // Rates set here this visit, before the sheets reload.
  const [rateSet, setRateSet] = useState<Record<string, number>>({})
  const today = isoDay(new Date())
  const week = mondayOf(params.get('week') ?? today)
  // The project whose week this is (546); its PM signs the pay.
  const project = pickProject(params.get('project'), projects, me?.id)
  const pm = project
  const projectInfo = projects.find(p => p.project_id === project) ?? null
  const setQ = (k: string, v: string | null) => setParams(p => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n }, { replace: true })
  const dates = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(week, i)), [week])
  const startsOn = settings?.starts_on ?? null
  const inRange = (d: string) => !!startsOn && d >= startsOn && d <= today

  const results = useQueries({
    queries: dates.map(d => ({
      queryKey: ['labour-day', pm, d],
      enabled: !!pm && inRange(d),
      queryFn: async () => {
        const { data, error } = await supabase.rpc('labour_day_get', { p_project: project, p_date: d })
        if (error) throw error
        return data as DaySheet
      },
    })),
  })
  const sheets = results.map(r => r.data ?? null)
  const loading = results.some(r => r.isLoading)
  const { data: casual = [] } = useQuery({
    queryKey: ['labour-casual-workers'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('staff').select('id, employee_name, trade_tag, day_rate, photo_url, verified_at')
        .eq('employment_type', 'tier_2_casual').or('status.is.null,status.eq.active').order('employee_name')
      if (error) throw error
      return (data ?? []) as { id: string; employee_name: string; trade_tag: string | null; day_rate: number | null; photo_url: string | null; verified_at: string | null }[]
    },
  })

  // What's saved, per day. A day not saved yet starts empty here (the day
  // sheet's copy of yesterday is a suggestion; on a week, "Same as the day
  // before" does that on purpose).
  const saved = (s: DaySheet | null) => !!s?.day?.saved_at && !s.prefilled_from
  const [cells, setCells] = useState<Record<string, Record<string, Cell>>>({})
  const [jobDays, setJobDays] = useState<Record<string, Record<string, JobDay>>>({})
  const [extraWorkers, setExtraWorkers] = useState<WRow[]>([])
  const [dirtyDays, setDirtyDays] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ staff: string; date: string } | null>(null)
  const [adding, setAdding] = useState(false)
  const [newWorker, setNewWorker] = useState<NewWorker | null>(null)
  const [pasting, setPasting] = useState(false)

  // Load the grid whenever what the server holds for the week changes.
  const loadKey = `${pm}|${week}|` + sheets.map(s => `${s?.day?.id ?? ''}:${s?.day?.saved_at ?? ''}:${s?.day?.status ?? ''}`).join(',')
  const [loadedKey, setLoadedKey] = useState('')
  if (!loading && loadedKey !== loadKey) {
    setLoadedKey(loadKey)
    const c: Record<string, Record<string, Cell>> = {}
    const j: Record<string, Record<string, JobDay>> = {}
    dates.forEach((d, i) => {
      const s = sheets[i]
      if (s && saved(s)) {
        for (const w of s.workers) {
          c[w.staff_id] = { ...(c[w.staff_id] ?? {}) }
          c[w.staff_id][d] = {
            paid: Number(w.paid_days), ot: Number(w.overtime_hours) || 0, night: Number(w.overtime_night_hours) || 0, note: w.note,
            amount: w.overtime_amount != null ? Number(w.overtime_amount) : null, as: w.paid_as ?? null, asRate: w.paid_rate ?? null, shift: nightOf(w),
            alloc: Object.fromEntries(w.alloc.map(a => [PROJECT_BUCKETS.includes(a.bucket) ? cellKey(a.bucket, a.project_id) : a.bucket, Number(a.days)])),
          }
        }
      }
      for (const job of s?.jobs ?? []) {
        j[job.id] = { ...(j[job.id] ?? {}) }
        j[job.id][d] = {
          present: saved(s) ? job.crew.filter(x => x.present).map(x => x.staff_id) : [],
          measured: job.today == null ? null : job.basis === 'per_volume' ? Number(job.today) : Number(job.done_before) + Number(job.today),
        }
      }
    })
    setCells(c); setJobDays(j); setExtraWorkers([]); setDirtyDays(new Set()); setEditing(null)
  }

  // Columns: every project any day offers, then workshop, stock, idle.
  const cols: Col[] = useMemo(() => {
    const projects = new Map<string, string>()
    for (const s of sheets) for (const p of s?.projects ?? []) projects.set(p.id, p.name)
    const buckets = sheets.find(s => s)?.buckets
    return [
      ...[...projects].flatMap(([id, name]) => PROJECT_BUCKETS.map(b => ({ key: cellKey(b, id), bucket: b, project_id: id, project: name, label: `${name} · ${BUCKET_SHORT[b]}`, tag: `${firstWord(name)} · ${BUCKET_SHORT[b]}` }))),
      ...OTHER_BUCKETS.filter(b => buckets?.[b as 'workshop']).map(b => ({ key: b, bucket: b, project_id: null, project: null, label: BUCKET_LABEL[b], tag: BUCKET_SHORT[b] })),
    ]
  }, [sheets])
  const colTag = (key: string) => cols.find(c => c.key === key)?.tag ?? '?'

  // The crew carried in from before the week: the last day sheet before the
  // first day here that isn't saved yet. Its workers are listed (with empty
  // days) so a new week doesn't start from nobody.
  const carryIdx = sheets.findIndex((s, i) => inRange(dates[i]) && !!s?.prefilled_from && s.prefilled_from < week)
  const carried = carryIdx >= 0 ? sheets[carryIdx] : null
  // Workers: anyone on a saved day this week, the crew carried in, plus anyone added here.
  const workers: WRow[] = useMemo(() => {
    const m = new Map<string, WRow>()
    for (const s of sheets) if (s && saved(s)) for (const w of s.workers) m.set(w.staff_id, { staff_id: w.staff_id, name: w.name, trade: w.trade, day_rate: w.day_rate, photo_url: w.photo_url, verified: w.verified })
    for (const w of carried?.workers ?? []) if (!m.has(w.staff_id)) m.set(w.staff_id, { staff_id: w.staff_id, name: w.name, trade: w.trade, day_rate: w.day_rate, photo_url: w.photo_url, verified: w.verified })
    for (const w of extraWorkers) m.set(w.staff_id, w)
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [sheets, extraWorkers, carried])
  const jobs: PieceJob[] = useMemo(() => {
    const m = new Map<string, PieceJob>()
    for (const s of sheets) for (const job of s?.jobs ?? []) if (!m.has(job.id)) m.set(job.id, job)
    return [...m.values()]
  }, [sheets])

  const dayInfo = (i: number) => {
    const s = sheets[i]
    const status: DayStatus = s?.day?.status ?? 'none'
    const editable = inRange(dates[i]) && !!s?.can_edit && !s.day?.paid && status !== 'locked'
    return { s, status, editable }
  }
  const markDirty = (d: string) => setDirtyDays(x => new Set(x).add(d))
  const setCell = (staff: string, d: string, cell: Cell | null) => {
    setCells(c => {
      const row = { ...(c[staff] ?? {}) }
      if (cell && cell.paid > 0) row[d] = cell; else delete row[d]
      return { ...c, [staff]: row }
    })
    markDirty(d)
  }
  function sameAsDayBefore(i: number) {
    const from = dates[i - 1], to = dates[i]
    setCells(c => {
      const next: typeof c = {}
      for (const [staff, row] of Object.entries(c)) {
        next[staff] = { ...row }
        if (row[from]) next[staff][to] = { ...row[from], ot: 0, night: 0, note: null, amount: null, as: null, asRate: null }
      }
      return next
    })
    setJobDays(j => {
      const next: typeof j = {}
      for (const [id, row] of Object.entries(j)) next[id] = { ...row, [to]: { present: row[from]?.present ?? [], measured: row[to]?.measured ?? null } }
      return next
    })
    markDirty(to)
  }

  // The first day of a new week, the same as the last day sheet before it.
  function sameAsCarried(i: number) {
    if (!carried) return
    const to = dates[i]
    setCells(c => {
      const next = { ...c }
      for (const w of carried.workers) {
        next[w.staff_id] = { ...(next[w.staff_id] ?? {}) }
        next[w.staff_id][to] = {
          paid: Number(w.paid_days), ot: 0, night: 0, note: null, shift: nightOf(w),
          alloc: Object.fromEntries(w.alloc.map(a => [PROJECT_BUCKETS.includes(a.bucket) ? cellKey(a.bucket, a.project_id) : a.bucket, Number(a.days)])),
        }
      }
      return next
    })
    markDirty(to)
  }

  // Piece work: crew there per day; the week's measurement goes on the last
  // day it was measured, or the last day the crew worked.
  const measureDay = (job: PieceJob) => {
    const row = jobDays[job.id] ?? {}
    const editable = dates.filter((_, i) => dayInfo(i).editable)
    const withMeasure = editable.filter(d => row[d]?.measured != null)
    if (withMeasure.length) return withMeasure[withMeasure.length - 1]
    const worked = editable.filter(d => (row[d]?.present.length ?? 0) > 0)
    return worked[worked.length - 1] ?? editable[editable.length - 1] ?? null
  }
  const toggleCrew = (job: PieceJob, d: string) => {
    setJobDays(j => {
      const row = { ...(j[job.id] ?? {}) }
      const cur = row[d] ?? { present: [], measured: null }
      row[d] = { ...cur, present: cur.present.length ? [] : job.crew.map(c => c.staff_id) }
      return { ...j, [job.id]: row }
    })
    markDirty(d)
  }
  const setMeasure = (job: PieceJob, value: string) => {
    const d = measureDay(job)
    if (!d) return
    setJobDays(j => {
      const row = { ...(j[job.id] ?? {}) }
      row[d] = { present: row[d]?.present ?? [], measured: value === '' ? null : Number(value) }
      return { ...j, [job.id]: row }
    })
    markDirty(d)
  }

  const dayPayload = (d: string) => ({
    date: d,
    workers: Object.entries(cells).filter(([, row]) => row[d]?.paid).map(([staff, row]) => ({
      staff_id: staff, paid_days: row[d].paid, overtime_hours: row[d].ot, overtime_night_hours: Math.min(row[d].night, row[d].ot), note: row[d].note,
      overtime_amount: row[d].amount ?? null, paid_as: row[d].as ?? null, ...nightFields(row[d].shift),
      alloc: Object.entries(row[d].alloc).filter(([, v]) => v > 0).map(([k, v]) => {
        const c = cols.find(x => x.key === k)
        return { bucket: c?.bucket ?? k, project_id: c?.project_id ?? null, days: v }
      }),
    })),
    jobs: jobs.map(job => ({ job, jd: jobDays[job.id]?.[d] })).filter(x => x.jd && (x.jd.present.length || x.jd.measured != null)).map(({ job, jd }) => ({
      id: job.id, present: jd!.present,
      ...(job.basis === 'per_volume' ? { quantity: jd!.measured } : { percent_total: jd!.measured }),
    })),
  })
  const hasContent = (d: string) => { const p = dayPayload(d); return p.workers.length > 0 || p.jobs.length > 0 }
  const adds = (staff: string, d: string) => { const c = cells[staff]?.[d]; return !c || Object.values(c.alloc).reduce((s, n) => s + n, 0) === c.paid }
  const mismatches = dates.flatMap(d => workers.filter(w => !adds(w.staff_id, d)).map(w => `${w.name} (${WEEKDAYS[dates.indexOf(d)]})`))

  async function save(submit: boolean) {
    // Save sends what changed; Send also sends every day with something on it that isn't sent yet.
    const days = dates.filter((d, i) => dayInfo(i).editable
      && (dirtyDays.has(d) || (submit && hasContent(d) && dayInfo(i).status !== 'submitted')))
    if (!days.length) { toast(submit ? 'Nothing new to send' : 'Nothing changed', 'info'); return }
    setBusy(submit ? 'send' : 'save')
    const { data, error } = await supabase.rpc('labour_week_save', { p_project: project, p_days: days.map(dayPayload), p_submit: submit })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { mismatches: number }
    toast(submit ? `${days.length} day${days.length === 1 ? '' : 's'} sent for review` : r.mismatches ? 'Saved — some rows still don\'t add up' : 'Saved', 'success')
    for (const k of ['labour-day', 'labour-day-board', 'labour-flags', 'labour-day-unpaid', 'labour-day-todo']) qc.invalidateQueries({ queryKey: [k] })
  }

  // A worker the PM's report names who isn't on file yet (Paste a report).
  async function newWorkerFromReport(w: ReportNewWorker) {
    const { data, error } = await supabase.rpc('labour_day_new_worker', {
      p_project: project, p_name: w.name.trim(), p_trade: w.trade, p_day_rate: w.rate > 0 ? w.rate : null, p_phone: w.phone.trim() || null, p_photo: null,
    })
    if (error) { toast(error.message, 'error'); return null }
    const r = data as { staff_id: string; name: string; existing: boolean; day_rate: number | null; trade: string }
    qc.invalidateQueries({ queryKey: ['labour-casual-workers'] })
    qc.invalidateQueries({ queryKey: ['my-workers-details'] })
    setExtraWorkers(x => (x.some(e => e.staff_id === r.staff_id) ? x : [...x, { staff_id: r.staff_id, name: r.name, trade: r.trade, day_rate: r.day_rate, photo_url: null, verified: false }]))
    toast(r.existing ? `${r.name} is already on file under that phone — using them` : `${r.name} added. Their ID, bank and photo go on Worker details; HR verifies before they're paid.`, 'success')
    return { staff_id: r.staff_id, name: r.name }
  }

  // A piece job the PM's report names with its terms but that isn't one yet:
  // asked for as a labour request, like the Ask for labour form — approved by
  // itself only within terms already agreed, otherwise a person decides.
  async function newJobFromReport(t: NewJobTerms): Promise<AskedJob | null> {
    const { data: req, error } = await supabase.from('labor_requisitions').insert({
      project_id: t.project_id, role_needed: t.what.trim(), headcount: Math.max(t.crew.length, 1), start_date: t.start, end_date: null,
      scope_of_work: null, notes: 'From the PM\'s week report', payment_basis: t.basis, payment_model: 'individual', gang_leader_vendor_id: null,
      pay_cycle: 'weekly', estimated_day_rate: null, estimated_days: null,
      unit_rate: t.basis === 'per_volume' ? t.price : null, volume_unit: t.basis === 'per_volume' ? t.unit : null,
      estimated_total_volume: t.basis === 'per_volume' ? t.total : null, fixed_price_amount: t.basis === 'fixed_price' ? t.price : null,
      overtime_rule: 'company', is_casual_or_new: false, requested_by: profile?.id, status: 'pending', work_order_id: null,
    }).select('id').single()
    if (error) { toast(error.message, 'error'); return null }
    for (const id of t.crew) {
      const { error: e } = await supabase.rpc('labour_add_worker', { p_req: req.id, p_staff_id: id })
      if (e) { toast(`Asked for the job, but adding the crew failed: ${e.message}`, 'error'); break }
    }
    const auto = await autoApproveRequest(req.id)
    qc.invalidateQueries({ queryKey: ['labour-requests'] })
    if (auto?.approved) await qc.refetchQueries({ queryKey: ['labour-day', pm] })
    toast(auto?.approved ? `${t.what} approved straight away: ${auto.why}` : `${t.what} sent for approval${auto?.why ? `, because ${auto.why}` : ''}`, 'success')
    return { id: req.id, approved: !!auto?.approved, why: auto?.why ?? null }
  }

  async function createWorker(w: NewWorker) {
    setBusy('new')
    const { data, error } = await supabase.rpc('labour_day_new_worker', {
      p_project: project, p_name: w.name.trim(), p_trade: w.trade, p_day_rate: Number(w.rate) > 0 ? Number(w.rate) : null, p_phone: w.phone.trim() || null, p_photo: w.photo,
    })
    setBusy(null)
    if (error) { toast(error.message, 'error'); return }
    const r = data as { staff_id: string; name: string; existing: boolean; day_rate: number | null; trade: string }
    setNewWorker(null)
    qc.invalidateQueries({ queryKey: ['labour-casual-workers'] })
    qc.invalidateQueries({ queryKey: ['my-workers-details'] })
    setExtraWorkers(x => [...x, { staff_id: r.staff_id, name: r.name, trade: r.trade, day_rate: r.day_rate, photo_url: w.photo, verified: false }])
    toast(r.existing ? `${r.name} is already on file under that phone — added` : `${r.name} added. Fill in their ID and bank on Worker details; HR verifies before they're paid.`, 'success')
  }
  function addWorker(id: string | null) {
    setAdding(false)
    const w = casual.find(x => x.id === id)
    if (!w || workers.some(x => x.staff_id === w.id)) return
    setExtraWorkers(x => [...x, { staff_id: w.id, name: w.employee_name, trade: w.trade_tag, day_rate: w.day_rate, photo_url: w.photo_url, verified: !!w.verified_at }])
  }

  // A pasted report (PasteReportDialog): each worker's days in it replace
  // theirs on the grid; days it doesn't cover, and locked days, stay.
  // Our staff on site from the report go to their own grid (SiteStaffWeek), unsaved.
  const { data: ourCrew = [] } = useOtCrew()
  const [siteIncoming, setSiteIncoming] = useState<{ n: number; rows: PastedStaff[] } | null>(null)
  function fillFromReport(rows: PastedWorker[], pieces: PastedPiece[] = [], staff: PastedStaff[] = []) {
    if (staff.length) setSiteIncoming(x => ({ n: (x?.n ?? 0) + 1, rows: staff }))
    // Only days the report changes count as changed: a blank Sunday stays unsaved.
    const touched = new Set<string>()
    const next = { ...cells }
    for (const r of rows) {
      const row = { ...(next[r.staff_id] ?? {}) }
      r.days.forEach((d, i) => {
        if (d === undefined) return
        const date = dates[i]
        const before = row[date]
        if (!d) { if (before) { delete row[date]; touched.add(date) } return }
        row[date] = { paid: d.paid, ot: d.ot, night: Math.min(before?.night ?? 0, d.ot), note: before?.note ?? null, amount: d.night ? null : before?.amount ?? null, as: before?.as ?? null, asRate: before?.asRate ?? null, shift: d.night ?? null, alloc: d.where ? { [d.where]: d.paid } : {} }
        if (JSON.stringify(before) !== JSON.stringify(row[date])) touched.add(date)
      })
      next[r.staff_id] = row
    }
    setCells(next)
    // Piece work: the job's crew on each day the report ticks; the week's
    // measurement on the last ticked day it can still go on.
    if (pieces.length) {
      const out = { ...jobDays }
      for (const p of pieces) {
          const job = jobs.find(x => x.id === p.job_id)
          if (!job) continue
          const row = { ...(out[job.id] ?? {}) }
          p.days.forEach((d, i) => {
            if (d === undefined) return
            const date = dates[i]
            const present = d ? job.crew.map(c => c.staff_id) : []
            const before = row[date] ?? { present: [], measured: null }
            if (before.present.length !== present.length) touched.add(date)
            row[date] = { ...before, present }
          })
          if (p.measured != null) {
            const ticked = p.days.map((d, i) => (d && dayInfo(i).editable ? dates[i] : null)).filter((x): x is string => !!x)
            const target = ticked[ticked.length - 1] ?? dates.filter((_, i) => dayInfo(i).editable).pop()
            if (target) { row[target] = { present: row[target]?.present ?? [], measured: p.measured }; touched.add(target) }
          }
          out[job.id] = row
      }
      setJobDays(out)
    }
    const add = rows.filter(r => !workers.some(w => w.staff_id === r.staff_id)).map(r => casual.find(x => x.id === r.staff_id)).filter(x => !!x)
    if (add.length) setExtraWorkers(x => [...x, ...add.map(w => ({ staff_id: w.id, name: w.employee_name, trade: w.trade_tag, day_rate: w.day_rate, photo_url: w.photo_url, verified: !!w.verified_at }))])
    setDirtyDays(x => new Set([...x, ...touched]))
    setPasting(false)
    toast(`Filled ${rows.length} worker${rows.length === 1 ? '' : 's'}${pieces.length ? ` and ${pieces.length} piece job${pieces.length === 1 ? '' : 's'}` : ''} from the report. Check the grid, then Save or Send.${staff.length ? ` ${staff.length} of our staff are in Our staff on site below: save them there.` : ''}`, 'success')
  }

  // The week's draft for the PM: the template with their recent workers and
  // open piece jobs (with each crew) already written in.
  async function downloadDraft() {
    if (!pm) return
    setBusy('draft')
    try {
      const { data, error } = await supabase.from('labour_day_workers')
        .select('staff_id, staff:staff_id (employee_name, employment_type), labour_days!inner (pm_staff_id, work_date)')
        .eq('labour_days.project_id', project).gte('labour_days.work_date', addDays(week, -28)).lte('labour_days.work_date', addDays(week, 6))
      if (error) throw error
      const names = new Map<string, string>()
      for (const w of workers) names.set(w.staff_id, w.name)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      for (const r of (data ?? []) as any[]) if (r.staff?.employee_name) names.set(r.staff_id, r.staff.employee_name)
      // Piece-work crews are paid by the job: they go under Piece work, not as day workers.
      const crew = new Set(jobs.flatMap(j => j.crew.map(c => c.staff_id)))
      const projectNames = Array.from(new Set(cols.filter(c => c.project).map(c => c.project!)))
      // Our staff on salary on this site in the last four weeks (602).
      const { data: ours } = await supabase.rpc('site_staff_recent', { p_project: project, p_from: addDays(week, -28) })
      await downloadWeekDraft({
        pmName: [projectInfo?.project_name, projectInfo?.pm_name].filter(Boolean).join(' · ') || 'PM',
        week,
        workers: [...names].filter(([id]) => !crew.has(id)).map(([, name]) => ({ name, where: projectNames.length === 1 ? projectNames[0] : null }))
          .sort((a, b) => a.name.localeCompare(b.name)),
        wheres: [...projectNames, ...cols.filter(c => !c.project).map(c => c.label)],
        jobs,
        trades: trades.map(t => tradeName(t.trade_tag)),
        projects: projectNames,
        ourStaff: ((ours ?? []) as { employee_name: string }[]).map(x => x.employee_name),
      })
    } catch (e) {
      toast(`Couldn't make the draft: ${(e as Error).message}`, 'error')
    } finally { setBusy(null) }
  }
  const projectBuild = cols.filter(c => c.bucket === 'build')

  const anyEditable = dates.some((_, i) => dayInfo(i).editable)
  const rateOf = (w: WRow) => rateSet[w.staff_id] ?? (w.day_rate ? Number(w.day_rate) : null)
  const nightMult = (d: string) => Number(sheets[dates.indexOf(d)]?.night_multiplier ?? 1.75)
  const cellRate = (w: WRow, c: Cell | undefined) => rateForDay(new Map([[w.staff_id, othersOf(w.staff_id)]]), w.staff_id, rateOf(w), c?.as, c?.asRate)
  const weekCost = workers.reduce((s, w) => s + dates.reduce((t, d) => { const c = cells[w.staff_id]?.[d]; return t + (c?.shift ? nightTotal(c.shift, cellRate(w, c), nightMult(d)) : (c?.paid ?? 0) * Number(cellRate(w, c) ?? 0)) }, 0), 0)
  // Put another trade's rate on file for a worker, from the day it's first needed.
  async function addOtherRate(w: WRow, trade: string, rate: number) {
    try {
      await setOtherRate(w.staff_id, trade, rate)
      setRateAdded(x => [...x.filter(o => !(o.staff_id === w.staff_id && o.trade_tag === trade)), { staff_id: w.staff_id, trade_tag: trade, day_rate: rate }])
      qc.invalidateQueries({ queryKey: ['worker-other-rates'] })
      toast(`${w.name}: ${rate.toLocaleString()} on ${tradeName(trade).toLowerCase()} days`, 'success')
      return true
    } catch (e) { toast((e as Error).message, 'error'); return false }
  }
  // Piece workers carry no day rate; one is asked for only when they are put
  // on day work. HR sets it (worker_set_day_rate); day pay waits until then.
  async function setDayRate(w: WRow) {
    const current = rateOf(w)
    const std = tradeRates.find(t => t.trade_tag === w.trade)?.day_rate
    const raw = window.prompt(std
      ? `${w.name} — ${tradeName(w.trade)} standard is ${Number(std).toLocaleString()} a day.\n${canSetRate ? 'New rate' : 'Rate to ask for (admin or operations approve)'} (birr a day):`
      : current
        ? `Day rate for ${w.name} (birr a day). Days not paid yet are paid at the new rate.`
        : `${w.name} has no day rate — they've been paid by the piece so far.\nDay rate for day work (birr a day):`, current ? String(current) : '')
    if (raw == null) return
    const rate = Number(raw.replace(/[^\d.]/g, ''))
    if (!(rate > 0)) { toast('A day rate is more than 0', 'error'); return }
    const reason = std && rate > Number(std) && !canSetRate ? window.prompt('Why does this worker get more than the standard?') : null
    if (std && rate > Number(std) && !canSetRate && !reason?.trim()) return
    try {
      const r = await setWorkerRate(w.staff_id, rate, reason)
      if (r.status !== 'requested') setRateSet(x => ({ ...x, [w.staff_id]: Number(r.rate) }))
      RATE_QUERY_KEYS.forEach(k => qc.invalidateQueries({ queryKey: [k] }))
      toast(rateMessage(w.name, r), 'success')
    } catch (e) { toast((e as Error).message, 'error') }
  }

  const due = (() => { const dow = settings?.week_due_dow ?? 6; return addDays(week, dow - 1) })()
  const editingWorker = editing ? workers.find(w => w.staff_id === editing.staff) ?? null : null
  const editingCell = editing ? cells[editing.staff]?.[editing.date] ?? null : null

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-24">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-slate-800 dark:text-slate-100"><CalendarRange className="h-5 w-5 text-brand" /> Week sheet</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">{projectInfo ? <><b className="text-slate-700 dark:text-slate-200">{projectInfo.project_name}</b>{projectInfo.pm_name ? ` · ${projectInfo.pm_name}` : ''} — </> : ''}the project's week on one grid. Send it by {dayLabel(due)}.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to={`/labour/day${project ? `?project=${project}` : ''}`} className="rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300">One day</Link>
          <Link to="/labour/day-requests" className="rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300">Crew request</Link>
          {approver && <Link to="/labour/days" className="rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300">Review days</Link>}
        </div>
      </div>

      <div className={`${card} flex flex-wrap items-center gap-2 p-3`}>
        <button onClick={() => setQ('week', addDays(week, -7))} className="rounded-lg border p-2 dark:border-slate-600" aria-label="Week before"><ChevronLeft className="h-4 w-4" /></button>
        <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{dayLabel(week)} – {dayLabel(addDays(week, 6))}</span>
        <button onClick={() => setQ('week', addDays(week, 7))} disabled={addDays(week, 7) > today} className="rounded-lg border p-2 disabled:opacity-40 dark:border-slate-600" aria-label="Next week"><ChevronRight className="h-4 w-4" /></button>
        {projects.length > 1 && <SearchableSelect className="min-w-[14rem] flex-1 sm:flex-none" value={project} onChange={v => setQ('project', v)} options={projects.map(p => ({ id: p.project_id, label: projectLabel(p) }))} placeholder="Which project?" />}
        <span className="ml-auto text-xs text-slate-500">{fmtMoney(weekCost)} day workers this week</span>
      </div>

      {!startsOn && <p className={`${card} p-4 text-sm text-amber-800 dark:text-amber-200`}>Day sheets haven't started yet. Admin or operations set the start date in Review days → Settings.</p>}
      {loading && <p className="p-6 text-center text-sm text-slate-400">Loading…</p>}

      {!loading && startsOn && (
        <>
          <div className={`${card} overflow-hidden`}>
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="border-b bg-slate-50 text-xs text-slate-500 dark:border-slate-700 dark:bg-slate-900/40">
                    <th className="sticky left-0 z-10 min-w-[10rem] bg-slate-50 px-3 py-2 text-left font-medium dark:bg-slate-900">Worker</th>
                    {dates.map((d, i) => {
                      const { status, editable } = dayInfo(i)
                      return (
                        <th key={d} className="min-w-[6.5rem] border-l px-1 py-1.5 font-medium dark:border-slate-700">
                          <div className="flex flex-col items-center gap-1">
                            <Link to={`/labour/day?date=${d}${project ? `&project=${project}` : ''}`} className="hover:text-brand">{WEEKDAYS[i]} {new Date(`${d}T00:00:00`).getDate()}</Link>
                            {inRange(d) ? <Pill tone={DAY_STATUS[status].tone}>{status === 'none' ? 'Empty' : DAY_STATUS[status].label}</Pill> : <span className="text-[10px] text-slate-400">{d > today ? 'Not yet' : 'Before start'}</span>}
                            {editable && i === carryIdx && carried?.prefilled_from && (i === 0 || !inRange(dates[i - 1])) && (
                              <button onClick={() => sameAsCarried(i)} title={`Same as ${dayLabel(carried.prefilled_from)}`} className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-brand"><Copy className="h-3 w-3" /> as {dayLabel(carried.prefilled_from)}</button>
                            )}
                            {editable && i > 0 && inRange(dates[i - 1]) && (
                              <button onClick={() => sameAsDayBefore(i)} title="Same as the day before" className="flex items-center gap-1 text-[10px] text-slate-400 hover:text-brand"><Copy className="h-3 w-3" /> as {WEEKDAYS[i - 1]}</button>
                            )}
                          </div>
                        </th>
                      )
                    })}
                    <th className="border-l px-2 py-2 font-medium dark:border-slate-700">Days</th>
                  </tr>
                </thead>
                <tbody className="divide-y dark:divide-slate-700">
                  {workers.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-sm text-slate-400">Nobody this week yet — add who worked{anyEditable ? <>, or <button onClick={() => setPasting(true)} className="font-medium text-brand hover:underline">paste the PM's report</button></> : null}.</td></tr>}
                  {workers.map(w => (
                    <tr key={w.staff_id}>
                      <td className="sticky left-0 z-10 bg-white px-3 py-2 dark:bg-slate-800">
                        <div className="flex items-center gap-2">
                          <WorkerAvatar url={w.photo_url} name={w.name} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate font-medium text-slate-800 dark:text-slate-100">{w.name}</p>
                            <p className="truncate text-[11px] text-slate-500">{tradeName(w.trade)} · {(() => {
                              const std = tradeRates.find(t => t.trade_tag === w.trade)?.day_rate
                              const r = rateOf(w)
                              // With a standard, anyone on the sheet can ask for a raise; without one, HR or operations set it.
                              const canTap = std ? (canSetRate || anyEditable) : (canSetRate || isHr)
                              const label = r ? `${Number(r).toLocaleString()}/day${std && Number(r) > Number(std) ? ' (raise)' : ''}` : 'no day rate'
                              if (!canTap) return r ? label : <span className="text-red-600" title="Paid by the piece so far. HR sets a day rate before their day work is paid.">no day rate — HR sets it</span>
                              return <button type="button" onClick={() => setDayRate(w)} title={std ? (canSetRate ? 'Change the day rate' : 'Ask for a raise') : 'Set the day rate'}
                                className={`underline decoration-dotted hover:text-brand ${r ? '' : 'text-red-600'}`}>{r ? label : 'no day rate — set it'}</button>
                            })()}{!w.verified && <span className="text-amber-600"> · not verified</span>}</p>
                          </div>
                        </div>
                      </td>
                      {dates.map((d, i) => {
                        const c = cells[w.staff_id]?.[d]
                        const { editable } = dayInfo(i)
                        const keys = c ? Object.keys(c.alloc).filter(k => c.alloc[k] > 0) : []
                        const ok = adds(w.staff_id, d)
                        return (
                          <td key={d} className="border-l px-1 py-1.5 text-center dark:border-slate-700">
                            <button disabled={!editable && !c} onClick={() => setEditing({ staff: w.staff_id, date: d })}
                              className={`h-12 w-full min-w-[6rem] rounded-lg border px-1 text-[11px] leading-tight ${c ? (ok ? c.shift ? 'border-indigo-300 bg-indigo-50 text-indigo-900 dark:border-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-100' : 'border-brand/40 bg-brand/10 text-slate-800 dark:text-slate-100' : 'border-red-300 bg-red-50 text-red-700 dark:bg-red-900/20') : 'border-dashed text-slate-300 dark:border-slate-600 dark:text-slate-600'} disabled:cursor-default`}>
                              {c ? (
                                <>
                                  <span className="block text-sm font-semibold">{c.shift ? <><Moon className="-mt-0.5 mr-0.5 inline h-3 w-3" />Night <span className="text-[10px] font-normal text-slate-500">{nightTotal(c.shift, cellRate(w, c), nightMult(d)).toLocaleString()}</span></> : halfDays(c.paid)}{c.amount != null ? <span className="text-[10px] font-normal text-slate-500"> +{Number(c.amount).toLocaleString()} OT</span> : c.ot ? <span className="text-[10px] font-normal text-slate-500"> +{c.ot}h</span> : null}</span>
                                  <span className="block truncate text-slate-500">{keys.length === 1 ? colTag(keys[0]) : keys.length > 1 ? 'split' : 'where?'}</span>
                                  {c.as && <span className="block truncate text-[10px] font-semibold text-violet-700 dark:text-violet-300">{tradeName(c.as)}{c.shift ? '' : ` ${Number(cellRate(w, c) ?? 0).toLocaleString()}`}</span>}
                                </>
                              ) : editable ? '+' : '·'}
                            </button>
                          </td>
                        )
                      })}
                      <td className="border-l px-2 py-2 text-center text-sm font-semibold tabular-nums dark:border-slate-700">{halfDays(dates.reduce((s, d) => s + (cells[w.staff_id]?.[d]?.paid ?? 0), 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {anyEditable && (
              <div className="flex flex-wrap items-center gap-2 border-t px-3 py-2.5 dark:border-slate-700">
                {adding ? (
                  <div className="flex w-full items-center gap-2 sm:w-80">
                    <SearchableSelect className="flex-1" value={null} onChange={addWorker} placeholder="Find a worker…"
                      options={casual.filter(x => !workers.some(w => w.staff_id === x.id)).map(x => ({ id: x.id, label: x.employee_name, sub: tradeName(x.trade_tag) }))} />
                    <button onClick={() => setAdding(false)} className="rounded p-1.5 text-slate-400"><X className="h-4 w-4" /></button>
                  </div>
                ) : (
                  <button onClick={() => setAdding(true)} className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-brand dark:border-slate-600 dark:text-slate-200"><Plus className="h-3.5 w-3.5" /> Add a worker</button>
                )}
                <button onClick={() => setPasting(true)} className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-brand dark:border-slate-600 dark:text-slate-200"><ClipboardPaste className="h-3.5 w-3.5" /> Paste a report</button>
                <button onClick={downloadDraft} disabled={busy === 'draft'} title="The Excel sheet for the PM, with their workers and piece jobs filled in"
                  className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-brand disabled:opacity-50 dark:border-slate-600 dark:text-slate-200"><FileDown className="h-3.5 w-3.5" /> {busy === 'draft' ? 'Making…' : 'Week draft (.xlsx)'}</button>
                {!newWorker && (
                  <button onClick={() => setNewWorker({ name: '', phone: '', trade: '', rate: '', photo: null })} className="flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-brand dark:border-slate-600 dark:text-slate-200"><UserPlus className="h-3.5 w-3.5" /> New worker</button>
                )}
                <p className="ml-auto text-[11px] text-slate-500">Tap a box to set the day. A day split across projects is set on that day's sheet.</p>
              </div>
            )}
            {anyEditable && newWorker && <NewWorkerForm value={newWorker} onChange={setNewWorker} busy={busy === 'new'} onCancel={() => setNewWorker(null)} onSave={() => createWorker(newWorker)} />}
          </div>

          {carried?.prefilled_from && !dates.some((_, i) => saved(sheets[i])) && workers.length > 0 && (
            <p className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-900 dark:border-blue-800/40 dark:bg-blue-900/10 dark:text-blue-200">
              Your crew from {dayLabel(carried.prefilled_from)} is listed. Copy that day into {WEEKDAYS[carryIdx]} with “as {dayLabel(carried.prefilled_from)}”, then “as {WEEKDAYS[carryIdx]}” on the next days — and change only who was off.
            </p>
          )}

          {jobs.length > 0 && (
            <div className={`${card} overflow-hidden`}>
              <h2 className="border-b px-4 py-3 text-sm font-semibold text-slate-800 dark:border-slate-700 dark:text-slate-100">Piece work <span className="font-normal text-slate-500">· tick the days the crew worked; enter the amount when measured</span></h2>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <tbody className="divide-y dark:divide-slate-700">
                    {jobs.map(job => {
                      const vol = job.basis === 'per_volume'
                      const md = measureDay(job)
                      const row = jobDays[job.id] ?? {}
                      return (
                        <tr key={job.id}>
                          <td className="sticky left-0 z-10 min-w-[10rem] bg-white px-3 py-2 dark:bg-slate-800">
                            <p className="truncate font-medium text-slate-800 dark:text-slate-100">{job.what}</p>
                            <p className="truncate text-[11px] text-slate-500">{job.project} · {vol ? `${Number(job.unit_rate ?? 0).toLocaleString()}/${job.unit ?? 'unit'}${job.planned_volume ? ` · ${Number(job.planned_volume).toLocaleString()} ${job.unit ?? ''} in all (${fmtMoney(Number(job.unit_rate ?? 0) * Number(job.planned_volume))})` : ''}` : `${fmtMoney(job.fixed_price ?? 0)} for the job`}</p>
                          </td>
                          {dates.map((d, i) => {
                            const on = (row[d]?.present.length ?? 0) > 0
                            const { editable } = dayInfo(i)
                            return (
                              <td key={d} className="min-w-[6.5rem] border-l px-1 py-1.5 text-center dark:border-slate-700">
                                <button disabled={!editable} onClick={() => toggleCrew(job, d)} aria-pressed={on}
                                  className={`h-9 w-full rounded-lg border text-xs ${on ? 'border-emerald-300 bg-emerald-50 font-semibold text-emerald-800 dark:border-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-200' : 'border-dashed text-slate-300 dark:border-slate-600'} disabled:cursor-default`}>
                                  {on ? `✓ ${row[d]!.present.length}` : '·'}
                                </button>
                                {row[d]?.measured != null && <span className="block text-[10px] text-slate-500">{vol ? `${row[d]!.measured} ${job.unit ?? ''}` : `at ${row[d]!.measured}%`}</span>}
                              </td>
                            )
                          })}
                          <td className="border-l px-2 py-2 dark:border-slate-700">
                            <label className="flex items-center gap-1 whitespace-nowrap text-[11px] text-slate-500">
                              {vol ? 'Measured' : 'Done now'}
                              <input type="number" inputMode="decimal" step="any" disabled={!md} value={md ? (row[md]?.measured ?? '') : ''}
                                onChange={e => setMeasure(job, e.target.value)} placeholder={vol ? '—' : String(Number(job.done_before) || 0)}
                                className="w-20 rounded-lg border px-2 py-1 text-right text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
                              {vol ? job.unit ?? '' : '%'}
                            </label>
                            {md && <span className="block text-[10px] text-slate-400">on {WEEKDAYS[dates.indexOf(md)]}</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {mismatches.length > 0 && <p className="text-sm text-red-600 dark:text-red-400">Don't add up: {mismatches.join(', ')}. Open that day's sheet to fix a split.</p>}

          {anyEditable && (
            <div className="sticky bottom-3 z-20">
              <div className={`${card} flex flex-wrap items-center gap-2 p-3 shadow-lg`}>
                <span className="text-xs text-slate-500">{dirtyDays.size ? `${dirtyDays.size} day${dirtyDays.size === 1 ? '' : 's'} changed, not saved` : 'Saved'}</span>
                <div className="ml-auto flex gap-2">
                  <button onClick={() => save(false)} disabled={!!busy || dirtyDays.size === 0}
                    className="flex items-center gap-1.5 rounded-lg border px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200">
                    <Save className="h-4 w-4" /> {busy === 'save' ? 'Saving…' : 'Save'}
                  </button>
                  <button onClick={() => save(true)} disabled={!!busy || mismatches.length > 0}
                    className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
                    <Send className="h-4 w-4" /> {busy === 'send' ? 'Sending…' : 'Send week for review'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {project && projectInfo && !projectInfo.internal && (
        <SiteStaffWeek project={project} projectName={projectInfo.project_name} dates={dates} today={today} incoming={siteIncoming} />
      )}

      {pasting && (
        <PasteReportDialog week={week} cols={cols} colTag={colTag}
          workers={casual.map(w => ({ id: w.id, name: w.employee_name }))}
          jobs={jobs.map(j => ({ id: j.id, what: j.what, project: j.project, basis: j.basis, unit: j.unit, unit_rate: j.unit_rate, fixed_price: j.fixed_price, planned_volume: j.planned_volume }))}
          onNewJob={newJobFromReport}
          onDraft={downloadDraft}
          onNewWorker={newWorkerFromReport}
          onSheet={new Set(workers.map(w => w.staff_id))}
          editable={dates.map((_, i) => dayInfo(i).editable)}
          defaultWhere={projectBuild.length === 1 ? projectBuild[0].key : null}
          ourStaff={ourCrew.map(c => ({ id: c.id, name: c.employee_name }))}
          onClose={() => setPasting(false)} onFill={fillFromReport} />
      )}

      {editing && editingWorker && (
        <CellEditor
          name={editingWorker.name} date={editing.date} cols={cols}
          cell={editingCell} editable={dayInfo(dates.indexOf(editing.date)).editable}
          dayLink={`/labour/day?date=${editing.date}${project ? `&project=${project}` : ''}`}
          trade={editingWorker.trade} rate={rateOf(editingWorker)} others={othersOf(editing.staff)}
          addable={canSetRate || isHr ? trades.map(t => t.trade_tag).filter(t => t !== editingWorker.trade) : []}
          nightMult={nightMult(editing.date)}
          onAddRate={(t, r) => addOtherRate(editingWorker, t, r)}
          onClose={() => setEditing(null)}
          onSave={c => { setCell(editing.staff, editing.date, c); setEditing(null) }}
        />
      )}
    </div>
  )
}

// One worker's day: paid ½ or 1, where it went, overtime. A day already split
// across columns is kept as it is here and changed on the day sheet.
function CellEditor({ name, date, cols, cell, editable, dayLink, trade, rate, others, addable, nightMult, onAddRate, onClose, onSave }: {
  name: string; date: string; cols: Col[]; cell: Cell | null; editable: boolean; dayLink: string
  trade: string | null; rate: number | null; others: OtherRate[]
  /** Trades another rate can be put on file for; empty when this person doesn't set rates. */
  addable: string[]; nightMult: number; onAddRate: (trade: string, rate: number) => Promise<boolean>
  onClose: () => void; onSave: (c: Cell | null) => void
}) {
  const keys = cell ? Object.keys(cell.alloc).filter(k => cell.alloc[k] > 0) : []
  const split = keys.length > 1
  const [paid, setPaid] = useState(cell?.paid ?? 1)
  const [where, setWhere] = useState<string | null>(keys.length === 1 ? keys[0] : null)
  const [ot, setOt] = useState(cell?.ot ?? 0)
  const [late, setLate] = useState(cell?.night ?? 0)
  const [shift, setShift] = useState<Night | null>(cell?.shift ?? null)
  const [amount, setAmount] = useState(cell?.amount != null ? String(cell.amount) : '')
  const [as, setAs] = useState<string | null>(cell?.as ?? null)
  const [adding, setAdding] = useState<{ trade: string; rate: string } | null>(null)
  const [addBusy, setAddBusy] = useState(false)
  // A day saved at a rate since taken off file still shows what it is paid as.
  const choices = as && !others.some(o => o.trade_tag === as) ? [...others, { staff_id: '', trade_tag: as, day_rate: Number(cell?.asRate ?? 0) }] : others
  async function addRate() {
    if (!adding) return
    setAddBusy(true)
    const ok = await onAddRate(adding.trade, Number(adding.rate))
    setAddBusy(false)
    if (ok) { setAs(adding.trade); setAdding(null) }
  }
  const chip = (on: boolean) => `rounded-lg border px-3 py-2 text-sm ${on ? 'border-brand bg-brand/10 font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`
  const save = (p: number) => onSave(p === 0 ? null : {
    paid: shift ? 1 : p, shift, ot: shift ? 0 : ot, night: shift ? 0 : Math.min(late, ot), note: cell?.note ?? null, amount: shift || amount.trim() === '' ? null : Math.max(0, Number(amount) || 0),
    as, asRate: as ? choices.find(o => o.trade_tag === as)?.day_rate ?? null : null,
    alloc: split && cell ? cell.alloc : where ? { [where]: p } : {},
  })
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={onClose}>
      <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl dark:bg-slate-800" onClick={e => e.stopPropagation()}>
        <div className="mb-3 flex items-center gap-2">
          <p className="flex-1 text-sm font-semibold text-slate-800 dark:text-slate-100">{name} · {dayLabel(date)}</p>
          <button onClick={onClose} className="rounded p-1 text-slate-400" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>
        {!editable ? (
          <p className="text-sm text-slate-500">This day is locked or already paid. <Link to={dayLink} className="text-brand underline">Open the day</Link> to see it.</p>
        ) : (
          <div className="space-y-3">
            <div className="flex gap-2">
              {[0.5, 1].map(n => (
                <button key={n} onClick={() => { setPaid(n); setShift(null) }} className={`flex-1 rounded-lg border py-2 text-sm font-semibold ${!shift && paid === n ? 'border-brand bg-brand text-white' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{n === 1 ? 'Full day' : 'Half day'}</button>
              ))}
              <button onClick={() => { setPaid(1); setShift(s => s ?? NEW_NIGHT) }} aria-pressed={!!shift} disabled={split && paid !== 1}
                className={`flex flex-1 items-center justify-center gap-1 rounded-lg border py-2 text-sm font-semibold disabled:opacity-40 ${shift ? 'border-indigo-600 bg-indigo-600 text-white' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}><Moon className="h-3.5 w-3.5" /> Night</button>
            </div>
            {shift && <NightPayFields name={name} value={shift} onChange={setShift} multiplier={nightMult} rate={as ? choices.find(o => o.trade_tag === as)?.day_rate ?? rate : rate} />}
            {(choices.length > 0 || addable.length > 0) && (
              <div>
                <p className="mb-1 text-xs text-slate-500">Paid this day as</p>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => setAs(null)} aria-pressed={!as} className={chip(!as)}>{tradeName(trade)}{rate ? ` · ${rate.toLocaleString()}` : ''}</button>
                  {choices.map(o => (
                    <button key={o.trade_tag} onClick={() => setAs(o.trade_tag)} aria-pressed={as === o.trade_tag} className={chip(as === o.trade_tag)}>{tradeName(o.trade_tag)} · {o.day_rate.toLocaleString()}</button>
                  ))}
                  {addable.length > 0 && !adding && <button onClick={() => setAdding({ trade: '', rate: '' })} className="px-1 py-2 text-xs text-slate-500 underline decoration-dotted hover:text-brand">Another rate</button>}
                </div>
                {adding && (
                  <div className="mt-2 flex items-center gap-2">
                    <select value={adding.trade} onChange={e => setAdding({ ...adding, trade: e.target.value })} aria-label="Trade"
                      className="min-w-0 flex-1 rounded-lg border px-2 py-1.5 text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                      <option value="">Which trade?</option>
                      {addable.map(t => <option key={t} value={t}>{tradeName(t)}</option>)}
                    </select>
                    <input inputMode="decimal" value={adding.rate} placeholder="birr a day" aria-label="Birr a day" onChange={e => setAdding({ ...adding, rate: e.target.value.replace(/[^\d.]/g, '') })}
                      className="w-24 rounded-lg border px-2 py-1.5 text-right text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
                    <button onClick={addRate} disabled={addBusy || !adding.trade || !(Number(adding.rate) > 0)} className="rounded-lg border px-3 py-1.5 text-sm font-semibold text-brand disabled:opacity-40 dark:border-slate-600">Add</button>
                    <button onClick={() => setAdding(null)} aria-label="Cancel" className="p-1 text-slate-400"><X className="h-4 w-4" /></button>
                  </div>
                )}
              </div>
            )}
            {split ? (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">Split across {keys.length} columns. <Link to={dayLink} className="font-semibold underline">Change the split on the day sheet</Link>.</p>
            ) : (
              <div className="max-h-64 space-y-1 overflow-y-auto">
                {cols.map(c => (
                  <button key={c.key} onClick={() => setWhere(c.key)}
                    className={`block w-full rounded-lg border px-3 py-2 text-left text-sm ${where === c.key ? 'border-brand bg-brand/10 font-semibold text-slate-800 dark:text-slate-100' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{c.label}</button>
                ))}
                <p className="pt-1 text-[11px] text-slate-500">Split across two projects? <Link to={dayLink} className="underline">Use the day sheet</Link>.</p>
              </div>
            )}
            {!shift && <>
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">Overtime hours
              <input type="number" min={0} max={16} step={0.5} value={ot || ''} placeholder="0" onChange={e => setOt(Number(e.target.value) || 0)}
                className="w-20 rounded-lg border px-2 py-1.5 text-center text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
            </label>
            {ot > 0 && amount.trim() === '' && (
              <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">of them, after 10 pm
                <input type="number" min={0} max={ot} step={0.5} value={late || ''} placeholder="0" onChange={e => setLate(Math.min(Number(e.target.value) || 0, ot))}
                  className="w-20 rounded-lg border px-2 py-1.5 text-center text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
                <span className="text-[11px] text-slate-400">paid at the night rate</span>
              </label>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">or an agreed amount
              <input inputMode="decimal" value={amount} placeholder="birr" onChange={e => setAmount(e.target.value.replace(/[^\d.]/g, ''))}
                className="w-24 rounded-lg border px-2 py-1.5 text-right text-base sm:text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
              <span className="text-[11px] text-slate-400">paid instead of hours × rate</span>
            </label>
            </>}
            <div className="flex gap-2 pt-1">
              {cell && <button onClick={() => onSave(null)} className="rounded-lg px-3 py-2 text-sm text-red-600">Didn't work</button>}
              <button onClick={() => save(paid)} disabled={(!split && !where) || !nightReady(shift)} className="ml-auto rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Done</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
