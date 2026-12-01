// The cashier's sheet for a labour batch: who gets how much, to which account
// or in cash, with a column for each person to sign on collection, and the
// payment request it must agree with.
import {
  documentBaseCss, renderLetterhead, renderFooter, renderParty, renderHeading, bi, esc, docDate, docMoney, DOCUMENT_GRADIENTS,
} from '@/lib/documentTheme'
import type { CashBatch } from '@/lib/labourDesk'

export function buildCashierSheetHtml(b: CashBatch, printedBy: string | null): string {
  const cash = (b.method ?? '').includes('cash')
  const rows = b.payees.map((p, i) => `<tr>
    <td class="c">${i + 1}</td>
    <td style="font-weight:600">${esc(p.name)}</td>
    <td>${p.account ? `<span style="font-family:ui-monospace,monospace">${esc(p.account)}</span><div style="font-size:8.4pt;color:#6b6453">${esc(p.bank ?? '')}</div>` : '<span style="color:#6b6453">—</span>'}</td>
    <td class="r" style="font-weight:600">${esc(docMoney(p.amount))}</td>
    <td style="height:30px"></td>
  </tr>`).join('')
  const sum = b.payees.reduce((s, p) => s + Number(p.amount), 0)
  const agrees = b.prq_status === 'issued' && b.prq_total != null && Math.abs(Number(b.prq_total) - sum) <= 0.5
  const check = !b.prq_code ? 'No payment request has been issued for this batch.'
    : b.prq_status !== 'issued' ? `${b.prq_code} is ${b.prq_status}: issue a new payment request before paying.`
    : agrees ? `Agrees with ${b.prq_code}${b.prq_revision && b.prq_revision > 1 ? ` (revision ${b.prq_revision})` : ''}: ${docMoney(b.prq_total)}.`
    : `Does NOT agree with ${b.prq_code}: it says ${docMoney(b.prq_total)}.`

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>${esc(b.code ?? 'Cashier sheet')}</title>
<style>
${documentBaseCss}
@page{margin:12mm 12mm 15mm}
body{padding:0;font-size:10pt;line-height:1.5;position:relative}
.total td{border-top:2px solid var(--acc);font-weight:700}
.check{margin-top:10px;padding:8px 10px;border-radius:6px;font-size:9.4pt}
.ok{background:#ecfdf5;color:#065f46}.bad{background:#fef2f2;color:#991b1b}
.sig-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin-top:22px}
.sig-grid .box{border-top:1px solid #b9ad8c;padding-top:6px;font-size:9pt;color:#4a4536;min-height:52px}
</style></head><body>
${renderLetterhead({
  docTitle: 'CASHIER SHEET — LABOUR', docCode: b.code ?? undefined, gradient: 'laborPayment',
  meta: [['Date', esc(docDate(new Date()))], ['Paid by', esc(cash ? 'Cash' : (b.method ?? '—').replace(/_/g, ' '))]],
  date: new Date(),
})}
${renderParty({ label: 'Sites', name: b.sites.join(', ') || '—', lines: [b.assignee ? `Cashier: ${b.assignee}` : null, `${b.bills} bill${b.bills === 1 ? '' : 's'} in this batch`] })}
${renderHeading('Payees')}
<table class="doc-table">
  <thead><tr><th class="c" style="width:28px">${bi('#')}</th><th>Name</th><th style="width:170px">Account</th><th class="r" style="width:110px">${bi('Amount')}</th><th style="width:150px">Signature on collection</th></tr></thead>
  <tbody>${rows}</tbody>
  <tfoot><tr class="total"><td></td><td colspan="2">${bi('Total')}</td><td class="r">${esc(docMoney(sum))}</td><td></td></tr></tfoot>
</table>
<div class="check ${agrees ? 'ok' : 'bad'}">${esc(check)}</div>
<div class="sig-grid">
  <div class="box">Paid out by (cashier)<br/><b>${esc(b.assignee ?? '')}</b></div>
  <div class="box">Checked by (finance)<br/><b>${esc(printedBy ?? '')}</b></div>
</div>
${renderFooter(b.code ?? undefined, DOCUMENT_GRADIENTS.laborPayment.from, new Date())}
</body></html>`
}
