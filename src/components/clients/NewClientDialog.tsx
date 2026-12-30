import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { FileText, ImagePlus, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useRefreshHub } from '@/lib/salesHub'
import { CONTACT_ROLES } from '@/lib/clientHistory'
import { fileClientDocument } from '@/lib/clientDocuments'
import { findClients, type KnownClient } from '@/lib/clientMatch'
import { CLIENT_TYPES, clientPath, fillProblem, money, shortDate, type ClientTableMode } from '@/lib/clientTable'
import { SOURCES } from '@/lib/salesJourney'
import type { ContactRole, DealNature, OpportunitySource } from '@/types/database'

const STEPS = ['Who they are', 'Who we talk to', 'What they want']
const JOBS: { value: DealNature; label: string }[] = [
  { value: 'event', label: 'Event or exhibition' },
  { value: 'interior_fitout', label: 'Interior fit-out' },
  { value: 'residential_build', label: 'Residential build' },
  { value: 'corporate_build', label: 'Corporate build' },
  { value: 'workshop_piece', label: 'Workshop pieces' },
  { value: 'leather_goods', label: 'Leather goods' },
]
const EMPTY = {
  name: '', type: '', tin: '', email: '', person: '', role: '' as ContactRole | '', phone: '',
  nature: '' as DealNature | '', title: '', value: '', source: '' as OpportunitySource | '', next_step: '', next_step_due: '',
}
type Form = typeof EMPTY
const field = 'min-h-11 w-full rounded-lg border bg-white px-3 text-base outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 sm:text-sm'
const quiet = 'min-h-11 rounded-lg border bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'

/**
 * Adding a client in three short steps: who they are, who we talk to there,
 * and what they asked for. One save makes the client, the contact, the deal
 * at Enquiry and its next step (add_client, migration 634), and files the
 * paper if one was added. Only the name is needed, and it warns when the
 * client is on the list already.
 */
export function NewClientDialog({ mode, onClose, onAdded }: {
  /** Which client page opens afterwards. */
  mode: ClientTableMode
  onClose: () => void
  /** Instead of opening the client's page. */
  onAdded?: (clientId: string) => void
}) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const refresh = useRefreshHub()
  const [f, setF] = useState<Form>(EMPTY)
  const [step, setStep] = useState(0)
  const [paper, setPaper] = useState<File | null>(null)
  /** Ones the person said are somebody else. */
  const [others, setOthers] = useState<string[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const body = useRef<HTMLDivElement>(null)

  const { data: known = [] } = useQuery({
    queryKey: ['clients-lookup', 'known'],
    refetchOnMount: 'always',
    queryFn: async () => {
      const { data, error: err } = await supabase.from('clients').select('id, client_name, tin, phone_number').order('client_name')
      if (err) throw err
      return data as KnownClient[]
    },
  })
  const matches = useMemo(() => findClients(known.filter(k => !others.includes(k.id)), f), [known, others, f])
  const set = <K extends keyof Form>(k: K, v: Form[K]) => { setF(s => ({ ...s, [k]: v })); setError('') }

  const started = !!paper || Object.values(f).some(Boolean)
  const close = () => { if (!busy && (!started || window.confirm('Leave without adding this client? What you typed is lost.'))) onClose() }
  const leave = useRef(close)
  useEffect(() => { leave.current = close })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') leave.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // Each step starts with the cursor in its first box.
  useEffect(() => { body.current?.querySelector<HTMLInputElement>('input:not([type=file])')?.focus() }, [step])

  /** What stops this step, or null. */
  function problem(s: number): string | null {
    if (s === 0) return !f.name.trim() ? 'Give the client a name' : fillProblem('tin', f.tin.trim()) ?? fillProblem('email', f.email.trim())
    if (s === 1) return fillProblem('phone_number', f.phone.trim())
    if (!f.nature && (f.title.trim() || f.value || f.source)) return 'Pick the kind of job, so the right department gets it'
    if (f.next_step_due && !f.next_step.trim()) return 'Say what happens next on that date'
    return null
  }
  function go(to: number) {
    for (let s = 0; s < to; s++) { const p = problem(s); if (p) { setStep(s); setError(p); return } }
    setError(''); setStep(to)
  }

  async function save() {
    for (const s of [0, 1, 2]) { const p = problem(s); if (p) { setStep(s); setError(p); return } }
    setBusy(true)
    const { data, error: err } = await supabase.rpc('add_client', { p: { ...f, value: f.value.replace(/[^\d.]/g, '') } })
    if (err || !data) { setBusy(false); setError(err?.message ?? 'Could not save'); return }
    const { client_id } = data as { client_id: string }
    const lost = paper ? await fileClientDocument(client_id, paper, 'tin_licence') : null
    setBusy(false)
    refresh()
    // The client is in either way; only the paper has to be added again.
    if (lost) toast(`${f.name.trim()} is added, but the paper was not filed. ${lost}`, 'error')
    else toast(`${f.name.trim()} is added`, 'success')
    onClose()
    if (onAdded) onAdded(client_id)
    else navigate(clientPath(client_id, mode))
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (step < 2) go(step + 1)
    else void save()
  }

  const warn = matches.length > 0
  // On the page's body, so no page style shifts it.
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center sm:p-4" onMouseDown={e => { if (e.target === e.currentTarget) close() }}>
      <form onSubmit={submit} role="dialog" aria-modal="true" aria-label="New client" noValidate
        className="@container flex max-h-[94dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl dark:bg-slate-800 sm:rounded-2xl">
        <header className="flex items-center justify-between border-b py-2 pl-5 pr-2 dark:border-slate-700">
          <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">New client</h2>
          <button type="button" onClick={close} aria-label="Close" className="grid h-11 w-11 place-items-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-700"><X className="h-5 w-5" /></button>
        </header>

        <div ref={body} className="flex-1 overflow-y-auto px-5 py-4">
          <ol className="mb-4 flex gap-1.5">
            {STEPS.map((label, i) => (
              <li key={label} className="flex-1">
                <button type="button" onClick={() => go(i)} aria-current={step === i ? 'step' : undefined}
                  className={`min-h-11 w-full text-left text-[13px] leading-tight @lg:text-sm ${step === i ? 'font-semibold text-slate-900 dark:text-white' : 'text-slate-500 dark:text-slate-400'}`}>
                  <span aria-hidden className={`mb-1.5 block h-1 rounded-full ${step === i ? 'bg-slate-800 dark:bg-slate-100' : i < step ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-slate-200 dark:bg-slate-600'}`} />
                  {label}
                </button>
              </li>
            ))}
          </ol>

          <div className="grid gap-x-6 gap-y-4 @2xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
            <div className="space-y-3.5">
              {step === 0 && <>
                <Labelled label="Name"><input className={field} value={f.name} onChange={e => set('name', e.target.value)} placeholder="Company or person" autoComplete="off" /></Labelled>
                {warn && <Known matches={matches} onAnother={() => setOthers(o => [...o, ...matches.map(m => m.client.id)])} onOpen={id => { onClose(); if (onAdded) onAdded(id); else navigate(clientPath(id, mode)) }} pick={!!onAdded} />}
                <Chips label="What are they?" options={CLIENT_TYPES.map(t => ({ value: t, label: t }))} value={f.type} onPick={v => set('type', v)} />
                <div className="grid gap-3 @md:grid-cols-2">
                  <Labelled label="TIN"><input className={field} value={f.tin} onChange={e => set('tin', e.target.value)} inputMode="numeric" placeholder="10 digits" autoComplete="off" /></Labelled>
                  <Labelled label="Office email"><input className={field} type="email" value={f.email} onChange={e => set('email', e.target.value)} autoComplete="off" /></Labelled>
                </div>
              </>}
              {step === 1 && <>
                <Labelled label="Who do you talk to?"><input className={field} value={f.person} onChange={e => set('person', e.target.value)} placeholder="Full name" autoComplete="off" /></Labelled>
                <Labelled label="Phone"><input className={field} type="tel" value={f.phone} onChange={e => set('phone', e.target.value)} placeholder="09…" autoComplete="off" /></Labelled>
                {warn && <Known matches={matches} onAnother={() => setOthers(o => [...o, ...matches.map(m => m.client.id)])} onOpen={id => { onClose(); if (onAdded) onAdded(id); else navigate(clientPath(id, mode)) }} pick={!!onAdded} />}
                <Chips label="What do they do there?" options={CONTACT_ROLES} value={f.role} onPick={v => set('role', v)} />
              </>}
              {step === 2 && <>
                <Labelled label="What did they ask for?"><input className={field} value={f.title} onChange={e => set('title', e.target.value)} placeholder="e.g. Office fit-out, 3rd floor" autoComplete="off" /></Labelled>
                <Chips label="What kind of job?" options={JOBS} value={f.nature} onPick={v => set('nature', v)} />
                <div className="grid gap-3 @md:grid-cols-2">
                  <Labelled label="About how much? (ETB)"><input className={field} value={f.value} onChange={e => set('value', e.target.value.replace(/[^\d.,]/g, ''))} inputMode="decimal" placeholder="If they said" autoComplete="off" /></Labelled>
                  <Labelled label="How did they find us?">
                    <select className={field} value={f.source} onChange={e => set('source', e.target.value as OpportunitySource | '')}>
                      <option value="">Choose</option>{SOURCES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                  </Labelled>
                  <Labelled label="What happens next?"><input className={field} value={f.next_step} onChange={e => set('next_step', e.target.value)} placeholder="e.g. Visit the site" autoComplete="off" /></Labelled>
                  <Labelled label="By when?"><input className={field} type="date" value={f.next_step_due} onChange={e => set('next_step_due', e.target.value)} /></Labelled>
                </div>
              </>}
              {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2.5 text-sm text-red-700 dark:bg-red-900/20 dark:text-red-300">{error}</p>}
            </div>
            {step === 0 ? <Paper file={paper} onFile={setPaper} /> : <Summary f={f} paper={paper} />}
          </div>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t bg-slate-50 px-5 py-3 dark:border-slate-700 dark:bg-slate-900/40">
          {step === 0
            ? <button type="button" className={quiet} disabled={busy || !f.name.trim()} onClick={() => void save()}>Save only this</button>
            : <button type="button" className={quiet} disabled={busy} onClick={() => go(step - 1)}>Back</button>}
          <span className="flex flex-1 justify-end gap-2">
            {step === 1 && <button type="button" className={quiet} disabled={busy} onClick={() => void save()}>Save and stop</button>}
            <button type="submit" disabled={busy || !f.name.trim()} className="min-h-11 rounded-lg bg-brand px-5 text-sm font-semibold text-brand-foreground hover:opacity-90 disabled:opacity-50">
              {busy ? 'Saving…' : step < 2 ? 'Next' : 'Add client'}
            </button>
          </span>
        </footer>
      </form>
    </div>,
    document.body,
  )
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block"><span className="mb-1 block text-sm font-medium text-slate-700 dark:text-slate-200">{label}</span>{children}</label>
}

function Chips<T extends string>({ label, options, value, onPick }: { label: string; options: { value: T; label: string }[]; value: T | ''; onPick: (v: T | '') => void }) {
  return (
    <div role="group" aria-label={label}>
      <p className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">{label}</p>
      <div className="flex flex-wrap gap-1.5">
        {options.map(o => (
          <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onPick(value === o.value ? '' : o.value)}
            className={`min-h-10 rounded-full border px-3.5 text-sm font-medium ${value === o.value ? 'border-transparent bg-slate-800 text-white dark:bg-slate-100 dark:text-slate-900' : 'text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700'}`}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** The client may be on the list already, maybe spelled another way. */
function Known({ matches, onOpen, onAnother, pick }: { matches: ReturnType<typeof findClients>; onOpen: (id: string) => void; onAnother: () => void; pick: boolean }) {
  const WHY = { name: '', tin: ', same TIN', phone: ', same phone' }
  return (
    <div role="status" className="rounded-lg bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 dark:bg-amber-900/20 dark:text-amber-200">
      <p className="font-semibold">Already on your list?</p>
      <ul>
        {matches.map(m => (
          <li key={m.client.id}>
            <button type="button" onClick={() => onOpen(m.client.id)} className="min-h-10 text-left underline underline-offset-4">
              {pick ? 'Use' : 'Open'} {m.client.client_name.trim()}</button>{WHY[m.why]}
          </li>
        ))}
      </ul>
      <button type="button" onClick={onAnother} className="min-h-10 font-semibold underline underline-offset-4">No, this is another client</button>
    </div>
  )
}

/** Their TIN certificate or licence: type from it, and it is filed with the client. */
function Paper({ file, onFile }: { file: File | null; onFile: (f: File | null) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file])
  useEffect(() => () => { if (url) URL.revokeObjectURL(url) }, [url])
  return (
    <div onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]) }}
      className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-4 text-center text-sm text-slate-600 dark:text-slate-300 @2xl:min-h-64 ${over ? 'border-slate-500 bg-slate-50 dark:bg-slate-700/40' : 'border-slate-300 dark:border-slate-600'}`}>
      <input ref={input} type="file" className="hidden" accept="image/*,application/pdf" aria-label="Their TIN certificate or licence" onChange={e => { if (e.target.files?.[0]) onFile(e.target.files[0]); e.target.value = '' }} />
      {file && url ? <>
        {file.type.startsWith('image/')
          ? <a href={url} target="_blank" rel="noopener noreferrer" title="Open it larger"><img src={url} alt="The paper you added" className="max-h-72 w-full rounded-lg object-contain" /></a>
          : <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-2 break-all font-medium underline underline-offset-4"><FileText className="h-5 w-5 shrink-0" /> {file.name}</a>}
        <p className="text-[13px]">It is filed as "TIN and licence" when you save.</p>
        <button type="button" onClick={() => onFile(null)} className="min-h-10 font-medium underline underline-offset-4">Take it off</button>
      </> : <>
        <p>Have their TIN certificate or licence? Add it and type from it.</p>
        <button type="button" onClick={() => input.current?.click()} className={`${quiet} inline-flex items-center gap-2`}><ImagePlus className="h-4 w-4" /> Add their paper</button>
      </>}
    </div>
  )
}

function Summary({ f, paper }: { f: Form; paper: File | null }) {
  const job = JOBS.find(j => j.value === f.nature)?.label
  const rows: [string, string][] = [
    ['Client', [f.name.trim(), f.type].filter(Boolean).join(', ')],
    ['Contact', [f.person.trim(), f.phone.trim()].filter(Boolean).join(', ')],
    ['Deal at Enquiry', [f.title.trim() || job, Number(f.value.replace(/[^\d.]/g, '')) > 0 && `about ${money(Number(f.value.replace(/[^\d.]/g, '')))}`].filter(Boolean).join(', ')],
    ['Next step', [f.next_step.trim(), f.next_step_due && `by ${shortDate(f.next_step_due)}`].filter(Boolean).join(' ')],
    ...(paper ? [['Paper', 'TIN and licence'] as [string, string]] : []),
  ]
  return (
    <aside className="hidden self-start rounded-xl bg-slate-50 px-4 py-3 text-sm dark:bg-slate-900/40 @2xl:block">
      <h3 className="mb-1 font-semibold text-slate-800 dark:text-slate-100">This will make</h3>
      <dl className="divide-y dark:divide-slate-700">
        {rows.map(([k, v]) => (
          <div key={k} className="py-2"><dt className="text-[13px] text-slate-500 dark:text-slate-400">{k}</dt><dd className={`break-words ${v ? 'text-slate-800 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>{v || 'Not yet'}</dd></div>
        ))}
      </dl>
    </aside>
  )
}
