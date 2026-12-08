import { useParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { supabase } from '@/lib/supabase'
import { CheckCircle2, ClipboardList, MessageSquareWarning, XCircle } from 'lucide-react'

type Field = 'phone' | 'tin' | 'pension_no' | 'national_id' | 'birth_date'
interface Opened {
  state: 'open' | 'submitted' | 'applied' | 'expired' | 'gone'
  name?: string
  returned_note?: string | null
  on_file?: Record<Field | 'bank', boolean>
  banks?: { id: string; name: string }[]
}

const FIELDS: { key: Field; en: string; am: string; type?: string; hint?: string; mode?: 'numeric' | 'tel' }[] = [
  { key: 'phone', en: 'Phone number', am: 'ስልክ ቁጥር', mode: 'tel', hint: '09…' },
  { key: 'tin', en: 'TIN (tax number)', am: 'የግብር ከፋይ መለያ ቁጥር (TIN)', mode: 'numeric' },
  { key: 'pension_no', en: 'Pension number', am: 'የጡረታ ቁጥር' },
  { key: 'national_id', en: 'National ID (Fayda) number', am: 'የብሔራዊ መታወቂያ (ፋይዳ) ቁጥር', mode: 'numeric' },
  { key: 'birth_date', en: 'Birthday', am: 'የትውልድ ቀን', type: 'date' },
]

const input = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200'

function Label({ en, am, onFile }: { en: string; am: string; onFile?: boolean }) {
  return (
    <span className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-semibold text-slate-700">
      <span>{en} · <span className="font-ethiopic">{am}</span></span>
      {onFile && (
        <span className="inline-flex items-center gap-1 text-xs font-normal text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5" /> on file · <span className="font-ethiopic">ተመዝግቧል</span>
        </span>
      )}
    </span>
  )
}

function Notice({ tone, children }: { tone: 'ok' | 'bad'; children: React.ReactNode }) {
  const ok = tone === 'ok'
  return (
    <div className="min-h-screen bg-slate-100 px-4 py-10">
      <div className={`mx-auto flex max-w-md items-start gap-3 rounded-xl border p-4 ${ok ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-900'}`}>
        {ok ? <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" /> : <XCircle className="mt-0.5 h-5 w-5 shrink-0" />}
        <div className="text-sm">{children}</div>
      </div>
    </div>
  )
}

/**
 * The employee's own details form (577): HR sends this link by SMS or
 * Telegram, no sign-in. It never shows what is already on file — only a
 * tick that it is — and what is sent waits for HR to apply it. A bank
 * account given here is then confirmed by finance or admin before payroll
 * pays into it.
 */
export default function StaffDetailsPage() {
  const { token } = useParams<{ token: string }>()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['staff-details-link', token],
    enabled: !!token,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('staff_details_open', { p_token: token! })
      if (error) throw error
      return data as Opened
    },
  })
  const [form, setForm] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const [editing, setEditing] = useState(false)
  const set = (k: string, v: string) => setForm(f => ({ ...f, [k]: v }))

  if (isLoading) return <div className="min-h-screen bg-slate-100 py-20 text-center text-sm text-slate-500">Loading… · <span className="font-ethiopic">በመጫን ላይ…</span></div>
  if (isError || !data || data.state === 'gone') {
    return <Notice tone="bad">This link is no longer in use. Ask HR for a new one.<br /><span className="font-ethiopic">ይህ ሊንክ አገልግሎት ላይ አይደለም። አዲስ ከሰው ሀብት ክፍል ይጠይቁ።</span></Notice>
  }
  if (data.state === 'expired') {
    return <Notice tone="bad">This link has expired. Ask HR for a new one.<br /><span className="font-ethiopic">ይህ ሊንክ ጊዜው አልፎበታል። አዲስ ከሰው ሀብት ክፍል ይጠይቁ።</span></Notice>
  }
  if (data.state === 'applied') {
    return <Notice tone="ok">Thank you — HR has already saved your details.<br /><span className="font-ethiopic">እናመሰግናለን — መረጃዎ ተመዝግቧል።</span></Notice>
  }
  if (sent || (data.state === 'submitted' && !editing)) {
    return (
      <Notice tone="ok">
        Thank you{data.name ? `, ${data.name}` : ''}. HR will check and save your details.
        <br /><span className="font-ethiopic">እናመሰግናለን። የሰው ሀብት ክፍል መረጃዎን አይቶ ይመዘግባል።</span>
        {data.state === 'submitted' && !sent && (
          <p className="mt-2 text-xs text-emerald-800">
            Need to change something? You can send it again until HR saves it.{' '}
            <button className="font-semibold underline" onClick={() => setEditing(true)}>Edit · <span className="font-ethiopic">አስተካክል</span></button>
          </p>
        )}
      </Notice>
    )
  }

  const onFile = data.on_file ?? ({} as Record<string, boolean>)
  const banks = data.banks ?? []

  async function submit() {
    setErr(null)
    if (form.account_number && !form.bank_id) { setErr('Pick the bank for the account · ባንኩን ይምረጡ'); return }
    setSending(true)
    const { error } = await supabase.rpc('staff_details_submit', { p_token: token!, p_data: form })
    setSending(false)
    if (error) { setErr(error.message); return }
    setSent(true)
  }

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-5 text-slate-800">
      <div className="mx-auto max-w-md space-y-3">
        <div className="rounded-xl bg-white p-4 shadow-sm">
          <h1 className="flex items-center gap-2 text-lg font-bold text-slate-900">
            <ClipboardList className="h-5 w-5 text-blue-600" />
            {data.name ? `Hello ${data.name}` : 'Your details'}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Fill in what you have — HR needs these to pay your salary, tax and pension correctly. Leave anything already ticked.
          </p>
          <p className="mt-1 font-ethiopic text-sm text-slate-600">
            ያለዎትን ይሙሉ — ደመወዝ፣ ግብር እና ጡረታ በትክክል ለመክፈል ያስፈልጋሉ። ምልክት ያለባቸውን መሙላት አያስፈልግም።
          </p>
        </div>

        {data.returned_note && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <MessageSquareWarning className="mt-0.5 h-4 w-4 shrink-0" />
            <div><p className="font-semibold">HR asked you to fix · <span className="font-ethiopic">እንዲያስተካክሉ የተጠየቀው</span></p><p>{data.returned_note}</p></div>
          </div>
        )}

        <div className="space-y-4 rounded-xl bg-white p-4 shadow-sm">
          {FIELDS.map(f => (
            <label key={f.key} className="block">
              <Label en={f.en} am={f.am} onFile={onFile[f.key]} />
              <input
                className={input} type={f.type ?? 'text'} inputMode={f.mode} placeholder={f.hint}
                value={form[f.key] ?? ''} onChange={e => set(f.key, e.target.value)}
              />
            </label>
          ))}
        </div>

        <div className="space-y-4 rounded-xl bg-white p-4 shadow-sm">
          <Label en="Bank account for salary" am="ደመወዝ የሚገባበት የባንክ ሂሳብ" onFile={onFile.bank} />
          <label className="block">
            <span className="text-xs text-slate-500">Bank · <span className="font-ethiopic">ባንክ</span></span>
            <select className={input} value={form.bank_id ?? ''} onChange={e => set('bank_id', e.target.value)}>
              <option value="">—</option>
              {banks.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-xs text-slate-500">Account number · <span className="font-ethiopic">የሂሳብ ቁጥር</span></span>
            <input className={input} inputMode="numeric" value={form.account_number ?? ''} onChange={e => set('account_number', e.target.value)} />
          </label>
          <label className="block">
            <span className="text-xs text-slate-500">Name on the account · <span className="font-ethiopic">በሂሳቡ ላይ ያለው ስም</span></span>
            <input className={input} value={form.account_holder ?? ''} onChange={e => set('account_holder', e.target.value)} />
          </label>
          <p className="text-xs text-slate-500">
            Finance checks a new account before salary goes to it.{' '}
            <span className="font-ethiopic">አዲስ ሂሳብ ደመወዝ ከመግባቱ በፊት በፋይናንስ ይረጋገጣል።</span>
          </p>
        </div>

        <label className="block rounded-xl bg-white p-4 shadow-sm">
          <Label en="Anything else for HR" am="ለሰው ሀብት ክፍል ሌላ መልዕክት" />
          <textarea className={input} rows={2} value={form.note ?? ''} onChange={e => set('note', e.target.value)} />
        </label>

        {err && <p className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{err}</p>}
        <button
          onClick={submit} disabled={sending}
          className="w-full rounded-xl bg-blue-600 py-3 text-base font-semibold text-white shadow-sm hover:bg-blue-700 disabled:opacity-50"
        >
          {sending ? 'Sending… · በመላክ ላይ…' : <>Send to HR · <span className="font-ethiopic">ለሰው ሀብት ላክ</span></>}
        </button>
      </div>
    </div>
  )
}
