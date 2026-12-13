import { CONFIDENCE_CLASS, CONFIDENCE_LABEL, type Confidence } from '@/lib/confidence'

/** "Low confidence · 22 items" — how much data a number rests on. */
export function ConfidenceChip({ level, detail }: { level: Confidence; detail?: string }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${CONFIDENCE_CLASS[level]}`}>
      {CONFIDENCE_LABEL[level]}{detail ? ` · ${detail}` : ''}
    </span>
  )
}
