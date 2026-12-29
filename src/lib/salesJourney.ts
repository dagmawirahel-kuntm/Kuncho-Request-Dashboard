import type { DealNature, JobDepartmentCode, OpportunitySource, OpportunityStage, WonProof } from '@/types/database'

/** A deal's stages, in order (migration 630; 330 had seven). */
export const STAGES: { value: OpportunityStage; label: string; cls: string; hint: string }[] = [
  { value: 'enquiry',      label: 'Enquiry',          cls: 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300', hint: 'Who asked, for what, and which department leads it' },
  { value: 'design_quote', label: 'Design and quote', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300', hint: 'Brief, site visit, design and the proforma' },
  { value: 'quote_sent',   label: 'Quote sent',       cls: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300', hint: 'Follow-ups and revisions until the client says yes' },
  { value: 'won',          label: 'Won',              cls: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300', hint: 'Proof is in: client PO, signed contract or advance' },
  { value: 'handed_over',  label: 'Handed over',      cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300', hint: 'The job owner has the project and work has started' },
  { value: 'lost',         label: 'Lost',             cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300', hint: 'With the reason' },
]

/** The seven stages before 630, and the stage each now reads as. */
export const LEGACY_STAGE: Partial<Record<OpportunityStage, OpportunityStage>> = {
  lead: 'enquiry', qualified: 'enquiry', site_visit: 'design_quote', quoted: 'quote_sent', negotiating: 'quote_sent',
}
/** A deal's stage under its current name. */
export function dealStage(stage: OpportunityStage | string | null | undefined): OpportunityStage {
  const s = (stage ?? 'enquiry') as OpportunityStage
  return LEGACY_STAGE[s] ?? s
}
export const isWon = (stage: OpportunityStage | string | null | undefined) => ['won', 'handed_over'].includes(dealStage(stage))

const BY_NEW = Object.fromEntries(STAGES.map(s => [s.value, s])) as Record<string, (typeof STAGES)[number]>
/** Looks up any stage, old names included (they show under their new name). */
export const STAGE_BY_VALUE = new Proxy({} as Record<OpportunityStage, (typeof STAGES)[number]>, {
  get: (_t, k: string) => BY_NEW[dealStage(k)],
})
/** The open stages, as shown on the board. */
export const DEAL_OPEN_STAGES: OpportunityStage[] = ['enquiry', 'design_quote', 'quote_sent']
/** Stage values still in play, old names included, for queries and filters. */
export const OPEN_STAGES: OpportunityStage[] = [...DEAL_OPEN_STAGES, 'lead', 'qualified', 'site_visit', 'quoted', 'negotiating']

/** What kind of job it is, picked at Enquiry: it names the lead department. */
export const NATURES: { value: DealNature; label: string; dept: JobDepartmentCode }[] = [
  { value: 'event',             label: 'Event, meeting, conference or exhibition', dept: 'mice' },
  { value: 'interior_fitout',   label: 'Interior fit-out',                         dept: 'interiors' },
  { value: 'residential_build', label: 'Residential build',                        dept: 'projects' },
  { value: 'corporate_build',   label: 'Corporate build',                          dept: 'projects' },
  { value: 'workshop_piece',    label: 'Pieces made in the workshop to order',      dept: 'workshop' },
  { value: 'leather_goods',     label: 'Leather goods',                            dept: 'leather' },
]
export const NATURE_LABEL = Object.fromEntries(NATURES.map(n => [n.value, n.label])) as Record<DealNature, string>

/** The five questions, in order: the first yes picks the lead department. */
export const DEPARTMENT_GUIDE: { q: string; eg: string; dept: JobDepartmentCode }[] = [
  { q: 'Does it have an event date, and does it come down afterwards?', eg: 'Meetings, conferences, exhibitions, booths, stages', dept: 'mice' },
  { q: 'Is it leather goods?', eg: 'Made in the leather workshop', dept: 'leather' },
  { q: 'Is it pieces made in the workshop and delivered, with little site work?', eg: 'Signage, letter cut-outs, displays, kiosks, gifts', dept: 'workshop' },
  { q: 'Does it include civil or wet work?', eg: 'Chiseling, masonry, concrete, plaster, screed, tiling, waterproofing, plumbing', dept: 'projects' },
  { q: 'Otherwise it is fit-out and finishing', eg: 'Ceilings, partitions, floor finish, joinery, kitchens, shop fit-outs', dept: 'interiors' },
]

/** What proves a win (any one is enough). */
export const PROOFS: { value: WonProof; label: string }[] = [
  { value: 'client_po',       label: 'Client PO' },
  { value: 'signed_contract', label: 'Signed contract' },
  { value: 'advance_paid',    label: 'Advance paid' },
  { value: 'proof_to_follow', label: 'Proof to follow (executives only)' },
]
export const PROOF_LABEL = Object.fromEntries(PROOFS.map(p => [p.value, p.label])) as Record<WonProof, string>

export const SOURCES: { value: OpportunitySource; label: string }[] = [
  { value: 'word_of_mouth', label: 'Word of mouth' },
  { value: 'associate',     label: 'Business associate' },
  { value: 'repeat_client', label: 'Repeat client' },
  { value: 'tender',        label: 'Tender' },
  { value: 'other',         label: 'Other' },
]
export const SOURCE_LABEL = Object.fromEntries(SOURCES.map(s => [s.value, s.label])) as Record<OpportunitySource, string>

/** The usual contract payment plan: advance, progress, final. */
export const DEFAULT_PLAN = { advance: 30, progress: 60, final: 10 }
