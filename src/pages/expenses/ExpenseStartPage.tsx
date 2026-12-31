import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowRight, Boxes, HardHat, Landmark, PenLine, ShieldCheck, Truck, UserRound, Wrench, type LucideIcon } from 'lucide-react'
import { guessKind, KIND_PATH, useExpenseFormRules, type SpendKind } from '@/lib/expenseRouting'

// The first question of a new expense (618): what is it for? Each answer opens
// the form that asks the right things. Typing it works too.

const CHOICES: { kind: SpendKind; icon: LucideIcon; title: string; eg: string; ask: string }[] = [
  { kind: 'work', icon: HardHat, title: "Someone's work", eg: 'Daily labour, a painter, an electrician, a welder', ask: 'who, which job, days or quantity, rate' },
  { kind: 'moving', icon: Truck, title: 'Moving things or people', eg: 'An Isuzu, a Lada, a ride, a flight ticket', ask: 'from, to, driver, project' },
  { kind: 'materials', icon: Boxes, title: 'Materials', eg: 'Veneer, steel, paint, PVC, anything that is counted', ask: 'what, how many, price' },
  { kind: 'service', icon: Wrench, title: 'A service', eg: 'Printing, veneer sticking, repairs, rentals', ask: 'what was done, size or count, invoice' },
  { kind: 'personal', icon: UserRound, title: 'Personal', eg: "An owner's withdrawal, or money you spent for work", ask: 'whose it is, and who is paid back' },
  { kind: 'fees', icon: Landmark, title: 'Taxes, fees and refunds', eg: 'Tax transfers, insurance, bank fees, money returned', ask: 'for which month or payment, and the paper' },
  { kind: 'cpo', icon: ShieldCheck, title: 'CPO for a guarantee', eg: 'Retention on a project, a bid, a performance guarantee', ask: 'project, client, amount, bank. It writes the letter to the bank' },
]

export default function ExpenseStartPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  useExpenseFormRules()
  const [text, setText] = useState('')
  const guess = guessKind(text)
  const project = params.get('project_id')

  function go(kind: SpendKind) {
    const base = KIND_PATH[kind]
    const to = project ? `${base}${base.includes('?') ? '&' : '?'}project_id=${project}` : base
    navigate(to, { state: { draft: { what: text.trim() || undefined, project_id: project ?? undefined } } })
  }

  return (
    <div className="mx-auto max-w-3xl space-y-5 pb-10 animate-fade-in-up">
      <div>
        <h1 className="text-2xl font-bold text-slate-800 dark:text-slate-100">What are you paying for?</h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">Pick one and you get the form that asks the right questions.</p>
      </div>

      <form onSubmit={e => { e.preventDefault(); if (text.trim()) go(guess ?? 'other') }} className="flex flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor="spend">Type what it is for</label>
        <input id="spend" value={text} onChange={e => setText(e.target.value)} placeholder="Or just type it: electric work at Trade mark"
          className="min-w-0 flex-1 rounded-xl border bg-white px-4 py-3 text-base outline-none focus:border-brand focus:ring-2 focus:ring-brand/30 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
        <button type="submit" disabled={!text.trim()} className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white disabled:opacity-40">
          Continue <ArrowRight className="h-4 w-4" />
        </button>
      </form>
      {text.trim().length > 2 && (
        <p className="-mt-2 text-sm text-slate-600 dark:text-slate-300" aria-live="polite">
          {guess ? <>This sounds like <b>{CHOICES.find(c => c.kind === guess)!.title.toLowerCase().replace(/^cpo/, 'CPO')}</b>. If not, pick below and what you typed comes along.</> : 'Pick the closest one below. What you typed comes along.'}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        {CHOICES.map(c => {
          const on = guess === c.kind
          return (
            <button key={c.kind} type="button" onClick={() => go(c.kind)}
              className={`flex items-start gap-3 rounded-2xl border bg-white p-4 text-left transition-colors hover:border-brand dark:bg-slate-800 ${on ? 'border-brand ring-2 ring-brand/40' : 'dark:border-slate-700'}`}>
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${on ? 'bg-brand text-white' : 'bg-brand/10 text-brand'}`}><c.icon className="h-5 w-5" /></span>
              <span className="min-w-0">
                <span className="block text-base font-semibold text-slate-800 dark:text-slate-100">{c.title}</span>
                <span className="block text-sm text-slate-600 dark:text-slate-300">{c.eg}</span>
                <span className="mt-1 block text-xs text-slate-500 dark:text-slate-400">We ask: {c.ask}</span>
              </span>
            </button>
          )
        })}
      </div>

      <button type="button" onClick={() => go('other')} className="flex w-full items-center gap-3 rounded-2xl border border-dashed p-4 text-left hover:border-brand dark:border-slate-600">
        <PenLine className="h-5 w-5 shrink-0 text-slate-400" />
        <span>
          <span className="block text-sm font-semibold text-slate-700 dark:text-slate-200">None of these fits</span>
          <span className="block text-xs text-slate-500">Say what it is in a full sentence and add a photo of the receipt. Finance places it.</span>
        </span>
      </button>
      <p className="text-xs text-slate-500">Fuel for a company vehicle has its own form: <Link to="/expenses/fuel/new" className="font-medium text-brand hover:underline">ask for fuel</Link>. Repairing our own tool or machine? Ask from <Link to="/maintenance" className="font-medium text-brand hover:underline">Maintenance</Link>, so the cost stays with that machine.</p>
    </div>
  )
}
