import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useQuery } from '@tanstack/react-query'
import { addDays, isoDay } from '@/lib/labour'
import { printHtml } from '@/lib/overtimeSheets'
import { crewForSheet, siteSheetHtml } from '@/lib/siteWeekSheets'

/** The Monday of an ISO day's week. */
export const mondayOf = (iso: string) => { const d = new Date(`${iso}T00:00:00`); return addDays(iso, -((d.getDay() + 6) % 7)) }

/** Where a signed work order sheet's photo goes (the site's folder, which 609 checks). */
export const woSheetPhotoPath = (projectId: string, code: string, week: string, ext: string) =>
  `site-week-sheets/${projectId}/${code}-${week}-${Date.now()}.${ext}`

/** Who signs: the project's PM, or operations and admin for them; on a
 *  supporting department's work order, whoever runs that part, or its
 *  department head when the job owner runs it (can_sign_wo_sheet, 631). */
export function useCanSignWoAttendance(woId: string) {
  const { user } = useAuth()
  const { data = false } = useQuery({
    queryKey: ['can-sign-wo-sheet', woId, user?.id],
    enabled: !!woId && !!user,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('can_sign_wo_sheet', { p_wo: woId })
      if (error) throw error
      return !!data
    },
  })
  return data
}

/** Who signs a supporting department's work order sheet, or null on the job's own work. */
export function useWoSheetSigner(woId: string) {
  return useQuery({
    queryKey: ['wo-sheet-signer', woId],
    enabled: !!woId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('support_work_order_approver', { p_wo: woId })
      if (error) throw error
      if (!data) return null
      const { data: st } = await supabase.from('staff').select('employee_name').eq('id', data as string).maybeSingle()
      return { staffId: data as string, name: (st?.employee_name as string | undefined) ?? null }
    },
  })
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
