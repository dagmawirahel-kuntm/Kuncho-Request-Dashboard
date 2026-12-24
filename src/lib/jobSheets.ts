// Printed papers for a job (workshop work order): the work order card the lead keeps
// and the store sheet that goes to the store with it. Both carry the job's
// code so what is written on them can be typed back against the job.
import { COMPANY_NAME } from '@/lib/documentTheme'
import { BI_CSS, PAPER_FONT, bi, biInline, ecAm } from '@/lib/paperAmharic'
import { addisToday } from '@/lib/attendance'

export type JobForPrint = { ref: string | null; title: string; project: string; due: string; lead: string; note: string; crew: string[] }

function esc(s: string) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
}
const greg = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-GB')
/** Ethiopian date first, the Gregorian one small. */
const dual = (d: string) => `${ecAm(d)} <span class="en-i">${greg(d)}</span>`

/**
 * The work order card for the lead: the job, the note explaining it, the crew (each
 * with a box to tick for the day and a signature), and a row for each day
 * where the lead ticks how it stands and writes what was done or what is
 * holding it up.
 */
function jobCardSection(j: JobForPrint) {
  const box = '<span class="cb"></span>'
  const names = [...j.crew, '', '']
  const half = Math.ceil(names.length / 2)
  const table = (list: string[], start: number) => `<table><thead><tr><th class="num">${bi('ተ.ቁ', '#')}</th><th>${bi('ሰራተኞች', 'Crew')}</th><th class="sig">${bi('ፊርማ', 'Signature')}</th></tr></thead>
    <tbody>${list.map((n, i) => `<tr><td class="num">${start + i + 1}</td><td>${n ? esc(n) : '<span class="faint">ስም · Name</span>'}</td><td></td></tr>`).join('')}</tbody></table>`
  return `<section class="card">
    <header>
      <div><b>${COMPANY_NAME}</b><br><span class="t">${bi('የስራ ካርድ', 'Work order card')}</span></div>
      <div class="right">${j.ref ? `<b>${esc(j.ref)}</b><br>` : ''}${biInline('የታተመበት', 'Printed')} ${dual(addisToday())}</div>
    </header>
    <div class="grid">
      <div><label>${bi('ስራ', 'Job')}</label><div class="field">${esc(j.title)}</div></div>
      <div><label>${bi('ፕሮጀክት', 'Project')}</label><div class="field">${esc(j.project)}</div></div>
      <div><label>${bi('የሚያልቅበት ቀን', 'Due')}</label><div class="field">${j.due ? dual(j.due) : ''}</div></div>
      <div><label>${bi('የቡድን መሪ', 'Lead')}</label><div class="field">${esc(j.lead)}</div></div>
    </div>
    <div class="note"><label>${bi('ማስታወሻ፡ የስራው ዝርዝር', 'Note: the work')}</label><div class="field">${esc(j.note)}</div></div>
    <h3>${biInline('ሰራተኞች', 'Crew')}</h3>
    <div class="two">${table(names.slice(0, half), 0)}${table(names.slice(half), half)}</div>
    <h3>${bi('በየቀኑ መጨረሻ፡ የቡድን መሪው የስራውን ሁኔታ ምልክት ያደርጋል፤ የተሰራውን ወይም ስራውን ያቆመውን ነገር ይጽፋል', 'End of each day: the lead ticks how it stands and writes what was done, or what is holding it up')}</h3>
    <table class="days"><thead><tr><th class="d">${bi('ቀን', 'Date')}</th><th class="st">${bi('የስራው ሁኔታ', 'How it stands')}</th><th>${bi('ማስታወሻ፡ ዛሬ የተሰራው / ስራውን ያቆመው', 'Note: done today / holding it up')}</th><th class="ls">${bi('የቡድን መሪ ፊርማ', 'Lead signature')}</th></tr></thead>
      <tbody>${Array.from({ length: 8 }).map(() => `<tr><td></td><td class="st">${box}ተጀመረ ${box}በሂደት ላይ ${box}ተጠናቀቀ ${box}ቆሟል<span class="en">Started · Going · Finished · Held up</span></td><td></td><td></td></tr>`).join('')}</tbody></table>
    <footer>${biInline('ካርዱ ከስራው ጋር ይቀመጥ። ቢሮው የየቀኑን መስመር ወደ ሲስተሙ ያስገባል፤ ስራው ሲጠናቀቅ ካርዱ ወደ ቢሮ ይመለሳል።', "Keep the card with the job. The office types each day's line into the Workshop Day Sheet; the card goes back to the office when the job is finished.")}</footer>
  </section>`
}

const rows = (n: number, cols: number) => Array.from({ length: n }).map((_, i) => `<tr><td class="num">${i + 1}</td>${'<td></td>'.repeat(cols)}</tr>`).join('')

/**
 * The store sheet for a job: everything the store gives out for it and
 * everything brought back from projects, written by hand and signed, in three
 * parts: materials from the store, tools from the store, items returned.
 */
function storeSheetSection(j: JobForPrint) {
  const printed = dual(addisToday())
  return `<section class="store">
    <header>
      <div><b>${COMPANY_NAME}</b><br><span class="t">${bi('የስቶር መዝገብ', 'Store sheet')}</span></div>
      <div class="right">${j.ref ? `<b>${esc(j.ref)}</b><br>` : `${biInline('የስራ ትዕዛዝ ቁ.', 'Job no.')}: ____________<br>`}${biInline('የታተመበት', 'Printed')} ${printed}</div>
    </header>
    <div class="grid">
      <div><label>${bi('ስራ', 'Job')}</label><div class="field">${esc(j.title)}</div></div>
      <div><label>${bi('ፕሮጀክት', 'Project')}</label><div class="field">${esc(j.project)}</div></div>
      <div><label>${bi('የሚያልቅበት ቀን', 'Due')}</label><div class="field">${j.due ? dual(j.due) : ''}</div></div>
      <div><label>${bi('የቡድን መሪ', 'Lead')}</label><div class="field">${esc(j.lead)}</div></div>
    </div>
    <p class="hint">${biInline('ስቶሩ ለዚህ ስራ የሚሰጠው ሁሉ እና ከፕሮጀክቶች የሚመለሰው ሁሉ እዚህ ተጽፎ ይፈረማል። በእያንዳንዱ የስቶር ወረቀት ላይ የስራ ትዕዛዝ ቁጥሩን ይጻፉ። ይህን መዝገብ ስቶሩ ይይዛል።', 'Everything the store gives out for this job, and everything brought back from projects, is written here and signed. Write the job number on every store slip. The store keeps this sheet.')}</p>

    <h3><span class="sec">1</span> ${biInline('ከስቶር የወጡ ማቴሪያሎች', 'Materials from the store')}</h3>
    <table><thead><tr><th class="num">${bi('ተ.ቁ', '#')}</th><th class="d">${bi('ቀን', 'Date')}</th><th>${bi('ዕቃ', 'Item')}</th><th class="u">${bi('መለኪያ', 'Unit')}</th><th class="q">${bi('የተጠየቀ ብዛት', 'Qty asked')}</th><th class="q">${bi('የተሰጠ ብዛት', 'Qty given')}</th><th class="nm">${bi('የጠየቀው', 'Asked by')}</th><th class="sg">${bi('የሰጠው (ስቶር)', 'Given by (store)')}</th><th class="sg">${bi('የተቀበለው', 'Received by')}</th></tr></thead>
      <tbody>${rows(12, 8)}</tbody></table>

    <h3><span class="sec">2</span> ${biInline('ከስቶር የወጡ መሳሪያዎች', 'Tools from the store')} <span class="sub">(የሚመለሱ · to come back)</span></h3>
    <table><thead><tr><th class="num">${bi('ተ.ቁ', '#')}</th><th class="d">${bi('የወጣበት ቀን', 'Date out')}</th><th>${bi('መሳሪያ', 'Tool')}</th><th class="u">${bi('መለያ ቁ.', 'Tag / No.')}</th><th class="nm">${bi('የወሰደው', 'Taken by')}</th><th class="sg">${bi('ፊርማ', 'Signature')}</th><th class="d">${bi('የተመለሰበት ቀን', 'Date back')}</th><th class="u">${bi('ሁኔታ', 'Condition')}</th><th class="sg">${bi('ስቶር', 'Store')}</th></tr></thead>
      <tbody>${rows(7, 8)}</tbody></table>

    <h3><span class="sec">3</span> ${biInline('ከፕሮጀክቶች የተመለሱ ዕቃዎች', 'Items returned from projects')}</h3>
    <table><thead><tr><th class="num">${bi('ተ.ቁ', '#')}</th><th class="d">${bi('ቀን', 'Date')}</th><th>${bi('ዕቃ', 'Item')}</th><th class="q">${bi('ብዛት', 'Qty')}</th><th class="u">${bi('ሁኔታ', 'Condition')}</th><th class="nm">${bi('ከየትኛው ፕሮጀክት / ሳይት', 'From project / site')}</th><th class="nm">${bi('የመለሰው', 'Returned by')}</th><th class="sg">${bi('የተቀበለው (ስቶር)', 'Received (store)')}</th></tr></thead>
      <tbody>${rows(7, 7)}</tbody></table>

    <footer class="sign">
      <span>${biInline('የስቶር ኃላፊ', 'Store keeper')}: ______________________ ${biInline('ፊርማ', 'Signature')}: ____________</span>
      <span>${biInline('የቡድን መሪ', 'Lead')}: ______________________ ${biInline('ፊርማ', 'Signature')}: ____________</span>
    </footer>
  </section>`
}

/** The work order card, the store sheet, or both, as one printable document (each on its own page). */
export function jobPrintHtml(j: JobForPrint, what: { card?: boolean; store?: boolean } = { card: true, store: true }) {
  const parts = [what.card !== false ? jobCardSection(j) : '', what.store !== false ? storeSheetSection(j) : ''].filter(Boolean).join('')
  return `<!doctype html><html><head><meta charset="utf-8"><title>${j.ref ? esc(j.ref) + ' · ' : ''}${esc(j.title)}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    body { font-family: ${PAPER_FONT}; color: #111; margin: 0; }
    ${BI_CSS}
    header { display: flex; justify-content: space-between; font-size: 11px; margin-bottom: 10px; }
    header .t { font-size: 16px; font-weight: bold; } .right { text-align: right; }
    label { display: block; font-size: 10px; color: #333; font-weight: 600; margin-bottom: 2px; }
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
