import type { ReactNode } from 'react'
import { ChevronDown, ChevronsLeftRight, ChevronsRightLeft } from 'lucide-react'

/**
 * A board column folded away. From a tablet up it is a narrow strip with the
 * column's name running down it; on a phone, where columns stack, it is a
 * one-line bar. Either way, tapping it opens the column again.
 */
export function FoldedColumn({ title, count, sub, onOpen, className = '' }: { title: string; count?: ReactNode; sub?: ReactNode; onOpen: () => void; className?: string }) {
  return (
    <button type="button" onClick={onOpen} aria-expanded={false} title={`Open ${title}`}
      className={`flex w-full shrink-0 items-center gap-2 rounded-xl border bg-white px-3 py-2.5 text-left hover:border-brand
        md:w-11 md:flex-col md:items-center md:self-stretch md:px-0 md:py-3 dark:border-slate-700 dark:bg-slate-800 ${className}`}>
      <ChevronDown className="h-4 w-4 shrink-0 text-slate-400 md:hidden" />
      <ChevronsLeftRight className="hidden h-4 w-4 shrink-0 text-slate-400 md:block" />
      {count != null && <span className="rounded-full bg-slate-100 px-2 text-xs font-semibold text-slate-600 md:order-first dark:bg-slate-700 dark:text-slate-300">{count}</span>}
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-700 md:flex-none md:[writing-mode:vertical-rl] dark:text-slate-200">{title}</span>
      {sub != null && <span className="truncate text-xs text-slate-500 md:[writing-mode:vertical-rl]">{sub}</span>}
    </button>
  )
}

/** The button in an open column's header that folds it away. */
export function FoldButton({ title, onFold }: { title: string; onFold: () => void }) {
  return (
    <button type="button" onClick={onFold} aria-expanded title={`Fold ${title}`} aria-label={`Fold ${title}`}
      className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200">
      <ChevronsRightLeft className="h-4 w-4" />
    </button>
  )
}
