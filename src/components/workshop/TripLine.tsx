import { Link } from 'react-router-dom'
import { Truck } from 'lucide-react'
import { Pill } from '@/components/record/Record'
import { tripStatus, type PieceTrip } from '@/lib/workshopPackages'

/** The trip a piece is booked on (617), and where it stands: it opens the trip. */
export function TripLine({ id, trip }: { id: string; trip: PieceTrip | undefined }) {
  const st = tripStatus(trip)
  return (
    <Link to={`/transportation/${id}/edit`} className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-semibold text-blue-700 hover:underline">
      <Truck className="h-3.5 w-3.5 shrink-0" /> {trip?.request_name?.trim() || 'Trip booked'}
      <Pill tone={st.tone}>{st.label}</Pill>
    </Link>
  )
}
