// Paper overtime sheets (593): PMs and the workshop lead write who stayed,
// for which project, where, from when to when and doing what; it is typed
// in, submitted, and HR approves each line. Approved lines are each
// person's overtime record, and an Overtime payroll run can be filled
// from them.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { COMPANY_NAME } from '@/lib/documentTheme'
import { BI_CSS, PAPER_FONT, bi, biInline, ecAm } from '@/lib/paperAmharic'

export type OtStatus = 'draft' | 'submitted' | 'decided'
export type OtKind = 'morning' | 'evening' | 'night' | 'sunday' | 'holiday'
export const OT_KINDS: { value: OtKind; label: string }[] = [
  { value: 'morning', label: 'Morning' }, { value: 'evening', label: 'Evening' }, { value: 'night', label: 'Night' }, { value: 'sunday', label: 'Sunday' }, { value: 'holiday', label: 'Holiday' },
]
export const kindsLabel = (k: OtKind[] | null | undefined) => (k ?? []).map(x => OT_KINDS.find(o => o.value === x)?.label ?? x).join(' · ')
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
  /** 593d: the kind of time ticked on the paper, and the group of workers the line belongs to. */
  kinds: OtKind[]
  group_no: number
  /** 593f: the job the overtime was for, and why someone new to it joined. */
  work_order_id?: string | null
  join_reason?: string | null
  // from v_overtime_lines
  ref?: string
  sheet_status?: OtStatus
  employee_name?: string | null
  project_name?: string | null
  filled_by_name?: string | null
  written_by_name?: string | null
  payroll_record?: string | null
  work_order_code?: string | null
  work_order_title?: string | null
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

export type OtRates = { day: number; night: number; rest: number; holiday: number; starts: string; ends: string }
const DEFAULT_RATES: OtRates = { day: 1.5, night: 1.75, rest: 2, holiday: 2.5, starts: '08:30', ends: '17:30' }

/** The staff overtime rates (payroll settings) and the working day (attendance settings), to explain each kind of time. */
export function useOtRates() {
  return useQuery({
    queryKey: ['overtime-rates'],
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<OtRates> => {
      const [o, a] = await Promise.all([
        supabase.from('labour_overtime_settings').select('staff_evening_multiplier, staff_night_multiplier, staff_rest_day_multiplier, staff_holiday_multiplier').maybeSingle(),
        supabase.from('attendance_settings').select('day_starts, day_ends').maybeSingle(),
      ])
      const r = (o.data ?? {}) as Record<string, number | null>
      const t = (a.data ?? {}) as Record<string, string | null>
      return {
        day: Number(r.staff_evening_multiplier ?? DEFAULT_RATES.day), night: Number(r.staff_night_multiplier ?? DEFAULT_RATES.night),
        rest: Number(r.staff_rest_day_multiplier ?? DEFAULT_RATES.rest), holiday: Number(r.staff_holiday_multiplier ?? DEFAULT_RATES.holiday),
        starts: (t.day_starts ?? DEFAULT_RATES.starts).slice(0, 5), ends: (t.day_ends ?? DEFAULT_RATES.ends).slice(0, 5),
      }
    },
  })
}

/** What each kind of time means, in the words used on screen and on the paper. */
export function otKindInfo(k: OtKind, r: OtRates = DEFAULT_RATES): string {
  switch (k) {
    case 'morning': return `Extra hours on a working day before work starts: from 06:00 until ${r.starts}. Paid ×${r.day}.`
    case 'evening': return `Extra hours on a working day after work ends: from ${r.ends} until 22:00. Paid ×${r.day}.`
    case 'night': return `Extra hours between 22:00 and 06:00. All the hours in this group count as night hours. Paid ×${r.night}.`
    case 'sunday': return `Work on Sunday, the weekly rest day: every hour counts. Ticks itself when the date is a Sunday. Paid ×${r.rest}.`
    case 'holiday': return `Work on a public holiday in the company calendar: every hour counts. Ticks itself when the date is a holiday. Paid ×${r.holiday}.`
  }
}

/** The kinds of time in Amharic, for the paper form. */
const OT_KIND_AM: Record<OtKind, string> = { morning: 'ጠዋት', evening: 'ምሽት', night: 'ሌሊት', sunday: 'እሁድ', holiday: 'በዓል' }

/** What each kind of time means, in Amharic, for the paper form. */
function otKindInfoAm(k: OtKind, r: OtRates): string {
  switch (k) {
    case 'morning': return `በስራ ቀን ስራ ከመጀመሩ በፊት የሚሰራ ተጨማሪ ሰዓት፡ ከ06:00 እስከ ${r.starts}። ክፍያ ×${r.day}።`
    case 'evening': return `በስራ ቀን ስራ ካለቀ በኋላ የሚሰራ ተጨማሪ ሰዓት፡ ከ${r.ends} እስከ 22:00። ክፍያ ×${r.day}።`
    case 'night': return `ከ22:00 እስከ 06:00 የሚሰራ ተጨማሪ ሰዓት። በዚህ ቡድን ያሉ ሰዓቶች በሙሉ እንደ ሌሊት ሰዓት ይቆጠራሉ። ክፍያ ×${r.night}።`
    case 'sunday': return `በእሁድ (የሳምንቱ የእረፍት ቀን) የሚሰራ ስራ፡ እያንዳንዱ ሰዓት ይቆጠራል። ክፍያ ×${r.rest}።`
    case 'holiday': return `በኩባንያው የቀን መቁጠሪያ ላይ ባለ የህዝብ በዓል የሚሰራ ስራ፡ እያንዳንዱ ሰዓት ይቆጠራል። ክፍያ ×${r.holiday}።`
  }
}

export type CrewMember = { id: string; employee_name: string; role: string | null; staff_type: string | null }

/**
 * Staff who can be put on an overtime sheet or a workshop job (active, not
 * terminated), for the tick lists. Through ot_crew() (594) so PMs and
 * operations managers, who can't read the staff table, get everyone too.
 */
export function useOtCrew() {
  return useQuery({
    queryKey: ['overtime-crew'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('ot_crew')
      if (error) throw error
      return (data ?? []) as CrewMember[]
    },
  })
}

export type PrintGroup = { work_date: string; project: string; kinds: OtKind[]; hours: number; task: string; names: string[]; job?: string }
/** A blank form printed for one work order: its code and title, project and crew filled in. */
export type PrintJob = { code: string | null; title: string; project: string }

/**
 * The paper form, laid out as PMs fill it: per group, the date, the project,
 * tick boxes for the kind of time, a box for the hours, what was done, and
 * the names to tick, each with a signature box. Blank: one group listing the
 * whole crew to tick. Filled: each saved group with the names ticked.
 */
export function overtimeFormHtml(sheet: { ref: string; written_by: string } | null, groups: PrintGroup[] | null, crew: string[] = [], rates: OtRates = DEFAULT_RATES, forJob: PrintJob | null = null) {
  const box = (on: boolean) => `<span class="cb">${on ? '✓' : ''}</span>`
  const fmt = (d: string) => `${ecAm(d)} <span class="en-i">${new Date(d + 'T00:00:00').toLocaleDateString('en-GB')}</span>`
  const blocks: (PrintGroup & { blank: boolean })[] = groups?.length
    ? groups.map(g => ({ ...g, blank: false }))
    : [{ work_date: '', project: forJob?.project ?? '', kinds: [], hours: 0, task: '', names: crew, blank: true, job: forJob ? [forJob.code, forJob.title].filter(Boolean).join(' · ') : '' }]
  const block = (g: PrintGroup & { blank: boolean }, i: number) => {
    const names = g.blank ? [...g.names, '', '', ''] : g.names
    const half = Math.ceil(names.length / 2)
    const cols = [names.slice(0, half), names.slice(half)]
    const table = (list: string[], start: number) => `
      <table><thead><tr><th class="num">${bi('ተ.ቁ', '#')}</th>${g.blank ? '<th class="tick">✓</th>' : ''}<th>${bi('ሰራተኛ', 'Worker')}</th><th class="sig">${bi('ፊርማ', 'Signature')}</th>${g.blank ? '' : '<th class="hr">HR</th>'}</tr></thead>
      <tbody>${list.map((n, j) => `<tr><td class="num">${start + j + 1}</td>${g.blank ? `<td class="tick">${box(false)}</td>` : ''}<td>${n ? esc(n) : '<span class="faint">ስም · Name</span>'}</td><td></td>${g.blank ? '' : '<td></td>'}</tr>`).join('')}</tbody></table>`
    return `
    <section>
      <header>
        <div><b>${COMPANY_NAME}</b><br><span class="t">${bi('የትርፍ ሰዓት ስራ መዝገብ', 'Overtime sheet')}</span></div>
        <div class="right">${sheet ? `<b>${esc(sheet.ref)}</b>` : `${biInline('የመዝገብ ቁ. (ቢሮ)', 'Sheet no. (office)')}: ____________`}<br>${forJob ? `${biInline('ለስራ ትዕዛዝ', 'For job')} <b>${esc(forJob.code ?? forJob.title)}</b>` : biInline(`ቡድን ${i + 1} ከ${blocks.length}`, `Group ${i + 1} of ${blocks.length}`)}</div>
      </header>
      <div class="grid">
        <div><label>${bi('ቀን', 'Date')}</label><div class="field">${g.work_date ? fmt(g.work_date) : ''}</div></div>
        <div class="wide"><label>${bi('ፕሮጀክት', 'Project')}</label><div class="field">${esc(g.project)}</div></div>
        <div class="wide"><label>${forJob || g.job ? bi('የስራ ትዕዛዝ', 'Work order') : bi('የስራ ትዕዛዝ (ካለ)', 'Work order (if any)')}</label><div class="field${forJob ? ' job' : ''}">${esc(g.job ?? '')}</div></div>
        <div><label>${bi('ሰዓት', 'Hours')}</label><div class="field hours">${g.hours || ''}</div></div>
      </div>
      <div class="kinds"><label>${bi('የሰዓቱ አይነት', 'Time')}</label>${OT_KINDS.map(k => `${box(g.kinds.includes(k.value))} ${OT_KIND_AM[k.value]} <span class="en-i">${k.label}</span>`).join('&nbsp;&nbsp;&nbsp;&nbsp;')}</div>
      <div class="info"><b>${biInline('የትኛውን ሳጥን ምልክት ማድረግ', 'Which box to tick')}</b>${OT_KINDS.map(k => `<div><b>${OT_KIND_AM[k.value]}:</b> ${esc(otKindInfoAm(k.value, rates))}</div>`).join('')}
        <div>ምሽቱ ከ22:00 በላይ ከቀጠለ፡ ከ22:00 በኋላ ያሉትን ሰዓቶች በሌላ ቡድን «ሌሊት» ብለው ይጻፉ። በእሁድ ወይም በበዓል ስራው እስከ ሌሊት ከቀጠለ «ሌሊት»ን ከ«እሁድ» ወይም ከ«በዓል» ጋር ምልክት ያድርጉ። ሰዓቱ ወይም ፕሮጀክቱ ከተለየ ሌላ ቡድን ይጠቀሙ።</div></div>
      <div class="task"><label>${bi('የተሰራው ስራ', 'Work done')}</label><div class="field">${esc(g.task)}</div></div>
      <p class="hint">${g.blank && forJob
        ? biInline('የዚህ ስራ ሰራተኞች ተዘርዝረዋል፡ ይህን ትርፍ ሰዓት የሰሩትን ሁሉ ምልክት ያድርጉ፤ እያንዳንዱ በራሱ መስመር ይፈርማል። ለስራው አዲስ የሆነ ሰው ካለ ስሙን ባዶ መስመር ላይ ይጻፉ፤ ለምን እንደተቀላቀለ «የተሰራው ስራ» ላይ ይጻፉ።', 'The crew of this job is listed: tick everyone who worked this overtime; each signs their own line. Someone new to the job: write their name on a spare line, and why they joined in Work done.')
        : g.blank ? biInline('ይህን ትርፍ ሰዓት የሰሩትን ሁሉ ምልክት ያድርጉ፤ እያንዳንዱ በራሱ መስመር ይፈርማል።', 'Tick everyone who worked this overtime; each signs their own line.')
        : biInline(`${g.names.length} ሰራተኛ፤ እያንዳንዱ በራሱ መስመር ይፈርማል።`, `${g.names.length} worker${g.names.length === 1 ? '' : 's'}; each signs their own line.`)}</p>
      <div class="two">${table(cols[0], 0)}${cols[1].length ? table(cols[1], half) : '<div></div>'}</div>
      <footer>
        <span>${biInline('የጻፈው (የፕሮጀክት ኃላፊ / የወርክሾፕ የቡድን መሪ)', 'Written by (PM / workshop lead)')}: <b>${sheet ? esc(sheet.written_by) : '______________________'}</b> &nbsp; ${biInline('ፊርማ', 'Signature')}: ______________</span>
        <span>${biInline('የሰው ሃብት፡ ያጸደቀው', 'HR: approved by')} ______________ ${biInline('ቀን', 'date')} ________ ${biInline('ፊርማ', 'signature')} ________</span>
      </footer>
    </section>`
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>${sheet ? esc(sheet.ref) : 'Overtime sheet'}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font-family: ${PAPER_FONT}; color: #111; margin: 0; }
    ${BI_CSS}
    section { page-break-after: always; }
    header { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 10px; }
    header .t { font-size: 16px; font-weight: bold; } .right { text-align: right; }
    label { display: block; font-size: 10px; color: #333; font-weight: 600; margin-bottom: 2px; }
    .field { border: 1px solid #555; min-height: 24px; padding: 4px 6px; font-size: 12px; box-sizing: border-box; }
    .grid { display: grid; grid-template-columns: 150px 1fr 1fr 70px; gap: 8px; }
    .field.job { font-weight: bold; }
    .hours { text-align: center; font-weight: bold; font-size: 14px; }
    .kinds { margin-top: 8px; font-size: 12px; } .kinds label { display: inline-block; margin-right: 10px; vertical-align: middle; }
    .cb { display: inline-block; width: 13px; height: 13px; border: 1.3px solid #333; text-align: center; line-height: 13px; font-size: 11px; vertical-align: -2px; }
    .task { margin-top: 8px; } .task .field { min-height: 34px; }
    .info { margin-top: 6px; border: 1px solid #999; background: #f6f6f6; padding: 5px 8px; font-size: 9px; line-height: 1.45; }
    .info > b { display: block; font-size: 9.5px; margin-bottom: 1px; }
    .hint { font-size: 9px; color: #555; margin: 8px 0 4px; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: start; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #555; font-size: 10px; height: 24px; padding: 1px 4px; }
    th { height: auto; padding: 3px; background: #f3f3f3; }
    .num { width: 20px; text-align: center; } .tick { width: 22px; text-align: center; } .sig { width: 80px; } .hr { width: 30px; }
    .faint { color: #aaa; font-size: 9px; }
    footer { display: flex; flex-direction: column; gap: 10px; font-size: 10px; margin-top: 12px; }
  </style></head><body>${blocks.map(block).join('')}</body></html>`
}

export function printHtml(html: string) {
  const w = window.open('', '_blank')
  if (!w) return false
  w.document.write(html)
  w.document.close(); w.focus()
  setTimeout(() => w.print(), 400)
  return true
}
