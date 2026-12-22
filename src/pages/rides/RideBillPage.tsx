import { useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { ProjectOrOffice, type Charge } from '@/components/rides/ProjectOrOffice'
import { Ask, field, panel, quiet } from '@/components/rides/RideBits'
import { dayClock, etb, LINE_SELECT, lineProblem, useRideRules, type RideBill, type RideLine } from '@/lib/rides'

type Act = { line: RideLine; what: 'ask' | 'explain' | 'leave' }

// One month's bill (619): what matched, what someone must explain, and what
// each project is charged.
export default function RideBillPage() {
  const { id } = useParams<{ id: string }>()
  const { canBill } = useRideRules()
  const { toast } = useToast()
  const qc = useQueryClient()
  const [act, setAct] = useState<Act | null>(null)
  const [sending, setSending] = useState(false)
  const [busy, setBusy] = useState(false)
  const [all, setAll] = useState(false)
  const { data: bill } = useQuery({
    queryKey: ['ride-bill', id],
    queryFn: async () => { const { data, error } = await supabase.from('ride_bills').select('*').eq('id', id!).maybeSingle(); if (error) throw error; return data as RideBill | null },
  })
  const { data: lines = [], isLoading, error } = useQuery({
    queryKey: ['ride-lines', id],
    queryFn: async () => {
      const { data, error: e } = await supabase.from('ride_bill_lines').select(LINE_SELECT).eq('bill_id', id!).order('line_no').limit(5000)
      if (e) throw e
      return ((data ?? []) as unknown as RideLine[]).map(l => ({ ...l, fare: Number(l.fare) }))
    },
  })
  const { data: people = [] } = useQuery({
    queryKey: ['ride-people'], staleTime: 600_000,
    queryFn: async () => { const { data, error: e } = await supabase.rpc('ride_people'); if (e) throw e; return (data ?? []) as { id: string; name: string }[] },
  })
  const name = (u: string | null) => people.find(p => p.id === u)?.name ?? null
  const sum = (f: (l: RideLine) => boolean) => lines.filter(f).reduce((s, l) => s + l.fare, 0)
  const explain = lines.filter(l => l.state === 'explain')
  const out = lines.filter(l => l.state === 'left_out')
  const pay = sum(l => l.state !== 'left_out')
  const byProject = useMemo(() => {
    const m = new Map<string, { n: number; amount: number }>()
    for (const l of lines) {
      if (l.state === 'left_out') continue
      const k = l.state === 'explain' ? 'Still to explain' : l.projects?.project_name?.trim() ?? 'Office errands'
      const c = m.get(k) ?? { n: 0, amount: 0 }; c.n++; c.amount += l.fare; m.set(k, c)
    }
    return [...m.entries()].sort((a, b) => Number(a[0] === 'Still to explain') - Number(b[0] === 'Still to explain') || b[1].amount - a[1].amount)
  }, [lines])
  const open = bill?.status === 'open' && canBill

  async function call(fn: string, args: Record<string, unknown>, said: string) {
    setBusy(true)
    const { error: e } = await supabase.rpc(fn, args)
    setBusy(false)
    if (e) { toast(e.message, 'error'); return false }
    toast(said, 'success')
    for (const k of ['ride-lines', 'ride-bill', 'ride-bills', 'expenses', 'rides']) qc.invalidateQueries({ queryKey: [k] })
    return true
  }
  const askAll = explain.filter(l => l.rider_user_id && !l.asked_at)

  if (error) return <p className="py-16 text-center text-sm text-red-600">{(error as Error).message}</p>
  if (isLoading || !bill) return <p className="py-16 text-center text-sm text-slate-400">Loading the bill…</p>
  return (
    <div className="mx-auto max-w-4xl space-y-5 pb-10">
      <Link to="/rides/bills" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Ride Plus bills</Link>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Ride Plus bill, {bill.label}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">{lines.length} rides billed at {etb(sum(() => true))}. {lines.filter(l => l.state === 'matched' || l.state === 'explained').length} are accounted for, {etb(sum(l => l.state === 'matched' || l.state === 'explained'))}.</p>
        </div>
        {bill.file_url && <a href={bill.file_url} target="_blank" rel="noreferrer" className={quiet}>The statement</a>}
      </div>
      {bill.status === 'sent' && <p className="rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:bg-emerald-900/20 dark:text-emerald-200">Sent for payment, split by project. <Link to="/expenses" className="font-semibold underline">See the payments</Link></p>}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <div className="space-y-5">
          <section>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Rides to explain <span className="font-normal text-slate-500">{explain.length ? `${explain.length}, ${etb(sum(l => l.state === 'explain'))}` : ''}</span></h2>
              {open && askAll.length > 1 && <button type="button" disabled={busy} className={quiet} onClick={async () => {
                setBusy(true)
                let failed = 0
                for (const l of askAll) { const { error: e } = await supabase.rpc('ride_line_ask', { p_line: l.id }); if (e) failed++ }
                setBusy(false)
                toast(failed ? `${askAll.length - failed} asked, ${failed} couldn't be` : `${askAll.length} riders asked`, failed ? 'error' : 'success')
                qc.invalidateQueries({ queryKey: ['ride-lines'] })
              }}>Ask all {askAll.length}</button>}
            </div>
            {!explain.length ? <p className="text-sm text-slate-500">Every ride is accounted for.</p> : (
              <ul className="divide-y rounded-2xl border bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
                {(all ? explain : explain.slice(0, 12)).map(l => (
                  <li key={l.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{name(l.rider_user_id) ?? l.rider_name ?? l.phone ?? 'Nobody we know'} <span className="font-normal text-slate-500">{dayClock(l.ride_at)}</span></p>
                      <p className="text-xs text-slate-500">{[l.from_text, l.to_text].filter(Boolean).join(' to ')}{l.rides ? ` · ${l.rides.code}` : ''}</p>
                      <p className="text-xs text-amber-700 dark:text-amber-400">{lineProblem(l)}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold tabular-nums">{etb(l.fare)}</span>
                      {open && <>
                        <button type="button" disabled={busy} onClick={() => (l.rider_user_id ? call('ride_line_ask', { p_line: l.id }, 'Asked') : setAct({ line: l, what: 'ask' }))} className={`${quiet} !py-1.5 !text-xs`}>{l.asked_at ? 'Ask again' : 'Ask why'}</button>
                        <button type="button" onClick={() => setAct({ line: l, what: 'explain' })} className={`${quiet} !py-1.5 !text-xs`}>I know what it was</button>
                        <button type="button" onClick={() => setAct({ line: l, what: 'leave' })} className="px-1 text-xs font-medium text-slate-500 hover:underline">Don't pay it</button>
                      </>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {explain.length > 12 && <button type="button" onClick={() => setAll(v => !v)} className="mt-2 text-sm font-medium text-brand hover:underline">{all ? 'Show fewer' : `See the other ${explain.length - 12}`}</button>}
          </section>
          {out.length > 0 && (
            <details className="rounded-2xl border bg-white px-4 py-3 text-sm dark:border-slate-700 dark:bg-slate-800">
              <summary className="cursor-pointer font-medium text-slate-700 dark:text-slate-200">{out.length} not paid, {etb(sum(l => l.state === 'left_out'))}</summary>
              <ul className="mt-2 space-y-1 text-xs text-slate-600 dark:text-slate-300">{out.map(l => <li key={l.id}>{l.rider_name ?? l.phone} · {dayClock(l.ride_at)} · {etb(l.fare)} · {l.note ?? lineProblem(l)}</li>)}</ul>
            </details>
          )}
        </div>

        <aside className={`${panel} space-y-3`}>
          <h2 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Charged to each project</h2>
          <ul className="space-y-1.5 text-sm">
            {byProject.map(([k, v]) => <li key={k} className={`flex justify-between gap-3 ${k === 'Still to explain' ? 'text-amber-700 dark:text-amber-400' : 'text-slate-700 dark:text-slate-200'}`}><span className="min-w-0">{k} <span className="text-xs text-slate-500">{v.n}</span></span><span className="tabular-nums">{etb(v.amount)}</span></li>)}
          </ul>
          <p className="flex justify-between border-t pt-2 text-sm font-bold text-slate-800 dark:border-slate-700 dark:text-slate-100"><span>To pay</span><span className="tabular-nums">{etb(pay)}</span></p>
          {open && <>
            <button type="button" disabled={busy || !pay} onClick={() => setSending(true)} className="w-full rounded-xl bg-brand px-4 py-3 text-sm font-semibold text-white disabled:opacity-40">Send for payment</button>
            {explain.length > 0 && <button type="button" disabled={busy} onClick={() => call('ride_bill_match', { p_bill: bill.id }, 'Looked again')} className="w-full text-center text-xs font-medium text-slate-500 hover:underline">Look for matches again</button>}
          </>}
        </aside>
      </div>

      {act && <LineDialog act={act} people={people} busy={busy} onClose={() => setAct(null)} call={call} />}
      {sending && (
        <ActionDialog title="Send for payment" confirmLabel="Send" busy={busy} onClose={() => setSending(false)} onConfirm={async () => { if (await call('ride_bill_send', { p_bill: bill.id }, 'Sent. Finance approves each project’s part')) setSending(false) }}
          description={`${etb(pay)} goes in as ${byProject.length} ${byProject.length === 1 ? 'payment' : 'payments'}, one for each project.`}>
          {explain.length > 0 && <p className="text-sm text-amber-700 dark:text-amber-400">{explain.length} rides nobody explained go to Transport &amp; Ride Hailing, marked “still to explain”. After this they can't be moved to a project here.</p>}
        </ActionDialog>
      )}
    </div>
  )
}

function LineDialog({ act, people, busy, onClose, call }: { act: Act; people: { id: string; name: string }[]; busy: boolean; onClose: () => void; call: (fn: string, args: Record<string, unknown>, said: string) => Promise<boolean> }) {
  const l = act.line
  const [who, setWho] = useState<string | null>(l.rider_user_id)
  const [note, setNote] = useState('')
  const [charge, setCharge] = useState<Charge>({ project_id: l.project_id, office_errand: l.office_errand })
  const what = `${dayClock(l.ride_at)}, ${etb(l.fare)}. ${lineProblem(l)}.`
  if (act.what === 'ask') {
    return <ActionDialog title="Whose ride was it?" description={what} confirmLabel="Ask them" busy={busy} canConfirm={!!who} onClose={onClose} onConfirm={async () => { if (await call('ride_line_ask', { p_line: l.id, p_user: who }, 'Asked')) onClose() }}>
      <p className="text-sm text-slate-600 dark:text-slate-300">On the bill: {[l.rider_name, l.phone].filter(Boolean).join(', ') || 'no name or phone'}</p>
      <SearchableSelect value={who} onChange={setWho} options={people.map(p => ({ id: p.id, label: p.name }))} placeholder="Pick the person" />
    </ActionDialog>
  }
  const leave = act.what === 'leave'
  return (
    <ActionDialog title={leave ? "Don't pay this ride" : 'What was it?'} description={what} confirmLabel={leave ? "Don't pay it" : 'Save'} danger={leave} busy={busy} onClose={onClose}
      canConfirm={note.trim().length > 3 && (leave || !!charge.project_id || charge.office_errand)}
      onConfirm={async () => { if (await call('ride_line_answer', { p_line: l.id, p: leave ? { leave_out: true, note } : { ...charge, note } }, leave ? 'Left out of the payment' : 'Saved')) onClose() }}>
      <Ask label={leave ? 'Why not?' : 'What happened?'}><input autoFocus className={field} value={note} onChange={e => setNote(e.target.value)} aria-label="Note" /></Ask>
      {!leave && <Ask label="For which project"><ProjectOrOffice value={charge} onChange={setCharge} /></Ask>}
    </ActionDialog>
  )
}
