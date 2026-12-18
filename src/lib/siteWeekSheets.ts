import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { addDays } from '@/lib/labour'

// The site week sheet (608): each Monday the office or the PM prints one per
// site, with the names of the people who work there and a Monday-to-Saturday
// table, morning and afternoon. It goes to the site, comes back filled, and
// the PM enters it on the week sheet and keeps a photo of it. Pay follows
// the sheet.

export interface SheetName { kind: 'staff' | 'casual'; staff_id: string; name: string; trade: string | null }
export interface SiteSheetStatus {
  project_id: string
  project_name: string
  pm_name: string | null
  printed_at: string | null
  returned_at: string | null
  returned_by_name: string | null
  photo_path: string | null
  days_entered: number
  casual_days: number
  staff_days: number
}

export const SHEET_DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const AM_DAYS = ['ሰኞ', 'ማክሰኞ', 'ረቡዕ', 'ሐሙስ', 'ዓርብ', 'ቅዳሜ']
// Room for a few people the list doesn't have; a long list keeps to one page.
const blankRows = (n: number) => Math.max(4, Math.min(8, 34 - n))

export function useSiteSheetsStatus(week: string) {
  return useQuery({
    queryKey: ['site-week-sheets', week],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('site_week_sheets_status', { p_week: week })
      if (error) throw error
      return (data ?? []) as SiteSheetStatus[]
    },
  })
}

export async function sheetNames(project: string, week: string): Promise<SheetName[]> {
  const { data, error } = await supabase.rpc('site_week_sheet_names', { p_project: project, p_week: week })
  if (error) throw error
  return (data ?? []) as SheetName[]
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const short = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

/**
 * A week's attendance sheet, one A4 landscape page each: the names, and the
 * week's table to tick. A site job order's sheet (609) is for our staff on its
 * crew and is signed by the PM; the site week sheet is for Tier 2 workers.
 */
export interface SheetPage {
  project: string
  pm: string | null
  week: string
  names: SheetName[]
  /** A site job order's sheet: its code and title. */
  job?: { code: string | null; title: string }
}
export function siteSheetHtml(sheets: SheetPage[]) {
  const page = (s: SheetPage) => {
    const dates = SHEET_DAYS.map((_, i) => addDays(s.week, i))
    const blanks = s.job ? 2 : blankRows(s.names.length)
    const tight = s.names.length + blanks > 26
    const rows = [...s.names.map(n => ({ name: n.name, note: n.kind === 'staff' ? (s.job ? (n.trade ?? '') : 'Kuncho staff') : (n.trade ?? '') })), ...Array.from({ length: blanks }, () => ({ name: '', note: '' }))]
    const kind = s.job ? 'Job order attendance sheet · የስራ ትዕዛዝ የመገኘት መዝገብ' : 'Site week sheet · Tier 2 · የሳምንቱ የሳይት መዝገብ'
    return `<section class="page${tight ? ' tight' : ''}">
      <header>
        <div><b>KUNCHO</b> · ${kind}</div>
        <div class="site">${s.job ? `${esc(s.job.code ?? '')} ${esc(s.job.title)}` : esc(s.project)}</div>
        <div>${s.job ? `${esc(s.project)} · ` : ''}Week ${esc(short(dates[0]))} – ${esc(short(dates[5]))}${s.pm ? ` · PM ${esc(s.pm)}` : ''}</div>
      </header>
      <table>
        <thead>
          <tr><th rowspan="2" class="num">#</th><th rowspan="2" class="name">Name · ስም</th>${dates.map((d, i) => `<th colspan="2">${SHEET_DAYS[i]} ${esc(short(d))}<br><span class="am">${AM_DAYS[i]}</span></th>`).join('')}<th rowspan="2" class="tot">Days</th></tr>
          <tr>${dates.map(() => '<th class="half">AM</th><th class="half">PM</th>').join('')}</tr>
        </thead>
        <tbody>
          ${rows.map((r, i) => `<tr><td class="num">${i + 1}</td><td class="name">${esc(r.name)}${r.note ? `<span class="note">${esc(r.note)}</span>` : ''}</td>${dates.map(() => '<td></td><td></td>').join('')}<td></td></tr>`).join('')}
        </tbody>
      </table>
      ${s.job
        ? `<p class="rule">Tick ✓ each half day the person worked on this job order on site. A day counts as on site only once the PM has signed this sheet. · በዚህ መዝገብ ላይ ያልተመዘገበ ቀን በሳይት እንደተገኘ አይቆጠርም።</p>
      <footer><span>Signed by the PM: ______________________</span><span>Signature: ______________</span><span>Date: ____________</span></footer>`
        : `<p class="rule">Tick ✓ each half day the person was on this site. Days not on this sheet are not paid. · የስራ ቀኑ በዚህ መዝገብ ላይ ካልተመዘገበ አይከፈልም።</p>
      <footer><span>Filled by (PM): ______________________</span><span>Signature: ______________</span><span>Date: ____________</span></footer>`}
    </section>`
  }
  return `<!doctype html><html><head><meta charset="utf-8"><title>Site week sheets</title><style>
    @page { size: A4 landscape; margin: 10mm; }
    body { font-family: 'Noto Sans Ethiopic', Arial, sans-serif; color: #111; margin: 0; }
    .page { page-break-after: always; } .page:last-child { page-break-after: auto; }
    header { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 11px; margin-bottom: 6px; }
    header .site { font-size: 16px; font-weight: 700; }
    table { width: 100%; border-collapse: collapse; font-size: 11px; }
    th, td { border: 1px solid #555; padding: 0 3px; height: 22px; }
    .tight td { height: 15px; font-size: 10px; }
    th { background: #eee; font-weight: 600; font-size: 10px; text-align: center; }
    .am { font-weight: 400; font-size: 9px; }
    .num { width: 18px; text-align: center; } .name { width: 190px; text-align: left; } .half { width: 26px; } .tot { width: 34px; }
    .note { margin-left: 6px; color: #666; font-size: 9px; }
    .rule { font-size: 10px; margin: 6px 0 0; }
    footer { display: flex; justify-content: space-between; font-size: 11px; margin-top: 14px; }
  </style></head><body>${sheets.map(page).join('')}</body></html>`
}

/** Our staff on a job order's crew, for its attendance sheet: the lead first. */
export function crewForSheet(people: { staff_id: string | null; name: string; casual: boolean | null; is_lead: boolean | null; on_crew: boolean; role: string | null }[]): SheetName[] {
  const ours = people.filter(p => p.on_crew && p.staff_id && !p.casual)
  return [...ours.filter(p => p.is_lead), ...ours.filter(p => !p.is_lead)]
    .map(p => ({ kind: 'staff' as const, staff_id: p.staff_id!, name: p.name, trade: p.is_lead ? 'Lead' : p.role }))
}

export interface JoSheetStatus {
  work_order_id: string
  code: string | null
  title: string
  project_id: string
  project_name: string
  pm_name: string | null
  staff_on_crew: number
  signed_at: string | null
  signed_by_name: string | null
  photo_path: string | null
  skipped: number
}

export function useJoSheetsStatus(week: string) {
  return useQuery({
    queryKey: ['wo-attendance-status', week],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('wo_attendance_status', { p_week: week })
      if (error) throw error
      return (data ?? []) as JoSheetStatus[]
    },
  })
}
