import { Fragment, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle, ArrowLeft, Banknote, Check, CheckCircle2, ChevronRight, Landmark, PauseCircle, Pencil, Printer,
  RotateCcw, Search, ShieldCheck, X,
} from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatDate } from '@/lib/utils'
import { bankLabel } from '@/lib/bankBrands'
import { MissingBankNames } from '@/lib/bankGuess'
import {
  halfStage, onHalf, PLACEMENT_LABEL, printHalfSheet, shortfall, STAGE_LABEL, STAGES, sum,
  type Half, type MonthHalf, type MonthPerson, type MonthSheet, type Placement,
} from '@/lib/payrollMonth'

// One month's payroll (579): everyone on the monthly payroll, in a Bank half
// and a Cash half. Each half is confirmed by HR and approved by finance on its
// own, because the two are paid differently. Paying, payslips and bank
// matching stay on each run's own page, linked from the half.

const money = (n: number | null | undefined) =>
  Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })

type Filter = 'all' | 'bank' | 'cash' | 'hold' | 'unplaced' | 'look'

const PLACE_TONE: Record<Placement | 'none', string> = {
  bank: 'bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-900/30 dark:text-sky-200 dark:ring-sky-800',
  cash: 'bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-200 dark:ring-emerald-800',
  both: 'bg-violet-50 text-violet-800 ring-violet-200 dark:bg-violet-900/30 dark:text-violet-200 dark:ring-violet-800',
  hold: 'bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-900/30 dark:text-amber-200 dark:ring-amber-800',
  none: 'bg-red-50 text-red-700 ring-red-200 dark:bg-red-900/30 dark:text-red-300 dark:ring-red-800',
}

/** What needs a look on a person before the month is confirmed. */
function issues(p: MonthPerson, sheet: MonthSheet): string[] {
  const out: string[] = []
  if (!p.placement) out.push('Not in Bank or Cash')
  for (const half of ['bank', 'cash'] as Half[]) {
    const s = shortfall(p, half)
    if (p.placement === 'hold') continue
    if (s > 0.004) out.push(`${half === 'bank' ? 'Bank' : 'Cash'}: ${money(s)} not on the run (a line is already matched)`)
    if (s < -0.004) out.push(`${half === 'bank' ? 'Bank' : 'Cash'}: ${money(-s)} more than due already paid`)
  }
  const bankHalf = sheet.halves.find(h => h.half === 'bank')
  const b = onHalf(p, 'bank')
  if (b.lines.some(l => !l.staff_bank_account_id && !l.locked)) out.push(bankHalf?.bank_id ? `No ${bankHalf.bank_name} account` : 'No bank account')
  return out
}

export default function PayrollMonthPage() {
  const { id } = useParams<{ id: string }>()
  const { toast } = useToast()
  const qc = useQueryClient()
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [remember, setRemember] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const { data: sheet, isLoading, error } = useQuery({
    queryKey: ['payroll-month', id],
    enabled: !!id,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('payroll_month_sheet', { p_month: id! })
      if (error) throw error
      return data as MonthSheet
    },
  })

  async function call(fn: () => PromiseLike<{ error: { message: string } | null }>, ok?: string) {
    setBusy(true)
    const { error } = await fn()
    setBusy(false)
    if (error) { toast(error.message, 'error'); return false }
    if (ok) toast(ok, 'success')
    await qc.invalidateQueries({ queryKey: ['payroll-month', id] })
    qc.invalidateQueries({ queryKey: ['payroll-months'] })
    qc.invalidateQueries({ queryKey: ['payroll'] })
    return true
  }

  const people = useMemo(() => sheet?.people ?? [], [sheet])
  const counts = useMemo(() => {
    if (!sheet) return null
    return {
      all: people.length,
      bank: people.filter(p => p.placement === 'bank' || p.placement === 'both').length,
      cash: people.filter(p => p.placement === 'cash' || p.placement === 'both').length,
      hold: people.filter(p => p.placement === 'hold').length,
      unplaced: people.filter(p => !p.placement).length,
      look: people.filter(p => issues(p, sheet).length > 0).length,
    }
  }, [people, sheet])

  const shown = useMemo(() => {
    if (!sheet) return []
    const t = q.trim().toLowerCase()
    return people.filter(p => {
      if (t && !`${p.name} ${p.role ?? ''} ${p.department ?? ''}`.toLowerCase().includes(t)) return false
      switch (filter) {
        case 'bank': return p.placement === 'bank' || p.placement === 'both'
        case 'cash': return p.placement === 'cash' || p.placement === 'both'
        case 'hold': return p.placement === 'hold'
        case 'unplaced': return !p.placement
        case 'look': return issues(p, sheet).length > 0
        default: return true
      }
    })
  }, [people, filter, q, sheet])

  const groups = useMemo(() => {
    const m = new Map<string, MonthPerson[]>()
    for (const p of shown) {
      const k = p.department ?? 'No department'
      m.set(k, [...(m.get(k) ?? []), p])
    }
    return [...m.entries()]
  }, [shown])

  if (isLoading) return <div className="py-16 text-center text-sm text-slate-400">Loading…</div>
  if (error || !sheet) return <div className="py-16 text-center text-sm text-red-600">{(error as Error)?.message ?? 'Month not found'}</div>

  const role = sheet.role ?? ''
  const canBuild = sheet.can_build
  const half = (h: Half) => sheet.halves.find(x => x.half === h)
  const halfOpen = (h: Half) => half(h)?.status === 'open'
  const editPerson = people.find(p => p.staff_id === editing) ?? null
  const togglePick = (sid: string) => setPicked(s => { const n = new Set(s); if (n.has(sid)) n.delete(sid); else n.add(sid); return n })

  async function move(placement: Placement | 'record') {
    const ids = [...picked]
    let reason: string | null = null
    let cashPart: number | null = null
    if (placement === 'hold') {
      reason = window.prompt(`Why is pay held for ${ids.length === 1 ? 'this person' : `these ${ids.length} people`}?`)
      if (!reason?.trim()) return
    }
    if (placement === 'both') {
      const v = window.prompt('How much of each person\'s pay is in cash (ETB a month)?')
      cashPart = v ? Number(v.replace(/,/g, '')) : null
      if (!cashPart || cashPart <= 0) return
    }
    const ok = await call(() => supabase.rpc('payroll_month_place', {
      p_month: sheet!.month.id, p_staff: ids, p_placement: placement, p_cash_part: cashPart, p_reason: reason,
      p_remember: remember && placement !== 'hold' && placement !== 'record',
    }), placement === 'record' ? 'Back to what their records say' : `Moved ${ids.length} to ${placement === 'hold' ? 'hold' : PLACEMENT_LABEL[placement]}`)
    if (ok) setPicked(new Set())
  }

  const FILTERS: { key: Filter; label: string; n: number; tone?: string }[] = [
    { key: 'all', label: 'Everyone', n: counts!.all },
    { key: 'bank', label: 'Bank', n: counts!.bank },
    { key: 'cash', label: 'Cash', n: counts!.cash },
    { key: 'hold', label: 'On hold', n: counts!.hold },
    { key: 'unplaced', label: 'Not placed', n: counts!.unplaced, tone: 'text-red-600' },
    { key: 'look', label: 'Needs a look', n: counts!.look, tone: 'text-amber-600' },
  ]

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/payroll" className="mb-1 inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
            <ArrowLeft className="h-3.5 w-3.5" /> Payroll
          </Link>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Payroll · {sheet.month.label}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {formatDate(sheet.month.start_date)} – {formatDate(sheet.month.end_date)} · {people.length} on the monthly payroll
          </p>
        </div>
        {counts!.unplaced === 0 ? (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:ring-emerald-800">
            <CheckCircle2 className="h-4 w-4" /> Everyone is placed
          </span>
        ) : (
          <button onClick={() => setFilter('unplaced')} className="inline-flex items-center gap-1.5 rounded-full bg-red-50 px-3 py-1 text-xs font-semibold text-red-700 ring-1 ring-red-200 dark:bg-red-900/30 dark:text-red-300 dark:ring-red-800">
            <AlertTriangle className="h-4 w-4" /> {counts!.unplaced} not in Bank or Cash
          </button>
        )}
      </div>

      {/* Accounts with no bank are left off a bank's transfer list (582). */}
      {canBuild && (
        <MissingBankNames scope="staff" canFix={['admin', 'finance', 'hr_officer'].includes(role)}
          onFilled={() => supabase.rpc('payroll_month_sync', { p_month: sheet.month.id })} />
      )}

      <div className="grid gap-3 md:grid-cols-2">
        {(['bank', 'cash'] as Half[]).map(h => (
          <HalfCard
            key={h} sheet={sheet} h={half(h)!} role={role} canBuild={canBuild} busy={busy}
            onFilter={() => setFilter(h)}
            onBank={bank => call(() => supabase.rpc('payroll_month_set_bank', { p_month: sheet.month.id, p_half: h, p_bank: bank }), bank ? 'Bank chosen for everyone on this half' : 'Back to each person\'s primary account')}
            onFallback={on => call(() => supabase.rpc('payroll_month_set_fallback', { p_month: sheet.month.id, p_half: h, p_on: on }),
              on ? 'Anyone without an account at this bank is paid into their primary account' : 'Back to this bank only — anyone without an account here is left blank')}
            onConfirm={() => call(() => supabase.rpc('payroll_month_confirm', { p_month: sheet.month.id, p_half: h }), `${h === 'bank' ? 'Bank' : 'Cash'} half confirmed — finance can approve it`)}
            onReopen={() => window.confirm('Reopen this half? Its approval is cleared and it follows the records again.') &&
              call(() => supabase.rpc('payroll_month_reopen', { p_month: sheet.month.id, p_half: h }), 'Reopened')}
            onApprove={() => call(() => supabase.rpc('payroll_month_approve', { p_month: sheet.month.id, p_half: h }), 'Approved — it can be paid from its runs')}
            onPrint={() => { if (!printHalfSheet(sheet, h)) toast('Allow pop-ups to print', 'error') }}
          />
        ))}
      </div>

      <div className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 dark:border-slate-700">
          <div className="flex flex-wrap gap-1">
            {FILTERS.map(f => (
              <button
                key={f.key} onClick={() => setFilter(f.key)}
                className={`rounded-full px-2.5 py-1 text-xs font-medium ${filter === f.key
                  ? 'bg-slate-800 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700'}`}
              >
                {f.label} <span className={filter === f.key ? '' : f.n > 0 ? (f.tone ?? 'text-slate-400') : 'text-slate-300'}>{f.n}</span>
              </button>
            ))}
          </div>
          <label className="relative ml-auto w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-slate-400" />
            <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find a person"
              className="w-full rounded-md border py-1.5 pl-7 pr-2 text-xs dark:border-slate-600 dark:bg-slate-900" />
          </label>
        </div>

        {picked.size > 0 && canBuild && (
          <div className="flex flex-wrap items-center gap-2 border-b bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900/40">
            <span className="font-semibold">{picked.size} picked</span>
            <button disabled={busy} onClick={() => move('bank')} className="rounded-md bg-sky-600 px-2.5 py-1 font-medium text-white hover:bg-sky-700 disabled:opacity-50">Move to Bank</button>
            <button disabled={busy} onClick={() => move('cash')} className="rounded-md bg-emerald-600 px-2.5 py-1 font-medium text-white hover:bg-emerald-700 disabled:opacity-50">Move to Cash</button>
            <button disabled={busy} onClick={() => move('both')} className="rounded-md border px-2.5 py-1 font-medium hover:bg-white dark:border-slate-600 dark:hover:bg-slate-800 disabled:opacity-50">Bank + cash</button>
            <button disabled={busy} onClick={() => move('hold')} className="rounded-md border border-amber-300 px-2.5 py-1 font-medium text-amber-800 hover:bg-amber-50 dark:text-amber-300 disabled:opacity-50">Hold</button>
            <button disabled={busy} onClick={() => move('record')} className="rounded-md px-2.5 py-1 text-slate-600 hover:bg-white dark:text-slate-300 dark:hover:bg-slate-800 disabled:opacity-50" title="Clear this month's change">As their record says</button>
            <label className="flex items-center gap-1 text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> also change their record (later months follow)
            </label>
            <button onClick={() => setPicked(new Set())} className="ml-auto rounded p-1 text-slate-400 hover:bg-white dark:hover:bg-slate-800"><X className="h-3.5 w-3.5" /></button>
          </div>
        )}

        <div className="hidden grid-cols-[1.5rem_minmax(0,2.2fr)_7rem_4.5rem_minmax(0,1.6fr)_minmax(0,1fr)_5.5rem_2rem] gap-2 border-b px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:border-slate-700 lg:grid">
          <span /><span>Employee</span><span>Paid by</span><span className="text-right">Days</span>
          <span>Bank</span><span>Cash</span><span className="text-right">Other</span><span />
        </div>

        {groups.length === 0 && <p className="px-3 py-8 text-center text-sm text-slate-400">Nobody here.</p>}
        {groups.map(([dept, list]) => (
          <Fragment key={dept}>
            <div className="flex items-center gap-2 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
              {canBuild && (
                <input type="checkbox" checked={list.every(p => picked.has(p.staff_id))}
                  onChange={e => setPicked(s => { const n = new Set(s); for (const p of list) { if (e.target.checked) n.add(p.staff_id); else n.delete(p.staff_id) } return n })} />
              )}
              {dept} <span className="font-normal text-slate-400">· {list.length}</span>
            </div>
            {list.map(p => (
              <PersonRow key={p.staff_id} p={p} sheet={sheet} picked={picked.has(p.staff_id)} canBuild={canBuild}
                onPick={() => togglePick(p.staff_id)} onEdit={() => setEditing(p.staff_id)} />
            ))}
          </Fragment>
        ))}
      </div>

      {editPerson && (
        <PersonPanel
          p={editPerson} sheet={sheet} busy={busy} canBuild={canBuild} halfOpen={halfOpen}
          onClose={() => setEditing(null)}
          call={call}
        />
      )}
    </div>
  )
}

// ─── A half ──────────────────────────────────────────────────────────────────

function HalfCard({ sheet, h, role, canBuild, busy, onFilter, onBank, onFallback, onConfirm, onReopen, onApprove, onPrint }: {
  sheet: MonthSheet; h: MonthHalf; role: string; canBuild: boolean; busy: boolean
  onFilter: () => void; onBank: (bank: string | null) => void; onFallback: (on: boolean) => void; onConfirm: () => void; onReopen: () => void; onApprove: () => void; onPrint: () => void
}) {
  const stage = halfStage(h)
  const on = sheet.people.map(p => ({ p, x: onHalf(p, h.half) })).filter(r => r.x.lines.length > 0)
  const total = sum(on.map(r => r.x.net))
  const noAccount = on.filter(r => r.x.lines.some(l => !l.staff_bank_account_id && !l.locked)).length
  const isBank = h.half === 'bank'
  const Icon = isBank ? Landmark : Banknote
  const stageIdx = stage.key === 'part_paid' ? 3 : STAGES.indexOf(stage.key as typeof STAGES[number])
  const canConfirm = ['hr_officer', 'admin'].includes(role) && h.status === 'open'
  const canApprove = ['finance', 'admin'].includes(role) && stage.key === 'confirmed'
  const canReopen = h.status === 'confirmed' && !['paid', 'part_paid'].includes(stage.key) &&
    (stage.key === 'approved' ? ['finance', 'admin'].includes(role) : ['hr_officer', 'admin', 'executive', 'finance'].includes(role))

  return (
    <div className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <div className="flex items-start justify-between gap-2">
        <button onClick={onFilter} className="text-left">
          <h2 className="flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
            <Icon className={`h-4 w-4 ${isBank ? 'text-sky-600' : 'text-emerald-600'}`} /> {isBank ? 'Bank transfer' : 'Cash'}
          </h2>
          <p className="mt-0.5 text-2xl font-bold tabular-nums text-slate-900 dark:text-white">ETB {money(total)}</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">{on.length} {on.length === 1 ? 'person' : 'people'}</p>
        </button>
        <button onClick={onPrint} disabled={on.length === 0}
          className="flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
          <Printer className="h-3.5 w-3.5" /> {isBank ? 'Transfer list' : 'Cash sheet'}
        </button>
      </div>

      <ol className="mt-3 flex items-center gap-1 text-[11px]">
        {STAGES.map((s, i) => (
          <li key={s} className="flex flex-1 items-center gap-1">
            <span className={`h-1.5 flex-1 rounded-full ${i <= stageIdx ? (isBank ? 'bg-sky-500' : 'bg-emerald-500') : 'bg-slate-200 dark:bg-slate-700'}`} />
            <span className={`whitespace-nowrap ${i === stageIdx ? 'font-semibold text-slate-800 dark:text-slate-100' : 'hidden text-slate-400 sm:inline'}`}>
              {i === stageIdx && stage.key === 'part_paid' ? 'Part paid' : STAGE_LABEL[s]}
            </span>
          </li>
        ))}
      </ol>
      {h.confirmed_by_name && <p className="mt-1 text-[11px] text-slate-400">HR confirmed by {h.confirmed_by_name}{h.confirmed_at ? ` · ${formatDate(h.confirmed_at)}` : ''}</p>}

      <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <label className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400">
          Bank
          <select
            value={h.bank_id ?? ''} disabled={!canBuild || h.status !== 'open' || busy}
            onChange={e => onBank(e.target.value || null)}
            className="rounded-md border px-2 py-1 text-xs text-slate-800 disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
          >
            <option value="">Each person's primary account</option>
            {sheet.banks.map(b => <option key={b.id} value={b.id}>{b.name} · {b.people} have one</option>)}
          </select>
        </label>
        {h.bank_id && (
          <label className="flex basis-full items-center gap-1.5 text-slate-600 dark:text-slate-300"
            title="Off: anyone without an account at this bank is left blank on the transfer list. On: they're paid into their primary account, wherever it is.">
            <input type="checkbox" checked={!!h.primary_fallback} disabled={!canBuild || h.status !== 'open' || busy}
              onChange={e => onFallback(e.target.checked)} />
            No {bankLabel(h.bank_name)} account? Pay into their primary account
          </label>
        )}
        {noAccount > 0 && (
          <span className={`rounded px-1.5 py-0.5 ${isBank ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' : 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}
            title="Left blank on the printed list, to fill in by hand">
            {noAccount} left blank — no {h.bank_name ? `${bankLabel(h.bank_name)} ` : ''}account
          </span>
        )}
      </div>

      {h.runs.filter(r => r.people > 0).length > 0 && (
        <ul className="mt-3 space-y-1 border-t pt-2 text-xs dark:border-slate-700">
          {h.runs.filter(r => r.people > 0).map(r => (
            <li key={r.id}>
              <Link to={`/payroll/${r.id}`} className="flex items-center gap-2 rounded px-1 py-0.5 hover:bg-slate-50 dark:hover:bg-slate-700/50">
                <span className="font-mono font-semibold text-brand">{r.record}</span>
                <span className="text-slate-500">{r.type === 'Regular' ? 'Salary' : r.type} · {r.people}</span>
                <span className="ml-auto tabular-nums text-slate-700 dark:text-slate-200">{money(r.net)}</span>
                <span className={`w-16 text-right ${r.payment_status === 'paid' ? 'text-emerald-600' : 'text-slate-400'}`}>
                  {r.payment_status === 'paid' ? 'paid' : r.approval_status === 'finance_approved' ? 'to pay' : ''}
                </span>
                <ChevronRight className="h-3 w-3 text-slate-300" />
              </Link>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {canConfirm && (
          <button onClick={onConfirm} disabled={busy || on.length === 0}
            className="flex items-center gap-1 rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900">
            <Check className="h-3.5 w-3.5" /> Confirm {isBank ? 'bank' : 'cash'} list
          </button>
        )}
        {canApprove && (
          <button onClick={onApprove} disabled={busy}
            className="flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50">
            <ShieldCheck className="h-3.5 w-3.5" /> Approve for payment
          </button>
        )}
        {canReopen && (
          <button onClick={onReopen} disabled={busy}
            className="flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
            <RotateCcw className="h-3.5 w-3.5" /> Reopen
          </button>
        )}
        {stage.key === 'approved' && <span className="self-center text-xs text-slate-500">Mark paid from each run above.</span>}
        {h.status === 'open' && !canConfirm && <span className="self-center text-xs text-slate-400">Waiting for HR to confirm</span>}
      </div>
    </div>
  )
}

// ─── A person's row ──────────────────────────────────────────────────────────

function PlaceChip({ p }: { p: MonthPerson }) {
  const key = p.placement ?? 'none'
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${PLACE_TONE[key]}`}>
      {key === 'hold' && <PauseCircle className="h-3 w-3" />}
      {p.placement ? PLACEMENT_LABEL[p.placement] : 'Not placed'}
      {p.placement_set && <span className="opacity-60" title="Changed for this month only">*</span>}
    </span>
  )
}

function HalfCell({ p, half, bankName }: { p: MonthPerson; half: Half; bankName: string | null }) {
  const x = onHalf(p, half)
  if (x.lines.length === 0) return <span className="text-slate-300 dark:text-slate-600">—</span>
  const salaryLines = x.lines.some(l => l.type === 'Regular')
  return (
    <div className="min-w-0">
      <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{salaryLines ? money(x.salary_net) : '—'}</span>
      {x.extras > 0 && <span className="ml-1 text-[11px] tabular-nums text-slate-500">+ {money(x.extras)} other</span>}
      <div className="truncate text-[11px] text-slate-400">
        {x.account ? <>{bankLabel(x.account.bank_name)} · <span className="font-mono">{x.account.account_number}</span></>
          : x.settled ? 'matched to the bank statement'
          : <span className={half === 'bank' ? 'text-amber-700' : ''}>{bankName ? `no ${bankName} account` : 'no account on file'}</span>}
      </div>
    </div>
  )
}

function PersonRow({ p, sheet, picked, canBuild, onPick, onEdit }: {
  p: MonthPerson; sheet: MonthSheet; picked: boolean; canBuild: boolean; onPick: () => void; onEdit: () => void
}) {
  const look = issues(p, sheet)
  const extras = onHalf(p, 'bank').extras + onHalf(p, 'cash').extras
  return (
    <div className={`grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 border-b px-3 py-2 text-sm last:border-b-0 dark:border-slate-700 lg:grid-cols-[1.5rem_minmax(0,2.2fr)_7rem_4.5rem_minmax(0,1.6fr)_minmax(0,1fr)_5.5rem_2rem] lg:items-center ${picked ? 'bg-sky-50/60 dark:bg-sky-900/10' : ''}`}>
      <span>{canBuild && <input type="checkbox" checked={picked} onChange={onPick} aria-label={`Pick ${p.name}`} />}</span>
      <button onClick={onEdit} className="min-w-0 text-left">
        <span className="block truncate font-medium text-slate-800 hover:underline dark:text-slate-100">{p.name}</span>
        <span className="block truncate text-[11px] text-slate-400">{p.role ?? '—'}{p.salary ? ` · ${money(p.salary)}/month` : ''}</span>
        {(p.flags.length > 0 || look.length > 0 || p.hold_reason) && (
          <span className="mt-0.5 flex flex-wrap gap-1">
            {p.hold_reason && <span className="rounded bg-amber-50 px-1 text-[10px] text-amber-800 dark:bg-amber-900/30 dark:text-amber-300">Held: {p.hold_reason}</span>}
            {p.flags.filter(f => f !== 'Not placed in Bank or Cash').map(f => (
              <span key={f} className="rounded bg-slate-100 px-1 text-[10px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">{f}</span>
            ))}
            {look.map(f => <span key={f} className="rounded bg-red-50 px-1 text-[10px] text-red-700 dark:bg-red-900/30 dark:text-red-300">{f}</span>)}
          </span>
        )}
      </button>
      <span className="lg:order-none"><PlaceChip p={p} /></span>
      {/* phone: the amounts sit under the name */}
      <span className="col-span-2 col-start-2 flex flex-wrap gap-x-4 gap-y-1 text-xs lg:contents">
        <span className="tabular-nums text-slate-500 lg:text-right">
          <span className="lg:hidden">Days </span>{money(p.days_paid)}/{money(p.days_in_period)}
        </span>
        <span className={`${onHalf(p, 'bank').lines.length ? '' : 'hidden'} lg:block`}><span className="text-[10px] uppercase text-slate-400 lg:hidden">Bank </span><HalfCell p={p} half="bank" bankName={sheet.halves.find(x => x.half === 'bank')?.bank_name ?? null} /></span>
        <span className={`${onHalf(p, 'cash').lines.length ? '' : 'hidden'} lg:block`}><span className="text-[10px] uppercase text-slate-400 lg:hidden">Cash </span><HalfCell p={p} half="cash" bankName={sheet.halves.find(x => x.half === 'cash')?.bank_name ?? null} /></span>
        <span className="tabular-nums text-slate-600 dark:text-slate-300 lg:text-right">
          {extras > 0 ? <><span className="lg:hidden">Other </span>{money(extras)}</> : <span className="hidden text-slate-300 lg:inline">—</span>}
        </span>
      </span>
      <button onClick={onEdit} className="hidden rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700 lg:block" title="Open">
        <Pencil className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

// ─── A person's month ────────────────────────────────────────────────────────

function PersonPanel({ p, sheet, busy, canBuild, halfOpen, onClose, call }: {
  p: MonthPerson; sheet: MonthSheet; busy: boolean; canBuild: boolean; halfOpen: (h: Half) => boolean
  onClose: () => void
  call: (fn: () => PromiseLike<{ error: { message: string } | null }>, ok?: string) => Promise<boolean>
}) {
  const [place, setPlace] = useState<Placement | 'record'>(p.placement_set && p.placement ? p.placement : 'record')
  const [cashPart, setCashPart] = useState(String(p.cash_part ?? p.record_cash_part ?? ''))
  const [reason, setReason] = useState(p.hold_reason ?? '')
  const [remember, setRemember] = useState(false)
  const [unpaid, setUnpaid] = useState(String(p.unpaid_days || ''))
  const [advance, setAdvance] = useState(String(p.advance || ''))
  const [amount, setAmount] = useState(p.amount_override != null ? String(p.amount_override) : '')
  const [note, setNote] = useState(p.note ?? '')
  const [xHalf, setXHalf] = useState<Half>(p.placement === 'cash' ? 'cash' : 'bank')
  const [xType, setXType] = useState('Allowance')
  const [xAmt, setXAmt] = useState('')
  const [xNote, setXNote] = useState('')
  const mainRuns = new Set(sheet.halves.flatMap(h => h.runs.filter(r => r.main).map(r => r.id)))
  const extras = p.lines.filter(l => l.type !== 'Regular')
  const effective = place === 'record' ? p.record_method : place
  const touched = (h: Half[]) => h.every(x => halfOpen(x))
  const placeHalves: Half[] = ['bank', 'cash']
  const payOpen = touched(p.placement === 'both' ? ['bank', 'cash'] : p.placement === 'cash' ? ['cash'] : p.placement === 'bank' ? ['bank'] : [])
  const n = (s: string) => (s.trim() === '' ? null : Number(s.replace(/,/g, '')))

  const PLACES: { key: Placement | 'record'; label: string }[] = [
    { key: 'record', label: `As record${p.record_method ? ` (${PLACEMENT_LABEL[p.record_method]})` : ' (not set)'}` },
    { key: 'bank', label: 'Bank' }, { key: 'cash', label: 'Cash' }, { key: 'both', label: 'Bank + cash' }, { key: 'hold', label: 'Hold' },
  ]

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onClick={onClose}>
      <div className="h-full w-full max-w-md overflow-y-auto bg-white p-4 shadow-xl dark:bg-slate-800" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">{p.name}</h2>
            <p className="text-xs text-slate-500">{[p.role, p.department].filter(Boolean).join(' · ')}</p>
            <Link to={`/staff/${p.staff_id}`} className="text-xs text-brand hover:underline">Employee record</Link>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-4 w-4" /></button>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-3 text-center text-xs dark:bg-slate-900/40">
          <div><div className="text-slate-400">Agreed net</div><div className="font-semibold tabular-nums">{money(p.salary)}</div></div>
          <div><div className="text-slate-400">Days</div><div className="font-semibold tabular-nums">{money(p.days_paid)} / {money(p.days_in_period)}</div></div>
          <div><div className="text-slate-400">Due this month</div><div className="font-semibold tabular-nums">{money(p.due)}</div></div>
        </div>
        {p.flags.length > 0 && <p className="mt-2 text-[11px] text-slate-500">{p.flags.join(' · ')}</p>}

        {/* Lines as they stand */}
        <div className="mt-3 space-y-1">
          {placeHalves.map(h => onHalf(p, h).lines.map(l => (
            <div key={`${l.run_id}`} className="flex items-center gap-2 rounded border px-2 py-1 text-xs dark:border-slate-700">
              <span className={`rounded px-1 text-[10px] font-semibold uppercase ${h === 'bank' ? 'bg-sky-50 text-sky-700' : 'bg-emerald-50 text-emerald-700'}`}>{h}</span>
              <span>{l.type === 'Regular' ? 'Salary' : l.type}</span>
              <span className="truncate text-slate-400">{l.bank_name ? `${bankLabel(l.bank_name)} ${l.account_number}` : ''}</span>
              <span className="ml-auto font-semibold tabular-nums">{money(l.net_amount)}</span>
              {l.locked && <span className="text-[10px] text-slate-400" title="Matched to a bank line or paid">{l.paid ? 'paid' : 'matched'}</span>}
            </div>
          )))}
        </div>

        {!canBuild ? null : (
          <>
            <section className="mt-4 border-t pt-3 dark:border-slate-700">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">Paid by, this month</h3>
              <div className="mt-2 flex flex-wrap gap-1">
                {PLACES.map(o => (
                  <button key={o.key} onClick={() => setPlace(o.key)}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium ring-1 ${place === o.key ? 'bg-slate-800 text-white ring-slate-800 dark:bg-slate-100 dark:text-slate-900' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-600'}`}>
                    {o.label}
                  </button>
                ))}
              </div>
              {place === 'both' && (
                <label className="mt-2 block text-xs text-slate-500">Paid in cash (ETB) — the rest goes to the bank
                  <input value={cashPart} onChange={e => setCashPart(e.target.value)} inputMode="decimal" className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900" />
                </label>
              )}
              {place === 'hold' && (
                <label className="mt-2 block text-xs text-slate-500">Why is their pay held?
                  <input value={reason} onChange={e => setReason(e.target.value)} className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-900" />
                </label>
              )}
              {['bank', 'cash', 'both'].includes(place) && (
                <label className="mt-2 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                  <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> Also change their record, so later months follow
                </label>
              )}
              <button
                disabled={busy || (place === (p.placement_set ? p.placement : 'record') && place !== 'both' && place !== 'hold' && !remember)}
                onClick={() => call(() => supabase.rpc('payroll_month_place', {
                  p_month: sheet.month.id, p_staff: [p.staff_id], p_placement: place,
                  p_cash_part: place === 'both' ? n(cashPart) : null, p_reason: place === 'hold' ? reason : null,
                  p_remember: remember && ['bank', 'cash', 'both'].includes(place),
                }), effective ? `Now: ${PLACEMENT_LABEL[effective]}` : 'Saved')}
                className="mt-2 rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900"
              >Save</button>
            </section>

            <section className="mt-4 border-t pt-3 dark:border-slate-700">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">This month's salary</h3>
              {!payOpen && <p className="mt-1 text-xs text-amber-700">Reopen the confirmed half to change this.</p>}
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="text-xs text-slate-500">Unpaid days
                  <input value={unpaid} onChange={e => setUnpaid(e.target.value)} inputMode="decimal" disabled={!payOpen} className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900" />
                </label>
                <label className="text-xs text-slate-500">Take back on advances
                  <input value={advance} onChange={e => setAdvance(e.target.value)} inputMode="decimal" disabled={!payOpen} className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900" />
                  <span className="text-[10px] text-slate-400">owes {money(p.open_advance)}</span>
                </label>
                <label className="col-span-2 text-xs text-slate-500">Salary this month, set by hand
                  <input value={amount} onChange={e => setAmount(e.target.value)} inputMode="decimal" disabled={!payOpen} placeholder={`Leave empty for ${money(p.worked_out)} worked out from the record`} className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900" />
                </label>
                <label className="col-span-2 text-xs text-slate-500">Note
                  <input value={note} onChange={e => setNote(e.target.value)} disabled={!payOpen} className="mt-1 w-full rounded-md border px-2 py-1.5 text-sm disabled:opacity-60 dark:border-slate-600 dark:bg-slate-900" />
                </label>
              </div>
              <button disabled={busy || !payOpen}
                onClick={() => call(() => supabase.rpc('payroll_month_set_person', {
                  p_month: sheet.month.id, p_staff: p.staff_id, p_unpaid_days: n(unpaid) ?? 0, p_advance: n(advance) ?? 0,
                  p_amount: n(amount), p_note: note,
                }), 'Saved')}
                className="mt-2 rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900">Save</button>
            </section>

            <section className="mt-4 border-t pt-3 dark:border-slate-700">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">Overtime, allowances, back pay</h3>
              {extras.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {extras.map(l => (
                    <li key={l.run_id} className="flex items-center gap-2 text-xs">
                      <span className="uppercase text-slate-400">{l.half}</span>
                      <span>{l.type}</span>
                      <Link to={`/payroll/${l.run_id}`} className="font-mono text-brand hover:underline">{l.record}</Link>
                      <span className="ml-auto tabular-nums">{money(l.base_net)}</span>
                      {mainRuns.has(l.run_id) && !l.locked && halfOpen(l.half) && (
                        <button title="Take off" disabled={busy}
                          onClick={() => call(() => supabase.rpc('payroll_month_set_extra', { p_month: sheet.month.id, p_half: l.half, p_staff: p.staff_id, p_type: l.type, p_amount: 0, p_note: null }), 'Taken off')}
                          className="rounded p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600"><X className="h-3 w-3" /></button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-2 grid grid-cols-2 gap-2">
                <select value={xType} onChange={e => setXType(e.target.value)} className="rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-900">
                  <option>Allowance</option><option>Overtime</option><option>Back pay</option>
                </select>
                <select value={xHalf} onChange={e => setXHalf(e.target.value as Half)} className="rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-900">
                  <option value="bank">Bank</option><option value="cash">Cash</option>
                </select>
                <input value={xAmt} onChange={e => setXAmt(e.target.value)} inputMode="decimal" placeholder="Take-home (ETB)" className="rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-900" />
                <input value={xNote} onChange={e => setXNote(e.target.value)} placeholder="What for" className="rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-900" />
              </div>
              <p className="mt-1 text-[10px] text-slate-400">One amount per kind on each half — saving again replaces it. Taxed on top of the salary with no pension (back pay carries pension). Overtime by the hour stays on the overtime page.</p>
              <button disabled={busy || !n(xAmt) || !halfOpen(xHalf)}
                onClick={async () => { if (await call(() => supabase.rpc('payroll_month_set_extra', { p_month: sheet.month.id, p_half: xHalf, p_staff: p.staff_id, p_type: xType, p_amount: n(xAmt), p_note: xNote || null }), `${xType} added`)) { setXAmt(''); setXNote('') } }}
                className="mt-2 rounded-md bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-900 disabled:opacity-40 dark:bg-slate-100 dark:text-slate-900">Save</button>
            </section>
          </>
        )}
        {p.updated_by_name && <p className="mt-4 text-[10px] text-slate-400">Last changed by {p.updated_by_name}</p>}
      </div>
    </div>
  )
}
