import { useMemo } from 'react'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { useProjects } from '@/hooks/useLookups'
import { pickableForCost, type PickerProject } from '@/lib/buckets'

export interface Charge { project_id: string | null; office_errand: boolean }
const OFFICE = '__office__'

/** Which project the ride is charged to, or an office errand. */
export function ProjectOrOffice({ value, onChange }: { value: Charge; onChange: (c: Charge) => void }) {
  const { data: projects = [] } = useProjects()
  const options = useMemo(() => [
    { id: OFFICE, label: 'Office errand', sub: 'Not for one project' },
    ...(projects as PickerProject[]).filter(p => !p.is_internal && pickableForCost(p, value.project_id)).map(p => ({ id: p.id, label: p.project_name.trim() })),
  ], [projects, value.project_id])
  return <SearchableSelect value={value.office_errand ? OFFICE : value.project_id} options={options} placeholder="Pick the project"
    onChange={v => onChange(v === OFFICE ? { project_id: null, office_errand: true } : { project_id: v, office_errand: false })} />
}
