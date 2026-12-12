import { Navigate } from 'react-router-dom'
import { useIsDriver } from '@/hooks/useMyStaff'
import { LoadingRows } from '@/components/shared/LoadingRows'

// Everyone lands on their own dashboard (migration 352). What it shows
// starts from their role and assignments — the role pages it used to route
// to (ROLE_LANDING / DEPARTMENT_LANDING) are still there, reachable from
// the sidebar and from the dashboard's widgets and pinned pages.
//
// Drivers land on My Trips instead: their day is there (leaving home, the
// job they're on, fuel), and the dashboard is one tap away.
export function LandingRedirect() {
  const { isDriver, isLoading } = useIsDriver()
  if (isLoading) return <LoadingRows rows={3} className="mx-auto max-w-xl py-6" />
  return <Navigate to={isDriver ? '/my-trips' : '/home'} replace />
}
