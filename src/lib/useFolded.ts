import { useCallback, useState } from 'react'

// Which columns of a board someone folded away, kept in this browser so the
// board opens the way they left it. Browser storage can be unavailable
// (a private window, blocked site data): then folding still works, it just
// isn't remembered.
const read = (key: string): string[] => {
  try { const v = JSON.parse(localStorage.getItem(key) ?? '[]'); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [] } catch { return [] }
}

export function useFolded(board: string) {
  const key = `kuncho.folded.${board}`
  const [folded, setFolded] = useState<Set<string>>(() => new Set(read(key)))
  const toggle = useCallback((col: string) => setFolded(prev => {
    const next = new Set(prev)
    if (next.has(col)) next.delete(col); else next.add(col)
    try { localStorage.setItem(key, JSON.stringify([...next])) } catch { /* not remembered */ }
    return next
  }), [key])
  return { isFolded: (col: string) => folded.has(col), toggle }
}
