import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAccounts, useProjects, useStaffDirectory } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { Pill } from '@/components/record/Record'
import { formatCurrency, formatDate } from '@/lib/utils'
import { PackageOpen, Plus, Trash2, Send, Loader2, AlertTriangle } from 'lucide-react'

// IVECO loading / unloading sheet (migration 591). Day workers who load and
// unload the truck: name, bank, account and what each is paid. Submitting
// makes one labour bill on the trip's project, a line per loader, which
// finance approves and pays like other labour.

interface Row { key: string; staff_id: string | null; name: string; phone: string; bank_id: string | null; account: string; amount: string }
interface Trip { id: string; request_name: string | null; requested_date: string | null; project_id: string | null; vehicle_id: string | null; vehicles: { name: string } | null; projects: { project_name: string } | null }

let seq = 0
const blank = (): Row => ({ key: `r${++seq}`, staff_id: null, name: '', phone: '', bank_id: null, account: '', amount: '' })
const input = 'w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

export default function LoaderSheetPage() {
  const { toast } = useToast()
  const qc = useQueryClient()
  const [tripId, setTripId] = useState<string | null>(null)
  const [projectId, setProjectId] = useState<string | null>(null)
  const [kind, setKind] = useState<'loading' | 'unloading' | 'both'>('both')
  const [note, setNote] = useState('')
  const [rows, setRows] = useState<Row[]>([blank()])
  const [busy, setBusy] = useState(false)

  const { data: trips = [] } = useQuery({
    queryKey: ['loader-trips'],
    queryFn: async () => {
      const since = new Date(Date.now() - 21 * 86400_000).toISOString().slice(0, 10)
      const { data, error } = await supabase.from('transportation_requests')
        .select('id, request_name, requested_date, project_id, vehicle_id, vehicles(name), projects(project_name)')
        .not('vehicle_id', 'is', null).gte('requested_date', since).order('requested_date', { ascending: false }).limit(80)
      if (error) throw error
      return (data ?? []) as unknown as Trip[]
    },
  })
  const { data: recent = [] } = useQuery({
    queryKey: ['loader-sheets'],
    queryFn: async () => {
      const { data, error } = await supabase.from('trip_loader_sheets')
        .select('id, work_date, kind, status, expense_id, created_by_name, projects(project_name), vehicles(name), trip_loader_lines(amount), expenses(expense_code, approval_status, payment_state)')
        .order('created_at', { ascending: false }).limit(20)
      if (error) throw error
      return (data ?? []) as unknown as { id: string; work_date: string; kind: string; status: string; expense_id: string | null; created_by_name: string | null
        projects: { project_name: string } | null; vehicles: { name: string } | null; trip_loader_lines: { amount: number }[]
        expenses: { expense_code: string; approval_status: string; payment_state: string } | null }[]
    },
  })
  const { data: banks = [] } = useAccounts()
  const { data: projects = [] } = useProjects()
  const { data: directory = [] } = useStaffDirectory()

  const bankOptions = useMemo(() => (banks as { id: string; account_name: string }[]).map(b => ({ id: b.id, label: b.account_name })), [banks])
  const tripOptions = useMemo(() => trips.map(t => ({
    id: t.id, label: `${t.vehicles?.name ?? 'Vehicle'} · ${t.request_name ?? 'Trip'}`,
    sub: [t.requested_date && formatDate(t.requested_date), t.projects?.project_name?.trim() ?? 'no project'].filter(Boolean).join(' · '),
  })), [trips])
  const projectOptions = useMemo(() => (projects as { id: string; project_name: string; costing_closed_at: string | null }[])
    .filter(p => !p.costing_closed_at).map(p => ({ id: p.id, label: p.project_name.trim() })), [projects])
  const workerOptions = useMemo(() => (directory as { id: string; employee_name: string; employment_type: string | null; trade_tag: string | null }[])
    .filter(d => d.employment_type === 'tier_2_casual').map(d => ({ id: d.id, label: d.employee_name, sub: d.trade_tag ?? undefined })), [directory])
  const trip = trips.find(t => t.id === tripId)
  const total = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)

  function set(key: string, patch: Partial<Row>) { setRows(rs => rs.map(r => r.key === key ? { ...r, ...patch } : r)) }

  async function pickWorker(key: string, id: string | null) {
    if (!id) { set(key, { staff_id: null }); return }
    const { data } = await supabase.from('staff').select('employee_name, phone_number, bank_id, bank_account').eq('id', id).maybeSingle()
    set(key, { staff_id: id, name: data?.employee_name ?? '', phone: data?.phone_number ?? '', bank_id: data?.bank_id ?? null, account: data?.bank_account ?? '' })
  }

  async function submit() {
    const filled = rows.filter(r => r.name.trim() || r.staff_id)
    if (!tripId && !projectId) { toast('Pick the trip, or at least the project', 'error'); return }
    if (filled.length === 0) { toast('Add the loaders', 'error'); return }
    const bad = filled.find(r => !(Number(r.amount) > 0) || !r.account.trim() || !r.bank_id)
    if (bad) { toast(`${bad.name || 'A loader'}: give the bank, the account and the amount`, 'error'); return }
    setBusy(true)
    try {
      const { data: sheet, error } = await supabase.from('trip_loader_sheets')
        .insert({ trip_id: tripId, project_id: projectId ?? trip?.project_id ?? null, kind, note: note.trim() || null }).select('id, project_id').single()
      if (error) throw error
      if (!sheet.project_id) throw new Error('That trip has no project: pick the project the loading was for')
      const differs: string[] = []
      for (const r of filled) {
        const { data: p, error: pe } = await supabase.rpc('loader_person', { p_name: r.name, p_phone: r.phone || null, p_bank: r.bank_id, p_account: r.account })
        if (pe) throw pe
        const person = p as { staff_id: string; name: string; account_differs: boolean }
        if (person.account_differs) differs.push(person.name)
        const { error: le } = await supabase.from('trip_loader_lines').insert({
          sheet_id: sheet.id, staff_id: person.staff_id, amount: Number(r.amount), bank_id: r.bank_id, account_number: r.account.replace(/\s/g, ''),
        })
        if (le) throw new Error(le.message.includes('duplicate') ? `${person.name} is on the sheet twice` : le.message)
      }
      const { error: se } = await supabase.rpc('submit_loader_sheet', { p_sheet: sheet.id })
      if (se) throw se
      toast(`Sent to finance: ${formatCurrency(total)} on the trip's project${differs.length ? `. ${differs.join(', ')}: account differs from the one on file; HR confirms it` : ''}`, 'success')
      setRows([blank()]); setTripId(null); setProjectId(null); setNote(''); setKind('both')
      for (const k of ['loader-sheets', 'expenses', 'staff-directory-lookup']) qc.invalidateQueries({ queryKey: [k] })
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-slate-800 dark:text-slate-100"><PackageOpen className="h-5 w-5" /> Loading & unloading</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Day workers who load or unload the IVECO (or another truck). Their pay goes on the trip's project as a labour bill for finance to approve and pay.</p>
      </div>

      <section className="space-y-3 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <label className="text-xs text-slate-500">Trip
            <SearchableSelect value={tripId} onChange={v => { setTripId(v); setProjectId(null) }} options={tripOptions} placeholder="Which trip? (last 3 weeks)" />
          </label>
          <label className="text-xs text-slate-500">Project {trip?.projects ? <span className="text-slate-400">(from the trip: {trip.projects.project_name.trim()})</span> : null}
            <SearchableSelect value={projectId ?? trip?.project_id ?? null} onChange={setProjectId} options={projectOptions} placeholder="Which project was it for?" />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {(['loading', 'unloading', 'both'] as const).map(k => (
            <button key={k} onClick={() => setKind(k)}
              className={`rounded-full border px-2.5 py-1 text-xs font-medium ${kind === k ? 'border-brand bg-brand text-white' : 'border-slate-200 text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>
              {k === 'both' ? 'Loading & unloading' : k === 'loading' ? 'Loading' : 'Unloading'}
            </button>
          ))}
          <input className={`${input} ml-auto max-w-sm`} value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional): what was moved" />
        </div>

        <div className="space-y-2">
          {rows.map((r, i) => (
            <div key={r.key} className="grid grid-cols-1 gap-2 rounded-lg bg-slate-50 p-2.5 dark:bg-slate-700/30 md:grid-cols-[1.4fr_1fr_1.1fr_1.2fr_0.7fr_auto]">
              <div className="space-y-1">
                <SearchableSelect value={r.staff_id} onChange={v => pickWorker(r.key, v)} options={workerOptions} placeholder={`Loader ${i + 1}: on file?`} />
                {!r.staff_id && <input className={input} value={r.name} onChange={e => set(r.key, { name: e.target.value })} placeholder="…or full name (new)" />}
              </div>
              <input className={input} type="tel" value={r.phone} onChange={e => set(r.key, { phone: e.target.value })} placeholder="Phone 09…" />
              <SearchableSelect value={r.bank_id} onChange={v => set(r.key, { bank_id: v })} options={bankOptions} placeholder="Bank" />
              <input className={input} inputMode="numeric" value={r.account} onChange={e => set(r.key, { account: e.target.value })} placeholder="Account number" />
              <input className={input} inputMode="decimal" value={r.amount} onChange={e => set(r.key, { amount: e.target.value.replace(/[^\d.]/g, '') })} placeholder="Birr" />
              <button onClick={() => setRows(rs => rs.length > 1 ? rs.filter(x => x.key !== r.key) : [blank()])} className="self-start rounded p-2 text-slate-400 hover:text-red-500" aria-label="Remove"><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          <button onClick={() => setRows(rs => [...rs, blank()])} className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"><Plus className="h-3.5 w-3.5" /> Add a loader</button>
        </div>

        <p className="flex items-start gap-1.5 text-[11px] text-slate-400">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          Someone new is added as a day worker (Loader) with these bank details. If a person on file gives a different account, it's kept on their record for HR to confirm; the payment goes to the account on file until then.
        </p>
        <div className="flex items-center justify-end gap-3 border-t pt-3 dark:border-slate-700">
          <span className="text-sm text-slate-500">Total <b className="tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(total)}</b></span>
          <button onClick={submit} disabled={busy} className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-2 text-sm font-medium text-white disabled:opacity-60">
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Send to finance
          </button>
        </div>
      </section>

      {recent.length > 0 && (
        <section className="rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <h2 className="border-b px-4 py-2.5 text-sm font-semibold text-slate-800 dark:border-slate-700 dark:text-slate-100">Recent sheets</h2>
          <ul className="divide-y text-sm dark:divide-slate-700">
            {recent.map(s => (
              <li key={s.id} className="flex flex-wrap items-center gap-2 px-4 py-2">
                <span className="w-24 text-xs text-slate-400">{formatDate(s.work_date)}</span>
                <span className="font-medium text-slate-700 dark:text-slate-200">{s.vehicles?.name ?? 'Truck'} · {s.projects?.project_name?.trim() ?? '—'}</span>
                <span className="text-xs text-slate-500">{s.trip_loader_lines.length} loader{s.trip_loader_lines.length === 1 ? '' : 's'}{s.created_by_name ? ` · by ${s.created_by_name}` : ''}</span>
                <span className="ml-auto tabular-nums">{formatCurrency(s.trip_loader_lines.reduce((t, l) => t + Number(l.amount), 0))}</span>
                {s.expense_id && s.expenses
                  ? <Link to={`/expenses/${s.expense_id}`}><Pill tone={s.expenses.payment_state === 'paid' ? 'green' : 'amber'}>{s.expenses.expense_code} · {s.expenses.payment_state === 'paid' ? 'paid' : s.expenses.approval_status}</Pill></Link>
                  : <Pill>{s.status}</Pill>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
