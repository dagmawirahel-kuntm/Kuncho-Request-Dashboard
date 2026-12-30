import {
  documentBaseCss, renderLetterhead, renderFooter, renderParty, renderBankAccounts, esc, docDate, docMoney, docProfile, DOCUMENT_GRADIENTS,
} from '@/lib/documentTheme'
import type { StatementLine } from '@/lib/clientPage'

/** The client's account with us on our letterhead: each invoice, each payment, and the balance. */
export function buildStatementHtml(p: {
  client: { client_name: string; tin?: string | null; address?: string | null; phone_number?: string | null; email?: string | null }
  lines: StatementLine[]
  /** yyyy-mm-dd */
  date: string
}): string {
  const prof = docProfile()
  const billed = p.lines.reduce((s, l) => s + l.billed, 0)
  const paid = p.lines.reduce((s, l) => s + l.paid, 0)
  const balance = billed - paid
  const contact = [prof.email, prof.phone].filter(Boolean).map(esc).join(' or ')
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<title>Statement - ${esc(p.client.client_name)}</title>
<style>
${documentBaseCss}
@page{margin:12mm 12mm 15mm}
body{padding:0;font-size:10pt;line-height:1.5;position:relative}
.doc-table td{font-variant-numeric:tabular-nums}
</style>
</head>
<body>
${renderLetterhead({ docTitle: 'ACCOUNT STATEMENT', meta: [['Date', esc(docDate(p.date))]], gradient: 'invoice', date: p.date })}
${renderParty({ label: 'Client', name: p.client.client_name, tin: p.client.tin, lines: [p.client.address, p.client.phone_number, p.client.email] })}
<table class="doc-table">
  <thead><tr><th style="width:150px">Date</th><th>Invoice or payment</th><th class="r" style="width:110px">Billed</th><th class="r" style="width:110px">Paid</th><th class="r" style="width:115px">Balance</th></tr></thead>
  <tbody>
    ${p.lines.map(l => `<tr><td>${esc(docDate(l.date))}</td><td>${esc(l.what)}</td><td class="r">${l.billed ? docMoney(l.billed, '') : ''}</td><td class="r">${l.paid ? docMoney(l.paid, '') : ''}</td><td class="r">${docMoney(l.balance, '')}</td></tr>`).join('')}
  </tbody>
</table>
<table class="doc-totals">
  <tr><td>Billed in all</td><td style="text-align:right">${docMoney(billed)}</td></tr>
  <tr><td>Paid in all</td><td style="text-align:right">${docMoney(paid)}</td></tr>
  <tr class="grand"><td>Balance to pay</td><td style="text-align:right">${docMoney(balance)}</td></tr>
</table>
<p style="font-size:9.3pt;margin-top:12px">Amounts include VAT.${balance > 0 ? ' If you have already paid, please send us the bank slip so we can match it.' : ''}${contact ? ` Questions about this statement: ${contact}.` : ''}</p>
${balance > 0 ? renderBankAccounts('Please pay to') : ''}
${renderFooter(undefined, DOCUMENT_GRADIENTS.invoice.from, p.date)}
</body>
</html>`
}
