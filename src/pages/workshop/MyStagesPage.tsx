import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, ArrowLeft, Camera, CheckCircle2, Copy, Hand, ListChecks, Play, Send, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaffDirectory } from '@/hooks/useLookups'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { FileUpload } from '@/components/shared/FileUpload'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  PACKAGE_KEYS, STAGE_LABEL, orderHealth, orderPct, notStarted, piecesView, planColors, stageNeighbours, todayISO, useAllPackages, useCanArrangePackages,
  waitingOn, workDone, type PieceView, type StageOrder, type WorkshopPackage,
} from '@/lib/workshopPackages'
import { HELD_UP, STAGE_AM, dayBi, dueBi, sp1, spBi, spParts, sw, sw1, swParts, useStageLang, type StageLang } from '@/lib/stageWords'
import { TRIP_LANGS } from '@/lib/tripWords'
import { TripLangToggle } from '@/components/transport/TripLang'
import { ProjectTag } from './PlanCards'

const NO_ORDERS: StageOrder[] = []
const STEPS = [25, 50, 75] as const

type Where = { v: PieceView | null; pkg: WorkshopPackage | null }
type Two = { main: string; sub: string | null }
interface Stage {
  w: StageOrder; where: Where; project: string; color: string; blockedBy: StageOrder | null
  title: [string, string]; before: { stage: string; who: string; pct: number | null } | null; next: string | null
}

/** Text in the chosen language; with both, the Amharic sits under the English. */
function Bi({ t, subClass = '' }: { t: Two; subClass?: string }) {
  return <>{t.main}{t.sub && <span lang="am" className={`block font-ethiopic text-[0.9em] font-normal opacity-85 ${subClass}`}>{t.sub}</span>}</>
}
const stageEn = (k: string | null) => (k && k in STAGE_LABEL ? STAGE_LABEL[k as keyof typeof STAGE_LABEL] : k ?? 'work').toLowerCase()
const stageAm = (k: string | null) => STAGE_AM[k ?? 'work'] ?? k ?? ''
const bi = (lang: StageLang, en: string, am: string): Two => lang === 'en' ? { main: en, sub: null } : lang === 'am' ? { main: am, sub: null } : { main: en, sub: am }

/**
 * A lead's phone view (606): the stages they lead on every work plan. The
 * ones they can work on now come first, late and at risk on top, with one
 * tap for how far it is. Then what is coming to them once the stage before
 * is done, and what they finished this month. Done sets it to 100%; the
 * PM closes the order. PMs and operations can look at any lead's view.
 */
export default function MyStagesPage() {
  const qc = useQueryClient()
  const { toast } = useToast()
  const canArrange = useCanArrangePackages()
  const { data: me, isLoading: meLoading } = useMyStaffId()
  const { data: all, isLoading } = useAllPackages()
  const { data: staff = [] } = useStaffDirectory()
  const [params, setParams] = useSearchParams()
  const [note, setNote] = useState<{ w: StageOrder; mode: 'held' | 'photo' } | null>(null)
  const [saving, setSaving] = useState<string | null>(null)
  const [lang, setLang] = useStageLang()
  const today = todayISO()

  const dir = staff as { id: string; employee_name: string; role?: string | null; trade_tag?: string | null }[]
  const person = useMemo(() => new Map(dir.map(s => [s.id, s])), [dir])
  const leadName = (id: string | null) => (id && person.get(id)?.employee_name) || 'No lead'
  // PMs and operations can open any lead's view; everyone else sees their own.
  const leadId = (canArrange && params.get('lead')) || me?.id || null
  const lead = leadId ? person.get(leadId) : undefined

  const orders = all?.orders ?? NO_ORDERS
  const byId = useMemo(() => new Map(orders.map(w => [w.id, w])), [orders])
  const colorOf = useMemo(() => planColors(all?.packages ?? []), [all])
  // Where each order sits: its piece's view and its plan.
  const whereOf = useMemo(() => {
    const m = new Map<string, Where>()
    for (const pkg of all?.packages ?? []) {
      if (pkg.dismantle_work_order_id) m.set(pkg.dismantle_work_order_id, { v: null, pkg })
      for (const v of piecesView((all?.pieces ?? []).filter(p => p.package_id === pkg.id), orders, pkg)) {
        for (const w of [...v.fabrication, ...v.finishing, ...v.install, ...v.dismantle, ...v.repair]) m.set(w.id, { v, pkg })
      }
    }
    return m
  }, [all, orders])

  const mine = orders.filter(w => w.assigned_lead_staff_id === leadId && w.status !== 'cancelled')
  const stageOf = (w: StageOrder): Stage => {
    const where = whereOf.get(w.id) ?? { v: null, pkg: null }
    const n = where.v ? stageNeighbours(where.v, w) : { before: [], beforeStage: null, next: null }
    const notDone = n.before.find(b => !workDone(b))
    const blockedBy = waitingOn(w, byId) ?? notDone ?? null
    const piece = where.v?.piece.name
    return {
      w, where, blockedBy, next: n.next,
      before: n.beforeStage && n.before.length ? { stage: n.beforeStage, who: [...new Set(n.before.map(b => leadName(b.assigned_lead_staff_id)))].join(', '), pct: notDone ? orderPct(notDone) : null } : null,
      title: [`${piece ?? sw1('en', 'wholeEvent')}: ${stageEn(w.package_stage)}`, `${piece ?? sw1('am', 'wholeEvent')}፦ ${stageAm(w.package_stage)}`],
      project: where.pkg?.projects?.project_name?.trim() ?? '', color: colorOf.get(where.pkg?.id ?? '') ?? '#64748b',
    }
  }
  const rank = (w: StageOrder) => ({ late: 0, risk: 1, ok: 2, done: 3 })[orderHealth(w, today)]
  const open = mine.filter(w => !workDone(w)).map(stageOf)
  const now = open.filter(s => !s.blockedBy && !(s.w.status === 'requested' && waitingOn(s.w, byId)))
    .sort((a, b) => rank(a.w) - rank(b.w) || (a.w.target_completion_date ?? '9999').localeCompare(b.w.target_completion_date ?? '9999'))
  const coming = open.filter(s => s.blockedBy)
  const monthStart = `${today.slice(0, 8)}01`
  const done = mine.filter(w => workDone(w) && w.updated_at.slice(0, 10) >= monthStart).map(stageOf)
    .sort((a, b) => b.w.updated_at.localeCompare(a.w.updated_at))
  const late = now.filter(s => orderHealth(s.w, today) === 'late')
  const risk = now.filter(s => orderHealth(s.w, today) === 'risk')

  // Orders whose progress comes from their parts: % is set part by part, on the order.
  const ids = now.map(s => s.w.id)
  const { data: withParts = new Set<string>() } = useQuery({
    queryKey: ['work-order-items-of', ids],
    enabled: ids.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase.from('work_order_items').select('work_order_id').in('work_order_id', ids)
      if (error) throw error
      return new Set((data ?? []).map(r => (r as { work_order_id: string }).work_order_id))
    },
  })
  const leadOptions = useMemo(() => [...new Set(orders.filter(w => w.assigned_lead_staff_id && !workDone(w) && w.status !== 'cancelled').map(w => w.assigned_lead_staff_id!))]
    .map(id => ({ id, label: person.get(id)?.employee_name ?? '…' })).sort((a, b) => a.label.localeCompare(b.label)), [orders, person])

  const refresh = (id: string) => { for (const k of PACKAGE_KEYS) qc.invalidateQueries({ queryKey: [k] }); qc.invalidateQueries({ queryKey: ['work-order', id] }) }
  async function setPct(w: StageOrder, pct: number) {
    setSaving(w.id)
    const { error } = await supabase.rpc('record_work_order_progress', { p_wo: w.id, p_items: [], p_note: pct >= 100 ? 'Done: ready to close' : null, p_photo: null, p_percent: pct })
    setSaving(null)
    if (error) { toast(error.message, 'error'); return }
    toast(pct >= 100 ? sp1(lang, 'savedDone', w.code ?? '') : sp1(lang, 'savedPct', w.code ?? '', String(pct)), 'success')
    refresh(w.id)
  }

  async function start(w: StageOrder) {
    setSaving(w.id)
    const { error } = await supabase.rpc('start_work_order', { p_wo: w.id })
    setSaving(null)
    if (error) { toast(error.message, 'error'); return }
    toast(sp1(lang, 'savedStart', w.code ?? ''), 'success')
    refresh(w.id)
  }

  if (isLoading || meLoading) return <p className="p-6 text-sm text-slate-500">{sw(lang, 'loading')}</p>
  const role = [lead?.trade_tag, lead?.role].find(Boolean)
  const mineView = leadId === me?.id

  return (
    <div className="mx-auto flex max-w-md flex-col gap-3.5 pb-8">
      <div className="flex items-center justify-between gap-3">
        <Link to="/work-plans" className="inline-flex min-w-0 items-center gap-1 text-xs text-slate-500 hover:text-brand"><ArrowLeft className="h-3.5 w-3.5" /> {sw1(lang, 'workPlans')}</Link>
        <span className="shrink-0 whitespace-nowrap"><TripLangToggle lang={lang} onChange={setLang} /></span>
      </div>
      <div>
        <p className="text-[13px] text-slate-500">{lead ? `${lead.employee_name}${role ? ` · ${role}` : ''}` : leadId ? '…' : ''}</p>
        <h1 className="mt-0.5 flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-slate-50"><ListChecks className="h-6 w-6 shrink-0 text-brand" /> <span><Bi t={swParts(lang, leadId && !mineView ? 'theirStages' : 'myStages')} subClass="text-base" /></span></h1>
      </div>
      {canArrange && leadOptions.length > 0 && (
        <div>
          <span className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-400">{sw(lang, 'seeLead')}</span>
          <SearchableSelect value={leadId} onChange={id => setParams(id ? { lead: id } : {}, { replace: true })} options={leadOptions} placeholder={sw1(lang, 'pickLead')} />
        </div>
      )}
      {canArrange && leadId && !mineView && lead && <SendPage name={lead.employee_name} lang={lang} />}

      {!leadId ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300"><Bi t={swParts(lang, 'notLinked')} subClass="mt-1" /></p>
      ) : open.length === 0 && done.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-300 p-4 text-sm text-slate-600 dark:border-slate-600 dark:text-slate-300"><Bi t={swParts(lang, mineView ? 'noneMine' : 'noneTheirs')} subClass="mt-1" /></p>
      ) : <>
        {late.length > 0 ? <Banner tone="red" title={spParts(lang, 'nLate', String(late.length))}
            text={spBi(lang, 'lateText', [late[0].title[0], dayBi(late[0].w.target_completion_date!)[0], String(orderPct(late[0].w))], [late[0].title[1], dayBi(late[0].w.target_completion_date!)[1], String(orderPct(late[0].w))])} />
          : risk.length > 0 ? (() => { const r = risk[0], left = dueBi(r.w, today).left ?? ['due soon', 'ቀኑ ደርሷል']
            return <Banner tone="amber" title={spParts(lang, 'nRisk', String(risk.length))} text={spBi(lang, 'riskText', [r.title[0], String(orderPct(r.w)), left[0]], [r.title[1], String(orderPct(r.w)), left[1]])} /> })()
          : now.length > 0 && <Banner tone="green" title={swParts(lang, 'onTime')} text={spParts(lang, 'toWorkOn', String(now.length))} />}

        {now.map(s => <StageCard key={s.w.id} s={s} lang={lang} today={today} parts={withParts.has(s.w.id)} saving={saving === s.w.id} onStart={() => start(s.w)} onPct={pct => setPct(s.w, pct)} onNote={mode => setNote({ w: s.w, mode })} />)}

        {coming.length > 0 && <>
          <h2 className="mt-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-500"><Bi t={swParts(lang, mineView ? 'comingMe' : 'comingThem')} subClass="normal-case tracking-normal" /></h2>
          {coming.map(s => {
            const b = s.blockedBy!, due = dueBi(s.w, today)
            return (
              <section key={s.w.id} className="rounded-2xl border border-dashed border-slate-300 bg-white p-3.5 dark:border-slate-600 dark:bg-slate-800">
                <ProjectTag name={s.project} color={s.color} />
                <p className="mt-1.5 text-[15px] font-semibold text-slate-900 dark:text-slate-50"><Bi t={bi(lang, ...s.title)} /></p>
                <p className="mt-1 text-[13px] text-slate-600 dark:text-slate-300">
                  <Bi t={spBi(lang, 'startsWhen', [leadName(b.assigned_lead_staff_id), stageEn(b.package_stage), String(orderPct(b))], [leadName(b.assigned_lead_staff_id), stageAm(b.package_stage), String(orderPct(b))])} />
                </p>
                <p className="mt-0.5 text-xs text-slate-500">{s.w.code} · <Bi t={bi(lang, due.en, due.am)} /></p>
              </section>
            )
          })}
        </>}

        {done.length > 0 && <>
          <h2 className="mt-1.5 text-[13px] font-semibold uppercase tracking-wider text-slate-500"><Bi t={swParts(lang, 'doneMonth')} subClass="normal-case tracking-normal" /></h2>
          <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white px-3.5 dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
            {done.map(s => (
              <li key={s.w.id}><Link to={`/work-orders/${s.w.id}`} className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                <span className="min-w-0 text-slate-800 dark:text-slate-100">{s.project}: <Bi t={bi(lang, ...s.title)} /></span>
                <span className="shrink-0 text-xs text-emerald-700 dark:text-emerald-300">{s.w.status === 'completed' ? (lang === 'en' ? dayBi(s.w.updated_at.slice(0, 10))[0] : dayBi(s.w.updated_at.slice(0, 10))[1]) : sw1(lang, 'pmCloses')}</span>
              </Link></li>
            ))}
          </ul>
        </>}
      </>}

      {note && <NoteSheet w={note.w} mode={note.mode} lang={lang} onClose={() => setNote(null)} onSaved={() => { refresh(note.w.id); setNote(null) }} />}
    </div>
  )
}

const BANNER = {
  red: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300',
  amber: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300',
  green: 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300',
} as const

function Banner({ tone, title, text }: { tone: keyof typeof BANNER; title: Two; text: Two }) {
  const Icon = tone === 'green' ? CheckCircle2 : AlertTriangle
  return (
    <div className={`flex gap-2.5 rounded-xl border px-3.5 py-3 ${BANNER[tone]}`} role={tone === 'green' ? undefined : 'status'}>
      <Icon className="mt-0.5 h-4 w-4 flex-none" />
      <div><p className="text-sm font-semibold"><Bi t={title} /></p><p className="mt-0.5 text-[13px]"><Bi t={text} subClass="mt-0.5" /></p></div>
    </div>
  )
}

/**
 * The lead's page as a link, for the PM to send: on Telegram (its share
 * page, which opens the app on a phone) or copied. The link opens the lead's
 * own view under their sign-in, in the language picked here.
 */
function SendPage({ name, lang }: { name: string; lang: StageLang }) {
  const { toast } = useToast()
  const [linkLang, setLinkLang] = useState<StageLang>('am')
  const url = `${window.location.origin}/work-plans/mine?lang=${linkLang}`
  const text = linkLang === 'both' ? `${sp1('en', 'message', name)}\n${sp1('am', 'message', name)}` : sp1(linkLang, 'message', name)
  const telegram = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`
  async function copy() {
    try { await navigator.clipboard.writeText(`${text}\n${url}`); toast(sw1(lang, 'copied'), 'success') }
    catch { toast(sw1(lang, 'cantCopy'), 'error') }
  }
  return (
    <section className="rounded-2xl border border-sky-200 bg-sky-50 p-3.5 text-sky-950 dark:border-sky-800/50 dark:bg-sky-900/20 dark:text-sky-100">
      <h2 className="text-sm font-semibold"><Bi t={spParts(lang, 'sendTo', name)} /></h2>
      <p className="mt-0.5 text-xs opacity-80"><Bi t={swParts(lang, 'sendHint')} subClass="mt-0.5" /></p>
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <span className="text-xs">{sw(lang, 'linkLang')}</span>
        <div role="group" aria-label={sw(lang, 'linkLang')} className="inline-flex rounded-lg border bg-white p-0.5 text-xs dark:border-slate-600 dark:bg-slate-800">
          {TRIP_LANGS.map(([l, label]) => (
            <button key={l} type="button" aria-pressed={linkLang === l} onClick={() => setLinkLang(l)}
              className={`rounded-md px-2.5 py-1 font-medium ${linkLang === l ? 'bg-sky-700 text-white' : 'text-slate-600 dark:text-slate-300'}`}>{label}</button>
          ))}
        </div>
      </div>
      <div className="mt-2.5 flex gap-2">
        <a href={telegram} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#229ED9] text-sm font-semibold text-white active:scale-95"><Send className="h-4 w-4" /> {sw1(lang, 'telegram')}</a>
        <button type="button" onClick={copy} className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-300 bg-white text-sm font-semibold text-sky-900 active:scale-95 dark:border-sky-700 dark:bg-slate-800 dark:text-sky-100"><Copy className="h-4 w-4" /> {sw1(lang, 'copyLink')}</button>
      </div>
    </section>
  )
}

function StageCard({ s, lang, today, parts, saving, onStart, onPct, onNote }: { s: Stage; lang: StageLang; today: string; parts: boolean; saving: boolean; onStart: () => void; onPct: (pct: number) => void; onNote: (mode: 'held' | 'photo') => void }) {
  const due = dueBi(s.w, today)
  const risky = orderHealth(s.w, today) === 'risk'
  const dueT = bi(lang, `${due.en}${risky ? ' · at risk' : ''}`, `${due.am}${risky ? ` · ${sw1('am', 'atRisk')}` : ''}`)
  const before = s.before ? (s.before.pct == null
    ? spBi(lang, 'beforeDone', [STAGE_LABEL[s.before.stage as keyof typeof STAGE_LABEL] ?? s.before.stage, s.before.who], [stageAm(s.before.stage), s.before.who])
    : spBi(lang, 'beforeAt', [STAGE_LABEL[s.before.stage as keyof typeof STAGE_LABEL] ?? s.before.stage, s.before.who, String(s.before.pct)], [stageAm(s.before.stage), s.before.who, String(s.before.pct)])) : null
  const next = s.next ? spBi(lang, 'next', [s.next], [stageAm(s.next)]) : null
  const h = orderHealth(s.w, today)
  const pct = orderPct(s.w)
  const day = s.w.started_on ? dayBi(s.w.started_on) : ['', '']
  const ring = h === 'late' ? 'border-red-300 dark:border-red-800' : h === 'risk' ? 'border-amber-300 dark:border-amber-700' : 'border-slate-200 dark:border-slate-700'
  const ink = h === 'late' ? 'font-semibold text-red-700 dark:text-red-300' : h === 'risk' ? 'font-semibold text-amber-800 dark:text-amber-300' : 'text-slate-600 dark:text-slate-300'
  const bar = h === 'late' ? 'bg-red-500' : h === 'risk' ? 'bg-amber-500' : 'bg-slate-800 dark:bg-slate-200'
  const btn = 'min-h-11 rounded-xl text-sm font-semibold transition active:scale-95 disabled:opacity-50'
  return (
    <section className={`flex flex-col gap-2.5 rounded-2xl border bg-white p-3.5 dark:bg-slate-800 ${ring}`} aria-busy={saving}>
      <div>
        <div className="flex items-center gap-2"><ProjectTag name={s.project} color={s.color} /><Link to={`/work-orders/${s.w.id}`} className="font-mono text-xs text-slate-500 hover:underline">{s.w.code}</Link></div>
        <h2 className="mt-1.5 text-[17px] font-semibold leading-snug text-slate-900 dark:text-slate-50"><Bi t={bi(lang, ...s.title)} /></h2>
        <p className={`mt-0.5 text-[13px] ${ink}`}><Bi t={dueT} /></p>
      </div>
      <div>
        <div className="flex justify-between text-[13px]"><span className="text-slate-600 dark:text-slate-300">{sw(lang, 'howFar')}</span><span className="font-semibold tabular-nums text-slate-900 dark:text-slate-50">{!pct && s.w.status === 'in_progress' ? <Bi t={spBi(lang, 'startedOn', [day[0]], [day[1]])} /> : `${pct}%`}</span></div>
        <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={sw(lang, 'howFar')}>
          <div className={`h-full rounded-full transition-[width] ${bar}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
      {notStarted(s.w) ? (
        // First the start; how far it is comes after.
        <button type="button" disabled={saving} onClick={onStart} className={`${btn} inline-flex min-h-12 items-center justify-center gap-2 bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900`}><Play className="h-4 w-4" /> <span><Bi t={swParts(lang, 'start')} subClass="text-xs" /></span></button>
      ) : parts ? (
        <Link to={`/work-orders/${s.w.id}`} className={`${btn} flex items-center justify-center border border-slate-300 text-slate-800 dark:border-slate-600 dark:text-slate-100`}>{sp1(lang, 'parts', s.w.code ?? '')}</Link>
      ) : (
        <div className="grid grid-cols-4 gap-1.5">
          {STEPS.map(n => (
            <button key={n} type="button" disabled={saving || n === pct} onClick={() => onPct(n)} aria-pressed={pct >= n}
              className={`${btn} border ${pct >= n ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900' : 'border-slate-300 bg-white text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'}`}>{n}%</button>
          ))}
          <button type="button" disabled={saving} onClick={() => onPct(100)} className={`${btn} bg-emerald-700 leading-tight text-white`}><Bi t={swParts(lang, 'done')} subClass="text-[11px]" /></button>
        </div>
      )}
      {(before || next) && <p className="text-xs text-slate-500">{before && <Bi t={before} />}{before && next && ' '}{next && <Bi t={next} />}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={() => onNote('held')} className={`${btn} inline-flex flex-1 items-center justify-center gap-1.5 border border-slate-300 font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200`}><Hand className="h-4 w-4" /> {sw1(lang, 'heldUp')}</button>
        <button type="button" onClick={() => onNote('photo')} className={`${btn} inline-flex flex-1 items-center justify-center gap-1.5 border border-slate-300 font-medium text-slate-700 dark:border-slate-600 dark:text-slate-200`}><Camera className="h-4 w-4" /> {sw1(lang, 'addPhoto')}</button>
      </div>
    </section>
  )
}

/** A note on the order's timeline: what holds it up, or a photo of how it looks. */
function NoteSheet({ w, mode, lang, onClose, onSaved }: { w: StageOrder; mode: 'held' | 'photo'; lang: StageLang; onClose: () => void; onSaved: () => void }) {
  const { toast } = useToast()
  const [reason, setReason] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [photo, setPhoto] = useState<{ url: string; name: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const body = mode === 'held' ? [reason && `Held up: ${reason}.`, text.trim()].filter(Boolean).join(' ') : text.trim()
  async function save() {
    setBusy(true)
    const { error } = await supabase.rpc('record_work_order_progress', { p_wo: w.id, p_items: [], p_note: body || null, p_photo: photo?.url ?? null, p_percent: null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(sw1(lang, mode === 'held' ? 'noted' : 'photoAdded'), 'success'); onSaved()
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onClick={() => !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={sw(lang, mode === 'held' ? 'whatHolds' : 'addPhoto')} onClick={e => e.stopPropagation()}
        className="max-h-[92vh] w-full max-w-md overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl dark:bg-slate-800 sm:rounded-2xl">
        <div className="mb-3 flex items-start justify-between gap-3">
          <div><h3 className="font-semibold text-slate-800 dark:text-slate-100"><Bi t={swParts(lang, mode === 'held' ? 'whatHolds' : 'addPhoto')} subClass="text-sm" /></h3><p className="text-xs text-slate-500">{w.code} · {sw1(lang, 'onTimeline')}</p></div>
          <button onClick={onClose} aria-label={sw(lang, 'close')} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
        </div>
        {mode === 'held' && (
          <div className="mb-3 flex flex-wrap gap-2">
            {HELD_UP.map(([en, am]) => (
              <button key={en} type="button" onClick={() => setReason(reason === en ? null : en)} aria-pressed={reason === en}
                className={`min-h-10 rounded-full border px-3 py-1 text-left text-sm leading-tight ${reason === en ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900' : 'border-slate-300 text-slate-700 dark:border-slate-600 dark:text-slate-200'}`}><Bi t={bi(lang, en, am)} subClass="text-xs" /></button>
            ))}
          </div>
        )}
        {mode === 'photo' && (
          <div className="mb-3"><FileUpload bucket="documents" folder="wo-progress-photos" fileUrl={photo?.url ?? null} fileName={photo?.name ?? null}
            onUpload={(url, name) => setPhoto({ url, name })} onClear={() => setPhoto(null)} accept="image/*" label={sw(lang, 'photo')} /></div>
        )}
        <textarea rows={2} value={text} onChange={e => setText(e.target.value)} placeholder={sw1(lang, mode === 'held' ? 'anythingToAdd' : 'whatShows')}
          className="w-full rounded-lg border px-3 py-2 text-base outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 sm:text-sm" />
        <div className="mt-3 flex gap-2">
          <button onClick={onClose} className="min-h-11 flex-1 rounded-xl border text-sm dark:border-slate-600">{sw(lang, 'back')}</button>
          <button onClick={save} disabled={busy || (mode === 'held' ? !body : !photo)} className="min-h-11 flex-1 rounded-xl bg-brand text-sm font-semibold text-white disabled:opacity-50">{sw(lang, busy ? 'saving' : 'save')}</button>
        </div>
      </div>
    </div>
  )
}
