import { Navigate, useParams } from 'react-router-dom'

/** A work plan's first address (/workshop/packages/:id) sends on to its new one (/work-plans/:id). */
export default function OldPackageLink() {
  const { id } = useParams()
  return <Navigate to={`/work-plans/${id ?? ''}`} replace />
}
