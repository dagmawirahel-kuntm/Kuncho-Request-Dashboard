// Printed papers for a job (workshop job order): the job card the lead keeps
// and the store sheet that goes to the store with it. Both carry the job's
// code so what is written on them can be typed back against the job.
import { COMPANY_NAME } from '@/lib/documentTheme'
import { toEthiopian, ETHIOPIAN_MONTHS } from '@/lib/ethiopianCalendar'
import { addisToday } from '@/lib/attendance'

export type JobForPrint = { ref: string | null; title: string; project: string; due: string; lead: string; note: string; crew: string[] }

function esc(s: string) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}
const ec = (d: string) => { const e = toEthiopian(d); return `${e.day} ${ETHIOPIAN_MONTHS[e.month - 1]} ${e.year}` }

/**
 * The job card for the lead: the job, the note explaining it, the crew (each
 * with a box to tick for the day and a signature), and a row for each day
 * where the lead ticks how it stands and writes what was done or what is
 * holding it up.
 */
function jobCardSection(j: JobForPrint) {
  const box = '<span class="cb"></span>'
  const names = [...j.crew, '', '']
  const half = Math.ceil(names.length / 2)
  const table = (list: string[], start: number) => `<table><thead><tr><th class="num">#</th><th>Crew</th><th class="sig">Signature</th></tr></thead>
    <tbody>${list.map((n, i) => `<tr><td class="num">${start + i + 1}</td><td>${n ? esc(n) : '<span class="faint">Name</span>'}</td><td></td></tr>`).join('')}</tbody></table>`
  return `<section class="card">
    <header>
      <div><b>${COMPANY_NAME}</b><br><span class="t">Workshop job card</span></div>
      <div class="right">${j.ref ? `<b>${esc(j.ref)}</b><br>` : ''}Printed ${new Date(addisToday() + 'T00:00:00').toLocaleDateString('en-GB')} · ${ec(addisToday())}</div>
    </header>
    <div class="grid">
      <div><label>Job</label><div class="field">${esc(j.title)}</div></div>
      <div><label>Project</label><div class="field">${esc(j.project)}</div></div>
      <div><label>Due</label><div class="field">${j.due ? `${new Date(j.due + 'T00:00:00').toLocaleDateString('en-GB')}` : ''}</div></div>
      <div><label>Lead</label><div class="field">${esc(j.lead)}</div></div>
    </div>
    <div class="note"><label>Note: the work</label><div class="field">${esc(j.note)}</div></div>
    <h3>Crew</h3>
    <div class="two">${table(names.slice(0, half), 0)}${table(names.slice(half), half)}</div>
    <h3>End of each day: the lead ticks how it stands and writes what was done, or what is holding it up</h3>
    <table class="days"><thead><tr><th class="d">Date</th><th class="st">How it stands</th><th>Note: done today / holding it up</th><th class="ls">Lead signature</th></tr></thead>
      <tbody>${Array.from({ length: 8 }).map(() => `<tr><td></td><td class="st">${box}Started ${box}Going ${box}Finished ${box}Held up</td><td></td><td></td></tr>`).join('')}</tbody></table>
    <footer>Keep the card with the job. The office types each day's line into the Workshop Day Sheet; the card goes back to the office when the job is finished.</footer>
  </section>`
}

const rows = (n: number, cols: number) => Array.from({ length: n }).map((_, i) => `<tr><td class="num">${i + 1}</td>${'<td></td>'.repeat(cols)}</tr>`).join('')

/**
 * The store sheet for a job: everything the store gives out for it and
 * everything brought back from projects, written by hand and signed, in three
 * parts: materials from the store, tools from the store, items returned.
 */
function storeSheetSection(j: JobForPrint) {
  const printed = `${new Date(addisToday() + 'T00:00:00').toLocaleDateString('en-GB')} · ${ec(addisToday())}`
  return `<section class="store">
    <header>
      <div><b>${COMPANY_NAME}</b><br><span class="t">Store sheet</span></div>
      <div class="right">${j.ref ? `<b>Job ${esc(j.ref)}</b><br>` : 'Job no.: ____________<br>'}Printed ${printed}</div>
    </header>
    <div class="grid">
      <div><label>Job</label><div class="field">${esc(j.title)}</div></div>
      <div><label>Project</label><div class="field">${esc(j.project)}</div></div>
      <div><label>Due</label><div class="field">${j.due ? new Date(j.due + 'T00:00:00').toLocaleDateString('en-GB') : ''}</div></div>
      <div><label>Lead</label><div class="field">${esc(j.lead)}</div></div>
    </div>
    <p class="hint">Everything the store gives out for this job, and everything brought back from projects, is written here and signed. Write the job number on every store slip. The store keeps this sheet.</p>

${storeTables({ materials: 12, tools: 7, returned: 7 })}
    <footer class="sign">
      <span>Store keeper: ______________________ Signature: ____________</span>
      <span>Lead: ______________________ Signature: ____________</span>
    </footer>
  </section>`
}

/** The store sheet's three tables, each with as many rows as asked (0 leaves it out). */
function storeTables(n: { materials: number; tools: number; returned: number }) {
  return [
    n.materials ? `<h3><span class="sec">1</span> Materials from the store</h3>
    <table><thead><tr><th class="num">#</th><th class="d">Date</th><th>Item</th><th class="u">Unit</th><th class="q">Qty asked</th><th class="q">Qty given</th><th class="nm">Asked by</th><th class="sg">Given by (store)</th><th class="sg">Received by</th></tr></thead>
      <tbody>${rows(n.materials, 8)}</tbody></table>` : '',
    n.tools ? `<h3><span class="sec">2</span> Tools from the store <span class="sub">(to come back)</span></h3>
    <table><thead><tr><th class="num">#</th><th class="d">Date out</th><th>Tool</th><th class="u">Tag / No.</th><th class="nm">Taken by</th><th class="sg">Signature</th><th class="d">Date back</th><th class="u">Condition</th><th class="sg">Store</th></tr></thead>
      <tbody>${rows(n.tools, 8)}</tbody></table>` : '',
    n.returned ? `<h3><span class="sec">3</span> Items returned from projects</h3>
    <table><thead><tr><th class="num">#</th><th class="d">Date</th><th>Item</th><th class="q">Qty</th><th class="u">Condition</th><th class="nm">From project / site</th><th class="nm">Returned by</th><th class="sg">Received (store)</th></tr></thead>
      <tbody>${rows(n.returned, 7)}</tbody></table>` : '',
  ].join('\n')
}

export type StorePart = 'all' | 'materials' | 'tools' | 'returned'
export const STORE_PARTS: { value: StorePart; label: string }[] = [
  { value: 'materials', label: 'Materials' }, { value: 'tools', label: 'Tools' }, { value: 'returned', label: 'Items returned' }, { value: 'all', label: 'All three' },
]

/**
 * An extra page for the store sheet, for when its tables fill up: the job's
 * number and name at the top, then only rows, for one part (a full page of
 * it) or all three. Kept stapled to the store sheet.
 */
function storeExtraSection(j: JobForPrint, part: StorePart) {
  const n = part === 'all' ? { materials: 16, tools: 9, returned: 9 }
    : { materials: part === 'materials' ? 36 : 0, tools: part === 'tools' ? 36 : 0, returned: part === 'returned' ? 36 : 0 }
  return `<section class="store">
    <header>
      <div><b>${COMPANY_NAME}</b><br><span class="t">Store sheet · extra page</span></div>
      <div class="right">${j.ref ? `<b>Job ${esc(j.ref)}</b>` : 'Job no.: ____________'}<br>Extra page no. ______</div>
    </header>
    <p class="hint"><b>${esc(j.title)}</b>${j.project ? ` · ${esc(j.project)}` : ''}. Carries on from the store sheet for this job; keep it stapled to it.</p>
    ${storeTables(n)}
    <footer class="sign">
      <span>Store keeper: ______________________ Signature: ____________</span>
      <span>Lead: ______________________ Signature: ____________</span>
    </footer>
  </section>`
}

/** The job card, the store sheet, or both, as one printable document (each on its own page). */
export function jobPrintHtml(j: JobForPrint, what: { card?: boolean; store?: boolean; extra?: StorePart } = { card: true, store: true }) {
  const parts = [what.card !== false ? jobCardSection(j) : '', what.store !== false ? storeSheetSection(j) : '', what.extra ? storeExtraSection(j, what.extra) : ''].filter(Boolean).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${j.ref ? esc(j.ref) + ' · ' : ''}${esc(j.title)}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font-family: Arial, "Noto Sans Ethiopic", sans-serif; color: #111; margin: 0; }
    header { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 10px; }
    header .t { font-size: 16px; font-weight: bold; } .right { text-align: right; }
    label { display: block; font-size: 9px; color: #555; text-transform: uppercase; letter-spacing: .04em; margin-bottom: 2px; }
    .field { border: 1px solid #555; min-height: 24px; padding: 4px 6px; font-size: 12px; box-sizing: border-box; }
    .grid { display: grid; grid-template-columns: 1fr 1fr 130px 170px; gap: 8px; }
    .note { margin-top: 8px; } .note .field { min-height: 70px; white-space: pre-wrap; }
    h3 { font-size: 11px; margin: 12px 0 4px; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; align-items: start; }
    table { width: 100%; border-collapse: collapse; table-layout: fixed; }
    th, td { border: 1px solid #555; font-size: 10px; height: 24px; padding: 1px 4px; vertical-align: middle; }
    th { height: auto; padding: 3px; background: #f3f3f3; }
    .num { width: 20px; text-align: center; } .sig { width: 90px; } .d { width: 70px; } .st { width: 230px; font-size: 10px; } .ls { width: 80px; }
    .cb { display: inline-block; width: 11px; height: 11px; border: 1.2px solid #333; vertical-align: -1px; margin-right: 3px; }
    .faint { color: #aaa; font-size: 9px; }
    .days td { height: 34px; }
    footer { font-size: 9px; margin-top: 8px; color: #444; }
  
    section { page-break-after: always; }
    section:last-child { page-break-after: auto; }
    .store .grid { margin-bottom: 4px; }
    .hint { font-size: 9px; color: #444; margin: 6px 0 2px; }
    .store h3 { display: flex; align-items: center; gap: 6px; font-size: 11.5px; margin: 10px 0 4px; }
    .store h3 .sub { font-weight: normal; color: #666; font-size: 9px; }
    .sec { display: inline-block; width: 16px; height: 16px; border-radius: 50%; background: #111; color: #fff; font-size: 10px; text-align: center; line-height: 16px; }
    .store td { height: 21px; }
    .u { width: 58px; } .q { width: 52px; } .nm { width: 92px; } .sg { width: 84px; }
    .sign { display: flex; justify-content: space-between; font-size: 10px; margin-top: 14px; color: #111; }
  </style></head><body>${parts}</body></html>`
}
