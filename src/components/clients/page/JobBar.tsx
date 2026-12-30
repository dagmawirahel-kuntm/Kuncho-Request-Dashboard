import { BAR } from '@/lib/clientTable'
import type { ClientJob } from '@/lib/clientPage'

/** Received, said paid and owed, out of what the job is worth. The rest is not billed yet. */
export function JobBar({ job: j }: { job: ClientJob }) {
  const whole = Math.max(j.value, j.billed)
  if (whole <= 0) return null
  const w = (n: number) => ({ width: `${(n / whole) * 100}%` })
  return (
    <div aria-hidden className="my-1.5 flex h-2.5 gap-0.5 overflow-hidden rounded-sm bg-slate-200 dark:bg-slate-700">
      {j.received > 0 && <i className={BAR.received} style={w(j.received)} />}
      {j.said > 0 && <i className={BAR.said} style={w(j.said)} />}
      {j.owed > 0 && <i className={BAR.owed} style={w(j.owed)} />}
    </div>
  )
}
