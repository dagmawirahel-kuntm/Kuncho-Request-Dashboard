import { Navigate, useSearchParams } from 'react-router-dom'

// The labour pay desk (552) is part of the Pay page now: its views are the
// Pay page's tabs, under the same tab names, so old links keep working.
export default function LabourPayDeskPage() {
  const [params] = useSearchParams()
  const n = new URLSearchParams(params)
  if (!n.get('tab')) n.set('tab', 'board')
  return <Navigate to={`/labour/pay?${n.toString()}`} replace />
}
