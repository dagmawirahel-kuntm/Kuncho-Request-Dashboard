import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useState, useMemo } from 'react'
import { supabase } from '@/lib/supabase'
import { formatCurrency } from '@/lib/utils'
import type { Staff } from '@/types/database'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { useDepartments } from '@/hooks/useLookups'
import { ExportButton } from '@/components/shared/ExportButton'
import { downloadXlsx, fileDate, type XlsxColumn } from '@/lib/xlsxExport'
import { DEPT_COLORS, getDeptColor, getManagementLevelMeta, initials } from '@/lib/departments'
import { GAP_FILTERS, PAY_METHOD_LABEL, concerns, fileGaps, isEmployee, payrollGaps, type Gap } from '@/lib/staffReadiness'
import { AlertTriangle, CheckCircle2, ChevronDown, Eye, HardHat, Pencil, Plus, Search, ShieldAlert, Trash2, Users, Wallet, X } from 'lucide-react'

// The employee directory (casual day workers live in Labour). Each row says
// whether the record is ready for payroll — agreed net, start date,
// employment type, paid by bank or cash (and the account), TIN and pension
// number — and the list filters by what's missing, so HR can work through
// the gaps. Records that look wrong (two people on one bank account, the
// same name twice) are listed above the table.

type BankRow = { staff_id: string; account_number: string; is_active: boolean | null }
const NO_DEPT = 'none'

function StatCard({ label, value, sub, icon, onClick, active, tone }: {
  label: string; value: string; sub?: string; icon: React.ReactNode; onClick?: () => void; active?: boolean; tone?: 'amber' | 'red' | 'green'
}) {
  const toneCls = tone === 'red' ? 'text-red-600 dark:text-red-400' : tone === 'amber' ? 'text-amber-600 dark:text-amber-400' : tone === 'green' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-800 dark:text-slate-100'
  const body = (
    <div className={`flex h-full items-center gap-3 rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800 ${active ? 'ring-2 ring-brand' : ''}`}>
      <div className="hidden flex-shrink-0 rounded-lg bg-slate-100 p-2.5 text-slate-500 sm:block dark:bg-slate-700 dark:text-slate-400">{icon}</div>
      <div className="min-w-0">
        <p className="text-xs uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
        <p className={`mt-0.5 text-lg font-bold tabular-nums sm:text-xl ${toneCls}`}>{value}</p>
        {sub && <p className="mt-0.5 truncate text-xs text-slate-400 dark:text-slate-500">{sub}</p>}
      </div>
    </div>
  )
  return onClick ? <button type="button" onClick={onClick} className="text-left">{body}</button> : body
}

export default function StaffPage() {
  const { toast } = useToast()
  const { role, hasRole } = useAuth()
  const qc = useQueryClient()
  const [search, setSearch] = useState('')
  const [workplace, setWorkplace] = useState('All')
  const [notReady, setNotReady] = useState(false)
  const [gap, setGap] = useState<string | null>(null)
  const [showLeft, setShowLeft] = useState(false)
  const [showConcerns, setShowConcerns] = useState(false)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkDeptId, setBulkDeptId] = useState('')
  const [bulkManagerId, setBulkManagerId] = useState('')
  const [bulkSaving, setBulkSaving] = useState(false)

  // Assignment is admin/HR's — enforced again server-side (migration 102).
  const canAssign = role === 'admin' || role === 'hr_officer'

  const { data: all = [], isLoading } = useQuery({
    queryKey: ['staff'],
    queryFn: async () => {
      const { data, error } = await supabase.from('staff').select('*').order('employee_name')
      if (error) throw error
      return data as Staff[]
    },
  })
  const { data: banks = [] } = useQuery({
    queryKey: ['staff-bank-accounts', 'all'],
    queryFn: async () => {
      const { data, error } = await supabase.from('staff_bank_accounts').select('staff_id, account_number, is_active')
      if (error) throw error
      return (data ?? []) as BankRow[]
    },
  })
  const { data: orgDepartments = [] } = useDepartments()
  const orgDeptMap = useMemo(() => new Map((orgDepartments as { id: string; name: string }[]).map(d => [d.id, d.name])), [orgDepartments])

  const employees = useMemo(() => all.filter(isEmployee), [all])
  const active = useMemo(() => employees.filter(s => s.status !== 'terminated'), [employees])
  const casualCount = all.length - employees.length
  const nameById = useMemo(() => new Map(all.map(s => [s.id, s.employee_name])), [all])
  const hasBank = useMemo(() => {
    const set = new Set(banks.filter(b => b.is_active !== false && b.account_number?.trim()).map(b => b.staff_id))
    return (s: Staff) => set.has(s.id) || !!s.bank_account?.trim()
  }, [banks])

  // Each employee's gaps, worked out once.
  const gaps = useMemo(() => {
    const m = new Map<string, { payroll: Gap[]; file: Gap[] }>()
    for (const s of employees) m.set(s.id, { payroll: payrollGaps(s, hasBank(s)), file: fileGaps(s) })
    return m
  }, [employees, hasBank])

  const flagged = useMemo(() => concerns(active, banks.filter(b => b.is_active !== false)), [active, banks])
  const flaggedIds = useMemo(() => new Set(flagged.flatMap(c => c.staffIds)), [flagged])

  const stats = useMemo(() => {
    const byPlace: Record<string, number> = {}
    let net = 0, ready = 0
    const paidBy = { bank: 0, cash: 0, both: 0, unset: 0 }
    for (const s of active) {
      byPlace[s.staff_type ?? 'Unknown'] = (byPlace[s.staff_type ?? 'Unknown'] ?? 0) + 1
      net += Number(s.monthly_salary ?? 0)
      if (!gaps.get(s.id)?.payroll.length) ready++
      if (s.pay_method) paidBy[s.pay_method]++; else paidBy.unset++
    }
    const gapCount: Record<string, number> = {}
    for (const s of active) for (const g of [...(gaps.get(s.id)?.payroll ?? []), ...(gaps.get(s.id)?.file ?? [])]) gapCount[g.key] = (gapCount[g.key] ?? 0) + 1
    return { byPlace, net, ready, paidBy, gapCount }
  }, [active, gaps])

  const rows = useMemo(() => {
    let list = showLeft ? employees : active
    if (workplace !== 'All') list = list.filter(s => (s.staff_type ?? 'Unknown') === workplace)
    if (notReady) list = list.filter(s => (gaps.get(s.id)?.payroll.length ?? 0) > 0)
    if (gap) list = list.filter(s => [...(gaps.get(s.id)?.payroll ?? []), ...(gaps.get(s.id)?.file ?? [])].some(g => g.key === gap))
    const q = search.trim().toLowerCase()
    if (q) list = list.filter(s => s.employee_name.toLowerCase().includes(q) || (s.role ?? '').toLowerCase().includes(q)
      || (s.phone_number ?? '').includes(q) || (s.tin ?? '').includes(q))
    return list
  }, [employees, active, showLeft, workplace, notReady, gap, search, gaps])

  function refresh() {
    for (const k of ['staff', 'staff-lookup', 'staff-department-ids', 'org-structure-gaps']) qc.invalidateQueries({ queryKey: [k] })
  }

  async function update(ids: string[], patch: Partial<Staff>, done: string) {
    setBulkSaving(true)
    const { error } = await supabase.from('staff').update(patch).in('id', ids)
    setBulkSaving(false)
    if (error) { toast(error.message, 'error'); return false }
    refresh(); toast(done, 'success'); return true
  }

  async function handleDelete(id: string, name: string) {
    if (!window.confirm(`Delete "${name}"? This cannot be undone. If they left, edit them and set the day they left instead.`)) return
    const { error } = await supabase.from('staff').delete().eq('id', id)
    if (error) { toast(error.message, 'error'); return }
    refresh(); toast('Staff member deleted', 'success')
  }

  // The list as filtered. Bank numbers are masked except for admin and HR.
  async function handleExport() {
    const fullBank = hasRole('admin', 'hr_officer')
    const cols: XlsxColumn<Staff>[] = [
      { header: 'Employee', value: s => s.employee_name, width: 28 },
      { header: 'Job title', value: s => s.role, width: 20 },
      { header: 'Department', value: s => (s.department_id ? orgDeptMap.get(s.department_id) : null) ?? 'Not set', width: 20 },
      { header: 'Works at', value: s => s.staff_type },
      { header: 'Reports to', value: s => (s.reports_to_id ? nameById.get(s.reports_to_id) : null), width: 24 },
      { header: 'Level', value: s => getManagementLevelMeta(s.management_level)?.label },
      { header: 'Employment', value: s => s.employment_type },
      { header: 'Status', value: s => s.status },
      { header: 'Agreed net / month', value: s => s.monthly_salary, kind: 'money', width: 16 },
      { header: 'Paid by', value: s => (s.pay_method ? PAY_METHOD_LABEL[s.pay_method] : null) },
      { header: 'Cash part', value: s => s.cash_part_etb, kind: 'money' },
      { header: 'Bank account', value: s => (s.bank_account ? (fullBank ? s.bank_account : `•••• ${s.bank_account.slice(-4)}`) : null), width: 20 },
      { header: 'TIN', value: s => s.tin, width: 14 },
      { header: 'Pension no.', value: s => (s.pension_exempt ? 'Not covered' : s.pension_no), width: 14 },
      { header: 'Phone', value: s => s.phone_number, width: 15 },
      { header: 'National ID', value: s => s.national_id, width: 18 },
      { header: 'Started', value: s => s.starting_date, kind: 'date' },
      { header: 'Contract ends', value: s => s.contract_end_date, kind: 'date', width: 14 },
      { header: 'Left', value: s => s.termination_date, kind: 'date' },
      { header: 'Missing for payroll', value: s => gaps.get(s.id)?.payroll.map(g => g.label).join(', ') || 'Ready', width: 40 },
    ]
    await downloadXlsx(`employees-${fileDate()}`, 'Employees', cols, rows)
  }

  // One section per department, biggest first; people with no department on top, so they get one.
  const groups = useMemo(() => {
    const m = new Map<string, Staff[]>()
    for (const s of rows) { const k = s.department_id ?? NO_DEPT; m.set(k, [...(m.get(k) ?? []), s]) }
    return [...m.entries()].map(([key, people]) => ({
      key, people,
      name: key === NO_DEPT ? 'No department yet' : orgDeptMap.get(key) ?? 'Unknown department',
      net: people.reduce((t, p) => t + Number(p.monthly_salary ?? 0), 0),
      ready: people.filter(p => !(gaps.get(p.id)?.payroll.length)).length,
    })).sort((a, b) => (a.key === NO_DEPT ? -1 : b.key === NO_DEPT ? 1 : b.people.length - a.people.length || a.name.localeCompare(b.name)))
  }, [rows, orgDeptMap, gaps])
  const toggleGroup = (k: string) => setCollapsed(p => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const toggle = (id: string) => setSelectedIds(p => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const places = ['All', ...Object.keys(DEPT_COLORS), 'Unknown'].filter(p => p === 'All' || stats.byPlace[p])
  const filtersOn = workplace !== 'All' || notReady || !!gap || !!search.trim() || showLeft

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Employees</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Salaried staff and their records for payroll.{' '}
            <Link to="/hr/casual-workers" className="inline-flex items-center gap-1 text-brand hover:underline"><HardHat className="h-3.5 w-3.5" />{casualCount} casual workers are in Labour</Link>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ExportButton onExport={handleExport} disabled={rows.length === 0} title={`Download the ${rows.length} shown to Excel`} />
          <Link to="/staff/new" className="flex items-center gap-1.5 rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:opacity-90">
            <Plus className="h-4 w-4" /> Add employee
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Employees" value={String(active.length)} icon={<Users className="h-5 w-5" />}
          sub={Object.entries(stats.byPlace).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, v]) => `${v} ${k === 'Work Shop' ? 'Workshop' : k}`).join(' · ')} />
        <StatCard label="Agreed net / month" value={formatCurrency(stats.net).replace(/\.00$/, '')} icon={<Wallet className="h-5 w-5" />}
          sub={`Bank ${stats.paidBy.bank} · Cash ${stats.paidBy.cash}${stats.paidBy.both ? ` · Both ${stats.paidBy.both}` : ''}${stats.paidBy.unset ? ` · Not set ${stats.paidBy.unset}` : ''}`} />
        <StatCard label="Ready for payroll" value={`${stats.ready} of ${active.length}`} icon={<CheckCircle2 className="h-5 w-5" />}
          tone={stats.ready === active.length ? 'green' : 'amber'} active={notReady}
          sub={notReady ? 'Showing the ones not ready' : 'Click to see who isn’t'} onClick={() => setNotReady(v => !v)} />
        <StatCard label="Needs checking" value={String(flagged.length)} icon={<ShieldAlert className="h-5 w-5" />}
          tone={flagged.length ? 'red' : 'green'} active={showConcerns}
          sub={flagged.length ? 'Shared bank accounts, repeated names' : 'Nothing looks wrong'} onClick={flagged.length ? () => setShowConcerns(v => !v) : undefined} />
      </div>

      {showConcerns && flagged.length > 0 && (
        <section className="rounded-xl border border-red-200 bg-red-50 p-4 dark:border-red-800/50 dark:bg-red-900/10">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-red-800 dark:text-red-300"><AlertTriangle className="h-4 w-4" /> Records to check</h2>
            <button onClick={() => setShowConcerns(false)} aria-label="Close" className="rounded p-1 text-red-700 hover:bg-red-100 dark:text-red-300"><X className="h-4 w-4" /></button>
          </div>
          <ul className="space-y-2 text-sm text-red-900 dark:text-red-200">
            {flagged.map((c, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-x-2">
                <span>{c.text}</span>
                {c.staffIds.map(id => <Link key={id} to={`/staff/${id}`} className="text-xs font-medium text-red-700 underline dark:text-red-300">Open {nameById.get(id)}</Link>)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="space-y-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap gap-1.5">
            {places.map(p => {
              const on = workplace === p
              return (
                <button key={p} onClick={() => setWorkplace(p)} style={on ? { backgroundColor: p === 'All' ? '#1a1f26' : getDeptColor(p === 'Unknown' ? null : p).bg } : undefined}
                  className={`rounded-full px-3 py-1 text-xs font-medium ${on ? 'text-white shadow-sm' : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-700 dark:text-slate-300'}`}>
                  {p === 'Work Shop' ? 'Workshop' : p} <span className="opacity-70">{p === 'All' ? active.length : stats.byPlace[p]}</span>
                </button>
              )
            })}
          </div>
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, job, phone, TIN…"
              className="w-full rounded-md border py-1.5 pl-8 pr-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 sm:w-60" />
          </div>
        </div>
        {/* What's missing: one tap lists the people to chase. */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-400">Missing:</span>
          {GAP_FILTERS.filter(g => stats.gapCount[g.key]).map(g => (
            <button key={g.key} onClick={() => setGap(v => (v === g.key ? null : g.key))}
              className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${gap === g.key ? 'border-amber-400 bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200' : 'border-slate-200 text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300'}`}>
              {g.label} <span className="tabular-nums opacity-70">{stats.gapCount[g.key]}</span>
            </button>
          ))}
          <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-500">
            <input type="checkbox" checked={showLeft} onChange={e => setShowLeft(e.target.checked)} /> Include people who left
          </label>
          {filtersOn && <button onClick={() => { setWorkplace('All'); setNotReady(false); setGap(null); setSearch(''); setShowLeft(false) }} className="text-xs text-brand hover:underline">Clear filters</button>}
        </div>
      </div>

      {canAssign && selectedIds.size > 0 && (
        <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-brand/30 bg-brand/5 px-4 py-3 dark:bg-brand/10">
          <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{selectedIds.size} selected</span>
          <select value={bulkDeptId} onChange={e => setBulkDeptId(e.target.value)} className="rounded-md border px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            <option value="">No department</option>
            {(orgDepartments as { id: string; name: string }[]).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <button disabled={bulkSaving} onClick={async () => { if (await update([...selectedIds], { department_id: bulkDeptId || null }, `Department set for ${selectedIds.size}`)) setSelectedIds(new Set()) }}
            className="rounded-md bg-brand px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50">Set department</button>
          <select value={bulkManagerId} onChange={e => setBulkManagerId(e.target.value)} className="max-w-[12rem] rounded-md border px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            <option value="">No manager</option>
            {active.map(m => <option key={m.id} value={m.id}>{m.employee_name}</option>)}
          </select>
          <button disabled={bulkSaving} onClick={async () => {
            if (bulkManagerId && selectedIds.has(bulkManagerId)) { toast('That person is in the selection — nobody reports to themselves', 'error'); return }
            if (await update([...selectedIds], { reports_to_id: bulkManagerId || null }, `Manager set for ${selectedIds.size}`)) setSelectedIds(new Set())
          }} className="rounded-md border border-brand/40 px-3 py-1.5 text-sm font-medium text-brand disabled:opacity-50">Set manager</button>
          <select defaultValue="" onChange={async e => { const v = e.target.value; e.target.value = ''; if (v && await update([...selectedIds], { pay_method: v as Staff['pay_method'], cash_part_etb: null }, `Paid by set for ${selectedIds.size}`)) setSelectedIds(new Set()) }}
            className="rounded-md border px-3 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            <option value="">Set paid by…</option><option value="bank">Bank</option><option value="cash">Cash</option>
          </select>
          <button onClick={() => setSelectedIds(new Set())} className="text-sm text-slate-500 hover:text-slate-700">Clear</button>
        </div>
      )}

      {isLoading ? <div className="py-16 text-center text-sm text-slate-400">Loading…</div> : rows.length === 0 ? (
        <div className="rounded-xl border bg-white py-12 text-center text-sm text-slate-400 dark:border-slate-700 dark:bg-slate-800">No employees match.</div>
      ) : (
        <div className="space-y-3">
          {groups.map(gr => {
            const open = !collapsed.has(gr.key)
            const groupSelected = gr.people.every(p => selectedIds.has(p.id))
            return (
              <section key={gr.key} className={`overflow-hidden rounded-xl border bg-white dark:bg-slate-800 ${gr.key === NO_DEPT ? 'border-amber-300 dark:border-amber-700/60' : 'dark:border-slate-700'}`}>
                {/* The department at a glance: headcount, salary, how many are ready. */}
                <header className={`flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 ${open ? 'border-b dark:border-slate-700' : ''} ${gr.key === NO_DEPT ? 'bg-amber-50 dark:bg-amber-900/10' : 'bg-slate-50 dark:bg-slate-900/40'}`}>
                  {canAssign && (
                    <input type="checkbox" aria-label={`Select everyone in ${gr.name}`} checked={groupSelected}
                      onChange={() => setSelectedIds(prev => { const n = new Set(prev); for (const p of gr.people) { if (groupSelected) n.delete(p.id); else n.add(p.id) } return n })} />
                  )}
                  <button type="button" onClick={() => toggleGroup(gr.key)} aria-expanded={open} className="flex min-w-0 basis-[calc(100%-2rem)] items-center gap-2 text-left sm:flex-1 sm:basis-auto">
                    <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} />
                    <span className={`truncate font-semibold ${gr.key === NO_DEPT ? 'text-amber-800 dark:text-amber-300' : 'text-slate-800 dark:text-slate-100'}`}>{gr.name}</span>
                    <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-xs font-medium text-slate-600 shadow-sm dark:bg-slate-700 dark:text-slate-300">{gr.people.length}</span>
                  </button>
                  <span className="text-sm tabular-nums text-slate-600 dark:text-slate-300">{formatCurrency(gr.net).replace(/\.00$/, '')}<span className="text-xs text-slate-400"> net / month</span></span>
                  <span className="flex items-center gap-2 text-xs">
                    <span className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" title={`${gr.ready} of ${gr.people.length} ready for payroll`}>
                      <span className="block h-full rounded-full bg-emerald-500" style={{ width: `${gr.people.length ? (gr.ready / gr.people.length) * 100 : 0}%` }} />
                    </span>
                    <span className={gr.ready === gr.people.length ? 'font-medium text-emerald-600' : 'text-slate-500'}>{gr.ready} of {gr.people.length} ready</span>
                  </span>
                </header>
                {open && (
                  <ul className="divide-y dark:divide-slate-700/70">
                    {gr.people.map(s => {
                      const color = getDeptColor(s.staff_type)
                      const g = gaps.get(s.id)?.payroll ?? []
                      const level = getManagementLevelMeta(s.management_level)
                      return (
                        <li key={s.id} className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-4 py-2.5 md:grid-cols-[auto_minmax(0,2.2fr)_minmax(0,1.3fr)_5.5rem_7.5rem_8.5rem_auto] ${s.status === 'terminated' ? 'opacity-60' : ''} hover:bg-slate-50 dark:hover:bg-slate-700/30`}>
                          <span className="flex items-center gap-2.5">
                            {canAssign && <input type="checkbox" checked={selectedIds.has(s.id)} onChange={() => toggle(s.id)} aria-label={`Select ${s.employee_name}`} />}
                            <span className="flex h-8 w-8 items-center justify-center rounded-full text-xs font-bold" style={{ backgroundColor: color.bg, color: color.text }}>{initials(s.employee_name)}</span>
                          </span>
                          <div className="min-w-0">
                            <Link to={`/staff/${s.id}`} className="flex items-center gap-1.5 font-medium text-slate-800 hover:text-brand hover:underline dark:text-slate-100">
                              <span className="truncate">{s.employee_name}</span>
                              {flaggedIds.has(s.id) && <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-red-500" aria-label="Needs checking" />}
                            </Link>
                            <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                              <span className={`rounded-full px-1.5 py-px text-[10px] font-medium ${color.pill}`}>{s.staff_type === 'Work Shop' ? 'Workshop' : s.staff_type ?? 'Works at?'}</span>
                              {s.role && <span className="truncate">{s.role}</span>}
                              {level && <span className="text-slate-400">· {level.label}</span>}
                              {s.status === 'terminated' && <span className="text-red-500">· left</span>}
                            </p>
                            {/* Phones: pay and readiness under the name. */}
                            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs md:hidden">
                              <span className="tabular-nums text-slate-600 dark:text-slate-300">{s.monthly_salary ? `${formatCurrency(s.monthly_salary).replace(/\.00$/, '')} net` : 'Salary not set'}</span>
                              <PaidBy s={s} />
                              <Readiness gaps={g} />
                            </p>
                          </div>
                          <div className="hidden min-w-0 md:block">
                            {canAssign ? (
                              <select value={s.reports_to_id ?? ''} onChange={e => update([s.id], { reports_to_id: e.target.value || null }, 'Manager updated')} aria-label="Reports to"
                                className="w-full max-w-[12rem] rounded-md border px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                                <option value="">No manager</option>
                                {active.filter(m => m.id !== s.id).map(m => <option key={m.id} value={m.id}>{m.employee_name}</option>)}
                              </select>
                            ) : <span className="text-xs text-slate-600 dark:text-slate-300">{s.reports_to_id ? `Reports to ${nameById.get(s.reports_to_id)}` : 'No manager'}</span>}
                          </div>
                          <div className="hidden md:block"><PaidBy s={s} /></div>
                          <div className="hidden text-right tabular-nums md:block">
                            {s.monthly_salary ? <span className="font-medium text-slate-800 dark:text-slate-100">{formatCurrency(s.monthly_salary).replace(/\.00$/, '')}</span>
                              : s.day_rate ? <span className="text-slate-600">{formatCurrency(s.day_rate)}<span className="text-xs text-slate-400">/day</span></span>
                              : <span className="text-xs text-amber-600">Salary not set</span>}
                          </div>
                          <div className="hidden md:block"><Readiness gaps={g} /></div>
                          <div className="flex items-center justify-end gap-0.5">
                            <Link to={`/staff/${s.id}`} title="Open" className="hidden rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 sm:block dark:hover:bg-slate-700"><Eye className="h-3.5 w-3.5" /></Link>
                            <Link to={`/staff/${s.id}/edit`} title="Edit" className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700"><Pencil className="h-3.5 w-3.5" /></Link>
                            {canAssign && <button onClick={() => handleDelete(s.id, s.employee_name)} title="Delete" className="hidden rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 sm:block dark:hover:bg-red-900/30"><Trash2 className="h-3.5 w-3.5" /></button>}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                )}
              </section>
            )
          })}
          <p className="px-1 text-xs text-slate-500">
            {rows.length} {rows.length === 1 ? 'employee' : 'employees'} in {groups.length} {groups.length === 1 ? 'department' : 'departments'} · {formatCurrency(rows.reduce((t, r) => t + Number(r.monthly_salary ?? 0), 0)).replace(/\.00$/, '')} agreed net a month
          </p>
        </div>
      )}
    </div>
  )
}

function PaidBy({ s }: { s: Staff }) {
  if (!s.pay_method) return <span className="text-xs text-amber-600">Paid by?</span>
  const tone = s.pay_method === 'cash' ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300'
    : s.pay_method === 'both' ? 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300' : 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300'
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tone}`}>{PAY_METHOD_LABEL[s.pay_method]}</span>
}

/** Ready for payroll, or what's missing — the list opens on tap. */
function Readiness({ gaps }: { gaps: Gap[] }) {
  const [open, setOpen] = useState(false)
  if (!gaps.length) return <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-3.5 w-3.5" /> Ready</span>
  return (
    <span className="inline-block">
      <button type="button" onClick={e => { e.preventDefault(); setOpen(v => !v) }} title={gaps.map(g => g.label).join(', ')}
        className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">
        {gaps.length} missing <ChevronDown className={`h-3 w-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <span className="mt-1 block text-xs text-slate-500">{gaps.map(g => g.label).join(' · ')}</span>}
    </span>
  )
}
