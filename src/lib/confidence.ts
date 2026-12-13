/**
 * How much data a market number rests on, said in one word. Every headline
 * number on Market Trends carries one so a reading from 22 items isn't
 * trusted like one from 90.
 */
export type Confidence = 'high' | 'medium' | 'low'

/** n: how many items (or prices) the number rests on. */
export function confidenceOf(n: number, high: number, medium: number): Confidence {
  return n >= high ? 'high' : n >= medium ? 'medium' : 'low'
}

/** The index: an average over items, so it needs plenty of them. */
export const indexConfidence = (items: number) => confidenceOf(items, 50, 30)

export const CONFIDENCE_LABEL: Record<Confidence, string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
}

export const CONFIDENCE_CLASS: Record<Confidence, string> = {
  high: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300',
  medium: 'bg-slate-100 text-slate-700 dark:bg-slate-700 dark:text-slate-200',
  low: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
}
