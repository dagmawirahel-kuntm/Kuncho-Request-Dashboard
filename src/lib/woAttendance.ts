import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useMyManagedProjects } from '@/hooks/useMyStaff'
import { addDays, isoDay } from '@/lib/labour'
import { printHtml } from '@/lib/overtimeSheets'
import { crewForSheet, siteSheetHtml } from '@/lib/siteWeekSheets'

/** The Monday of an ISO day's week. */
export const mondayOf = (iso: string) => { const d = new Date(`${iso}T00:00:00`); return addDays(iso, -((d.getDay() + 6) % 7)) }

/** Where a signed work order sheet's photo goes (the site's folder, which 609 checks). */
export const woSheetPhotoPath = (projectId: string, code: string, week: string, ext: string) =>
  `site-week-sheets/${projectId}/${code}-${week}-${Date.now()}.${ext}`

/** Who signs: the project's PM, or operations and admin for them (can_sign_wo_attendance). */
export function useCanSignWoAttendance(projectId: string) {
  const { hasRole, isOpsManager } = useAuth()
  const { projects } = useMyManagedProjects()
  return hasRole('admin', 'operations_manager') || isOpsManager || (projects ?? []).some(p => p.id === projectId)
}

/** This week's Monday, in the app's dates. */
export const thisMonday = () => mondayOf(isoDay(new Date()))

type WoForSheet = { id: string; code: string | null; title: string; project: string; pm: string | null }

/** Print site work orders' attendance sheets for a week, one page each: our staff on the crew (609). */
export async function printWoAttendance(wos: WoForSheet | WoForSheet[], week: string) {
  const list = Array.isArray(wos) ? wos : [wos]
  const pages = await Promise.all(list.map(async wo => {
    const { data, error } = await supabase.rpc('work_order_people', { p_wo: wo.id })
    if (error) throw error
    const people = ((data ?? {}) as { people?: Parameters<typeof crewForSheet>[0] }).people ?? []
    return { project: wo.project, pm: wo.pm, week, names: crewForSheet(people), job: { code: wo.code, title: wo.title } }
  }))
  return printHtml(siteSheetHtml(pages))
}
