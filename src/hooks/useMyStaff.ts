import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import type { Staff } from '@/types/database'

// Resolve the logged-in auth user to their `staff` record — same
// explicit-link-else-email-match pattern already used independently in
// MyLeavePage and MyRequestsDashboardPage, extracted here so the new
// role-based views (and anything else that needs "my own staff row")
// share one implementation instead of a third copy drifting from the
// other two.
export function useMyStaffId() {
  const { user } = useAuth()
  return useQuery({
    queryKey: ['my-staff-record', user?.id],
    queryFn: async () => {
      const email = user!.email?.toLowerCase() ?? ''
      const orFilter = email ? `user_id.eq.${user!.id},email.ilike.${email}` : `user_id.eq.${user!.id}`
      const { data } = await supabase.from('staff').select('*').or(orFilter).limit(5)
      if (!data || data.length === 0) return null
      const linked = data.find(r => r.user_id === user!.id)
      const byEmail = data.find(r => (r.email ?? '').toLowerCase() === email)
      return (linked ?? byEmail ?? data[0]) as Staff
    },
    enabled: !!user,
    staleTime: 300000,
  })
}

// A driver is anyone whose staff record is a Driver (the role a vehicle's
// dedicated driver must have). They land on My Trips, whatever their login
// role. isLoading lets the landing redirect wait instead of guessing.
export function useIsDriver(): { isDriver: boolean; isLoading: boolean } {
  const { data: staff, isLoading } = useMyStaffId()
  return { isDriver: (staff?.role ?? '').trim().toLowerCase() === 'driver', isLoading }
}

// Resolves the logged-in user's department NAME via their staff row's
// department_id — used for department-primary landing-page routing
// (LandingRedirect) since role alone doesn't identify a department for
// roles like 'executive' that aren't tied to one specific department.
// `department` is null once resolved for a user with no linked staff
// row, or a staff row with no department_id set (the "unassigned"
// case) — `isLoading` distinguishes that genuine null from "still
// resolving," so callers don't act on a null department prematurely.
export function useMyDepartment(): { department: string | null; isLoading: boolean } {
  const staffQuery = useMyStaffId()
  const departmentId = staffQuery.data?.department_id ?? null
  const deptQuery = useQuery({
    queryKey: ['my-department', departmentId],
    queryFn: async () => {
      const { data, error } = await supabase.from('departments').select('name').eq('id', departmentId!).single()
      if (error) throw error
      return data.name as string
    },
    enabled: !!departmentId,
    staleTime: 300000,
  })
  const isLoading = staffQuery.isLoading || (!!departmentId && deptQuery.isLoading)
  return { department: deptQuery.data ?? null, isLoading }
}

// Derived, not a stored permission — the same shape as
// useIsWorkshopLead below, for project management. Being named on
// projects.project_manager_id is what confers PM access, whatever the
// login role, so someone whose role is finance still gets their own
// projects here without giving up any finance access. Widens and
// narrows automatically as assignments change.
//
// Returns the projects themselves, not just a flag: every caller
// (route guard, sidebar entry, the order form's project picker) needs
// either the count or the list, and one query serves all three.
//
// The operations manager (role or badge) runs every project (migration
// 447): every project is theirs here, the way manages_project() says yes
// to them in the database. everyProject tells a caller that this is the
// whole list, not a set of assignments.
export function useMyManagedProjects() {
  const { isOpsManager } = useAuth()
  const { data: staff, isLoading: staffLoading } = useMyStaffId()
  const staffId = staff?.id
  const query = useQuery({
    queryKey: ['my-managed-projects', isOpsManager ? 'every' : staffId],
    queryFn: async () => {
      let q = supabase.from('projects').select('id,project_name,costing_closed_at').order('project_name')
      if (!isOpsManager) q = q.eq('project_manager_id', staffId!)
      const { data, error } = await q
      if (error) throw error
      return (data ?? []) as { id: string; project_name: string; costing_closed_at: string | null }[]
    },
    enabled: isOpsManager || !!staffId,
    staleTime: 300000,
  })
  // Closed projects leave every list; having managed one still counts below.
  const open = useMemo(() => (query.data ?? []).filter(p => !p.costing_closed_at), [query.data])
  return {
    projects: open,
    managesAny: (query.data?.length ?? 0) > 0,
    everyProject: isOpsManager,
    // A caller gating access must not act on "no projects" before the
    // staff row has even resolved, or it redirects a real PM away.
    isLoading: isOpsManager ? query.isLoading : staffLoading || (!!staffId && query.isLoading),
  }
}

// Derived, not a stored permission (spec §0.2): true whenever the
// resolved staff id currently appears as assigned_lead_staff_id on any
// open (not completed/cancelled) workshop work order. Widens or
// narrows automatically as work_orders.assigned_lead_staff_id changes
// — nothing here is a persisted grant.
// Leads an open stage on a work plan (606): a work order on a piece, or the
// one dismantling an event, with this person as its lead. Shows them My
// Stages, their phone view of the work they lead.
export function useLeadsPlanStage() {
  const { data: staff } = useMyStaffId()
  const staffId = staff?.id
  const query = useQuery({
    queryKey: ['leads-plan-stage', staffId],
    queryFn: async () => {
      const { count, error } = await supabase
        .from('work_orders')
        .select('id', { count: 'exact', head: true })
        .eq('assigned_lead_staff_id', staffId!)
        .not('package_stage', 'is', null)
        .not('status', 'in', '(completed,cancelled)')
      if (error) throw error
      return (count ?? 0) > 0
    },
    enabled: !!staffId,
    staleTime: 60000,
  })
  return query.data ?? false
}

export function useIsWorkshopLead() {
  const { data: staff } = useMyStaffId()
  const staffId = staff?.id
  const query = useQuery({
    queryKey: ['is-workshop-lead', staffId],
    queryFn: async () => {
      const { count, error } = await supabase
        .from('work_orders')
        .select('id', { count: 'exact', head: true })
        .eq('work_type', 'workshop')
        .eq('assigned_lead_staff_id', staffId!)
        .not('status', 'in', '(completed,cancelled)')
      if (error) throw error
      return (count ?? 0) > 0
    },
    enabled: !!staffId,
    staleTime: 60000,
  })
  return query.data ?? false
}

// A site foreman is defined per-assignment: an active staff_assignments row
// with role='Site Foreman' on a project, OR a staff row whose primary role
// is 'site_foreman' with any active project assignment. Mirrors the DB
// helper is_site_foreman_for_project so the sidebar/pickers match RLS.
export function useMySiteForemanProjects() {
  const { data: staff, isLoading: staffLoading } = useMyStaffId()
  const staffId = staff?.id
  const staffIsForeman = staff?.role?.toLowerCase() === 'site_foreman'
  const query = useQuery({
    queryKey: ['my-site-foreman-projects', staffId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('staff_assignments')
        .select('role, project_id, projects(id, project_name, costing_closed_at)')
        .eq('staff_id', staffId!)
        .eq('active', true)
        .not('project_id', 'is', null)
      if (error) throw error
      // Keep an assignment either because the staff row identifies as
      // site_foreman OR because THIS assignment's role does. Matches the
      // widened DB helper.
      return (data ?? [])
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .filter((r: any) => {
          if (staffIsForeman) return true
          const role = (r.role ?? '').toLowerCase().replace(/\s+/g, '_')
          return role === 'site_foreman'
        })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((r: any) => r.projects).filter((p: any) => p && !p.costing_closed_at) as { id: string; project_name: string }[]
    },
    // Fetch as soon as we have a staff row. Filtering happens client-side
    // (matches the DB helper's OR condition without another round-trip).
    enabled: !!staffId,
    staleTime: 300000,
  })
  return {
    isForeman: staffIsForeman || (query.data?.length ?? 0) > 0,
    projects: query.data ?? [],
    hasAny: (query.data?.length ?? 0) > 0,
    isLoading: staffLoading || (!!staffId && query.isLoading),
  }
}

// The projects a person works on (migration 388): an active assignment, or
// an open work order they lead or are on the crew of. A technician raises
// purchase requests for these and no others.
export function useMyWorkProjects(enabled = true) {
  const { user } = useAuth()
  const query = useQuery({
    queryKey: ['my-work-projects', user?.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('my_work_projects')
      if (error) throw error
      return (data ?? []) as { id: string; project_name: string }[]
    },
    enabled: !!user && enabled,
    staleTime: 60000,
  })
  return { projects: query.data ?? [], isLoading: query.isLoading }
}
