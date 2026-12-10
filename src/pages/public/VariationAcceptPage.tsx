import { useState } from 'react'
import { useParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { SignaturePad } from '@/components/shared/SignaturePad'
import { DocumentFrame } from '@/components/documents/DocumentFrame'
import { shareHtmlFile } from '@/lib/documents/shareFile'
import { CheckCircle2, Download, FileSignature, XCircle } from 'lucide-react'

interface VoView {
  state: 'open' | 'accepted' | 'declined' | 'closed' | 'gone'
  code?: string | null
  title?: string
  project?: string | null
  client?: string | null
  total?: number
  days?: number
  html?: string | null
  signed_name?: string | null
  signed_title?: string | null
  responded_at?: string | null
}

const etb = (n: number | null | undefined) => (n == null ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))
const field = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-slate-400'

/**
 * A variation order sent to the client as a link (585) — no sign-in. The
 * client reads the addendum as filed, then accepts it with their name,
 * position and a signature drawn on screen, or declines it saying why.
 * Accepting makes it part of the contract; the project team is told either way.
 */
export default function VariationAcceptPage() {
  const { token } = useParams<{ token: string }>()
  const qc = useQueryClient()
  const [mode, setMode] = useState<'accept' | 'decline'>('accept')
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [signature, setSignature] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { data, isLoading, isError } = useQuery({
    queryKey: ['variation-accept', token],
    enabled: !!token,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('variation_client_open', { p_token: token! })
      if (error) throw error
      return (data ?? { state: 'gone' }) as VoView
    },
  })

  async function submit() {
    setError(null)
    if (!name.trim()) { setError('Write your name · ስምዎን ይጻፉ'); return }
    if (mode === 'accept' && !signature) { setError('Sign in the box to accept · ለመቀበል በሳጥኑ ውስጥ ይፈርሙ'); return }
    if (mode === 'decline' && !note.trim()) { setError('Say why you decline · ምክንያቱን ይጻፉ'); return }
    setBusy(true)
    const { error: err } = await supabase.rpc('variation_client_respond', {
      p_token: token!, p_accept: mode === 'accept', p_name: name.trim(), p_title: title.trim() || null,
      p_signature: mode === 'accept' ? signature : null, p_note: note.trim() || null,
    })
    setBusy(false)
    if (err) { setError(err.message); return }
    qc.invalidateQueries({ queryKey: ['variation-accept', token] })
  }

  async function saveCopy() {
    if (!data?.html) return
    try { await shareHtmlFile(data.html, [data.code, data.title, data.project].filter(Boolean).join(' - '), `Variation order ${data.code ?? ''}`) } catch { /* the person cancelled */ }
  }

  if (isLoading) return <div className="min-h-screen bg-slate-100 py-20 text-center text-sm text-slate-500">Loading… / በመጫን ላይ…</div>
  if (isError || !data || data.state === 'gone') {
    return <Notice tone="red" icon={<XCircle className="mt-0.5 h-6 w-6 shrink-0" />} title="This link is not valid" sub="ይህ አገናኝ ትክክል አይደለም። Please ask the person who sent it for a new one." />
  }

  const heading = (
    <header className="rounded-2xl bg-white p-5 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Variation order · የሥራ ለውጥ ትዕዛዝ{data.code ? ` · ${data.code}` : ''}</p>
      <h1 className="mt-1 text-lg font-semibold text-slate-900">{data.title}</h1>
      <p className="text-sm text-slate-600">{[data.project, data.client].filter(Boolean).join(' · ')}</p>
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <span><span className="text-slate-500">{(data.total ?? 0) < 0 ? 'Reduction' : 'Addition'} to the contract sum:</span> <b className="tabular-nums">ETB {etb(Math.abs(data.total ?? 0))}</b></span>
        <span><span className="text-slate-500">Time:</span> <b>{data.days ? `+${data.days} day${data.days === 1 ? '' : 's'}` : 'no change'}</b></span>
      </div>
    </header>
  )

  // Once the team prints the signed copy it is filed as the next version and
  // shows here in place of the one that was sent.
  const doc = data.html ? (
    <section className="overflow-hidden rounded-2xl bg-white shadow-sm">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <span className="text-sm font-medium text-slate-700">{data.state === 'open' ? 'The addendum' : 'The addendum on file'} · ተጨማሪ ስምምነት</span>
        <button onClick={saveCopy} className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
          <Download className="h-3.5 w-3.5" /> Save a copy
        </button>
      </div>
      {/* The filed copy, scripts off */}
      <DocumentFrame html={data.html} title="Variation order" sandbox="allow-same-origin" className="h-[70vh]" />
    </section>
  ) : null

  if (data.state !== 'open') {
    const accepted = data.state === 'accepted'
    return (
      <div className="min-h-screen bg-slate-100 px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-4">
          {heading}
          <div className={`flex gap-3 rounded-2xl border p-5 ${accepted ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-slate-200 bg-white text-slate-800'}`}>
            {accepted ? <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0" /> : <XCircle className="mt-0.5 h-6 w-6 shrink-0 text-slate-500" />}
            <div>
              <p className="font-semibold">
                {accepted ? 'Accepted · ተቀባይነት አግኝቷል' : data.state === 'declined' ? 'Declined · ውድቅ ተደርጓል' : 'This variation order is closed · ተዘግቷል'}
              </p>
              {data.signed_name && (
                <p className="text-sm">By {data.signed_name}{data.signed_title ? `, ${data.signed_title}` : ''}{data.responded_at ? ` on ${new Date(data.responded_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}. Thank you · እናመሰግናለን.</p>
              )}
              {accepted && <p className="mt-1 text-sm">It is now part of the agreement. The signed addendum will be sent to you for your records.</p>}
            </div>
          </div>
          {doc}
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-6">
      <div className="mx-auto max-w-3xl space-y-4">
        {heading}
        {doc}
        <section className="space-y-4 rounded-2xl bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2">
            <FileSignature className="h-5 w-5 text-slate-600" />
            <h2 className="font-semibold text-slate-900">Your answer · የእርስዎ ምላሽ</h2>
          </div>
          <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Accept or decline">
            {(['accept', 'decline'] as const).map(m => (
              <button key={m} role="radio" aria-checked={mode === m} onClick={() => { setMode(m); setError(null) }}
                className={`rounded-xl border-2 px-3 py-2.5 text-sm font-semibold ${mode === m
                  ? m === 'accept' ? 'border-emerald-600 bg-emerald-50 text-emerald-800' : 'border-red-500 bg-red-50 text-red-700'
                  : 'border-slate-200 text-slate-600'}`}>
                {m === 'accept' ? 'Accept · እቀበላለሁ' : 'Decline · አልቀበልም'}
              </button>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm text-slate-700">Your name · ስም
              <input value={name} onChange={e => setName(e.target.value)} className={field} autoComplete="name" />
            </label>
            <label className="block text-sm text-slate-700">Position · ኃላፊነት <span className="text-slate-400">(optional)</span>
              <input value={title} onChange={e => setTitle(e.target.value)} className={field} autoComplete="organization-title" />
            </label>
          </div>
          {mode === 'accept' ? (
            <div>
              <SignaturePad value={signature} onChange={setSignature} label="Sign here · እዚህ ይፈርሙ" />
              <p className="mt-2 text-xs text-slate-500">
                By signing you accept this variation order on behalf of {data.client ?? 'the client'}, as an addendum to the agreement. Every other term of the agreement stays as it is.
              </p>
            </div>
          ) : null}
          <label className="block text-sm text-slate-700">
            {mode === 'accept' ? <>Note · ማስታወሻ <span className="text-slate-400">(optional)</span></> : 'Why do you decline? · ለምን?'}
            <textarea rows={3} value={note} onChange={e => setNote(e.target.value)} className={field} />
          </label>
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button onClick={submit} disabled={busy}
            className={`w-full rounded-xl px-4 py-3 text-sm font-semibold text-white disabled:opacity-60 ${mode === 'accept' ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-red-600 hover:bg-red-700'}`}>
            {busy ? 'Sending…' : mode === 'accept' ? 'Accept and sign · ተቀብዬ እፈርማለሁ' : 'Decline · ውድቅ አደርጋለሁ'}
          </button>
        </section>
      </div>
    </div>
  )
}

function Notice({ tone, icon, title, sub }: { tone: 'red' | 'green'; icon: React.ReactNode; title: string; sub: string }) {
  return (
    <div className="min-h-screen bg-slate-100 px-4 py-16">
      <div className={`mx-auto flex max-w-md gap-3 rounded-2xl border p-5 ${tone === 'red' ? 'border-red-200 bg-red-50 text-red-800' : 'border-emerald-200 bg-emerald-50 text-emerald-800'}`}>
        {icon}
        <div><p className="font-semibold">{title}</p><p className="mt-1 text-sm">{sub}</p></div>
      </div>
    </div>
  )
}
