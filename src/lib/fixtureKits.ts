// Fixture kits, a job's counts against its kit, and the store's paper sheet
// (migration 625). Fixtures are Kuncho's own stock and come back after each
// event: a job starts from a kit and only the differences are kept
// ("Stage set A, +2 decks, no steps"). The store works on paper, so each job
// gets a printed store sheet with a code; the filled sheet's photo and the
// lines that differ are typed back against the job.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { COMPANY_NAME } from '@/lib/documentTheme'
import { BI_CSS, PAPER_FONT, bi, biInline, ecAm } from '@/lib/paperAmharic'
import { addisToday } from '@/lib/attendance'
import type { DeliveryPhoto } from '@/types/database'

export type FixtureKind = 'piece' | 'structure'

export interface FixtureType {
  id: string
  name: string
  unit: string
  owned_qty: number
  note: string | null
  active: boolean
  kind: FixtureKind
  details: string | null
  photos: DeliveryPhoto[]
  made_for_project_id: string | null
}

export interface FixtureKit {
  id: string
  name: string
  note: string | null
  active: boolean
  lines: { fixture_type_id: string; quantity: number; sort_order: number }[]
}

export interface EarlierAssembly { project_name: string; note: string | null; photos: DeliveryPhoto[]; by: string | null; at: string | null }

export interface JobKitLine {
  fixture_id: string | null
  fixture_type_id: string | null
  name: string
  unit: string
  quantity: number
  kit_qty: number | null
  still_out: number
  sent: number
  back: number
  missing: number
  damaged: number
  kind: FixtureKind | null
  details: string | null
  assembly_note: string | null
  assembly_photos: DeliveryPhoto[]
  assembly_by_name: string | null
  assembly_at: string | null
  earlier: EarlierAssembly[]
}

export interface JobKit {
  project_id: string
  project_name: string
  department: string | null
  start_date: string | null
  kit_id: string | null
  kit_name: string | null
  sheet_code: string | null
  summary: string
  lines: JobKitLine[]
  can_edit: boolean
  closed: boolean
  pm_name?: string | null
}

export interface FixtureStockRow {
  id: string
  name: string
  unit: string
  note: string | null
  active: boolean
  kind: FixtureKind
  details: string | null
  photos: DeliveryPhoto[]
  made_for_project_id: string | null
  made_for_name: string | null
  owned: number
  out: number
  repair: number
  lost: number
  in_store: number
  short: number
  at: { project_id: string; project_name: string; qty: number }[]
}

export interface NewStructure {
  piece_id: string
  name: string
  quantity: number | null
  project_id: string
  project_name: string
  event_end: string | null
  returned_at: string | null
  store_outcome: string | null
  reuse_qty: number | null
}

export interface PaperCheck { id: string; code: string; kind: 'dispatch' | 'return'; entered_from: 'phone' | 'paper'; sheet_code: string | null; photos: DeliveryPhoto[]; checked_at: string; checked_by_name: string | null }

export const KIND_LABEL: Record<FixtureKind, string> = { piece: 'Piece', structure: 'Structure' }

export function useFixtureTypes() {
  return useQuery({
    queryKey: ['fixture-types'],
    queryFn: async () => {
      const { data, error } = await supabase.from('fixture_types').select('id, name, unit, owned_qty, note, active, kind, details, photos, made_for_project_id').order('name')
      if (error) throw error
      return (data ?? []) as FixtureType[]
    },
  })
}

export function useFixtureKits() {
  return useQuery({
    queryKey: ['fixture-kits'],
    queryFn: async () => {
      const { data, error } = await supabase.from('fixture_kits')
        .select('id, name, note, active, lines:fixture_kit_lines(fixture_type_id, quantity, sort_order)').order('name')
      if (error) throw error
      return ((data ?? []) as FixtureKit[]).map(k => ({ ...k, lines: [...(k.lines ?? [])].sort((a, b) => a.sort_order - b.sort_order) }))
    },
  })
}

export function useJobKit(projectId: string) {
  return useQuery({
    queryKey: ['project-fixture-kit', projectId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('project_fixture_kit', { p_project: projectId })
      if (error) throw error
      return data as JobKit
    },
  })
}

/** The job's checks that came in from the paper sheet, with the sheet photo. */
export function usePaperChecks(projectId: string) {
  return useQuery({
    queryKey: ['fixture-paper-checks', projectId],
    queryFn: async () => {
      const { data, error } = await supabase.from('fixture_checks')
        .select('id, code, kind, entered_from, sheet_code, photos, checked_at, checked_by_name')
        .eq('project_id', projectId).eq('entered_from', 'paper').order('checked_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as PaperCheck[]
    },
  })
}

export function useFixtureStock() {
  return useQuery({
    queryKey: ['fixture-stock'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fixture_stock')
      if (error) throw error
      return (data ?? []) as FixtureStockRow[]
    },
  })
}

export function useNewStructures() {
  return useQuery({
    queryKey: ['fixture-new-structures'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('fixture_new_structures')
      if (error) throw error
      return (data ?? []) as NewStructure[]
    },
  })
}

export const n = (v: number | string | null | undefined) => {
  const x = Number(v ?? 0)
  return Number.isInteger(x) ? String(x) : x.toFixed(2).replace(/\.?0+$/, '')
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}
const greg = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB')
const dual = (d: string) => `${ecAm(d)} <span class="en-i">${greg(d)}</span>`

/**
 * The job's store sheet: one A4 page with the sheet code big at the top, the
 * kit line, and one row per piece with the printed count. The store writes
 * what went out and what came back (fine, damaged, missing) by hand and signs.
 */
export function storeSheetHtml(k: JobKit) {
  const lines = k.lines.filter(l => l.fixture_id && Number(l.quantity) > 0)
  const rows = [...lines.map((l, i) => `<tr>
      <td class="num">${i + 1}</td>
      <td>${esc(l.name)}${l.kind === 'structure' ? ' <span class="faint">· structure</span>' : ''}</td>
      <td class="q">${n(l.quantity)} ${esc(l.unit)}</td>
      <td class="w"></td><td class="w"></td><td class="w"></td><td class="w"></td><td class="nt"></td></tr>`),
    ...Array.from({ length: 3 }).map((_, i) => `<tr><td class="num">${lines.length + i + 1}</td><td><span class="faint">ሌላ · Other</span></td><td class="q"></td><td class="w"></td><td class="w"></td><td class="w"></td><td class="w"></td><td class="nt"></td></tr>`)].join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(k.sheet_code ?? '')} · ${esc(k.project_name)}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font-family: ${PAPER_FONT}; color: #111; margin: 0; }
    ${BI_CSS}
    header { display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 8px; }
    header .t { font-size: 16px; font-weight: bold; }
    .code { font-size: 24px; font-weight: bold; letter-spacing: 1px; border: 2px solid #111; padding: 4px 10px; }
    .right { text-align: right; font-size: 11px; }
    .grid { display: grid; grid-template-columns: 1.4fr 1fr 1fr; gap: 8px; margin-bottom: 6px; }
    label { display: block; font-size: 10px; color: #333; font-weight: 600; margin-bottom: 2px; }
    .field { border: 1px solid #555; min-height: 22px; padding: 3px 6px; font-size: 12px; }
    .kit { font-size: 12px; margin: 6px 0 8px; padding: 5px 8px; background: #f3f3f3; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #555; font-size: 11px; height: 26px; padding: 1px 4px; vertical-align: middle; }
    th { height: auto; padding: 3px; background: #f3f3f3; font-size: 10px; }
    .num { width: 22px; text-align: center; } .q { width: 62px; text-align: right; } .w { width: 54px; } .nt { width: 120px; }
    .faint { color: #999; font-size: 9px; }
    .hint { font-size: 9.5px; color: #333; margin: 8px 0 4px; }
    .sign { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; font-size: 10px; margin-top: 18px; }
    .sign div { border-top: 1px solid #555; padding-top: 3px; }
    footer { font-size: 9px; margin-top: 10px; color: #444; }
  </style></head><body>
  <header>
    <div><b>${COMPANY_NAME}</b><br><span class="t">${bi('የፊክስቸር መጋዘን ቅጽ', 'Fixture store sheet')}</span></div>
    <div class="right"><div class="code">${esc(k.sheet_code ?? '')}</div>${biInline('የታተመበት', 'Printed')} ${dual(addisToday())}</div>
  </header>
  <div class="grid">
    <div><label>${bi('ፕሮጀክት', 'Job')}</label><div class="field">${esc(k.project_name)}</div></div>
    <div><label>${bi('ኃላፊ', 'Job owner')}</label><div class="field">${esc(k.pm_name ?? '')}</div></div>
    <div><label>${bi('የወጣበት ቀን', 'Out on')}</label><div class="field"></div></div>
  </div>
  <div class="kit"><b>${biInline('ኪት', 'Kit')}:</b> ${esc(k.summary || '—')}</div>
  <p class="hint">${bi('በወጣበት ቀን የወጣውን ቁጥር ይጻፉ። ሲመለስ ደህና፣ የተበላሸ እና የጠፋውን ይጻፉ። የተለየ ነገር ካለ በማስታወሻ ይጻፉ።', 'When it goes out, write how many went. When it comes back, write how many are fine, damaged and missing. Note anything that differs.')}</p>
  <table>
    <thead><tr><th class="num">#</th><th>${bi('እቃ', 'Piece')}</th><th class="q">${bi('የታዘዘ', 'Printed')}</th>
      <th class="w">${bi('የወጣ', 'Went out')}</th><th class="w">${bi('ደህና', 'Back fine')}</th><th class="w">${bi('የተበላሸ', 'Damaged')}</th><th class="w">${bi('የጠፋ', 'Missing')}</th><th class="nt">${bi('ማስታወሻ', 'Note')}</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <div class="sign">
    <div>${bi('ያወጣው (መጋዘን) ፊርማ እና ቀን', 'Sent out by (store): signature and date')}</div>
    <div>${bi('የተረከበው ፊርማ', 'Taken by: signature')}</div>
    <div>${bi('የተመለሰውን የተቀበለው (መጋዘን) ፊርማ እና ቀን', 'Received back by (store): signature and date')}</div>
    <div>${bi('የመለሰው ፊርማ', 'Brought back by: signature')}</div>
  </div>
  <footer>${biInline('ቅጹ ከተሞላ በኋላ ፎቶ ተነስቶ በሲስተሙ ውስጥ ከዚህ ኮድ ጋር ይገባል።', `After filling it in, take a photo and add it in Kuncho under this code (${esc(k.sheet_code ?? '')}), on the job's Scope &amp; close-out tab.`)}</footer>
  </body></html>`
}
