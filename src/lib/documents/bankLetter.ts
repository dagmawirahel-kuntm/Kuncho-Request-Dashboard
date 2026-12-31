import {
  companyName, docDate, docMoney, documentBaseCss, docProfile, esc, escLines,
  renderCenteredLetterhead, renderSignoff, renderVerify, type CompanySignoff, type VerifyInfo,
} from '@/lib/documentTheme'
import { amountInWords } from '@/lib/amountInWords'
import type { CpoPurpose } from '@/lib/cpo'

/** What the letter needs; a CPO on record or one still being asked for. */
export interface BankLetter {
  letterNo: string | null
  date: string | Date
  draft: boolean
  purpose: CpoPurpose
  project: string | null
  beneficiary: string | null
  amount: number | null
  contractRef: string | null
  contractDate: string | null
  basisAmount: number | null
  percent: number | null
  neededBy: string | null
  dueBack: string | null
  bankName: string | null
  bankBranch: string | null
  accountNo: string | null
  collectorName: string | null
  collectorIdNo: string | null
  note: string | null
  enclosures: string | null
}

const SUBJECT: Record<CpoPurpose, string> = {
  retention: 'as retention guarantee', bid: 'as bid security', performance: 'as performance guarantee',
  advance: 'as advance payment guarantee', other: 'as guarantee',
}

const longDate = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const gap = (what: string) => `<span class="gap">[${esc(what)}]</span>`

/** What the CPO is for, with the contract it stands behind, as one paragraph. */
function purposeText(l: BankLetter): string {
  const who = l.beneficiary ? `<b>${esc(l.beneficiary)}</b>` : gap('name of the client')
  const project = l.project ? ` ${l.purpose === 'performance' ? 'on' : 'for'} the project <b>“${esc(l.project)}”</b>` : ''
  const contract = l.contractRef
    ? `${l.purpose === 'bid' ? ' for tender' : ', under contract No.'} <b>${esc(l.contractRef)}</b>${l.contractDate ? ` dated ${longDate(l.contractDate)}` : ''}`
    : l.contractDate ? `, under the contract dated ${longDate(l.contractDate)}` : ''
  // Left out when the amount was changed afterwards and is no longer that share.
  const share = l.percent && l.basisAmount && l.amount && Math.abs((l.basisAmount * l.percent) / 100 - l.amount) < 1
    ? ` The amount is ${Number(l.percent)}% of the ${l.purpose === 'bid' ? 'offer' : 'contract'} value of ${docMoney(l.basisAmount)}.` : ''
  const until = l.dueBack ? ` until <b>${longDate(l.dueBack)}</b>` : ''
  switch (l.purpose) {
    case 'retention':
      return `The CPO will be lodged with ${who} as our retention guarantee${project}${contract}. It stands in place of the retention money the client would otherwise hold back from our payments${until}.${share}`
    case 'bid':
      return `The CPO will be submitted to ${who} as our bid security${project}${contract}${l.dueBack ? `, valid${until}` : ''}.${share}`
    case 'performance':
      return `The CPO will be lodged with ${who} as security for our performance${project}${contract}${l.dueBack ? `, and will be held${until}` : ''}.${share}`
    case 'advance':
      return `The CPO will be lodged with ${who} as security for the advance payment to be made to us${project}${contract}${l.dueBack ? `, and will be held${until}` : ''}.${share}`
    default:
      return `The CPO will be lodged with ${who} as a guarantee${project}${contract}${l.dueBack ? `, and will be held${until}` : ''}.${share}`
  }
}

/**
 * The letter that asks our bank for a cashier's payment order (635). A formal
 * letter with a body, not the payment request form: the bank acts on it, so it
 * says which account, how much in figures and words, in whose favour, what for,
 * who collects it, and what happens to the money when the guarantee ends.
 */
export function buildBankLetterHtml(l: BankLetter, signoff: CompanySignoff | null, verify: VerifyInfo | null): string {
  const p = docProfile()
  const words = amountInWords(l.amount)
  const money = l.amount ? docMoney(l.amount) : null
  const account = l.accountNo ? `account No. <b>${esc(l.accountNo)}</b>` : `account No. ${gap('account number')}`
  const holder = p.bank_accounts.find(a => a.account_number?.replace(/\s/g, '') === l.accountNo)?.account_name || companyName()
  const enclosures = (l.enclosures ?? '').split(/\r?\n/).map(s => s.trim()).filter(Boolean)
  const contact = [p.phone ? `telephone ${esc(p.phone)}` : null, p.email ? `email ${esc(p.email)}` : null].filter(Boolean).join(' or ')

  const facts: [string, string][] = [
    ['Amount', money ? `<b>${money}</b>` : gap('amount')],
    ['Payable to', l.beneficiary ? `<b>${esc(l.beneficiary)}</b>` : gap('name of the client')],
    ['Account to debit', `${l.accountNo ? esc(l.accountNo) : gap('account number')}, ${esc(holder)}`],
    ...(l.neededBy ? [['Needed by', longDate(l.neededBy)] as [string, string]] : []),
  ]

  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${esc(l.letterNo ?? 'Letter to the bank')}</title>
<style>
${documentBaseCss}
@page{margin:9mm 18mm 11mm}
body{padding:0;font-size:10.2pt;line-height:1.45;position:relative}
@media screen{body{padding:14mm 18mm !important}}
@media screen and (max-width:720px){body{padding:16px 14px !important}.l-top,.l-sign{flex-direction:column}.l-top .r{text-align:left}}
.doc-letterhead-centered{margin-bottom:10px}
.doc-letterhead-centered .doc-center{padding:8px 0 6px}
.doc-letterhead-centered .doc-logo-img{height:48px}
.l-top{display:flex;justify-content:space-between;gap:24px;margin-bottom:12px}
.l-top .r{text-align:right}
.l-top .k{color:#7a735f}
.l-subject{margin:12px 0 10px;font-weight:700}
.l-subject span{border-bottom:1.5px solid var(--acc);padding-bottom:1px}
p.b{margin:0 0 8px;text-align:justify}
.l-facts{width:100%;border-collapse:collapse;margin:4px 0 11px;font-size:10pt}
.l-facts td{border:1px solid #d9cfb4;padding:4px 9px;vertical-align:top}
.l-facts td.k{width:31%;color:#5b5545;background:#faf7ee}
.gap{background:#fff3c4;color:#8a5a00;padding:0 3px;border-radius:2px}
.l-sign{display:flex;justify-content:space-between;align-items:flex-end;gap:28px;margin-top:8px;break-inside:avoid}
.l-sign .doc-signoff{margin:0;padding:0;border:0}
.l-spec{width:230px;font-size:9pt;color:#4a4536}
.l-spec .ln{border-top:1px solid #1c1a14;margin-top:46px;padding-top:5px}
.l-end{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;margin-top:10px;break-inside:avoid}
.l-encl{font-size:9.2pt}
.l-end .doc-verify{max-width:320px}
.l-encl ol{margin:2px 0 0 18px}
</style></head><body>
${l.draft ? '<div class="doc-watermark">DRAFT</div>' : ''}
${renderCenteredLetterhead({ gradient: 'laborPayment', formal: true })}
<div class="l-top">
  <div>
    <div>To: <b>${l.bankName ? esc(l.bankName) : gap('bank')}</b></div>
    <div>${l.bankBranch ? esc(l.bankBranch) : gap('branch')}</div>
    <div>Attention: The Branch Manager</div>
  </div>
  <div class="r">
    <div><span class="k">Ref. No.</span> <b>${l.letterNo ? esc(l.letterNo) : 'given when it is sent'}</b></div>
    <div><span class="k">Date</span> ${esc(docDate(l.date))}</div>
  </div>
</div>
<div class="l-subject">Subject: <span>Request for a Cashier’s Payment Order (CPO) ${SUBJECT[l.purpose]}</span></div>
<p class="b">Dear Sir or Madam,</p>
<p class="b">We, <b>${esc(companyName())}</b>${p.tin ? ` (TIN ${esc(p.tin)})` : ''}, hold ${account} at your branch. We kindly request you to issue a Cashier’s Payment Order for ${money ? `<b>${money}</b> (${esc(words)} only)` : gap('amount')} in favour of ${l.beneficiary ? `<b>${esc(l.beneficiary)}</b>` : gap('name of the client')}.</p>
<p class="b">${purposeText(l)}</p>
<table class="l-facts">${facts.map(([k, v]) => `<tr><td class="k">${k}</td><td>${v}</td></tr>`).join('')}</table>
<p class="b">Please debit the amount, together with your service charge, from the account above. We authorise you to hand the CPO to ${l.collectorName
    ? `our representative, <b>${esc(l.collectorName)}</b>${l.collectorIdNo ? `, ID No. <b>${esc(l.collectorIdNo)}</b>` : ''}, whose signature appears below`
    : 'our representative, who will present this letter with a valid ID'}${l.neededBy ? `, on or before ${longDate(l.neededBy)}` : ''}.</p>
<p class="b">When the guarantee ends, we will return the CPO to your branch for cancellation. We ask that the full amount then be credited back to the same account.</p>
${l.note ? `<p class="b">${escLines(l.note)}</p>` : ''}
<p class="b">Thank you for your cooperation.${contact ? ` For any question about this request, please reach us by ${contact}.` : ''}</p>
<p class="b" style="margin-bottom:0;break-after:avoid">Yours faithfully,</p>
<div class="l-sign">
  ${renderSignoff({ signoff })}
  ${l.collectorName ? `<div class="l-spec"><div class="ln"><b>${esc(l.collectorName)}</b>${l.collectorIdNo ? `, ID No. ${esc(l.collectorIdNo)}` : ''}<br/>Signature of our representative</div></div>` : ''}
</div>
${enclosures.length || verify ? `<div class="l-end"><div class="l-encl">${enclosures.length ? `<b>Enclosed:</b><ol>${enclosures.map(e => `<li>${esc(e)}</li>`).join('')}</ol>` : ''}</div>${verify ? renderVerify(verify) : ''}</div>` : ''}
</body></html>`
}
