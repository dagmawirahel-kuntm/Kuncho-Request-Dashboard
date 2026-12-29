import { useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useProjects, useStaffDirectory } from '@/hooks/useLookups'
import { workProjectOptions, type PickerProject } from '@/lib/buckets'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { fieldCls } from '@/lib/formStyles'
import { CONDITION, machineLine, refreshMaint, type MachineCondition, type MaintMachine } from '@/lib/maintenance'
import { Label, Sheet } from './MaintParts'

const save = 'inline-flex w-full items-center justify-center rounded-xl bg-brand py-3 text-sm font-semibold text-white disabled:opacity-50'

export function ConditionPicker({ value, onChange }: { value: MachineCondition | ''; onChange: (c: MachineCondition) => void }) {
  return (
    <div className="grid grid-cols-4 gap-1.5">
      {(Object.keys(CONDITION) as MachineCondition[]).map(c => (
        <button key={c} type="button" title={CONDITION[c].hint} onClick={() => onChange(c)}
          className={`rounded-lg border px-2 py-2 text-xs font-medium ${value === c ? 'border-brand bg-brand/10 text-brand' : 'text-slate-600 hover:border-slate-400 dark:border-slate-600 dark:text-slate-300'}`}>
          {CONDITION[c].label}
        </button>
      ))}
    </div>
  )
}

const subOf = (m: MaintMachine) => [m.code, machineLine(m), m.serial_number && `S/N ${m.serial_number}`].filter(Boolean).join(' · ')

/** Hand a tool to someone (the store, the technician or a manager). */
export function GiveToolSheet({ machine: m, onClose }: { machine: MaintMachine; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: people = [] } = useStaffDirectory()
  const { data: projects = [] } = useProjects()
  const [staff, setStaff] = useState<string | null>(null)
  const [project, setProject] = useState<string | null>(null)
  const [due, setDue] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const staffOptions = useMemo(() => people.map(p => ({ id: p.id, label: p.employee_name ?? '—' })), [people])
  const projectOptions = useMemo(() => workProjectOptions(projects as PickerProject[], project), [projects, project])
  async function go() {
    setSaving(true)
    const { error } = await supabase.rpc('maint_give_tool', { p_machine: m.id, p_staff: staff, p_project: project, p_due: due || null, p_note: note.trim() || null })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast(`${m.name} given to ${people.find(p => p.id === staff)?.employee_name ?? 'them'}`, 'success')
    onClose()
  }
  return (
    <Sheet title={`Give out: ${m.name}`} sub={subOf(m)} onClose={onClose}>
      <div className="space-y-3">
        {m.open_jobs > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-900/20 dark:text-amber-200">A repair is still open on this tool.</p>}
        <div><Label>Who takes it?</Label><SearchableSelect value={staff} onChange={setStaff} options={staffOptions} placeholder="Pick a person" /></div>
        {projectOptions.length > 0 && <div><Label hint="(optional)">For which project?</Label><SearchableSelect value={project} onChange={setProject} options={projectOptions} placeholder="Pick a project" /></div>}
        <label className="block"><Label hint="(optional)">Back by</Label><input type="date" value={due} onChange={e => setDue(e.target.value)} className={fieldCls} /></label>
        <label className="block"><Label hint="(charger, bits, spare battery)">What goes with it</Label><input value={note} onChange={e => setNote(e.target.value)} className={fieldCls} /></label>
        <button onClick={go} disabled={!staff || saving} className={save}>{saving ? 'Saving…' : 'Give out'}</button>
      </div>
    </Sheet>
  )
}

/** Take it back: its condition, and a repair job if something is wrong. */
export function ReturnToolSheet({ machine: m, onClose }: { machine: MaintMachine; onClose: () => void }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [condition, setCondition] = useState<MachineCondition | ''>('')
  const [broken, setBroken] = useState(false)
  const [fault, setFault] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  async function go() {
    setSaving(true)
    const { data, error } = await supabase.rpc('maint_return_tool', { p_machine: m.id, p_condition: condition, p_note: note.trim() || null, p_fault: broken ? fault.trim() : null })
    setSaving(false)
    if (error) { toast(error.message, 'error'); return }
    refreshMaint(qc)
    toast(data ? 'Returned, and a repair job was opened' : 'Returned', 'success')
    onClose()
  }
  return (
    <Sheet title={`Return: ${m.name}`} sub={`${subOf(m)} · with ${m.holder_name ?? 'someone'}`} onClose={onClose}>
      <div className="space-y-3">
        <div><Label>How did it come back?</Label><ConditionPicker value={condition} onChange={setCondition} /></div>
        <label className="flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm text-slate-700 dark:border-slate-600 dark:text-slate-200">
          <input type="checkbox" checked={broken} onChange={e => setBroken(e.target.checked)} /> Something is wrong with it
        </label>
        {broken && <label className="block"><Label hint="(opens a repair job)">What is wrong?</Label><input value={fault} onChange={e => setFault(e.target.value)} placeholder="e.g. Chuck is loose" className={fieldCls} autoFocus /></label>}
        <label className="block"><Label hint="(optional)">Note</Label><input value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Charger missing" className={fieldCls} /></label>
        <button onClick={go} disabled={!condition || (broken && !fault.trim()) || saving} className={save}>{saving ? 'Saving…' : 'Take it back'}</button>
      </div>
    </Sheet>
  )
}
