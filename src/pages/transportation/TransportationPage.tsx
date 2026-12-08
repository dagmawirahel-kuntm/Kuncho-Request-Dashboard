import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams, Link } from 'react-router-dom'
import { useMemo, useState } from 'react'
import type { ColumnDef } from '@tanstack/react-table'
import { supabase } from '@/lib/supabase'
import { DataTable, type QuickFilter } from '@/components/shared/DataTable'
import { formatCurrency, formatDate } from '@/lib/utils'
import type { TransportationRequest, TransportJobStatus, TransportJobType, TransportMode, TransportationPickupStatus, TransportVehicleQueueRow } from '@/types/database'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { OwnRecordsBanner } from '@/components/shared/OwnRecordsBanner'
import { NEXT_STEP, OPEN_JOB_STATUSES, PAY_STAGE, payStageOf, setJobStatus } from '@/lib/transport'
import { Plus, Pencil, Trash2, Truck, User, Clock, AlertTriangle, Play, Check, History, ChevronDown, ChevronRight, Phone, Users, Calculator, Banknote, Receipt, Send, UserCircle2, ClipboardList } from 'lucide-react'
import { PickupBundlesPanel } from '@/components/transport/PickupAdvice'

// Chained ETA per vehicle — own_fleet jobs only, since hired/ride-hailing
// don't compete for a resource of ours. See v_transport_vehicle_queue
// (migration 162): a job with no duration set breaks the chain rather
// than being treated as instant, so estimated_start/finish come back
// null for it and everything queued behind it on that vehicle.
function VehicleQueuePanel() {
  const { data: rows = [] } = useQuery({
    queryKey: ['transport-vehicle-queue'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_transport_vehicle_queue').select('*')
      if (error) throw error
      return data as TransportVehicleQueueRow[]
    },
    refetchInterval: 60_000, // estimates drift from "now" as time passes
  })

  if (rows.length === 0) return null

  const byVehicle = new Map<string, TransportVehicleQueueRow[]>()
  for (const r of rows) {
    const list = byVehicle.get(r.vehicle_id) ?? []
    list.push(r)
    byVehicle.set(r.vehicle_id, list)
  }

  return (
    <div className="rounded-xl border bg-white dark:bg-slate-800 dark:border-slate-700 shadow-sm overflow-hidden">
      <div className="px-4 py-2.5 border-b dark:border-slate-700 flex items-center gap-1.5">
        <Clock className="h-3.5 w-3.5 text-brand" />
        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">Fleet Queue</p>
        <p className="text-xs text-slate-400">— when each vehicle picks up its next job</p>
      </div>
      <div className="divide-y dark:divide-slate-700">
        {Array.from(byVehicle.entries()).map(([vehicleId, jobs]) => (
          <div key={vehicleId} className="px-4 py-2.5">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 mb-1.5">{jobs[0].vehicle_name}</p>
            <div className="space-y-1">
              {jobs.map(j => (
                <div key={j.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300 truncate">
                    <span className="text-slate-300 dark:text-slate-600 tabular-nums">#{j.queue_position}</span>
                    {j.request_name ?? JOB_TYPE_LABEL[j.job_type]}
                    <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold capitalize ${JOB_STATUS_CLS[j.job_status] ?? ''}`}>
                      {j.job_status.replace('_', ' ')}
                    </span>
                  </span>
                  {j.chain_intact ? (
                    <span className="text-slate-500 dark:text-slate-400 tabular-nums shrink-0">
                      picked up ~{new Date(j.estimated_start!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400 shrink-0" title="A job ahead of this one has no duration set — the estimate can't be computed">
                      <AlertTriangle className="h-3 w-3" /> no ETA — duration missing ahead
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

type JobRow = TransportationRequest & {
  projects: { project_name: string } | null
  expenses: { item_service_description: string | null; payment_status: boolean; payment_state: string | null } | null
  driver: { full_name: string; phone: string | null; plate_number: string | null } | null
  pickup: { location_name: string } | null
  dropoff: { location_name: string } | null
  vendors: { vendor_name: string } | null
  vehicles: { name: string } | null
  assigned: { employee_name: string } | null
}

const JOB_STATUS_CLS: Record<TransportJobStatus, string> = {
  requested:   'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
  assigned:    'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  in_progress: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
  completed:   'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
  cancelled:   'bg-red-100 text-red-600 dark:bg-red-900/30 dark:text-red-400',
}

const JOB_TYPE_LABEL: Record<TransportJobType, string> = {
  material_move:    'Material',
  purchase_pickup:  'Purchase Pickup',
  document_courier: 'Courier',
  people_move:      'People',
}

const MODE_LABEL: Record<TransportMode, string> = {
  own_fleet:    'Own fleet',
  ride_hailing: 'Ride-hailing',
  hired:        'Hired',
}

const transportQuickFilters: QuickFilter[] = [
  {
    columnId: 'transport_mode',
    label: 'Mode',
    options: [
      { label: 'Own fleet', value: 'own_fleet' },
      { label: 'Ride-hailing', value: 'ride_hailing' },
      { label: 'Hired', value: 'hired' },
    ],
  },
]

// Where a job is, in the words a dispatcher uses. "To pay" is a hired or
// ride-hailing job that is delivered but not paid yet.
type Stage = 'all' | 'dispatch' | 'road' | 'pay' | 'done' | 'cancelled'
const STAGES: { key: Stage; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'dispatch', label: 'To dispatch' },
  { key: 'road', label: 'On the road' },
  { key: 'pay', label: 'Delivered — to pay' },
  { key: 'done', label: 'Done' },
  { key: 'cancelled', label: 'Cancelled' },
]
function stageOf(j: JobRow): Exclude<Stage, 'all'> {
  if (j.job_status === 'cancelled') return 'cancelled'
  if (j.job_status === 'requested') return 'dispatch'
  if (j.job_status === 'assigned' || j.job_status === 'in_progress') return 'road'
  const pay = payStageOf(j.transport_mode, j.expenses)
  return pay === 'paid' || pay === 'not_needed' ? 'done' : 'pay'
}

const STALE_DAYS = 14

// Jobs still open after two weeks are almost always done (or never
// happened) and nobody pressed the button. Closing them in one go keeps the
// queue honest; each one can still be opened first.
function StaleJobsPanel({ jobs, onDone }: { jobs: JobRow[]; onDone: () => void }) {
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [now] = useState(() => Date.now())
  if (jobs.length === 0) return null
  const allPicked = picked.size === jobs.length

  async function close(next: 'completed' | 'cancelled') {
    const ids = [...picked]
    if (!ids.length) return
    setBusy(true)
    const { data, error } = await setJobStatus(ids, next)
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    const n = data?.length ?? 0
    if (n < ids.length) toast(`${n} of ${ids.length} updated — you can't change the others`, 'error')
    else toast(`${n} job${n === 1 ? '' : 's'} marked ${next === 'completed' ? 'done' : 'cancelled'}`, 'success')
    setPicked(new Set())
    onDone()
  }

  return (
    <div className="overflow-hidden rounded-xl border border-amber-200 bg-white shadow-sm dark:border-amber-800/40 dark:bg-slate-800">
      <button onClick={() => setOpen(v => !v)} className="flex w-full items-center justify-between gap-2 bg-amber-50 px-4 py-2.5 text-left dark:bg-amber-900/10">
        <span className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <History className="h-4 w-4" /> {jobs.length} job{jobs.length === 1 ? '' : 's'} still open after {STALE_DAYS} days
        </span>
        <span className="text-xs text-amber-800/80 dark:text-amber-300/80">Close the ones that are finished</span>
      </button>
      {open && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 dark:border-slate-700">
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" className="accent-brand" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(jobs.map(j => j.id)))} />
              All
            </label>
            <span className="text-xs text-slate-400">{picked.size} picked</span>
            <div className="ml-auto flex gap-2">
              <button disabled={!picked.size || busy} onClick={() => close('completed')} className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40">Mark done</button>
              <button disabled={!picked.size || busy} onClick={() => close('cancelled')} className="rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300">Cancel them</button>
            </div>
          </div>
          <ul className="max-h-80 divide-y overflow-y-auto dark:divide-slate-700">
            {jobs.map(j => {
              const days = Math.floor((now - new Date(j.created_at).getTime()) / 86400000)
              return (
                <li key={j.id} className="flex items-center gap-3 px-4 py-2">
                  <input type="checkbox" className="accent-brand" checked={picked.has(j.id)}
                    onChange={() => setPicked(p => { const n = new Set(p); if (n.has(j.id)) n.delete(j.id); else n.add(j.id); return n })} />
                  <Link to={`/transportation/${j.id}/edit`} className="min-w-0 flex-1 truncate text-sm text-slate-700 hover:text-brand dark:text-slate-200">{j.request_name ?? 'Transport job'}</Link>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold capitalize ${JOB_STATUS_CLS[j.job_status]}`}>{j.job_status.replace('_', ' ')}</span>
                  <span className="w-16 shrink-0 text-right text-xs tabular-nums text-slate-400">{days} days</span>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

// Hired and ride-hailing trips with no payment request yet — the step that
// gets missed. Delivered ones first: their driver is waiting for the money.
function PaymentRequestsToRaise({ jobs, requesterOf, showRequester }: { jobs: JobRow[]; requesterOf: (id: string) => string | null; showRequester: boolean }) {
  const [all, setAll] = useState(false)
  if (jobs.length === 0) return null
  const sorted = [...jobs].sort((a, b) => Number(b.job_status === 'completed') - Number(a.job_status === 'completed') || b.created_at.localeCompare(a.created_at))
  const shown = all ? sorted : sorted.slice(0, 5)
  const delivered = jobs.filter(j => j.job_status === 'completed').length
  const total = jobs.reduce((t, j) => t + Number(j.amount ?? 0), 0)
  return (
    <div className="overflow-hidden rounded-xl border-2 border-amber-400 bg-white shadow-sm dark:border-amber-600 dark:bg-slate-800">
      <div className="flex flex-wrap items-center gap-3 bg-gradient-to-r from-amber-50 to-orange-50 px-4 py-3 dark:from-amber-900/20 dark:to-orange-900/10">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-amber-500 text-white shadow"><Receipt className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="text-base font-bold text-amber-950 dark:text-amber-100">{jobs.length} trip{jobs.length === 1 ? '' : 's'} need{jobs.length === 1 ? 's' : ''} a payment request</p>
          <p className="text-xs text-amber-900/80 dark:text-amber-200/80">
            {delivered > 0 ? `${delivered} already delivered — their drivers are waiting. ` : ''}
            {total > 0 ? `About ${formatCurrency(total)} in all. ` : ''}One click each: raise it, then print or send the request document.
          </p>
        </div>
      </div>
      <ul className="divide-y dark:divide-slate-700">
        {shown.map(j => {
          const from = j.pickup?.location_name ?? j.pickup_location_text
          const to = j.dropoff?.location_name ?? j.dropoff_location_text
          const who = requesterOf(j.id)
          return (
            <li key={j.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <Link to={`/transportation/${j.id}/edit`} className="block truncate text-sm font-medium text-slate-800 hover:text-brand dark:text-slate-100">{j.request_name ?? 'Transport job'}</Link>
                <p className="truncate text-xs text-slate-500">
                  {j.job_status === 'completed' ? <span className="font-semibold text-amber-700 dark:text-amber-300">Delivered</span> : <span className="capitalize">{j.job_status.replace('_', ' ')}</span>}
                  {(from || to) && <> · {from ?? '?'} → {to ?? '?'}</>}
                  {showRequester && who && <> · asked by {who}</>}
                </p>
              </div>
              {j.amount != null && <span className="text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">{formatCurrency(j.amount)}</span>}
              <Link to={`/transportation/${j.id}/pay`} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-amber-700">
                <Send className="h-3.5 w-3.5" /> Request payment
              </Link>
            </li>
          )
        })}
      </ul>
      {jobs.length > 5 && (
        <button onClick={() => setAll(v => !v)} className="w-full border-t px-4 py-2 text-xs font-medium text-amber-800 hover:bg-amber-50 dark:border-slate-700 dark:text-amber-300 dark:hover:bg-amber-900/10">
          {all ? 'Show fewer' : `Show all ${jobs.length}`}
        </button>
      )}
    </div>
  )
}

export default function TransportationPage() {
  const [searchParams] = useSearchParams()
  const { toast } = useToast()
  const { role, user, profile } = useAuth()
  const qc = useQueryClient()
  const [myJobsOnly, setMyJobsOnly] = useState(false)
  // Admin, dispatch and finance see every job and who asked for it; anyone
  // else sees their own requests and the jobs they handle (migration 458).
  const fullView = role === 'admin' || role === 'finance' || role === 'logistics_officer' || !!profile?.is_logistics_officer
  const [person, setPerson] = useState<string>('all')

  const { data: requesters = [] } = useQuery({
    queryKey: ['transport-requesters'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_transport_requesters').select('job_id, requested_by_id, requester_name')
      if (error) throw error
      return (data ?? []) as { job_id: string; requested_by_id: string | null; requester_name: string | null }[]
    },
  })
  const requesterByJob = useMemo(() => new Map(requesters.map(r => [r.job_id, r])), [requesters])
  const requesterOf = (id: string) => requesterByJob.get(id)?.requester_name ?? null

  const { data = [], isLoading } = useQuery({
    queryKey: ['transportation'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('transportation_requests')
        .select(`*,
          projects(project_name),
          expenses(item_service_description, payment_status, payment_state),
          driver:transport_drivers(full_name, phone, plate_number),
          pickup:locations!pickup_location_id(location_name),
          dropoff:locations!dropoff_location_id(location_name),
          vendors(vendor_name),
          vehicles(name),
          assigned:staff!assigned_staff_id(employee_name, user_id, email)
        `)
        .order('created_at', { ascending: false })
      if (error) throw error
      return data as JobRow[]
    },
  })

  // Same overdue derivation used for lease renewals and tax obligations:
  // a target date/duration compared against now, surfaced as a banner
  // rather than discovered late.
  const { data: overdue = [] } = useQuery({
    queryKey: ['transportation-overdue'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('v_transportation_pickup_status')
        .select('*')
        .eq('is_overdue', true)
        .order('created_at')
      if (error) throw error
      return data as TransportationPickupStatus[]
    },
  })

  // "My Jobs": jobs whose assigned staff record belongs to the current user
  const mine = useMemo(() => {
    if (!myJobsOnly) return data
    const email = user?.email?.toLowerCase() ?? ''
    return data.filter(j => {
      const a = j.assigned as (JobRow['assigned'] & { user_id?: string | null; email?: string | null }) | null
      return a && (a.user_id === user?.id || (a.email ?? '').toLowerCase() === email)
    })
  }, [data, myJobsOnly, user])
  const people = useMemo(() => {
    const m = new Map<string, { key: string; name: string; n: number }>()
    for (const j of data) {
      const r = requesterByJob.get(j.id)
      const key = r?.requested_by_id ?? 'none'
      const e = m.get(key) ?? { key, name: r?.requester_name ?? 'Not recorded', n: 0 }
      e.n++; m.set(key, e)
    }
    return [...m.values()].sort((a, b) => (a.key === 'none' ? 1 : b.key === 'none' ? -1 : b.n - a.n))
  }, [data, requesterByJob])
  const byPerson = useMemo(() => {
    if (person === 'all') return mine
    if (person === 'me') return mine.filter(j => j.requested_by_id === user?.id)
    return mine.filter(j => (requesterByJob.get(j.id)?.requested_by_id ?? 'none') === person)
  }, [mine, person, requesterByJob, user])
  const toRequest = useMemo(() => byPerson.filter(j => (j.transport_mode === 'hired' || j.transport_mode === 'ride_hailing') && j.job_status !== 'cancelled' && !j.expense_id), [byPerson])

  const [stage, setStage] = useState<Stage>('all')
  const stageCount = useMemo(() => {
    const c: Record<Stage, number> = { all: byPerson.length, dispatch: 0, road: 0, pay: 0, done: 0, cancelled: 0 }
    for (const j of byPerson) c[stageOf(j)]++
    return c
  }, [byPerson])
  const filtered = useMemo(() => stage === 'all' ? byPerson : byPerson.filter(j => stageOf(j) === stage), [byPerson, stage])

  async function advance(job: JobRow) {
    const step = NEXT_STEP[job.job_status]
    if (!step) return
    const { data: done, error } = await setJobStatus([job.id], step.to)
    if (error) { toast(error.message, 'error'); return }
    if (!done?.length) { toast("You can't change this job", 'error'); return }
    toast(step.to === 'completed' ? 'Job done' : 'Job started', 'success')
    refresh()
  }

  function refresh() {
    for (const k of ['transportation', 'transportation-overdue', 'transport-vehicle-queue', 'vehicles', 'fleet-active-jobs']) qc.invalidateQueries({ queryKey: [k] })
  }

  const stale = useMemo(() => {
    const cutoff = Date.now() - STALE_DAYS * 86400000
    return data.filter(j => OPEN_JOB_STATUSES.includes(j.job_status) && new Date(j.created_at).getTime() < cutoff)
  }, [data])

  async function handleDelete(id: string) {
    if (!window.confirm('Delete this job? This cannot be undone.')) return
    const { error } = await supabase.from('transportation_requests').delete().eq('id', id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['transportation'] })
    toast('Job deleted', 'success')
  }

  const columns: ColumnDef<JobRow>[] = useMemo(() => [
    {
      accessorKey: 'request_name', header: 'Job',
      cell: ({ row }) => (
        <Link to={`/transportation/${row.original.id}/edit`} className="block max-w-xs">
          <span className="font-medium text-slate-800 dark:text-slate-100 hover:text-brand hover:underline truncate block">
            {row.original.request_name ?? '—'}
          </span>
          <span className="text-[10px] text-slate-400">{JOB_TYPE_LABEL[row.original.job_type] ?? row.original.job_type}</span>
        </Link>
      ),
    },
    {
      accessorKey: 'job_status', header: 'Status', filterFn: 'equals',
      cell: ({ row }) => {
        const s = row.original.job_status
        const step = NEXT_STEP[s]
        return (
          <div className="flex flex-col items-start gap-1">
            <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${JOB_STATUS_CLS[s] ?? ''}`}>{s.replace('_', ' ')}</span>
            {step && (
              <button onClick={() => advance(row.original)}
                className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-semibold text-white ${s === 'in_progress' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-violet-600 hover:bg-violet-700'}`}>
                {s === 'in_progress' ? <Check className="h-3 w-3" /> : <Play className="h-3 w-3" />}{step.label}
              </button>
            )}
          </div>
        )
      },
    },
    {
      accessorKey: 'transport_mode', header: 'Mode', filterFn: 'equals',
      cell: ({ row }) => (
        <div className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300">
          <Truck className="h-3 w-3 text-slate-400" />
          {row.original.vehicles?.name ?? MODE_LABEL[row.original.transport_mode] ?? '—'}
          {row.original.transport_mode === 'hired' && row.original.hired_vehicle_class && (
            <span className="text-[10px] text-slate-400">({row.original.hired_vehicle_class.replace('_', ' ')})</span>
          )}
        </div>
      ),
    },
    {
      id: 'driver', header: 'Driver',
      cell: ({ row }) => {
        const d = row.original.driver
        if (d) return (
          <div className="text-xs">
            <span className="flex items-center gap-1 text-slate-700 dark:text-slate-200"><User className="h-3 w-3 text-slate-400" />{d.full_name}</span>
            <span className="text-[10px] text-slate-400">
              {d.phone ? <a href={`tel:${d.phone}`} className="inline-flex items-center gap-0.5 text-brand hover:underline"><Phone className="h-2.5 w-2.5" />{d.phone}</a> : null}
              {d.phone && d.plate_number ? ' · ' : ''}{d.plate_number}
            </span>
          </div>
        )
        if (row.original.assigned) return <span className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-300"><User className="h-3 w-3 text-slate-400" />{row.original.assigned.employee_name}</span>
        if (row.original.driver_name) return <span className="text-xs text-slate-500" title="Typed, not from the driver list">{row.original.driver_name}</span>
        return <span className="text-slate-300 dark:text-slate-600 text-xs">—</span>
      },
    },
    {
      id: 'route', header: 'Route',
      cell: ({ row }) => {
        const from = row.original.pickup?.location_name ?? row.original.pickup_location_text
        const to = row.original.dropoff?.location_name ?? row.original.dropoff_location_text
        if (!from && !to) return <span className="text-slate-300 dark:text-slate-600">—</span>
        return <span className="text-xs text-slate-500 dark:text-slate-400 max-w-[14rem] truncate block">{from ?? '?'} → {to ?? '?'}</span>
      },
    },
    ...(fullView ? [{
      id: 'requester', header: 'Asked by',
      accessorFn: (j: JobRow) => requesterOf(j.id) ?? '',
      cell: ({ row }: { row: { original: JobRow } }) => {
        const n = requesterOf(row.original.id)
        return n ? <span className="flex items-center gap-1 whitespace-nowrap text-xs text-slate-600 dark:text-slate-300"><UserCircle2 className="h-3.5 w-3.5 text-slate-400" />{n}</span> : <span className="text-[11px] text-slate-300 dark:text-slate-600">not recorded</span>
      },
    } as ColumnDef<JobRow>] : []),
    { accessorKey: 'requested_date', header: 'Date', cell: ({ getValue }) => <span className="whitespace-nowrap text-xs">{formatDate(getValue() as string)}</span> },
    { accessorKey: 'amount', header: 'Cost', cell: ({ getValue }) => getValue() != null ? formatCurrency(getValue() as number) : '—' },
    {
      id: 'paid', header: 'Payment',
      cell: ({ row }) => {
        // Payment follows the linked expense through approval, sending and
        // the bank — not a tick on the job.
        const st = payStageOf(row.original.transport_mode, row.original.expenses)
        if (st === 'not_needed') return <span className="text-[10px] text-slate-400">n/a</span>
        if (st === 'none' && row.original.job_status !== 'cancelled') return (
          <Link to={`/transportation/${row.original.id}/pay`} className="inline-flex items-center gap-1 whitespace-nowrap rounded-md bg-amber-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-amber-700">
            <Send className="h-3 w-3" /> Request payment
          </Link>
        )
        return <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ${PAY_STAGE[st].cls}`}>{PAY_STAGE[st].label}</span>
      },
    },
    { id: 'project', header: 'Project', cell: ({ row }) => row.original.projects?.project_name ?? '—' },
    {
      id: 'actions',
      header: '',
      cell: ({ row }) => (
        <div className="flex items-center gap-1">
          <Link to={`/transportation/${row.original.id}/edit`} className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title="Edit"><Pencil className="h-3.5 w-3.5" /></Link>
          <button onClick={() => handleDelete(row.original.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Delete"><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ),
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [fullView, requesterByJob])

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">{fullView ? 'Transport Jobs' : 'My transport requests'}</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {fullView ? 'Every job, who asked for it, and where it stands' : 'The trips you asked for and the ones you handle — where each is and what is left to do'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setMyJobsOnly(v => !v)}
            className={`rounded-md px-3 py-2 text-sm font-medium border transition-colors ${
              myJobsOnly
                ? 'bg-brand text-white border-brand'
                : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 dark:border-slate-600 hover:bg-slate-50 dark:hover:bg-slate-700'
            }`}
          >
            My Jobs
          </button>
          <Link to="/transportation/estimate" className="inline-flex items-center gap-1.5 rounded-md border dark:border-slate-600 px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700">
            <Calculator className="h-4 w-4" /> Estimate a trip
          </Link>
          {/* 575: a buyer's hired driver for the day, priced at the evening close. */}
          {(role === 'admin' || role === 'procurement_officer' || role === 'logistics_officer') && (
            <Link to="/transportation/my-day" className="inline-flex items-center gap-1.5 rounded-md border border-brand/40 px-3 py-2 text-sm font-medium text-brand hover:bg-brand/5">
              <Truck className="h-4 w-4" /> My driver's day
            </Link>
          )}
          <Link to="/transportation/dispatch" className="inline-flex items-center gap-1.5 rounded-md bg-brand px-3 py-2 text-sm font-medium text-white hover:bg-brand/90">
            <ClipboardList className="h-4 w-4" /> Dispatch board
          </Link>
          <Link to="/transportation/drivers" className="inline-flex items-center gap-1.5 rounded-md border dark:border-slate-600 px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700">
            <Users className="h-4 w-4" /> Drivers
          </Link>
          <Link to="/logistics" className="rounded-md border dark:border-slate-600 px-3 py-2 text-sm text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700">
            Fleet
          </Link>
          {/* The cashier paying a driver at the gate: one screen, approved by someone else (433). */}
          {(role === 'admin' || role === 'finance') && (
            <Link to="/finance/pay-out" className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 dark:border-emerald-700 dark:text-emerald-300 dark:hover:bg-emerald-900/20">
              <Banknote className="h-4 w-4" /> Pay out at the gate
            </Link>
          )}
          <Link to="/transportation/new" className="flex items-center gap-1.5 rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90">
            <Plus className="h-4 w-4" /> New Job
          </Link>
        </div>
      </div>
      {role === 'staff' && <OwnRecordsBanner />}
      {!fullView && !isLoading && <MySummary jobs={data} toRequest={toRequest.length} />}
      <PaymentRequestsToRaise jobs={toRequest} requesterOf={requesterOf} showRequester={fullView} />
      {fullView && people.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs font-medium text-slate-500">Asked by</span>
          {[{ key: 'all', name: 'Everyone', n: data.length }, { key: 'me', name: 'Me', n: data.filter(j => j.requested_by_id === user?.id).length }, ...people].map(p => (
            <button key={p.key} onClick={() => setPerson(p.key)}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs ${person === p.key ? 'border-brand bg-brand text-white' : 'text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700'}`}>
              {p.name} <span className={`tabular-nums ${person === p.key ? 'text-white/80' : 'text-slate-400'}`}>{p.n}</span>
            </button>
          ))}
        </div>
      )}
      <StaleJobsPanel jobs={stale} onDone={refresh} />
      <VehicleQueuePanel />
      <PickupBundlesPanel />

      {overdue.length > 0 && (
        <div className="flex items-start gap-2 rounded-lg bg-red-50 dark:bg-red-900/10 border border-red-200 dark:border-red-800/40 px-3 py-2 text-xs text-red-700 dark:text-red-400">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>
            {overdue.length} pickup{overdue.length > 1 ? 's' : ''} sitting past their expected duration:{' '}
            {overdue.slice(0, 3).map((j, i) => (
              <span key={j.id}>
                {i > 0 && ', '}
                <Link to={`/transportation/${j.id}/edit`} className="underline hover:no-underline">{j.request_name ?? 'Untitled job'}</Link>
              </span>
            ))}
            {overdue.length > 3 ? ` and ${overdue.length - 3} more` : ''}
          </span>
        </div>
      )}

      <div className="flex gap-1 overflow-x-auto rounded-xl border bg-white p-1 dark:border-slate-700 dark:bg-slate-800" role="tablist">
        {STAGES.map(t => (
          <button key={t.key} role="tab" aria-selected={stage === t.key} onClick={() => setStage(t.key)}
            className={`flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium ${stage === t.key ? 'bg-brand text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700'}`}>
            {t.label}
            <span className={`rounded-full px-1.5 text-[11px] tabular-nums ${stage === t.key ? 'bg-white/20' : t.key === 'pay' && stageCount.pay > 0 ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' : 'bg-slate-100 text-slate-500 dark:bg-slate-700'}`}>{stageCount[t.key]}</span>
          </button>
        ))}
      </div>

      {isLoading ? <div className="py-12 text-center text-sm text-slate-400">Loading…</div> : <DataTable columns={columns} data={filtered} searchPlaceholder="Search jobs…" persistKey="transportation" initialGlobalFilter={searchParams.get('q') ?? undefined} tableName="transportation_requests" queryKeys={['transportation']} quickFilters={transportQuickFilters} />}
    </div>
  )
}

// The requester's own picture: their trips by where each one stands.
function MySummary({ jobs, toRequest }: { jobs: JobRow[]; toRequest: number }) {
  const waiting = jobs.filter(j => j.job_status === 'requested').length
  const road = jobs.filter(j => j.job_status === 'assigned' || j.job_status === 'in_progress').length
  const done = jobs.filter(j => j.job_status === 'completed').length
  const cards = [
    { label: 'Waiting for a vehicle', n: waiting, cls: 'text-slate-800 dark:text-slate-100' },
    { label: 'On the road', n: road, cls: 'text-violet-700 dark:text-violet-300' },
    { label: 'Need a payment request', n: toRequest, cls: toRequest ? 'text-amber-600' : 'text-slate-800 dark:text-slate-100' },
    { label: 'Delivered', n: done, cls: 'text-emerald-700 dark:text-emerald-300' },
  ]
  if (jobs.length === 0) return (
    <div className="rounded-xl border bg-white px-4 py-6 text-center text-sm text-slate-500 dark:border-slate-700 dark:bg-slate-800">
      You have no transport requests yet. <Link to="/transportation/new" className="font-medium text-brand hover:underline">Ask for a vehicle</Link> and it will show here with every step.
    </div>
  )
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {cards.map(c => (
        <div key={c.label} className="rounded-xl border bg-white px-3 py-2.5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{c.label}</p>
          <p className={`text-xl font-bold tabular-nums ${c.cls}`}>{c.n}</p>
        </div>
      ))}
    </div>
  )
}
