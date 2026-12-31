import { useState } from 'react'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'
import { WorkerPicker } from './WorkerPicker'
import type { ProjectCasual } from '@/lib/labourCandidates'

export type CasualPick = { id: string; name: string }

/** The casual (tier 2) part of a new work order's crew (640). Those already on
 *  the project join the crew when it is raised; for anyone else a labour
 *  request opens next, where their pay is agreed. */
export function CasualCrew({ projectId, here, work, picked, onChange }: {
  projectId: string | null | undefined; here: ProjectCasual[]; work?: string; picked: CasualPick[]; onChange: (p: CasualPick[]) => void
}) {
  const [more, setMore] = useState(false)
  const ids = new Set(picked.map(p => p.id))
  const hereIds = new Set(here.map(h => h.staff_id))
  const toAsk = picked.filter(p => !hereIds.has(p.id))
  const toggle = (p: CasualPick) => onChange(ids.has(p.id) ? picked.filter(x => x.id !== p.id) : [...picked, p])
  if (!projectId) return <p className="text-xs text-slate-500">Pick the project first.</p>
  return (
    <div className="space-y-2">
      {here.length ? (
        <div className="flex max-h-56 flex-wrap gap-1.5 overflow-y-auto">
          {here.map(h => {
            const on = ids.has(h.staff_id)
            return (
              <button key={h.staff_id} type="button" aria-pressed={on} onClick={() => toggle({ id: h.staff_id, name: h.name })}
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1.5 text-xs ${on ? 'border-brand bg-brand text-white' : 'text-slate-700 hover:border-brand dark:border-slate-600 dark:text-slate-200'}`}>
                {on && <Check className="h-3 w-3" />}{h.name}{h.trade && <span className={on ? 'opacity-80' : 'text-slate-500 dark:text-slate-400'}>· {h.trade.replace(/_/g, ' ')}</span>}
              </button>
            )
          })}
        </div>
      ) : <p className="text-xs text-slate-500">No casual workers on this project yet.</p>}
      <button type="button" onClick={() => setMore(m => !m)} aria-expanded={more} className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
        {more ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} Someone not on this project yet
      </button>
      {more && <WorkerPicker projectId={projectId} work={work} exclude={hereIds} picked={toAsk.map(p => p.id)} onToggle={c => toggle({ id: c.staff_id, name: c.name })} />}
      {toAsk.length > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">
          <b>{toAsk.map(p => p.name).join(', ')}</b> {toAsk.length === 1 ? 'is' : 'are'} not on this project yet. After you save, a labour request opens with {toAsk.length === 1 ? 'them' : 'them all'} on it, to agree the pay. They join the crew once it is approved.
        </p>
      )}
    </div>
  )
}
