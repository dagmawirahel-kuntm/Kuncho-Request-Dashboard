import { useMemo, useRef, useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ChevronRight, Upload } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Pill } from '@/components/record/Record'
import { Ask, field, panel } from '@/components/rides/RideBits'
import { dayClock, etb, useRideRules, type RideBill } from '@/lib/rides'
import { COL_LABEL, guessColumns, parseText, readFile, toLines, toTable, type Col, type Table } from '@/lib/rideStatement'
import { formatDate } from '@/lib/utils'

const COLS = Object.keys(COL_LABEL) as Col[]

// The monthly Ride Plus bills (619): add the statement, and each ride on it is
// looked up among the approved ones.
export default function RideBillsPage() {
  const { bills, canBill, isLoading: rulesLoading } = useRideRules()
  const { data: list = [], isLoading } = useQuery({
    queryKey: ['ride-bills'], enabled: bills,
    queryFn: async () => {
      const { data, error } = await supabase.from('ride_bills').select('*, ride_bill_lines(fare, state)').order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as (RideBill & { ride_bill_lines: { fare: number; state: string }[] })[]
    },
  })
  if (rulesLoading) return <p className="py-16 text-center text-sm text-slate-400">Loading…</p>
  if (!bills) return <Navigate to="/rides" replace />
  return (
    <div className="mx-auto max-w-3xl space-y-5 pb-10">
      <Link to="/rides" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Rides</Link>
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Ride Plus bills</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Add the monthly statement. Each ride on it finds the one approved here, by phone and time.</p>
      </div>
      {canBill && <AddBill />}
      {isLoading ? <p className="text-sm text-slate-400">Loading…</p> : list.length > 0 && (
        <ul className="divide-y rounded-2xl border bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
          {list.map(b => {
            const total = b.ride_bill_lines.filter(l => l.state !== 'left_out').reduce((s, l) => s + Number(l.fare), 0)
            const left = b.ride_bill_lines.filter(l => l.state === 'explain').length
            return (
              <li key={b.id}><Link to={`/rides/bills/${b.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-700/40">
                <span className="min-w-0 flex-1"><span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{b.label}</span><span className="block text-xs text-slate-500">{b.ride_bill_lines.length} rides · added {formatDate(b.created_at)}</span></span>
                <span className="text-sm font-semibold tabular-nums">{etb(total)}</span>
                <Pill tone={b.status === 'sent' ? 'green' : left ? 'amber' : 'blue'}>{b.status === 'sent' ? 'Sent for payment' : left ? `${left} to explain` : 'Ready to send'}</Pill>
                <ChevronRight className="h-4 w-4 text-slate-300" />
              </Link></li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function AddBill() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const input = useRef<HTMLInputElement>(null)
  const [table, setTable] = useState<Table | null>(null)
  const [cols, setCols] = useState<Partial<Record<Col, number>>>({})
  const [file, setFile] = useState<File | null>(null)
  const [pasting, setPasting] = useState(false)
  const [month, setMonth] = useState(() => { const d = new Date(); d.setDate(0); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}` })
  const [busy, setBusy] = useState(false)
  const read = useMemo(() => (table ? toLines(table, cols) : null), [table, cols])
  const total = read?.lines.reduce((s, l) => s + l.fare, 0) ?? 0
  const label = month ? new Date(`${month}-15T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }) : ''

  function take(t: Table | null, f: File | null) {
    if (!t) { toast('No table of rides was found. It needs a row of column names with a date and a fare', 'error'); return }
    const c = guessColumns(t.headers)
    setTable(t); setCols(c); setFile(f)
    // The month most of its rides are in.
    const months = toLines(t, c).lines.map(l => l.ride_at?.slice(0, 7)).filter(Boolean) as string[]
    const top = [...new Set(months)].sort((a, b) => months.filter(m => m === b).length - months.filter(m => m === a).length)[0]
    if (top) setMonth(top)
  }
  async function pick(f: File | undefined) {
    if (!f) return
    if (/\.xls$/i.test(f.name)) { toast('This is an old Excel file. Open it and save it as .xlsx or .csv first', 'error'); return }
    try { take(toTable(await readFile(f)), f) } catch (e) { toast(`The file couldn't be read: ${(e as Error).message}`, 'error') }
  }
  async function add() {
    if (!read) return
    setBusy(true)
    let url: string | null = null
    if (file) {
      const path = `ride-bills/${Date.now()}-${file.name.replace(/[^\w.-]+/g, '_')}`
      const up = await supabase.storage.from('documents').upload(path, file)
      if (up.error) { setBusy(false); toast(`The file couldn't be kept: ${up.error.message}`, 'error'); return }
      url = supabase.storage.from('documents').getPublicUrl(path).data.publicUrl
    }
    const { data, error } = await supabase.rpc('ride_bill_add', { p: { label, month: `${month}-01`, file_url: url, file_name: file?.name ?? null, lines: read.lines } })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['ride-bills'] }); qc.invalidateQueries({ queryKey: ['rides'] })
    navigate(`/rides/bills/${data as string}`)
  }

  if (!table) {
    return (
      <section className={`${panel} space-y-3`}>
        <input ref={input} type="file" accept=".xlsx,.xls,.csv,.txt,.tsv" className="hidden" onChange={e => { void pick(e.target.files?.[0]); e.target.value = '' }} />
        <button type="button" onClick={() => input.current?.click()} className="flex w-full flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-7 text-center hover:border-brand dark:border-slate-600">
          <Upload className="h-6 w-6 text-slate-400" /><span className="text-sm font-semibold text-slate-800 dark:text-slate-100">Add a statement</span><span className="text-xs text-slate-500">Excel or CSV, as Ride Plus sends it</span>
        </button>
        {pasting ? (
          <textarea autoFocus rows={5} className={field} placeholder="Paste the rows here, with the column names on top" aria-label="Pasted rows"
            onPaste={e => { const t = e.clipboardData.getData('text'); if (t.includes('\n')) { e.preventDefault(); take(toTable(parseText(t)), null) } }} />
        ) : <button type="button" onClick={() => setPasting(true)} className="text-sm font-medium text-brand hover:underline">Or paste the rows</button>}
      </section>
    )
  }
  return (
    <section className={`${panel} space-y-4`}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Ask label="Which month?"><input type="month" className={field} value={month} onChange={e => setMonth(e.target.value)} aria-label="Which month?" /></Ask>
        <button type="button" onClick={() => setTable(null)} className="text-sm font-medium text-slate-500 hover:underline">Use another file</button>
      </div>
      <div>
        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Is each column right?</p>
        <div className="mt-1.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {COLS.map(c => (
            <label key={c} className="block text-xs text-slate-600 dark:text-slate-300">{COL_LABEL[c]}
              <select className={`${field} mt-0.5 !py-1.5 !text-sm`} value={cols[c] ?? ''} onChange={e => setCols(p => ({ ...p, [c]: e.target.value === '' ? undefined : Number(e.target.value) }))}>
                <option value="">Not there</option>
                {table.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
              </select>
            </label>
          ))}
        </div>
      </div>
      {read && read.lines.length > 0 && (
        <div className="overflow-x-auto rounded-lg border dark:border-slate-700">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-900/40"><tr>{['When', 'Rider', 'Phone', 'From', 'To', 'Fare'].map(h => <th key={h} className="px-2.5 py-1.5 font-semibold">{h}</th>)}</tr></thead>
            <tbody className="divide-y dark:divide-slate-700">{read.lines.slice(0, 5).map((l, i) => (
              <tr key={i}><td className="whitespace-nowrap px-2.5 py-1.5">{l.has_time ? dayClock(l.ride_at) : formatDate(l.ride_at)}</td><td className="px-2.5 py-1.5">{l.rider_name}</td><td className="px-2.5 py-1.5">{l.phone}</td><td className="px-2.5 py-1.5">{l.from_text}</td><td className="px-2.5 py-1.5">{l.to_text}</td><td className="px-2.5 py-1.5 text-right tabular-nums">{l.fare}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <p className="text-sm text-slate-700 dark:text-slate-200">{read?.lines.length ? <><b>{read.lines.length} rides, {etb(total)}.</b> {read.skipped ? `${read.skipped} ${read.skipped === 1 ? 'row' : 'rows'} had no date or fare and ${read.skipped === 1 ? 'is' : 'are'} left out.` : ''} Check the total against the bill.</> : 'No ride has both a date and a fare yet. Pick those columns.'}</p>
      {read && read.lines.length > 0 && cols.phone == null && cols.name == null && <p className="text-xs text-amber-700 dark:text-amber-400">With no phone or name, no ride can be matched to a person.</p>}
      <button type="button" disabled={busy || !read?.lines.length || !month} onClick={add} className="rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-40">{busy ? 'Matching…' : 'Match the rides'}</button>
    </section>
  )
}
