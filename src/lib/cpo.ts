import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { isWallet, type BankAccountLine } from '@/lib/documentTheme'
import type { BankLetter } from '@/lib/documents/bankLetter'
import type { CpoBond } from '@/types/database'

// CPOs asked for as payment requests (635). The bank issues one against our
// money, the client holds it as a guarantee, and it comes back. So its project
// is on the CPO, never on the expense: it is not a cost of the project.

export type CpoPurpose = 'retention' | 'bid' | 'performance' | 'advance' | 'other'

export const CPO_PURPOSES: [CpoPurpose, string][] = [
  ['retention', 'Retention'], ['performance', 'Performance'], ['advance', 'Advance payment'], ['bid', 'Bid security'], ['other', 'Other'],
]
export const purposeLabel = (p: string | null | undefined) => CPO_PURPOSES.find(([k]) => k === p)?.[1] ?? null
export const PURPOSE_HINT: Record<CpoPurpose, string> = {
  retention: 'The client keeps the CPO and pays us in full, instead of holding back part of our money.',
  performance: 'Shows the client we will finish the work.',
  advance: 'The client keeps it until the advance they paid us is worked off.',
  bid: 'Goes in with a tender and comes back when the tender is decided.',
  other: 'Any other guarantee a client asks for.',
}

type Tone = 'slate' | 'amber' | 'blue' | 'green' | 'red'
export function cpoState(b: Pick<CpoBond, 'bond_status' | 'due_back'>, today: string): { label: string; tone: Tone; late: boolean } {
  switch ((b.bond_status ?? '').toLowerCase()) {
    case 'requested': return { label: 'Asked for', tone: 'amber', late: false }
    case 'active': {
      const late = !!b.due_back && b.due_back < today
      return { label: late ? 'Due back' : 'With the client', tone: late ? 'red' : 'blue', late }
    }
    case 'released': return { label: 'Came back', tone: 'green', late: false }
    case 'cancelled': return { label: 'Cancelled', tone: 'slate', late: false }
    default: return { label: b.bond_status || 'No status', tone: 'slate', late: false }
  }
}

/** Our money is with someone: not still being asked for, and not back. Older CPOs carry other words ("Deposited"). */
export const isOut = (b: { bond_status: string | null }) => !['requested', 'released', 'closed', 'cancelled'].includes((b.bond_status ?? '').toLowerCase())

export interface CpoContract {
  id: string; contract_no: string | null; client_name: string | null; contract_value: number | null; signed_date: string | null
  completion_date: string | null; retention_percent: number | null; defects_period_months: number | null
}
export function useCpoContracts(projectId: string | null) {
  return useQuery({
    queryKey: ['cpo-contracts', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('cpo_contracts', { p_project: projectId! })
      if (error) throw error
      const n = (v: unknown) => (v == null ? null : Number(v))
      return ((data ?? []) as CpoContract[]).map(c => ({ ...c, contract_value: n(c.contract_value), retention_percent: n(c.retention_percent), defects_period_months: n(c.defects_period_months) }))
    },
  })
}

/** Who a CPO for this project goes to: the project's own client (639). */
export function useCpoProjectClient(projectId: string | null) {
  return useQuery({
    queryKey: ['cpo-project-client', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('cpo_project_client', { p_project: projectId! })
      if (error) throw error
      return (data ?? null) as string | null
    },
  })
}

export const sameName = (a: string | null | undefined, b: string | null | undefined) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase()

export function useProjectCpos(projectId: string) {
  return useQuery({
    queryKey: ['cpo-bonds', 'project', projectId],
    queryFn: async () => {
      const { data, error } = await supabase.from('cpo_bonds').select('*').eq('project_id', projectId).order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as CpoBond[]
    },
  })
}

export function useCpo(bondId: string | null) {
  return useQuery({
    queryKey: ['cpo-bond', bondId],
    enabled: !!bondId,
    queryFn: async () => {
      const { data, error } = await supabase.from('cpo_bonds').select('*').eq('id', bondId!).maybeSingle()
      if (error) throw error
      return data as CpoBond | null
    },
  })
}

/** Our own bank accounts from the company profile: they carry the branch the letter goes to. */
export const bankAccounts = (all: BankAccountLine[] | null | undefined) => (all ?? []).filter(a => !isWallet(a) && a.account_number)
export const accountKey = (n: string | null | undefined) => (n ?? '').replace(/\s/g, '') || null

export function letterOf(b: CpoBond, x: { draft: boolean; date: string | Date }): BankLetter {
  return {
    letterNo: b.letter_no ?? null, date: x.date, draft: x.draft, purpose: (b.purpose as CpoPurpose | null) ?? 'other', project: b.project,
    beneficiary: b.beneficiary ?? null, amount: b.total_bond_amount == null ? null : Number(b.total_bond_amount),
    contractRef: b.contract_ref ?? null, contractDate: b.contract_date ?? null,
    basisAmount: b.basis_amount == null ? null : Number(b.basis_amount), percent: b.percent == null ? null : Number(b.percent),
    neededBy: b.needed_by ?? null, dueBack: b.due_back ?? null, bankName: b.bank_name ?? null, bankBranch: b.bank_branch ?? null,
    accountNo: b.bank_account_no ?? null, collectorName: b.collector_name ?? null, collectorIdNo: b.collector_id_no ?? null,
    note: b.letter_note ?? null, enclosures: b.enclosures ?? null,
  }
}
