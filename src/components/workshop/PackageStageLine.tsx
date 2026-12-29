import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Boxes } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { STAGE_LABEL, useProjectPackage, type PackageStage } from '@/lib/workshopPackages'

/**
 * On a work order: which piece of the project's work plan it is a
 * stage of (606), and the order it comes after when that one isn't done.
 * An order not on the plan yet gets a link to place it.
 */
export function PackageStageLine({ wo }: { wo: { id: string; project_id: string; work_type?: string | null; status: string; package_piece_id?: string | null; package_stage?: string | null; after_work_order_id?: string | null } }) {
  const { data: plan } = useProjectPackage(wo.project_id)
  const packageId = plan?.id
  const { data } = useQuery({
    queryKey: ['work-order', 'package-stage', wo.package_piece_id, wo.after_work_order_id],
    enabled: !!wo.package_piece_id,
    queryFn: async () => {
      const [pc, af] = await Promise.all([
        supabase.from('workshop_package_pieces').select('name').eq('id', wo.package_piece_id!).maybeSingle(),
        wo.after_work_order_id ? supabase.from('work_orders').select('id, code, status, current_progress_pct').eq('id', wo.after_work_order_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ])
      return { piece: (pc.data as { name: string } | null)?.name ?? null, after: af.data as { id: string; code: string | null; status: string; current_progress_pct: number | null } | null }
    },
  })
  if (!packageId) return null
  // The work order that takes a whole event down (615).
  if (!wo.package_piece_id && plan?.dismantle_work_order_id === wo.id) return (
    <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500">
      <Boxes className="h-3.5 w-3.5" />
      <Link to={`/work-plans/${packageId}`} className="font-medium text-slate-700 hover:text-brand hover:underline dark:text-slate-200">Dismantles the whole event</Link>
      <span>in the work plan</span>
    </p>
  )
  if (!wo.package_piece_id) {
    if (wo.status === 'cancelled' || wo.status === 'completed') return null
    return (
      <p className="mt-1 flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400">
        <Boxes className="h-3.5 w-3.5" /> Not on this project's work plan yet. <Link to={`/work-plans/${packageId}`} className="font-semibold underline">Place it</Link>
      </p>
    )
  }
  const after = data?.after
  const waiting = after && after.status !== 'completed' && after.status !== 'cancelled' && wo.status !== 'completed'
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-slate-500">
      <Boxes className="h-3.5 w-3.5" />
      <Link to={`/work-plans/${packageId}`} className="font-medium text-slate-700 hover:text-brand hover:underline dark:text-slate-200">
        {STAGE_LABEL[(wo.package_stage ?? 'fabrication') as PackageStage]} stage of {data?.piece ?? 'a piece'}
      </Link>
      <span>in the work plan</span>
      {waiting && <span className="font-semibold text-red-600">· waits for <Link to={`/work-orders/${after.id}`} className="underline">{after.code ?? 'another order'}</Link>, {after.status === 'requested' ? 'not started yet' : !Number(after.current_progress_pct ?? 0) ? 'started' : `at ${Math.round(Number(after.current_progress_pct ?? 0))}%`}</span>}
    </p>
  )
}
