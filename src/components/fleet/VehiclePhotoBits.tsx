// Small pieces drawn on top of a vehicle photo: the driver's face, a
// sticker for the worst paper problem, and the status treatment.
import { Armchair } from 'lucide-react'
import { PAPER_LABEL, initials, type FleetPaper } from '@/lib/fleet'

/** Round badge with the driver's photo, their initials, or an empty seat. */
export function DriverBadge({ name, photoUrl, size = 48, className = '' }: {
  name: string | null
  photoUrl: string | null
  size?: number
  className?: string
}) {
  const style = { width: size, height: size }
  if (!name) {
    return (
      <span title="No dedicated driver" style={style}
        className={`flex items-center justify-center rounded-full border-2 border-dashed border-slate-300 bg-white text-slate-400 shadow-sm dark:border-slate-500 dark:bg-slate-800 ${className}`}>
        <Armchair className="h-5 w-5" />
      </span>
    )
  }
  return (
    <span title={`${name} · dedicated driver`} style={style}
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-full border-[3px] border-white bg-gradient-to-br from-slate-600 to-slate-800 text-sm font-bold text-white shadow-md dark:border-slate-800 ${className}`}>
      {photoUrl
        ? <img src={photoUrl} alt={name} className="h-full w-full object-cover" />
        : initials(name)}
    </span>
  )
}

export function PaperSticker({ paper, extra = 0, className = '' }: { paper: FleetPaper; extra?: number; className?: string }) {
  const days = Math.abs(paper.days_left ?? 0)
  const label = PAPER_LABEL[paper.kind] ?? paper.kind
  const expired = paper.state === 'expired'
  const text = expired
    ? `${label} expired ${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`}`
    : `${label} · ${days} day${days === 1 ? '' : 's'} left`
  return (
    <span
      className={`inline-block -rotate-[4deg] rounded-md px-2 py-1 text-[11px] font-bold shadow-lg ${expired ? 'bg-red-600 text-white' : 'bg-amber-400 text-[#1f1300]'} ${className}`}
      title={extra ? `${text} — and ${extra} more` : text}
    >
      {text}{extra > 0 && <span className="ml-1 opacity-80">+{extra}</span>}
    </span>
  )
}
