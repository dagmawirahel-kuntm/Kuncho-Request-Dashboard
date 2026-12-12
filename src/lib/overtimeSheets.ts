// Paper overtime sheets (593): PMs and the workshop lead write who stayed,
// for which project, where, from when to when and doing what; it is typed
// in, submitted, and HR approves each line. Approved lines are each
// person's overtime record, and an Overtime payroll run can be filled
// from them.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { COMPANY_NAME } from '@/lib/documentTheme'
import { toEthiopian, ETHIOPIAN_MONTHS } from '@/lib/ethiopianCalendar'

export type OtStatus = 'draft' | 'submitted' | 'decided'
export type OtDecision = 'pending' | 'approved' | 'rejected'

export interface OtSheet {
  id: string
  ref: string
  sheet_date: string
  filled_by: string | null
  written_by_name: string | null
  status: OtStatus
  photo_paths: string[]
  note: string | null
  submitted_at: string | null
  decided_at: string | null
  created_at: string
}

export interface OtLine {
  id: string
  sheet_id: string
  work_date: string
  staff_id: string
  project_id: string | null
  place: string | null
  start_time: string | null
  end_time: string | null
  hours: number
  night_hours: number
  task: string | null
  decision: OtDecision
  approved_hours: number | null
  decision_note: string | null
  payroll_id: string | null
  sort_order: number
  // from v_overtime_lines
  ref?: string
  sheet_status?: OtStatus
  employee_name?: string | null
  project_name?: string | null
  filled_by_name?: string | null
  written_by_name?: string | null
  payroll_record?: string | null
}

export const OT_STATUS: Record<OtStatus, { label: string; tone: 'slate' | 'amber' | 'green' }> = {
  draft: { label: 'Draft', tone: 'slate' },
  submitted: { label: 'With HR', tone: 'amber' },
  decided: { label: 'Decided', tone: 'green' },
}

export const PLACES = ['Workshop', 'Leather workshop', 'Office', 'Site', 'Event venue']

/** Hours and night hours (22:00–06:00) from two clock times; past midnight runs into the next day. */
export function hoursFromTimes(from: string, to: string): { hours: number; night: number } | null {
  const m = (t: string) => { const [h, mm] = t.split(':').map(Number); return Number.isFinite(h) && Number.isFinite(mm) ? h * 60 + mm : NaN }
  const s = m(from); let e = m(to)
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null
  if (e <= s) e += 1440
  let night = 0
  for (let x = s; x < e; x += 15) { const d = x % 1440; if (d >= 1320 || d < 360) night += 0.25 }
  return { hours: Math.round((e - s) / 60 * 100) / 100, night: Math.min(night, (e - s) / 60) }
}

export const shortTime = (t: string | null) => (t ? t.slice(0, 5) : '')

/** Overtime lines, with names, for a person, a sheet, or a date range. */
export function useOvertimeLines(opts: { staffId?: string; sheetId?: string; from?: string; to?: string; enabled?: boolean }) {
  return useQuery({
    queryKey: ['overtime-lines', opts.staffId ?? '', opts.sheetId ?? '', opts.from ?? '', opts.to ?? ''],
    enabled: opts.enabled !== false,
    queryFn: async () => {
      let q = supabase.from('v_overtime_lines').select('*')
      if (opts.staffId) q = q.eq('staff_id', opts.staffId)
      if (opts.sheetId) q = q.eq('sheet_id', opts.sheetId)
      if (opts.from) q = q.gte('work_date', opts.from)
      if (opts.to) q = q.lte('work_date', opts.to)
      const { data, error } = await q.order('work_date', { ascending: false }).order('sort_order')
      if (error) throw error
      return (data ?? []) as OtLine[]
    },
  })
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}
const ec = (d: string) => { const e = toEthiopian(d); return `${e.day} ${ETHIOPIAN_MONTHS[e.month - 1]} ${e.year}` }

/**
 * The paper form: blank for PMs and the workshop lead to fill by hand, or
 * filled from a saved sheet for signatures. A4 landscape, 16 lines a page.
 */
export function overtimeFormHtml(sheet: { ref: string; sheet_date: string; written_by: string } | null, lines: OtLine[] = []) {
  const per = 16
  const rows = lines.length ? lines : []
  const pages = Math.max(1, Math.ceil((rows.length || per) / per))
  const fmtDate = (d: string) => `${new Date(d + 'T00:00:00').toLocaleDateString('en-GB')} · ${ec(d)}`
  const page = (n: number) => {
    const list = rows.slice((n - 1) * per, n * per)
    const blanks = Math.max(0, per - list.length)
    return `
    <section>
      <header>
        <div><b>${COMPANY_NAME}</b><br><span class="t">Overtime sheet</span></div>
        <div class="right">
          ${sheet ? `<b>${esc(sheet.ref)}</b><br>${fmtDate(sheet.sheet_date)}` : 'Sheet no. (office): ____________<br>Date: ________________'}
          <br>Page ${n} of ${pages}
        </div>
      </header>
      <div class="meta">
        <span>Written by (PM / workshop lead): <b>${sheet ? esc(sheet.written_by) : '______________________'}</b></span>
        <span>Signature: ________________</span>
      </div>
      <table>
        <thead><tr>
          <th class="num">#</th><th class="d">Date</th><th class="name">Worker</th><th class="p">Project</th><th class="w">Where</th>
          <th class="t2">From</th><th class="t2">To</th><th class="h">Hours</th><th class="task">Work done</th><th class="sig">Worker signature</th>
        </tr></thead>
        <tbody>
          ${list.map((l, i) => `<tr>
            <td class="num">${(n - 1) * per + i + 1}</td><td>${new Date(l.work_date + 'T00:00:00').toLocaleDateString('en-GB')}</td>
            <td>${esc(l.employee_name ?? '')}</td><td>${esc(l.project_name ?? '')}</td><td>${esc(l.place ?? '')}</td>
            <td>${shortTime(l.start_time)}</td><td>${shortTime(l.end_time)}</td><td class="h">${Number(l.hours)}</td>
            <td>${esc(l.task ?? '')}</td><td></td></tr>`).join('')}
          ${Array.from({ length: blanks }).map((_, i) => `<tr><td class="num">${(n - 1) * per + list.length + i + 1}</td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>`).join('')}
        </tbody>
      </table>
      <footer>
        <span>Write the clock time (e.g. 17:30). Each worker signs their own line.</span>
        <span>HR: approved ☐ &nbsp; cut ☐ &nbsp; by ________________ date ________ signature ________</span>
      </footer>
    </section>`
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>${sheet ? esc(sheet.ref) : 'Overtime sheet'}</title>
  <style>
    @page { size: A4 landscape; margin: 10mm; }
    body { font-family: Arial, "Noto Sans Ethiopic", sans-serif; color: #111; margin: 0; }
    section { page-break-after: always; }
    header { display: flex; justify-content: space-between; font-size: 11px; }
    header .t { font-size: 15px; font-weight: bold; } .right { text-align: right; }
    .meta { display: flex; justify-content: space-between; font-size: 11px; margin: 8px 0 6px; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #555; font-size: 10px; height: 24px; padding: 1px 4px; }
    th { height: auto; padding: 4px; background: #f3f3f3; }
    .num { width: 20px; text-align: center; } .d { width: 62px; } .name { width: 130px; } .p { width: 120px; } .w { width: 80px; }
    .t2 { width: 42px; } .h { width: 38px; text-align: center; } .sig { width: 95px; }
    footer { display: flex; justify-content: space-between; font-size: 9px; margin-top: 8px; }
  </style></head><body>${Array.from({ length: pages }).map((_, i) => page(i + 1)).join('')}</body></html>`
}

export function printHtml(html: string) {
  const w = window.open('', '_blank')
  if (!w) return false
  w.document.write(html)
  w.document.close(); w.focus()
  setTimeout(() => w.print(), 400)
  return true
}
