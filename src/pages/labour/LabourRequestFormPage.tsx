import { useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useVendors } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { WorkerPicker } from '@/components/labour/WorkerPicker'
import { PhotoButton, WorkerAvatar } from '@/components/labour/WorkerPhoto'
import { useWorkerPhotos } from '@/lib/workerPhotos'
import { hasDetails, saveWorkerDetails, type DetailsInput, type Who } from '@/lib/workerDetails'
import { DetailsFields } from '@/components/labour/WorkerDetails'
import { useDaySettings } from '@/lib/labourDay'
import { BASIS_HINT, BASIS_LABEL, estimateOf, fmtMoney, isoDay, overtimeSummary, useLabourSites, useOvertimeSettings, type OvertimeRule, type PayBasis, type PayCycle } from '@/lib/labour'
import { autoApproveRequest } from '@/lib/labourGives'
import { PieceRateHistory } from '@/components/labour/PieceRateHistory'
import { priceLabel, useWorkTypePrices, useWorkTypes } from '@/lib/labourWork'
import { ArrowLeft, ArrowRight, Check, HardHat, Plus, X, CalendarDays, Ruler, Tag } from 'lucide-react'

const input = 'w-full rounded-lg border px-3 py-2.5 text-base sm:text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'
const COMMON_WORK = ['Daily labourer', 'Mason', 'Carpenter', 'Painter', 'Plasterer', 'Tile fixer', 'Electrician', 'Plumber', 'Welder', 'Gypsum fixer']
const UNITS = ['m²', 'm', 'm³', 'pcs', 'points', 'rooms']

type NewPerson = { name: string; phone: string; photo: string | null; details: DetailsInput }

function Label({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-1.5">
      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{children}</p>
      {hint && <p className="text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
    </div>
  )
}

/** An earlier request to start from: the same work, pay terms and people (515). */
type Seed = {
  site: string; work: string; workType: string | null; scope: string; cycle: PayCycle; basis: PayBasis
  dayRate: string; unit: string; unitRate: string; totalQty: string; price: string
  crew: boolean; leader: string | null; roster: { id: string; name: string }[]
}
const str = (n: number | null | undefined) => (n == null ? '' : String(Number(n)))

// "Ask again with the same crew" (?again=<request>) loads that request
// first, so the form opens already filled in.
export default function LabourRequestFormPage() {
  const [params] = useSearchParams()
  const again = params.get('again')
  const { data: seed = null, isLoading } = useQuery({
    queryKey: ['labour-request-again', again],
    enabled: !!again,
    queryFn: async (): Promise<Seed | null> => {
      const { data: r, error } = await supabase.from('labor_requisitions')
        .select('project_id, role_needed, work_type_id, scope_of_work, pay_cycle, payment_basis, payment_model, gang_leader_vendor_id, estimated_day_rate, volume_unit, unit_rate, estimated_total_volume, fixed_price_amount')
        .eq('id', again!).maybeSingle()
      if (error) throw error
      if (!r) return null
      const { data: people } = await supabase.rpc('labour_request_people', { p_req: again })
      const seen = new Set<string>()
      const roster = ((people ?? []) as { staff_id: string | null; name: string }[])
        .filter(p => p.staff_id && !seen.has(p.staff_id) && seen.add(p.staff_id)).map(p => ({ id: p.staff_id!, name: p.name }))
      return {
        site: r.project_id, work: r.role_needed ?? '', workType: (r as { work_type_id?: string | null }).work_type_id ?? null, scope: r.scope_of_work ?? '', cycle: (r.pay_cycle ?? 'weekly') as PayCycle,
        basis: (r.payment_basis ?? 'per_day') as PayBasis, dayRate: str(r.estimated_day_rate), unit: r.volume_unit ?? 'm²',
        unitRate: str(r.unit_rate), totalQty: str(r.estimated_total_volume), price: str(r.fixed_price_amount),
        crew: r.payment_model === 'gang_leader', leader: r.gang_leader_vendor_id ?? null, roster,
      }
    },
  })
  if (again && isLoading) return <p className="py-16 text-center text-sm text-slate-400">Loading the earlier request…</p>
  return <RequestForm key={again ?? 'new'} seed={seed} />
}

// Asking for labour: where and what, who, and how they're paid — three
// short steps that fit a phone. Workers can still be added after sending.
function RequestForm({ seed }: { seed: Seed | null }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast } = useToast()
  const { profile } = useAuth()
  const [params] = useSearchParams()
  // From a new work order (640): the casual workers picked on it who are not on the project yet.
  const from = useLocation().state as { workers?: { id: string; name: string }[]; scope?: string } | null
  const { sites, isLoading: sitesLoading } = useLabourSites()
  const { data: vendors = [] } = useVendors()

  const [step, setStep] = useState(0)
  const [pickedSite, setSite] = useState<string | null | undefined>(params.get('project') ?? seed?.site ?? undefined)
  const site = pickedSite === undefined ? (sites.length === 1 ? sites[0].id : null) : pickedSite
  // The job on the site this labour is for — its cost then counts on that
  // work order, and its workers join the order's crew (migration 408).
  const [woId, setWoId] = useState<string | null>(params.get('work_order'))
  const { data: siteOrders = [] } = useQuery({
    queryKey: ['labour-site-work-orders', site],
    queryFn: async () => {
      const { data, error } = await supabase.from('work_orders').select('id, title, scope_of_work, status')
        .eq('project_id', site!).in('status', ['requested', 'in_progress']).order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as { id: string; title: string | null; scope_of_work: string | null; status: string }[]
    },
    enabled: !!site,
  })
  const workOrder = woId && siteOrders.some(o => o.id === woId) ? woId : (woId && !site ? woId : null)
  const [work, setWork] = useState(seed?.work ?? '')
  // The kind of work from the list (612), so the same work keeps one name and unit.
  const { data: workTypes = [] } = useWorkTypes()
  const [workTypeId, setWorkTypeId] = useState<string | null>(seed?.workType ?? null)
  const workType = workTypes.find(t => t.id === workTypeId) ?? null
  const { data: typePrices = [] } = useWorkTypePrices(workTypeId)
  const [scope, setScope] = useState(seed?.scope ?? from?.scope ?? '')
  const [start, setStart] = useState(isoDay(new Date()))
  const [end, setEnd] = useState('')
  const [cycle, setCycle] = useState<PayCycle>(seed?.cycle ?? 'weekly')

  const [roster, setRoster] = useState<{ id: string; name: string }[]>(seed?.roster ?? from?.workers ?? [])
  const [people, setPeople] = useState<NewPerson[]>([])
  const [draft, setDraft] = useState<NewPerson>({ name: '', phone: '', photo: null, details: {} })
  const [moreDetails, setMoreDetails] = useState(false)
  const [extra, setExtra] = useState('0')
  const [crew, setCrew] = useState(seed?.crew ?? false)
  const [leader, setLeader] = useState<string | null>(seed?.leader ?? null)

  const [chosenBasis, setBasis] = useState<PayBasis>(seed?.basis ?? 'per_day')
  const [dayRate, setDayRate] = useState(seed?.dayRate ?? '')
  const [days, setDays] = useState('')
  const [unit, setUnit] = useState(seed?.unit ?? 'm²')
  const [unitRate, setUnitRate] = useState(seed?.unitRate ?? '')
  const [totalQty, setTotalQty] = useState(seed?.totalQty ?? '')
  const [price, setPrice] = useState(seed?.price ?? '')
  function pickWorkType(id: string | null) {
    setWorkTypeId(id)
    const t = workTypes.find(x => x.id === id)
    if (!t) return
    setWork(t.name)
    setBasis(t.basis)
    if (t.basis === 'per_volume' && t.unit) setUnit(t.unit)
  }
  // From the day-sheet start date, day-rate workers paid one by one are
  // asked for in the crew request (489, 492); this form is for volume,
  // fixed-price and crew-leader jobs, recorded on the PM's day sheet, and a
  // work order is optional.
  const { data: daySettings } = useDaySettings()
  const daySheetsOn = !!daySettings?.starts_on && (start || isoDay(new Date())) >= daySettings.starts_on
  const dayMoved = !!daySettings?.starts_on && !crew && (start || isoDay(new Date())) >= daySettings.starts_on
  const basis: PayBasis = dayMoved && chosenBasis === 'per_day' ? 'per_volume' : chosenBasis
  const [notes, setNotes] = useState('')
  // Overtime on a day-rate request (migration 458): the company's rates
  // unless a different deal was struck with these workers.
  const [otRule, setOtRule] = useState<OvertimeRule>('company')
  const [otValue, setOtValue] = useState('')
  const { data: otSettings } = useOvertimeSettings()
  const [saving, setSaving] = useState(false)

  const named = roster.length + people.length
  const { data: photos = {} } = useWorkerPhotos(roster.map(r => r.id))
  const headcount = Math.max(named + (parseInt(extra) || 0), 1)
  const estimate = estimateOf({
    payment_basis: basis, estimated_day_rate: parseFloat(dayRate) || null, estimated_days: parseFloat(days) || null, headcount,
    unit_rate: parseFloat(unitRate) || null, estimated_total_volume: parseFloat(totalQty) || null,
    fixed_price_amount: parseFloat(price) || null, estimated_total_cost: null,
  })

  const stepError = useMemo(() => {
    if (step === 0) {
      if (!site) return 'Choose the site'
      // Labour is asked for a job, so its days count where the work is done (476).
      if (!workOrder && !daySheetsOn) return siteOrders.length ? 'Choose the work order this labour is for' : 'This site has no open work order — create one first'
      if (!work.trim()) return 'Say what work is needed'
      if (!start) return 'When should they start?'
      if (end && end < start) return 'The end date is before the start'
    }
    if (step === 1) {
      if (named === 0 && !(parseInt(extra) > 0)) return 'Name at least one worker, or say how many you need'
      if (crew && !leader) return 'Choose the crew leader who gets paid'
    }
    if (step === 2) {
      if (basis === 'per_volume' && !(parseFloat(unitRate) > 0)) return 'Give the price per unit'
      if (basis === 'per_volume' && !(parseFloat(totalQty) > 0)) return 'About how much work in total?'
      if (basis === 'fixed_price' && !(parseFloat(price) > 0)) return 'Give the agreed price'
      if (basis === 'per_day' && dayMoved) return 'Day-rate workers are asked for in the crew request now'
      if (basis === 'per_day' && dayRate && !(parseFloat(dayRate) > 0)) return 'The day rate must be more than 0'
      if (basis === 'per_day' && otRule === 'multiplier' && !(parseFloat(otValue) >= 1 && parseFloat(otValue) <= 5)) return 'The overtime multiplier is between 1× and 5×'
      if (basis === 'per_day' && otRule === 'per_hour' && !(parseFloat(otValue) > 0)) return 'Give the birr per overtime hour'
    }
    return null
  }, [step, site, workOrder, siteOrders.length, daySheetsOn, work, start, end, named, extra, crew, leader, basis, dayMoved, unitRate, totalQty, price, dayRate, otRule, otValue])

  function addPerson() {
    if (!draft.name.trim()) return
    setPeople(p => [...p, { name: draft.name.trim(), phone: draft.phone.trim(), photo: draft.photo, details: draft.details }])
    setDraft({ name: '', phone: '', photo: null, details: {} })
    setMoreDetails(false)
  }

  async function submit() {
    if (stepError) { toast(stepError, 'error'); return }
    setSaving(true)
    try {
      const { data: req, error } = await supabase.from('labor_requisitions').insert({
        project_id: site, role_needed: work.trim(), work_type_id: workTypeId, headcount, start_date: start, end_date: end || null,
        scope_of_work: scope.trim() || null, notes: notes.trim() || null,
        payment_basis: basis, payment_model: crew ? 'gang_leader' : 'individual', gang_leader_vendor_id: crew ? leader : null,
        pay_cycle: cycle,
        estimated_day_rate: basis === 'per_day' ? (parseFloat(dayRate) || null) : null,
        estimated_days: basis === 'per_day' ? (parseFloat(days) || null) : null,
        unit_rate: basis === 'per_volume' ? parseFloat(unitRate) : null,
        volume_unit: basis === 'per_volume' ? unit : null,
        estimated_total_volume: basis === 'per_volume' ? parseFloat(totalQty) : null,
        fixed_price_amount: basis === 'fixed_price' ? parseFloat(price) : null,
        overtime_rule: basis === 'per_day' ? otRule : 'company',
        overtime_multiplier: basis === 'per_day' && otRule === 'multiplier' ? parseFloat(otValue) : null,
        overtime_hour_rate: basis === 'per_day' && otRule === 'per_hour' ? parseFloat(otValue) : null,
        is_casual_or_new: people.length > 0 || parseInt(extra) > 0,
        requested_by: profile?.id, status: 'pending',
        // Asked for from a work order: its labour counts against it.
        work_order_id: workOrder,
      }).select('id').single()
      if (error) throw error
      for (const w of roster) {
        const { error: e } = await supabase.rpc('labour_add_worker', { p_req: req.id, p_staff_id: w.id })
        if (e) throw e
      }
      for (const p of people) {
        const { data: added, error: e } = await supabase.rpc('labour_add_person', { p_req: req.id, p_name: p.name, p_phone: p.phone || null, p_day_rate: null, p_photo: p.photo })
        if (e) throw e
        // ID and bank filled in now go with them; HR confirms once they are hired.
        if (hasDetails(p.details)) await saveWorkerDetails(added as Who, p.details)
      }
      qc.invalidateQueries({ queryKey: ['labour-requests'] })
      // Nothing new in it (519): the same rate as before, under the limit, nobody to hire. Then it needs no one's approval.
      const auto = await autoApproveRequest(req.id)
      toast(auto?.approved ? `Approved straight away: ${auto.why}` : auto?.why ? `Sent for approval, because ${auto.why}` : 'Sent for approval — you can follow it on the request', 'success')
      navigate(`/labour/${req.id}`)
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }

  const steps = ['Where & what', 'Who', 'Pay']

  return (
    <div className="mx-auto max-w-xl pb-28">
      <div className="mb-4 flex items-center gap-2">
        <Link to="/labour" className="rounded-full p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-700"><ArrowLeft className="h-5 w-5" /></Link>
        <h1 className="text-lg font-bold text-slate-800 dark:text-slate-100">Ask for labour</h1>
      </div>
      {seed && (
        <p className="mb-4 rounded-xl bg-brand/5 px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
          Started from the earlier request: the same work and pay terms{seed.roster.length ? <>, and <b>{seed.roster.length} worker{seed.roster.length === 1 ? '' : 's'}</b> from that crew</> : ''}. Change whatever is different this time.
        </p>
      )}

      {!seed && !!from?.workers?.length && (
        <p className="mb-4 rounded-xl bg-brand/5 px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
          The work order is raised. Now agree the pay for <b>{from.workers.map(w => w.name).join(', ')}</b>. They join its crew once this is approved.
        </p>
      )}

      <ol className="mb-5 flex gap-2">
        {steps.map((s, i) => (
          <li key={s} className="flex-1">
            <button type="button" onClick={() => i < step && setStep(i)}
              className={`w-full rounded-full px-2 py-1.5 text-xs font-semibold ${i === step ? 'bg-brand text-white' : i < step ? 'bg-brand/10 text-brand' : 'bg-slate-100 text-slate-400 dark:bg-slate-700'}`}>
              {i < step ? <Check className="mr-1 inline h-3 w-3" /> : `${i + 1}. `}{s}
            </button>
          </li>
        ))}
      </ol>

      <div className="space-y-5 rounded-2xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:p-6">
        {step === 0 && (<>
          <div>
            <Label>Which site?</Label>
            {sitesLoading ? <p className="text-sm text-slate-400">Loading your sites…</p>
              : sites.length === 0 ? <p className="text-sm text-amber-600">You aren't the manager or foreman of any site. Ask operations to add you to one.</p>
              : <SearchableSelect value={site} onChange={setSite} options={sites.map(s => ({ id: s.id, label: s.project_name }))} placeholder="Choose the site…" />}
          </div>
          {site && (
            <div>
              <Label hint={daySheetsOn ? 'Optional. With a work order, its progress counts there; the cost goes to the project either way.' : 'Its days and cost count on that job, and the workers join its crew.'}>For which job?</Label>
              {siteOrders.length > 0 ? (
                <SearchableSelect value={workOrder} onChange={setWoId}
                  options={siteOrders.map(o => ({ id: o.id, label: o.title || (o.scope_of_work ?? 'Work order').slice(0, 60), sub: o.status === 'in_progress' ? 'in progress' : 'not started' }))}
                  placeholder="Choose the work order…" />
              ) : daySheetsOn ? (
                <p className="text-sm text-slate-500">No open work order on this site — that's fine, the job goes to the project.</p>
              ) : (
                <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
                  This site has no open work order. <Link to={`/work-orders/new?project_id=${site}`} className="font-semibold underline">Create the work order</Link> first, then ask for labour from it.
                </p>
              )}
            </div>
          )}
          <div>
            <Label hint="Pick it from the list, so the same work always has one name and one unit.">What work?</Label>
            <SearchableSelect value={workTypeId} onChange={pickWorkType}
              options={workTypes.map(t => ({ id: t.id, label: t.name_am ? `${t.name} · ${t.name_am}` : t.name, sub: t.basis === 'per_volume' ? `per ${t.unit ?? 'unit'}` : t.basis === 'fixed_price' ? 'fixed price' : 'per day' }))}
              placeholder="Zecolo, Ceramic, Scaffolding…" />
            {workType && typePrices.length > 0 && (
              <p className="mt-1 text-[11px] text-slate-500">
                Last paid: {typePrices.map((p, i) => <span key={p.requisition_id}>{i ? ' · ' : ''}<b className="text-slate-700 dark:text-slate-200">{priceLabel(p)}</b> {p.project_name?.trim() ?? ''} ({new Date(`${p.created_on}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })})</span>)}
              </p>
            )}
            <p className="mb-1 mt-3 text-[11px] text-slate-500">Not in the list? A day role, or type it:</p>
            <div className="mb-2 flex flex-wrap gap-1.5">
              {COMMON_WORK.map(w => (
                <button key={w} type="button" onClick={() => { setWork(w); setWorkTypeId(null) }}
                  className={`rounded-full border px-3 py-1 text-xs ${work === w ? 'border-brand bg-brand text-white' : 'text-slate-600 hover:border-brand dark:border-slate-600 dark:text-slate-300'}`}>{w}</button>
              ))}
            </div>
            <input className={input} value={work} onChange={e => { setWork(e.target.value); if (workType && e.target.value.trim() !== workType.name) setWorkTypeId(null) }} placeholder="e.g. Mason for block C walls" />
          </div>
          <div>
            <Label>What exactly? <span className="font-normal text-slate-400">(optional)</span></Label>
            <textarea rows={2} className={input} value={scope} onChange={e => setScope(e.target.value)} placeholder="The job, floor, block…" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><Label>Start</Label><input type="date" className={input} value={start} onChange={e => setStart(e.target.value)} /></div>
            <div><Label>End <span className="font-normal text-slate-400">(if known)</span></Label><input type="date" className={input} value={end} onChange={e => setEnd(e.target.value)} /></div>
          </div>
          <div>
            <Label>Pay them</Label>
            <div className="grid grid-cols-2 gap-2">
              {([['weekly', 'Every week'], ['engagement_end', 'At the end']] as [PayCycle, string][]).map(([v, l]) => (
                <button key={v} type="button" onClick={() => setCycle(v)}
                  className={`rounded-lg border px-3 py-2.5 text-sm font-medium ${cycle === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{l}</button>
              ))}
            </div>
          </div>
        </>)}

        {step === 1 && (<>
          <div>
            <Label hint="Best fits first: the right trade, verified by HR, free today, worked on this site before.">From our workers</Label>
            <WorkerPicker projectId={site} workOrderId={workOrder} work={work} picked={roster.map(r => r.id)}
              onToggle={c => setRoster(r => r.some(x => x.id === c.staff_id) ? r.filter(x => x.id !== c.staff_id) : [...r, { id: c.staff_id, name: c.name }])} />
          </div>
          <div>
            <Label hint="Their photo and name; the phone if you have it. Their bank account is needed before they can be paid; phone and ID from their 4th hire.">Someone new</Label>
            <div className="flex flex-wrap items-center gap-2">
              <PhotoButton url={draft.photo} name={draft.name} onPhoto={url => setDraft(d => ({ ...d, photo: url }))} />
              <input className={`${input} min-w-0 flex-1`} value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} placeholder="Full name" />
              <div className="flex w-full gap-2 sm:w-auto">
                <input className={`${input} min-w-0 flex-1 sm:w-36 sm:flex-none`} inputMode="tel" value={draft.phone} onChange={e => setDraft(d => ({ ...d, phone: e.target.value }))} placeholder="Phone (optional)" />
                <button type="button" onClick={addPerson} className="shrink-0 rounded-lg bg-brand px-3 text-white disabled:opacity-40" disabled={!draft.name.trim()} aria-label="Add"><Plus className="h-4 w-4" /></button>
              </div>
            </div>
            {draft.name.trim() && (moreDetails ? (
              <div className="mt-2 rounded-lg border bg-slate-50 p-3 dark:border-slate-600 dark:bg-slate-900/30">
                <p className="mb-2 text-xs text-slate-500">You fill these in; HR only checks and confirms them. Leave any you don't have yet.</p>
                <DetailsFields withIdentity={false} withRate={false} value={draft.details} onChange={patch => setDraft(d => ({ ...d, details: { ...d.details, ...patch } }))} />
              </div>
            ) : (
              <button type="button" onClick={() => setMoreDetails(true)} className="mt-1.5 text-xs font-medium text-brand">+ Their ID and bank account (now, or later from Worker details)</button>
            ))}
          </div>
          {(roster.length > 0 || people.length > 0) && (
            <ul className="divide-y rounded-lg border dark:divide-slate-700 dark:border-slate-700">
              {roster.map(w => (
                <li key={w.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <WorkerAvatar size="sm" url={photos[w.id]} name={w.name} /><span className="flex-1">{w.name}</span>
                  <button type="button" onClick={() => setRoster(r => r.filter(x => x.id !== w.id))} className="text-slate-400 hover:text-red-500"><X className="h-4 w-4" /></button>
                </li>
              ))}
              {people.map((p, i) => (
                <li key={`${p.name}-${i}`} className="flex items-center gap-2 px-3 py-2 text-sm">
                  <PhotoButton size="sm" url={p.photo} name={p.name} onPhoto={url => setPeople(x => x.map((q, j) => (j === i ? { ...q, photo: url } : q)))} /><span className="flex-1">{p.name}{p.phone ? <span className="text-slate-400"> · {p.phone}</span> : ''} <span className="text-[10px] font-semibold text-emerald-600">NEW</span>{hasDetails(p.details) ? <span className="ml-1 text-[10px] text-slate-400">· ID/bank added</span> : null}</span>
                  <button type="button" onClick={() => setPeople(x => x.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-500"><X className="h-4 w-4" /></button>
                </li>
              ))}
            </ul>
          )}
          <div>
            <Label hint="People you'll find later — add their names on the request when you have them.">{named ? 'More, not named yet' : 'Or just how many'}</Label>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => setExtra(x => String(Math.max((parseInt(x) || 0) - 1, 0)))} className="h-11 w-11 rounded-lg border text-lg dark:border-slate-600">−</button>
              <input className={`${input} w-20 text-center`} inputMode="numeric" value={extra} onChange={e => setExtra(e.target.value.replace(/\D/g, ''))} />
              <button type="button" onClick={() => setExtra(x => String((parseInt(x) || 0) + 1))} className="h-11 w-11 rounded-lg border text-lg dark:border-slate-600">+</button>
              <span className="text-sm text-slate-500">· {headcount} in total</span>
            </div>
          </div>
          <label className="flex items-start gap-3 rounded-lg border p-3 dark:border-slate-600">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={crew} onChange={e => setCrew(e.target.checked)} />
            <span className="text-sm"><b>Paid through a crew leader</b><span className="block text-xs text-slate-500">We pay one person (or company) for the whole crew.</span></span>
          </label>
          {crew && (
            <SearchableSelect value={leader} onChange={setLeader} options={(vendors as { id: string; vendor_name: string }[]).map(v => ({ id: v.id, label: v.vendor_name }))} placeholder="Crew leader (from vendors)…" />
          )}
        </>)}

        {step === 2 && (<>
          <div>
            <Label>How are they paid?</Label>
            <div className="grid gap-2">
              {dayMoved && (
                <p className="rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 dark:border-blue-800/40 dark:bg-blue-900/10 dark:text-blue-200">
                  Day-rate workers are asked for in the <Link to="/labour/day-requests" className="font-semibold underline">crew request</Link>. Here: a job by volume, a fixed price, or a crew leader. Its progress is recorded on your day sheet.
                </p>
              )}
              {(['per_day', 'per_volume', 'fixed_price'] as PayBasis[]).filter(b => !(dayMoved && b === 'per_day')).map(b => {
                const Icon = b === 'per_day' ? CalendarDays : b === 'per_volume' ? Ruler : Tag
                return (
                  <button key={b} type="button" onClick={() => setBasis(b)}
                    className={`flex items-start gap-3 rounded-xl border p-3 text-left ${basis === b ? 'border-brand bg-brand/5 ring-1 ring-brand' : 'dark:border-slate-600'}`}>
                    <Icon className={`mt-0.5 h-5 w-5 ${basis === b ? 'text-brand' : 'text-slate-400'}`} />
                    <span><span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{BASIS_LABEL[b]}</span>
                      <span className="block text-xs text-slate-500">{BASIS_HINT[b]}</span></span>
                  </button>
                )
              })}
            </div>
          </div>
          {basis === 'per_day' && (
            <div className="grid grid-cols-2 gap-3">
              <div><Label hint={roster.length ? "Blank: each keeps their own rate" : undefined}>Day rate (ETB)</Label><input className={input} inputMode="decimal" value={dayRate} onChange={e => setDayRate(e.target.value)} placeholder="e.g. 600" /></div>
              <div><Label hint="For the estimate">About how many days</Label><input className={input} inputMode="numeric" value={days} onChange={e => setDays(e.target.value)} placeholder="e.g. 12" /></div>
            </div>
          )}
          {basis === 'per_day' && (
            <div>
              <Label hint="Only if they work beyond 8 hours. An amount agreed on the day can still be typed when recording.">Overtime</Label>
              <div className="grid grid-cols-3 gap-2">
                {([['company', 'Company rates'], ['multiplier', 'Our multiplier'], ['per_hour', 'Birr per hour']] as [OvertimeRule, string][]).map(([v, l]) => (
                  <button key={v} type="button" onClick={() => { setOtRule(v); setOtValue('') }}
                    className={`rounded-lg border px-2 py-2.5 text-xs font-medium sm:text-sm ${otRule === v ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 dark:border-slate-600 dark:text-slate-300'}`}>{l}</button>
                ))}
              </div>
              {otRule === 'company' ? (
                <p className="mt-1.5 text-xs text-slate-500">{overtimeSummary({ overtime_rule: 'company', overtime_multiplier: null, overtime_hour_rate: null }, otSettings)}</p>
              ) : (
                <div className="mt-2 flex items-center gap-2">
                  <input className={`${input.replace('w-full ', '')} w-32 shrink-0`} inputMode="decimal" value={otValue} onChange={e => setOtValue(e.target.value)}
                    placeholder={otRule === 'multiplier' ? 'e.g. 1.5' : 'e.g. 150'} aria-label={otRule === 'multiplier' ? 'Overtime multiplier' : 'Birr per overtime hour'} />
                  <span className="text-sm text-slate-500">{otRule === 'multiplier' ? '× the hourly rate, for every overtime hour' : 'ETB for each overtime hour'}</span>
                </div>
              )}
            </div>
          )}
          {basis === 'per_volume' && (<>
            <div>
              <Label>Measured in</Label>
              <div className="flex flex-wrap gap-1.5">
                {UNITS.map(u => <button key={u} type="button" onClick={() => setUnit(u)} className={`rounded-full border px-3 py-1 text-sm ${unit === u ? 'border-brand bg-brand text-white' : 'dark:border-slate-600'}`}>{u}</button>)}
                <input className="w-24 rounded-full border px-3 py-1 text-sm dark:border-slate-600 dark:bg-slate-800" value={UNITS.includes(unit) ? '' : unit} onChange={e => setUnit(e.target.value || 'm²')} placeholder="other" />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Price per {unit} (ETB)</Label><input className={input} inputMode="decimal" value={unitRate} onChange={e => setUnitRate(e.target.value)} /></div>
              <div><Label>About how much in total</Label><input className={input} inputMode="decimal" value={totalQty} onChange={e => setTotalQty(e.target.value)} placeholder={unit} /></div>
            </div>
          </>)}
          {(basis === 'per_volume' || basis === 'fixed_price') && roster.length > 0 && (
            <PieceRateHistory staff={roster} work={`${work} ${scope}`.trim()} unit={basis === 'per_volume' ? unit : null}
              onUse={r => {
                setBasis(r.basis)
                if (r.basis === 'per_volume') { setUnit(r.unit ?? unit); setUnitRate(String(r.price)) } else setPrice(String(r.price))
              }} />
          )}
          {basis === 'fixed_price' && (
            <div>
              <Label hint="Paid in parts as the task is done, by % complete.">Agreed price for the whole task (ETB)</Label>
              <input className={input} inputMode="decimal" value={price} onChange={e => setPrice(e.target.value)} placeholder="e.g. 45000" />
              {!scope.trim() && <p className="mt-1 text-xs text-amber-600">Describe the task under “What exactly?” in step 1, so everyone agrees what the price covers.</p>}
            </div>
          )}
          <div>
            <Label>Anything else for the approver? <span className="font-normal text-slate-400">(optional)</span></Label>
            <textarea rows={2} className={input} value={notes} onChange={e => setNotes(e.target.value)} />
          </div>
          <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-900/40">
            <p className="font-semibold text-slate-700 dark:text-slate-200"><HardHat className="mr-1 inline h-4 w-4" />{work || 'Labour'} · {headcount} {headcount === 1 ? 'person' : 'people'}</p>
            <p className="text-slate-500">{sites.find(s => s.id === site)?.project_name} · {BASIS_LABEL[basis]} · {cycle === 'weekly' ? 'paid weekly' : 'paid at the end'}{crew ? ' · through a crew leader' : ''}</p>
            {estimate != null && <p className="mt-1 font-semibold text-slate-800 dark:text-slate-100">About {fmtMoney(estimate)}</p>}
          </div>
        </>)}
      </div>

      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-white/95 p-3 backdrop-blur dark:border-slate-700 dark:bg-slate-900/95 sm:static sm:mt-4 sm:border-0 sm:bg-transparent sm:p-0">
        <div className="mx-auto flex max-w-xl items-center gap-2">
          {step > 0 && <button type="button" onClick={() => setStep(s => s - 1)} className="rounded-xl border px-4 py-3 text-sm font-medium dark:border-slate-600">Back</button>}
          {stepError && <p className="flex-1 text-xs text-slate-500">{stepError}</p>}
          <button type="button" disabled={!!stepError || saving}
            onClick={() => step < 2 ? setStep(s => s + 1) : submit()}
            className="ml-auto inline-flex items-center gap-1.5 rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white shadow disabled:opacity-40">
            {step < 2 ? <>Next <ArrowRight className="h-4 w-4" /></> : saving ? 'Sending…' : <>Send for approval <Check className="h-4 w-4" /></>}
          </button>
        </div>
      </div>
    </div>
  )
}
