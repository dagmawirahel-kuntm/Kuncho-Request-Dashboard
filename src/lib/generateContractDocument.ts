import {
  AlignmentType, BorderStyle, Document, type ITableCellBorders, Footer, Packer, PageBreak, PageNumber, Paragraph, ShadingType, Table, TableCell,
  TableRow, TabStopType, TextRun, WidthType,
} from 'docx'
import type { Contract, Client, PaymentMilestone } from '@/types/database'
import { formatCurrency, formatDate } from '@/lib/utils'
import { amountInWords } from '@/lib/amountInWords'
import { companyAddress, companyName, docProfile, BRAND_NAVY, DOCUMENT_GRADIENTS, type CompanySignoff } from '@/lib/documentTheme'
import { type Annex, type Clause, type ContractSpec, type KeyTerm } from '@/lib/documents/contractLayout'

// The client service contract (BD → Contracts), described once as a
// ContractSpec. The print view, the filed copy with its QR code and the Word
// file are all laid out from it, so they can't drift apart.
//
// Scope, dates, value and payment come from the contract record and its
// payment plan; the defects period and the notice period are fields too
// (570), so nothing is left as a blank in the middle of a clause. The record's
// Notes stay internal: they used to print, and they read like "marked paid". The rest is
// standard boilerplate for a construction / fit-out services agreement:
// a straightforward template, not a replacement for legal review.

const WHEN_DUE: Record<string, string> = {
  advance: 'On signing',
  progress: 'Against certified progress of the work',
  final: 'On completion and handover',
}

const pct = (n: number) => `${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`

export function clientContractSpec(contract: Contract, client: Client, milestones: PaymentMilestone[] = [], signoff?: CompanySignoff | null): ContractSpec {
  const profile = docProfile()
  const signed = contract.signed_date ? formatDate(contract.signed_date) : null
  const plan = [...milestones].sort((a, b) => a.sequence_number - b.sequence_number)
  const scope = contract.scope_of_work?.trim()

  const value = contract.contract_value
  const keyTerms: KeyTerm[] = [
    {
      label: 'Contract value',
      value: value != null ? `${formatCurrency(value)} ${contract.contract_value_includes_vat ? '(including 15% VAT)' : '(excluding VAT)'}` : null,
      note: value != null ? `${amountInWords(value)} only` : null,
    },
    { label: 'Start date', value: signed ?? 'On the date of signing' },
    { label: 'Target completion', value: contract.completion_date ? formatDate(contract.completion_date) : null },
    {
      label: 'Payment',
      value: plan.length
        ? plan.map(m => `${m.title} ${pct(m.percent_of_contract_value)}`).join(' · ')
        : contract.payment_terms?.trim() || null,
      note: plan.length ? 'Instalments, amounts and when each is due: Annex B' : null,
    },
    { label: 'Withholding tax', value: contract.wht_rate != null ? `${pct(contract.wht_rate)} of each payment, as required by law` : null, optional: true },
    { label: 'Retention', value: contract.retention_percent ? `${pct(contract.retention_percent)} of each payment, released at the end of the defects period` : null, optional: true },
    {
      label: 'Defects liability period',
      value: contract.defects_period_months == null ? null
        : contract.defects_period_months === 0 ? 'None'
        : `${contract.defects_period_months} month${contract.defects_period_months === 1 ? '' : 's'} from completion`,
    },
    {
      label: 'Notice to terminate',
      value: contract.notice_period_days != null ? `${contract.notice_period_days} days’ written notice` : null,
    },
  ]

  const annexes: Annex[] = [{
    letter: 'A', title: 'Scope of work',
    text: scope || 'The services described in the Key Terms and as agreed with the Client in writing.',
  }]
  if (plan.length) {
    const sum = (k: keyof PaymentMilestone) => plan.reduce((s, m) => s + Number(m[k] ?? 0), 0)
    annexes.push({
      letter: 'B', title: 'Payment schedule',
      table: {
        head: ['#', 'Payment', 'Share', 'Amount', 'Less retention', 'Less WHT', 'Net payable', 'When due'],
        rows: plan.map((m, i) => [
          String(i + 1), m.title, pct(m.percent_of_contract_value), formatCurrency(m.gross_amount_etb),
          formatCurrency(m.retention_withheld_etb), formatCurrency(m.wht_withheld_etb), formatCurrency(m.net_payable_etb),
          WHEN_DUE[m.kind] ?? 'As agreed in writing',
        ]),
        foot: ['', 'Total', pct(sum('percent_of_contract_value')), formatCurrency(sum('gross_amount_etb')),
          formatCurrency(sum('retention_withheld_etb')), formatCurrency(sum('wht_withheld_etb')), formatCurrency(sum('net_payable_etb')), ''],
        right: [2, 3, 4, 5, 6],
      },
    })
  }
  const scheduleAnnex = annexes.find(a => a.title === 'Payment schedule')

  const clauses: Clause[] = [
    {
      title: 'Contract documents',
      items: [
        `This Agreement consists of these Key Terms and Conditions, the signature page and ${annexes.map(a => `Annex ${a.letter} (${a.title})`).join(', ').replace(/, ([^,]*)$/, ' and $1')}.`,
        'If they disagree, these Key Terms and Conditions take precedence over the annexes.',
      ],
    },
    {
      title: 'Scope of work',
      items: ['The Contractor shall provide the services described in Annex A, including all labor, materials, and supervision necessary to complete the work described there.'],
    },
    {
      title: 'Time',
      items: [
        'Work under this Agreement shall commence on the Start Date and is targeted for completion by the Target Completion date, both stated in the Key Terms.',
      ],
    },
    {
      title: 'Price and payment',
      items: [
        scheduleAnnex
          ? `The Client shall pay the Contractor the Contract Value stated in the Key Terms, in the instalments set out in Annex ${scheduleAnnex.letter}.`
          : 'The Client shall pay the Contractor the Contract Value stated in the Key Terms, on the payment terms stated there.',
        ...(contract.wht_rate != null ? ['Withholding Tax (WHT) at the rate stated in the Key Terms will be withheld from each payment as required by applicable tax law, where applicable.'] : []),
        ...(contract.retention_percent ? ['Retention at the rate stated in the Key Terms will be withheld by the Client from each payment until practical completion or the end of the Defects Liability Period, where applicable.'] : []),
      ],
    },
    {
      title: 'Variations',
      items: ['Any change to the scope, timeline or Contract Value shall be agreed in a written variation order signed by both Parties.'],
    },
    {
      title: 'Warranty and defects liability',
      items: ['The Contractor warrants that all work performed under this Agreement will be free from material defects in workmanship and materials for the Defects Liability Period stated in the Key Terms, counted from the date of completion. Any defect notified in writing by the Client within this period shall be remedied by the Contractor at no additional cost to the Client.'],
    },
    {
      title: 'Termination',
      items: ['Either Party may terminate this Agreement by giving the written notice stated in the Key Terms to the other Party in the event of a material breach that remains unremedied after written notice, or by mutual written agreement. Upon termination, the Client shall pay the Contractor for all work satisfactorily completed up to the date of termination.'],
    },
    {
      title: 'Confidentiality',
      items: ['Each Party agrees to keep confidential all non-public information disclosed by the other Party in connection with this Agreement, and not to disclose such information to any third party without the prior written consent of the disclosing Party, except as required by law.'],
    },
    {
      title: 'Force majeure',
      items: ['Neither Party shall be liable for any failure or delay in performance under this Agreement to the extent such failure or delay is caused by circumstances beyond its reasonable control, including but not limited to acts of God, war, civil unrest, government action, or natural disaster.'],
    },
    {
      title: 'Dispute resolution',
      items: ['The Parties shall first attempt to resolve any dispute arising from this Agreement through good-faith negotiation between authorized representatives. If a dispute remains unresolved within 30 days, it shall be referred to arbitration or the appropriate courts, as mutually agreed by the Parties.'],
    },
    {
      title: 'Governing law',
      items: ['This Agreement shall be governed by and construed in accordance with the laws of the Federal Democratic Republic of Ethiopia.'],
    },
  ]

  return {
    title: 'Service Contract',
    titleAm: 'የአገልግሎት ውል',
    number: contract.contract_no,
    date: signed,
    gradient: 'bdContract',
    parties: [
      {
        role: 'The Contractor', name: companyName(), address: companyAddress(), tin: profile.tin, phone: profile.phone, email: profile.email,
        signatory: signoff?.signatory_name ?? null, signatoryTitle: signoff?.signatory_title ?? null,
      },
      { role: 'The Client', name: client.client_name, address: client.address, tin: client.tin, phone: client.phone_number, email: client.email },
    ],
    intro: `This Service Contract (the "Agreement") is entered into ${signed ? `on ${signed}` : 'as of the date of signing'} by and between ${companyName()} (the "Contractor") and ${client.client_name} (the "Client"), together the "Parties".`,
    keyTerms,
    clauses,
    annexes,
  }
}

// ── Word ────────────────────────────────────────────────────────────────
const NAVY = BRAND_NAVY.replace('#', '')
const BAND = DOCUMENT_GRADIENTS.bdContract.from.replace('#', '')
const MUTED = '6B6453'
const none = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' }
const thin = { style: BorderStyle.SINGLE, size: 4, color: 'D9D2BF' }
const noBorders = { top: none, bottom: none, left: none, right: none }
const boxBorders = { top: thin, bottom: thin, left: thin, right: thin }

const p = (text: string, o: { bold?: boolean; size?: number; color?: string; after?: number; before?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType] } = {}) =>
  new Paragraph({
    alignment: o.align, spacing: { before: o.before ?? 0, after: o.after ?? 80 },
    children: [new TextRun({ text, bold: o.bold, size: o.size, color: o.color })],
  })

const label = (text: string) => p(text.toUpperCase(), { bold: true, size: 15, color: MUTED, after: 60 })

function cell(children: Paragraph[], width: number, borders: ITableCellBorders = noBorders, fill?: string) {
  return new TableCell({ width: { size: width, type: WidthType.PERCENTAGE }, borders, children, margins: { top: 80, bottom: 80, left: 100, right: 100 }, shading: fill ? { type: ShadingType.CLEAR, color: 'auto', fill } : undefined })
}

/** The same contract as a Word file, for when the client wants to edit or mark it up. */
export async function buildContractDocx(spec: ContractSpec): Promise<Blob> {
  const partyCell = (pt: ContractSpec['parties'][number]) => cell([
    label(pt.role),
    p(pt.name, { bold: true, size: 22 }),
    ...([['Address', pt.address], ['TIN', pt.tin], ['Phone', pt.phone], ['Email', pt.email],
      ['Represented by', [pt.signatory, pt.signatoryTitle].filter(Boolean).join(', ')]] as [string, string | null | undefined][])
      .filter(([, v]) => v && v.trim()).map(([k, v]) => p(`${k}: ${v}`, { size: 18 })),
  ], 50, boxBorders)

  const keyRows = spec.keyTerms.map(t => new TableRow({
    children: [
      cell([p(t.label, { color: MUTED, size: 19 })], 36),
      cell([
        p(t.value?.trim() ? t.value : t.optional ? 'Not applicable' : 'Not set', { bold: !!t.value?.trim(), size: 19, color: t.value?.trim() || t.optional ? undefined : 'B42318' }),
        ...(t.note ? [p(t.note, { size: 16, color: MUTED })] : []),
      ], 64),
    ],
  }))

  const clauseParas = spec.clauses.flatMap((c, i) => [
    p(`${i + 1}.  ${c.title.toUpperCase()}`, { bold: true, size: 20, color: NAVY, before: 220, after: 80 }),
    ...c.items.map((t, j) => new Paragraph({
      spacing: { after: 80 }, indent: { left: 567, hanging: 567 }, tabStops: [{ type: TabStopType.LEFT, position: 567 }],
      children: [new TextRun({ text: `${i + 1}.${j + 1}`, color: MUTED }), new TextRun({ text: `\t${t}` })],
    })),
  ])

  const sigCell = (title: string, lines: [string, string][], stamp: boolean) => cell([
    p(title, { bold: true, after: 160 }),
    ...lines.map(([k, v]) => p(`${k}:  ${v || '_______________________________'}`, { size: 19, after: 220 })),
    ...(stamp ? [p('Official stamp', { size: 16, color: MUTED, before: 300 })] : []),
  ], 50, boxBorders)
  const sigLines = (pt: ContractSpec['parties'][number]): [string, string][] =>
    [['Name', pt.signatory ?? ''], ['Title', pt.signatoryTitle ?? ''], ['Signature', ''], ['Date', '']]
  const witLines: [string, string][] = [['Name', ''], ['ID no.', ''], ['Signature', ''], ['Date', '']]

  const annexParas = spec.annexes.flatMap(a => {
    const t = a.table
    return [
      new Paragraph({ children: [new PageBreak()] }),
      p(`ANNEX ${a.letter} — ${a.title.toUpperCase()}`, { bold: true, size: 22, color: NAVY, after: 160 }),
      ...(a.text ? a.text.split(/\r?\n/).map(line => p(line, { size: 20 })) : []),
      ...(t ? [new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [t.head, ...t.rows, ...(t.foot ? [t.foot] : [])].map((r, ri) => new TableRow({
          children: r.map((v, ci) => cell([p(v, {
            size: ri === 0 ? 14 : 17, bold: ri === 0 || (!!t.foot && ri === t.rows.length + 1), color: ri === 0 ? MUTED : undefined,
            align: t.right?.includes(ci) ? AlignmentType.RIGHT : undefined, after: 0,
          })], Math.floor(100 / r.length), { top: none, left: none, right: none, bottom: thin })),
        })),
      })] : []),
    ]
  })

  const footerText = [spec.number ? `Contract No. ${spec.number}` : spec.title, 'Initials ________  ________'].join('     ')
  const doc = new Document({
    sections: [{
      properties: { page: { margin: { top: 1000, bottom: 1100, left: 1000, right: 1000 } } },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            alignment: AlignmentType.CENTER,
            children: [
              new TextRun({ text: `${footerText}     Page `, size: 15, color: '9A927C' }),
              new TextRun({ children: [PageNumber.CURRENT], size: 15, color: '9A927C' }),
              new TextRun({ text: ' of ', size: 15, color: '9A927C' }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 15, color: '9A927C' }),
            ],
          })],
        }),
      },
      children: [
        new Paragraph({
          alignment: AlignmentType.CENTER, shading: { fill: BAND }, spacing: { before: 100, after: 40 },
          children: [new TextRun({ text: companyName(), bold: true, size: 32, font: 'Arial', color: 'FFFFFF' })],
        }),
        new Paragraph({
          alignment: AlignmentType.CENTER, shading: { fill: BAND }, spacing: { after: 300 },
          children: [new TextRun({ text: companyAddress(), size: 16, font: 'Arial', color: 'FFFFFF' })],
        }),
        p(spec.title.toUpperCase(), { bold: true, size: 30, color: NAVY, align: AlignmentType.CENTER, after: 60 }),
        p([spec.number ? `Contract No. ${spec.number}` : '', `Date: ${spec.date ?? 'the date of signing'}`].filter(Boolean).join('   ·   '),
          { size: 18, color: MUTED, align: AlignmentType.CENTER, after: 240 }),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ children: [partyCell(spec.parties[0]), partyCell(spec.parties[1])] })] }),
        p(spec.intro, { size: 19, before: 160, after: 200 }),
        label('Key terms'),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: keyRows }),
        ...clauseParas,
        new Paragraph({ children: [new PageBreak()] }),
        p('SIGNATURES', { bold: true, size: 20, color: NAVY, after: 120 }),
        p(`In witness whereof, the duly authorised representatives of the Parties have signed this ${spec.title.toLowerCase()}${spec.number ? `, No. ${spec.number},` : ''} on the dates written below.`, { size: 19, after: 240 }),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ children: spec.parties.map(pt => sigCell(`For ${pt.name}`, sigLines(pt), true)) })] }),
        p('WITNESSED BY', { bold: true, size: 15, color: MUTED, before: 300, after: 60 }),
        new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ children: [sigCell('Witness 1', witLines, false), sigCell('Witness 2', witLines, false)] })] }),
        ...annexParas,
      ],
    }],
  })
  return Packer.toBlob(doc)
}

export function contractDocumentFileName(contract: Contract): string {
  const safeNo = (contract.contract_no ?? 'contract').replace(/[^a-zA-Z0-9-_]/g, '_')
  return `${safeNo}.docx`
}
