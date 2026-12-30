import { Link } from 'react-router-dom'
import { Printer } from 'lucide-react'
import { money, shortDate } from '@/lib/clientTable'
import { clientStatement, type ClientJob, type ClientSale } from '@/lib/clientPage'
import { printHtml } from '@/lib/documents/issue'
import { buildStatementHtml } from '@/lib/documents/statementDocument'
import type { ClientRelationshipRow } from '@/types/database'
import { ClientPaymentRequests } from '@/components/shared/ClientPaymentRequests'
import { panel, smallBtn, TONE } from './look'

/** What we billed, what they paid, and the balance after each line. Prints on our letterhead for the client. */
export function ClientStatement({ rel, sales, jobs, canMoney }: { rel: ClientRelationshipRow; sales: ClientSale[]; jobs: ClientJob[]; canMoney: boolean }) {
  const lines = clientStatement(sales)
  const billed = lines.reduce((s, l) => s + l.billed, 0)
  const paid = lines.reduce((s, l) => s + l.paid, 0)
  const unbilled = jobs.filter(j => j.left > 0)
  const cell = 'px-2.5 py-2.5 align-top'

  function print() {
    const d = new Date()
    const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    printHtml(buildStatementHtml({ client: { ...rel, client_name: rel.client_name.trim() }, lines, date: today }), `Statement - ${rel.client_name.trim()} - ${today}`)
  }

  return (
    <div className="space-y-4">
      <section className={panel}>
        <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2 dark:border-slate-700">
          <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">Account statement</h2>
          <div className="flex items-center gap-3">
            <span className="text-[13px] text-slate-500 dark:text-slate-400">ETB, with VAT</span>
            {lines.length > 0 && <button type="button" onClick={print} className={`${smallBtn} inline-flex items-center gap-1.5`}><Printer className="h-4 w-4" /> Print</button>}
          </div>
        </header>
        {lines.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-slate-500 dark:text-slate-400">Nothing has been billed to this client in the system yet.</p>
        ) : (
          <table className="w-full text-sm tabular-nums">
            <thead>
              <tr className="border-b text-[13px] font-semibold text-slate-500 dark:border-slate-700 dark:text-slate-400">
                <th scope="col" className={`${cell} pl-4 text-left`}>Date</th><th scope="col" className={`${cell} text-left`}>What</th>
                <th scope="col" className={`${cell} hidden text-right @2xl:table-cell`}>Billed</th><th scope="col" className={`${cell} hidden text-right @2xl:table-cell`}>Paid</th>
                <th scope="col" className={`${cell} pr-4 text-right`}>Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700">
              {lines.map(l => (
                <tr key={l.key} className="text-slate-700 dark:text-slate-200">
                  <td className={`${cell} whitespace-nowrap pl-4`}>{shortDate(l.date)}</td>
                  <td className={cell}>
                    <Link to={`/sales/${l.saleId}`} className="break-words hover:underline">{l.what}</Link>
                    {l.saidPaid && <span className={`block text-[13px] ${TONE.said}`}>They say this is paid, but it is not found in the bank yet. This note does not print</span>}
                    <span className="block text-[13px] text-slate-500 dark:text-slate-400 @2xl:hidden">{l.billed ? `Billed ${money(l.billed)}` : `Paid ${money(l.paid)}`}</span>
                  </td>
                  <td className={`${cell} hidden text-right @2xl:table-cell`}>{l.billed ? money(l.billed) : ''}</td>
                  <td className={`${cell} hidden text-right text-emerald-700 dark:text-emerald-400 @2xl:table-cell`}>{l.paid ? money(l.paid) : ''}</td>
                  <td className={`${cell} whitespace-nowrap pr-4 text-right`}>{money(l.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t-2 font-bold text-slate-800 dark:border-slate-600 dark:text-slate-100">
                <td colSpan={2} className={`${cell} pl-4`}>Balance today</td>
                <td className={`${cell} hidden text-right @2xl:table-cell`}>{money(billed)}</td><td className={`${cell} hidden text-right @2xl:table-cell`}>{money(paid)}</td>
                <td className={`${cell} pr-4 text-right`}>{money(billed - paid)}</td>
              </tr>
            </tfoot>
          </table>
        )}
      </section>
      {unbilled.length > 0 && (
        <section className={panel}>
          <header className="flex items-baseline justify-between gap-3 border-b px-4 py-3 dark:border-slate-700">
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">Agreed but not billed</h2>
            <span className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{money(unbilled.reduce((s, j) => s + j.left, 0))}</span>
          </header>
          <ul className="divide-y dark:divide-slate-700">
            {unbilled.map(j => (
              <li key={j.key} className="flex justify-between gap-3 px-4 py-2.5 text-sm text-slate-700 dark:text-slate-200">
                <span className="min-w-0 break-words">{j.name}{j.closed && <span className="text-slate-500 dark:text-slate-400">, closed</span>}</span><span className="shrink-0 tabular-nums">{money(j.left)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {canMoney && <ClientPaymentRequests clientId={rel.client_id} />}
    </div>
  )
}
