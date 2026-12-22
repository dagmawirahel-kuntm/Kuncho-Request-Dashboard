import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'

// The pieces the expense forms by kind share (618).
export const fieldCls = 'w-full rounded-lg border bg-white px-3 py-2.5 text-base outline-none focus:border-brand focus:ring-2 focus:ring-brand/30 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100 sm:text-sm'

export function Ask({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{label}</p>
      {hint && <p className="text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
      <div className="mt-1.5">{children}</div>
    </div>
  )
}

export function Choices<T extends string>({ value, onChange, options, label }: { value: T | null; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}
          className={`rounded-lg border px-3 py-2 text-sm font-medium ${value === v ? 'border-brand bg-brand/10 text-brand' : 'bg-white text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}>{l}</button>
      ))}
    </div>
  )
}

export function Tick({ checked, onChange, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }) {
  return (
    <label className={`flex items-start gap-2.5 text-sm text-slate-700 dark:text-slate-200 ${disabled ? 'opacity-50' : ''}`}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  )
}

/** One form: title, the questions, and a bar that says what is still missing. */
export function KindForm({ title, lead, children, missing, saving, saveLabel, onSave, aside }: {
  title: string; lead?: ReactNode; children: ReactNode; missing: string[]; saving: boolean; saveLabel: string; onSave: () => void; aside?: ReactNode
}) {
  const navigate = useNavigate()
  return (
    <div className="mx-auto max-w-2xl pb-28 animate-fade-in-up sm:pb-10">
      <button type="button" onClick={() => navigate(-1)} className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand"><ArrowLeft className="h-4 w-4" /> Back</button>
      <h1 className="mt-2 text-xl font-bold text-slate-800 dark:text-slate-100">{title}</h1>
      {lead && <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">{lead}</p>}
      <div className="mt-4 space-y-5 rounded-2xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800 sm:p-6">{children}</div>
      {aside}
      <div className="fixed inset-x-0 bottom-0 z-20 border-t bg-white/95 p-3 backdrop-blur dark:border-slate-700 dark:bg-slate-900/95 sm:static sm:mt-4 sm:border-0 sm:bg-transparent sm:p-0">
        <div className="mx-auto flex max-w-2xl items-center gap-3">
          <p className="min-w-0 flex-1 text-xs text-slate-500" aria-live="polite">{missing.length ? <><b className="text-slate-700 dark:text-slate-200">{missing.length === 1 ? '1 thing missing' : `${missing.length} things missing`}:</b> {missing[0]}</> : null}</p>
          <button type="button" onClick={onSave} disabled={saving || missing.length > 0}
            className="shrink-0 rounded-xl bg-brand px-5 py-3 text-sm font-semibold text-white shadow disabled:opacity-40">{saving ? 'Sending…' : saveLabel}</button>
        </div>
      </div>
    </div>
  )
}
