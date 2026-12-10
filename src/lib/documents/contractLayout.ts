// One layout for the agreements Kuncho signs: the client service contract
// (BD → Contracts) and the vendor service / procurement agreement
// (Vendors → Contract). Both used to be built by hand in their own files and
// drifted apart; now each describes its content as a ContractSpec and this
// file lays it out.
//
// Page one is a summary anyone can check at a glance: the two parties side
// by side and a key-terms box holding every number. The numbered clauses
// refer back to that box instead of repeating figures, the signature page
// has names, titles, stamps and witnesses, and long schedules go to annexes.
// Every printed page carries the contract number, "Page X of Y" and a box
// for both parties' initials.
import {
  bi, documentBaseCss, esc, escLines, renderCenteredLetterhead, renderVerify,
  type DocumentGradientKey, type VerifyInfo,
} from '@/lib/documentTheme'

export interface ContractParty {
  /** "The Contractor", "Party B — Vendor" … */
  role: string
  name: string
  tin?: string | null
  address?: string | null
  phone?: string | null
  email?: string | null
  /** Who signs for this party, when known. Left as a line to write on otherwise. */
  signatory?: string | null
  signatoryTitle?: string | null
  /** Already signed (a client accepting an addendum online, 585): fills the block. */
  signed?: { name: string; title?: string | null; date: string; signature?: string | null; via?: string | null } | null
}

export interface KeyTerm {
  label: string
  /** null or '' = not set: shown as missing, and the contract can't be printed. */
  value: string | null
  /** A second, quieter line under the value (the amount in words, a note). */
  note?: string | null
  /** Optional terms show "Not applicable" when empty instead of blocking the print. */
  optional?: boolean
}

export interface Clause {
  title: string
  /** Each item becomes a numbered sub-clause: 4.1, 4.2 … */
  items: string[]
}

export interface AnnexTable {
  head: string[]
  rows: string[][]
  foot?: string[]
  /** Columns (by index) that hold numbers and align right. */
  right?: number[]
}

export interface Annex {
  /** "A", "B" … */
  letter: string
  title: string
  /** Free text, kept as typed (line breaks and all). */
  text?: string
  table?: AnnexTable
}

export interface ContractSpec {
  title: string
  titleAm?: string
  number: string | null
  date: string | null
  gradient: DocumentGradientKey
  parties: [ContractParty, ContractParty]
  /** One sentence naming the parties, under the party boxes. */
  intro: string
  keyTerms: KeyTerm[]
  clauses: Clause[]
  annexes: Annex[]
  witnesses?: boolean
  /** The line under the title, in place of "Contract No. · Date · Annexes" (label, value). */
  meta?: [string, string][]
  /** Bottom-left of every printed page, in place of "Contract No. …". */
  pageRef?: string
  /** "DRAFT" across the page while it isn't ready to sign. */
  watermark?: string | null
  /** Shown just above the signatures (e.g. how to accept online). */
  beforeSign?: string | null
  extraCss?: string
}

const isSet = (v: string | null | undefined) => !!v && v.trim() !== ''

/** The key terms that must be filled in before the contract can be printed. */
export function missingTerms(spec: ContractSpec): string[] {
  return spec.keyTerms.filter(t => !t.optional && !isSet(t.value)).map(t => t.label)
}

// Text that goes inside a CSS string in the page margin: nothing that can
// end the string, the rule or the style element.
const cssText = (s: string) => s.replace(/[\\"<>\r\n]/g, ' ').trim()

const contractCss = (spec: ContractSpec) => `
@page{margin:18mm 17mm 22mm;
  @bottom-left{content:"${cssText(spec.pageRef ?? (spec.number ? `Contract No. ${spec.number}` : spec.title))}";font:7.5pt Inter,Arial,sans-serif;color:#9a927c}
  @bottom-center{content:"Initials  ________   ________";font:7.5pt Inter,Arial,sans-serif;color:#9a927c}}
body{font-size:10.2pt;line-height:1.55}
.c-title{text-align:center;font-family:"Cormorant Garamond",Georgia,serif;font-size:19pt;font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:var(--acc);margin:4px 0 2px}
.c-title .am{font-size:11pt;letter-spacing:0;color:#A8832E;opacity:1}
.c-meta{text-align:center;font-size:8.8pt;color:#5b5545;margin-bottom:14px}
.c-meta b{color:#17150F}
.c-meta span+span::before{content:"  ·  "}
.c-lbl{font-size:7.6pt;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#7a735f;margin-bottom:5px}
.c-lbl .am{display:inline;margin-left:6px;letter-spacing:0;text-transform:none;font-weight:500}
.c-parties{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:10px}
.c-party{border:1px solid #d9d2bf;border-top:3px solid var(--acc);padding:10px 12px;font-size:9.2pt;line-height:1.5;break-inside:avoid}
.c-party .name{display:block;font-size:11pt;margin-bottom:3px}
.c-party .k{color:#7a735f}
.c-intro{font-size:9.6pt;color:#3f3a2e;margin:0 0 12px}
.c-terms{border:1.5px solid var(--acc);padding:10px 12px 6px;margin-bottom:16px;break-inside:avoid}
.c-terms table{width:100%;border-collapse:collapse;font-size:9.4pt}
.c-terms td{padding:5px 0;border-bottom:1px solid #ebe5d4;vertical-align:top}
.c-terms tr:last-child td{border-bottom:none}
.c-terms td.k{width:36%;color:#5b5545;padding-right:10px}
.c-terms td.v{font-weight:600}
.c-terms td.v small{display:block;font-weight:400;color:#6b6453;font-size:8.4pt;margin-top:1px}
.c-terms .na{font-weight:400;color:#7a735f}
.c-missing{display:inline-block;font-weight:700;color:#b42318;background:#fdecea;border:1px dashed #e5a29b;padding:0 6px;border-radius:3px}
.c-clause{margin-top:12px}
.c-clause h2{font-size:10.4pt;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--acc);margin-bottom:4px;break-after:avoid;page-break-after:avoid}
.c-clause h2 .n{display:inline-block;min-width:34px}
.c-clause p{display:flex;gap:8px;margin-bottom:4px;orphans:3;widows:3}
.c-clause p .n{flex:none;width:28px;color:#7a735f;font-variant-numeric:tabular-nums}
.c-sign{margin-top:22px;break-inside:avoid;page-break-inside:avoid}
.c-sign h2{font-size:10.4pt;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--acc);margin-bottom:6px}
.c-sign-grid{display:grid;grid-template-columns:1fr 1fr;gap:22px;margin-top:14px}
.c-sig{border:1px solid #d9d2bf;padding:10px 12px;break-inside:avoid}
.c-sig .for{font-weight:700;margin-bottom:8px}
.c-line{display:flex;gap:8px;align-items:flex-end;margin-top:14px;font-size:9.2pt}
.c-line span:first-child{flex:none;width:66px;color:#5b5545}
.c-line span:last-child{flex:1;border-bottom:1px solid #8a8370;min-height:16px;font-weight:600}
.c-stamp{margin-top:14px;height:72px;border:1px dashed #c9c1aa;border-radius:4px;display:flex;align-items:flex-end;justify-content:center;font-size:8pt;color:#9a927c;padding-bottom:4px}
.c-wit{margin-top:22px}
.c-verify{margin-top:22px}
.c-annex{break-before:page;page-break-before:always}
.c-annex h2{font-size:11pt;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--acc);margin-bottom:8px;padding-bottom:4px;border-bottom:1px solid #A8832E}
.c-annex .text{white-space:pre-wrap}
.c-annex table{width:100%;border-collapse:collapse;font-size:8.6pt;margin-top:6px}
.c-annex th{text-align:left;font-size:7.8pt;letter-spacing:.06em;text-transform:uppercase;color:#5b5545;border-bottom:1.5px solid #17150F;padding:5px 6px}
.c-annex td{border-bottom:1px solid #ebe5d4;padding:6px;vertical-align:top}
.c-annex td.r,.c-annex th.r{text-align:right;white-space:nowrap}
.c-annex tfoot td{font-weight:700;border-top:1.5px solid #17150F;border-bottom:none}
@media screen and (max-width:720px){.c-parties,.c-sign-grid{grid-template-columns:1fr}.c-terms td.k{width:42%}}
.c-sig .sig-img{display:block;height:46px;margin:6px 0 -6px auto}
.c-sig .via{margin-top:6px;font-size:8pt;color:#6b6453}
.c-note{border:1px dashed #b8ad8c;border-radius:6px;padding:8px 12px;margin-top:16px;font-size:9.2pt;break-inside:avoid}
${spec.extraCss ?? ''}
`

function party(p: ContractParty): string {
  const row = (k: string, v: string | null | undefined) => (isSet(v) ? `<div><span class="k">${esc(k)}:</span> ${esc(v)}</div>` : '')
  return `
<div class="c-party">
  <div class="c-lbl">${esc(p.role)}</div>
  <b class="name">${esc(p.name || '—')}</b>
  ${row('Address', p.address)}
  ${row('TIN', p.tin)}
  ${row('Phone', p.phone)}
  ${row('Email', p.email)}
  ${row('Represented by', [p.signatory, p.signatoryTitle].filter(isSet).join(', ') || null)}
</div>`
}

function keyTerms(spec: ContractSpec): string {
  const rows = spec.keyTerms.map(t => {
    const v = isSet(t.value)
      ? `${esc(t.value)}${isSet(t.note) ? `<small>${esc(t.note)}</small>` : ''}`
      : t.optional ? '<span class="na">Not applicable</span>' : '<span class="c-missing">Not set</span>'
    return `<tr><td class="k">${esc(t.label)}</td><td class="v">${v}</td></tr>`
  }).join('')
  return `<section class="c-terms"><div class="c-lbl">${bi('Key terms', 'ዋና ዋና ሁኔታዎች')}</div><table>${rows}</table></section>`
}

function clauses(spec: ContractSpec): string {
  return spec.clauses.map((c, i) => `
<section class="c-clause">
  <h2><span class="n">${i + 1}.</span>${esc(c.title)}</h2>
  ${c.items.map((t, j) => `<p><span class="n">${i + 1}.${j + 1}</span><span>${escLines(t)}</span></p>`).join('')}
</section>`).join('')
}

function signatures(spec: ContractSpec, verify: VerifyInfo | null): string {
  const block = (p: ContractParty) => p.signed ? `
<div class="c-sig">
  <div class="for">For ${esc(p.name || p.role)}</div>
  <div class="c-line"><span>Name</span><span>${esc(p.signed.name)}</span></div>
  <div class="c-line"><span>Title</span><span>${esc(p.signed.title ?? '')}</span></div>
  <div class="c-line"><span>Signature</span><span>${p.signed.signature ? `<img class="sig-img" src="${esc(p.signed.signature)}" alt=""/>` : ''}</span></div>
  <div class="c-line"><span>Date</span><span>${esc(p.signed.date)}</span></div>
  ${p.signed.via ? `<div class="via">${esc(p.signed.via)}</div>` : ''}
</div>` : `
<div class="c-sig">
  <div class="for">For ${esc(p.name || p.role)}</div>
  <div class="c-line"><span>Name</span><span>${esc(p.signatory ?? '')}</span></div>
  <div class="c-line"><span>Title</span><span>${esc(p.signatoryTitle ?? '')}</span></div>
  <div class="c-line"><span>Signature</span><span></span></div>
  <div class="c-line"><span>Date</span><span></span></div>
  <div class="c-stamp">Official stamp</div>
</div>`
  const witness = (n: number) => `
<div class="c-sig">
  <div class="for">Witness ${n}</div>
  <div class="c-line"><span>Name</span><span></span></div>
  <div class="c-line"><span>ID no.</span><span></span></div>
  <div class="c-line"><span>Signature</span><span></span></div>
  <div class="c-line"><span>Date</span><span></span></div>
</div>`
  return `
<section class="c-sign">
  <h2>${bi('Signatures', 'ፊርማ')}</h2>
  <p>In witness whereof, the duly authorised representatives of the Parties have signed this ${esc(spec.title.toLowerCase())}${spec.number ? `, No. ${esc(spec.number)},` : ''} on the date${spec.date ? 's' : ''} written below.</p>
  <div class="c-sign-grid">${block(spec.parties[0])}${block(spec.parties[1])}</div>
  ${spec.witnesses === false ? '' : `<div class="c-wit"><div class="c-lbl">${bi('Witnessed by', 'ምስክሮች')}</div><div class="c-sign-grid" style="margin-top:6px">${witness(1)}${witness(2)}</div></div>`}
  ${verify ? `<div class="c-verify">${renderVerify(verify)}</div>` : ''}
</section>`
}

function annexBody(a: Annex): string {
  const t = a.table
  const cell = (tag: 'td' | 'th', i: number, v: string) => `<${tag}${t?.right?.includes(i) ? ' class="r"' : ''}>${esc(v)}</${tag}>`
  const table = t ? `<table>
<thead><tr>${t.head.map((h, i) => cell('th', i, h)).join('')}</tr></thead>
<tbody>${t.rows.map(r => `<tr>${r.map((v, i) => cell('td', i, v)).join('')}</tr>`).join('')}</tbody>
${t.foot ? `<tfoot><tr>${t.foot.map((v, i) => cell('td', i, v)).join('')}</tr></tfoot>` : ''}
</table>` : ''
  return `${isSet(a.text) ? `<div class="text">${esc(a.text)}</div>` : ''}${table}`
}

/** The whole contract as a printable page. `verify` adds the register's QR to the signature page. */
export function renderContractHtml(spec: ContractSpec, verify: VerifyInfo | null = null): string {
  const meta = spec.meta ? spec.meta.map(([k, v]) => `<span>${esc(k)} <b>${esc(v)}</b></span>`).join('') : [
    spec.number ? `<span>Contract No. <b>${esc(spec.number)}</b></span>` : '',
    `<span>Date <b>${esc(spec.date || 'the date of signing')}</b></span>`,
    spec.annexes.length ? `<span>With ${spec.annexes.map(a => `Annex ${esc(a.letter)}`).join(', ')}</span>` : '',
  ].filter(Boolean).join('')
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc([spec.number, spec.title, spec.parties[1].name].filter(Boolean).join(' - '))}</title>
<style>${documentBaseCss}${contractCss(spec)}</style></head>
<body>
${spec.watermark ? `<div class="doc-watermark">${esc(spec.watermark)}</div>` : ''}
${renderCenteredLetterhead({ gradient: spec.gradient, date: spec.date })}
<h1 class="c-title">${esc(spec.title)}${spec.titleAm ? bi('', spec.titleAm) : ''}</h1>
<div class="c-meta">${meta}</div>
<div class="c-parties">${party(spec.parties[0])}${party(spec.parties[1])}</div>
<p class="c-intro">${esc(spec.intro)}</p>
${keyTerms(spec)}
${clauses(spec)}
${spec.beforeSign ? `<div class="c-note">${spec.beforeSign}</div>` : ''}
${signatures(spec, verify)}
${spec.annexes.map(a => `<section class="c-annex"><h2>Annex ${esc(a.letter)} — ${esc(a.title)}</h2>${annexBody(a)}</section>`).join('')}
</body></html>`
}

