import { amountInWords } from '@/lib/amountInWords'
import { formatDateGC } from '@/lib/utils'
import {
  documentBaseCss, renderLetterhead, renderFooter, renderParty, renderHeading,
  bi, esc, docDate, docMoney, companyName, companyAddress, docProfile, type CompanySignoff, type VerifyInfo,
} from '@/lib/documentTheme'
import { renderContractHtml, type Annex, type Clause, type ContractSpec, type KeyTerm } from '@/lib/documents/contractLayout'

// The variation order as it goes to the client: a contract addendum, laid
// out like the contract itself (contractLayout) so it can be signed by both
// parties' authorised signatories, stamped, witnessed and annexed to the
// contract it amends (459, 585). Page one names the parties and the contract,
// with every number in a key-terms box; the clauses record the change to
// scope, price and time, how it is paid and that every other term stands;
// the signature page follows, then the priced items (Annex A) and the
// contract sum to date (Annex B). The client can also accept it online: the
// link prints above the signatures, and once they sign, their block fills in.

export interface AddendumContract {
  no: string | null
  signedOn: string | null
  value: number | null
  /** Contract value includes VAT — the sums below follow the same basis. */
  includesVat: boolean
  completionDate: string | null
  paymentTerms: string | null
}

export interface VariationDocInput {
  code: string
  date: string
  projectName: string
  client: { client_name: string; tin?: string | null; address?: string | null; phone_number?: string | null; email?: string | null } | null
  agreementRef: string | null
  title: string
  description: string | null
  /** Who asked for the change: "Client", "Consultant" … */
  origin?: string | null
  instructedBy: string | null
  instructedOn: string
  lines: { description: string; quantity: number; unit: string; rate: number }[]
  amount: number
  vatRate: number
  total: number
  timeExtensionDays: number
  /** The contract sum before this VO: the original plus VOs agreed before it. */
  sumBefore: number | null
  original: number | null
  signoff?: CompanySignoff | null
  /** The VO's number on this project — "Addendum No. 3". */
  voNumber?: number | null
  /** The contract this addendum amends, when there is one on record. */
  contract?: AddendumContract | null
  /** Addenda agreed before this one, in order. */
  previous?: { no: number; code: string; title: string; agreedOn: string | null; amount: number; total: number; days: number }[]
  /** The client's online acceptance, once given. */
  acceptance?: { name: string; title: string | null; date: string; signature: string | null } | null
  /** Where the client accepts or declines online, while they haven't. */
  acceptUrl?: string | null
  verify?: VerifyInfo | null
  draft?: boolean
  preview?: boolean
}

const etb = (n: number) => `ETB ${n < 0 ? '−' : ''}${docMoney(Math.abs(n), '')}`
const plain = (n: number) => `${n < 0 ? '−' : ''}${docMoney(Math.abs(n), '')}`
const addDays = (d: string, days: number) => {
  const t = new Date(`${d.slice(0, 10)}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + days)
  return t.toISOString().slice(0, 10)
}
/** A plain date for running text and tables; the heading carries the Ethiopian date too. */
const day = (d: string | null | undefined) => formatDateGC(d)
const dayWord = (n: number) => `${n} day${n === 1 ? '' : 's'}`

/** The addendum as a contract-style spec (exported for the Word file later). */
export function variationAddendumSpec(p: VariationDocInput): ContractSpec {
  const profile = docProfile()
  const no = p.voNumber ?? null
  const c = p.contract ?? null
  const contractNo = c?.no ?? p.agreementRef
  const contractName = contractNo ? `Contract No. ${contractNo}` : 'the Contract'
  const signedOn = c?.signedOn ? day(c.signedOn) : null
  const addendumName = no ? `Addendum No. ${no}` : 'this Addendum'
  const client = p.client?.client_name ?? 'the Client'
  const vatPct = Math.round(p.vatRate * 1000) / 10
  const vat = Math.round((p.total - p.amount) * 100) / 100
  const reduces = p.total < 0

  // The contract sum on the same VAT basis as the contract itself.
  const withVat = c ? c.includesVat : true
  const basis = withVat ? (vat !== 0 ? 'VAT included' : 'no VAT') : 'excluding VAT'
  const pick = (x: { amount: number; total: number }) => (withVat ? x.total : x.amount)
  const previous = p.previous ?? []
  const original = c?.value ?? p.original
  const before = original != null ? original + previous.reduce((t, v) => t + pick(v), 0) : null
  const change = pick(p)
  const after = before != null ? before + change : null

  const prevDays = previous.reduce((t, v) => t + v.days, 0)
  const completionBefore = c?.completionDate ? addDays(c.completionDate, prevDays) : null
  const completionAfter = completionBefore && p.timeExtensionDays ? addDays(completionBefore, p.timeExtensionDays) : completionBefore

  const asked = [p.origin, p.instructedBy].filter(Boolean).join(' — ')
  const lineCount = p.lines.length

  const keyTerms: KeyTerm[] = [
    { label: 'Contract amended', value: contractNo ? `${contractName}${signedOn ? `, signed ${signedOn}` : ''}` : null, optional: true },
    { label: 'Project', value: p.projectName },
    { label: 'Variation order', value: `${p.code} — ${p.title}`, note: `Instructed${asked ? ` by ${asked}` : ''} on ${day(p.instructedOn)}` },
    {
      label: reduces ? 'Reduction to the contract price' : 'Addition to the contract price',
      value: etb(Math.abs(change)),
      note: `${amountInWords(Math.abs(change))}${withVat && vat !== 0 ? ` · ${plain(p.amount)} + VAT ${vatPct}% ${plain(vat)}` : ` · ${basis}`}`,
    },
    ...(original != null ? [{ label: 'Original contract price', value: etb(original), note: basis }] : []),
    ...(previous.length ? [{ label: 'Earlier addenda', value: etb(before! - original!), note: `${previous.length} agreed (${previous.map(v => `No. ${v.no}`).join(', ')})` }] : []),
    ...(after != null ? [{ label: 'Revised contract price', value: etb(after), note: `${amountInWords(after)} · ${basis}` }] : []),
    {
      label: 'Time for completion',
      value: p.timeExtensionDays > 0
        ? `Extended by ${dayWord(p.timeExtensionDays)}${completionAfter ? ` to ${day(completionAfter)}` : ''}`
        : `Unchanged${completionBefore ? ` (${day(completionBefore)})` : ''}`,
    },
  ]

  const clauses: Clause[] = [
    {
      title: 'Background',
      items: [
        `The Parties entered into ${contractName}${signedOn ? ` on ${signedOn}` : ''} (the "Contract") for ${p.projectName}.`,
        `On ${day(p.instructedOn)}${asked ? `, ${asked}` : ''} asked for the change described in this Addendum. The Contractor priced it as set out in Annex A.`,
        `The Parties wish to record the agreed change to the scope of work, the contract price and the time for completion, as follows.`,
      ],
    },
    {
      title: 'Change to the scope of work',
      items: [
        `The scope of work under the Contract is amended by: ${p.title}.${p.description ? `\n${p.description}` : ''}`,
        lineCount
          ? `The items, quantities and rates of the change are listed in Annex A (${lineCount} item${lineCount === 1 ? '' : 's'}).`
          : 'The change is not itemised; it is carried out as described above.',
        'The work under this Addendum is carried out to the same specifications, standards and conditions as the work under the Contract.',
      ],
    },
    {
      title: 'Change to the contract price',
      items: [
        `The contract price is ${reduces ? 'reduced' : 'increased'} by ${etb(Math.abs(change))} (${amountInWords(Math.abs(change))}), ${withVat ? (vat !== 0 ? `including VAT at ${vatPct}% (${plain(p.amount)} plus VAT ${plain(vat)})` : 'with no VAT') : 'excluding VAT, which is charged as under the Contract'}.`,
        ...(after != null ? [`The contract price is therefore revised to ${etb(after)} (${amountInWords(after)}), ${basis}, as shown in Annex B.`] : []),
        'The rates in Annex A apply only to this change. Any further change to the scope, price or time is agreed in a new written addendum.',
      ],
    },
    {
      title: 'Time for completion',
      items: [
        p.timeExtensionDays > 0
          ? `The time for completion is extended by ${dayWord(p.timeExtensionDays)}${completionAfter ? `, and the completion date becomes ${day(completionAfter)}` : ''}.`
          : `This Addendum does not change the time for completion${completionBefore ? `; the completion date remains ${day(completionBefore)}` : ''}.`,
      ],
    },
    {
      title: 'Payment',
      items: [
        `The amount of this Addendum is invoiced and paid on the payment terms of the Contract${c?.paymentTerms?.trim() ? ` ("${c.paymentTerms.trim()}")` : ''}, together with the work it relates to.`,
        'Withholding tax and VAT apply to it in the same way as under the Contract.',
      ],
    },
    {
      title: 'Effect on the Contract',
      items: [
        `This Addendum forms an integral part of the Contract and is annexed to it as ${no ? `Addendum No. ${no}` : 'an addendum'}.`,
        'Except as amended by this Addendum, every term and condition of the Contract remains unchanged and in full force.',
        'Where this Addendum and the Contract differ on a matter this Addendum covers, this Addendum prevails.',
        'This Addendum takes effect when signed by the authorised representatives of both Parties. It is made in two originals of equal validity, one for each Party.',
      ],
    },
  ]

  const annexA: Annex = {
    letter: 'A', title: 'Priced items of the change',
    text: lineCount ? '' : 'Not itemised.',
    table: lineCount ? {
      head: ['#', 'Description', 'Qty', 'Unit', 'Rate (ETB)', 'Amount (ETB)'],
      rows: p.lines.map((l, i) => [String(i + 1), l.description, Number(l.quantity).toLocaleString('en-US', { maximumFractionDigits: 3 }), l.unit, plain(l.rate), plain(l.quantity * l.rate)]),
      foot: vat !== 0 ? ['', `Subtotal ${plain(p.amount)} · VAT ${vatPct}% ${plain(vat)}`, '', '', 'Total', plain(p.total)] : ['', '', '', '', 'Total', plain(p.total)],
      right: [2, 4, 5],
    } : undefined,
  }
  const annexB: Annex | null = original != null ? {
    letter: 'B', title: 'Contract price to date',
    text: `On the basis of the Contract (${basis}).`,
    table: {
      head: ['No.', 'Description', 'Agreed', 'Time', 'Amount (ETB)', 'Contract price (ETB)'],
      rows: (() => {
        let run = original
        const rows = [['—', `${contractName}${contractNo ? '' : ' (original)'}`, signedOn ?? '', '', plain(original), plain(original)]]
        for (const v of previous) { run += pick(v); rows.push([String(v.no), `${v.code} · ${v.title}`, v.agreedOn ? day(v.agreedOn) : '', v.days ? `+${v.days}d` : '', plain(pick(v)), plain(run)]) }
        rows.push([no ? String(no) : '—', `${p.code} · ${p.title} (this addendum)`, p.acceptance ? day(p.acceptance.date) : 'on signing', p.timeExtensionDays ? `+${p.timeExtensionDays}d` : '', plain(change), plain(run + change)])
        return rows
      })(),
      foot: ['', 'Revised contract price', '', prevDays + p.timeExtensionDays ? `+${prevDays + p.timeExtensionDays}d` : '', '', plain(after!)],
      right: [4, 5],
    },
  } : null

  const accept = p.acceptance
  return {
    title: 'Contract Addendum', titleAm: 'የውል ማሻሻያ',
    number: no ? String(no) : p.code,
    date: p.date ? day(p.date) : null,
    gradient: 'bdContract',
    meta: [
      ...(no ? [['Addendum No.', `${no}${contractNo ? ` to Contract No. ${contractNo}` : ''}`] as [string, string]]
        : contractNo ? [['Addendum to Contract No.', contractNo] as [string, string]] : []),
      ['Variation order', p.code],
      ['Date', docDate(p.date)],
    ],
    pageRef: `${no ? `Addendum No. ${no}` : p.code}${contractNo ? ` to Contract No. ${contractNo}` : ''} · ${p.code}`,
    parties: [
      {
        role: 'The Contractor', name: companyName(), address: companyAddress(), tin: profile.tin, phone: profile.phone, email: profile.email,
        signatory: p.signoff?.signatory_name ?? null, signatoryTitle: p.signoff?.signatory_title ?? null,
      },
      {
        role: 'The Client', name: client, address: p.client?.address, tin: p.client?.tin, phone: p.client?.phone_number, email: p.client?.email,
        signed: accept ? { name: accept.name, title: accept.title, date: day(accept.date), signature: accept.signature, via: 'Accepted online through the Contractor\'s acceptance link' } : null,
      },
    ],
    intro: `${addendumName === 'this Addendum' ? 'This Addendum' : `This ${addendumName}`} (the "Addendum") is made between ${companyName()} (the "Contractor") and ${client} (the "Client"), together the "Parties", and amends ${contractName}${signedOn ? ` signed on ${signedOn}` : ''}.`,
    keyTerms,
    clauses,
    annexes: annexB ? [annexA, annexB] : [annexA],
    witnesses: true,
    watermark: p.draft ? 'DRAFT' : null,
    beforeSign: p.acceptUrl && !accept
      ? `<b>Accepting online.</b> The Client may also accept this Addendum online at <span style="word-break:break-all">${esc(p.acceptUrl)}</span> by giving the signatory's name and position and signing on screen. An online acceptance binds the Client as a signature on this page does; the Contractor then issues this Addendum with the acceptance recorded, to be annexed to the Contract.`
      : null,
    extraCss: p.preview ? 'html{zoom:0.62}@media print{html{zoom:1}}body{padding:28px 36px}' : '',
  }
}

export function buildVariationAddendumHtml(p: VariationDocInput): string {
  return renderContractHtml(variationAddendumSpec(p), p.verify ?? null)
}

const head = (title: string, preview?: boolean) => `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>${esc(title)}</title>
<style>
${documentBaseCss}
${preview ? 'html{zoom:0.58}' : ''}
@media print{html{zoom:1}}
@page{margin:12mm 12mm 15mm}
body{padding:${preview ? '34px 46px' : '0'};font-size:10pt;line-height:1.5;position:relative}
.neg{color:#8a1c1c}
</style>
</head>
<body>`

const money = (n: number) => (n < 0 ? `<span class="neg">−${docMoney(-n, '')}</span>` : docMoney(n, ''))

export interface StatementInput {
  projectName: string
  client: { client_name: string } | null
  agreementRef: string | null
  original: number | null
  date: string
  variations: { code: string; title: string; agreedOn: string | null; total: number; days: number }[]
  pending: { code: string; title: string; status: string; total: number }[]
  preview?: boolean
}

/** The agreement as it stands today: the original plus every agreed VO. */
export function buildContractStatementHtml(p: StatementInput): string {
  let running = p.original ?? 0
  const rows = p.variations.map(v => {
    running += v.total
    return `<tr><td>${esc(v.code)}</td><td>${esc(v.title)}</td><td class="c">${v.agreedOn ? esc(docDate(v.agreedOn)) : ''}</td>
      <td class="c">${v.days ? `+${v.days}d` : ''}</td><td class="r">${money(v.total)}</td><td class="r">${money(running)}</td></tr>`
  }).join('')
  const days = p.variations.reduce((s, v) => s + v.days, 0)
  return `${head(`Contract statement - ${p.projectName}`, p.preview)}
${renderLetterhead({ docTitle: 'CONTRACT STATEMENT', docTitleAm: 'የውል ሁኔታ መግለጫ', meta: [['Date', esc(docDate(p.date))]], gradient: 'bdContract', date: p.date })}
${renderParty({ label: 'Project', name: p.projectName, lines: [p.client?.client_name ?? null, p.agreementRef ? `Agreement: ${p.agreementRef}` : null] })}
<p class="doc-salute">The agreement for <b>${esc(p.projectName)}</b> as it stands today: the original agreement and every variation order agreed since, each signed as an addendum.</p>
<table class="doc-table">
  <thead><tr><th style="width:70px">${bi('No.')}</th><th>${bi('Description')}</th><th class="c" style="width:96px">Agreed</th><th class="c" style="width:56px">Time</th>
    <th class="r" style="width:120px">${bi('Amount')} (ETB)</th><th class="r" style="width:130px">Contract sum (ETB)</th></tr></thead>
  <tbody>
    <tr><td>—</td><td><b>Original agreement</b>${p.agreementRef ? ` · ${esc(p.agreementRef)}` : ''}</td><td></td><td></td><td class="r">${p.original != null ? money(p.original) : '—'}</td><td class="r">${p.original != null ? money(p.original) : '—'}</td></tr>
    ${rows}
  </tbody>
</table>
<table class="doc-totals">
  <tr class="grand"><td>Revised contract sum</td><td style="text-align:right">${money(running)}</td></tr>
</table>
${days > 0 ? `<p style="font-size:10pt">Time added by agreed variations: <b>${days} day${days === 1 ? '' : 's'}</b>.</p>` : ''}
${p.pending.length ? `${renderHeading('Not yet agreed')}
<table class="doc-table"><tbody>${p.pending.map(v => `<tr><td style="width:70px">${esc(v.code)}</td><td>${esc(v.title)}</td><td style="width:140px">${esc(v.status)}</td><td class="r" style="width:120px">${money(v.total)}</td></tr>`).join('')}</tbody></table>
<p style="font-size:9pt;color:#6b6656">These are not part of the contract sum until the client signs them.</p>` : ''}
${renderFooter(undefined, undefined, p.date)}
</body></html>`
}
