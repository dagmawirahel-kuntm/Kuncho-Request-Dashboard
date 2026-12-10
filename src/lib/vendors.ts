import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'

// Vendor records (migration 356): the type list, one definition of what a
// vendor has been paid / is owed, bank-detail verification, look-alikes.

export const VENDOR_ADMIN_ROLES = ['admin', 'executive', 'finance', 'procurement_officer']

export function useCanManageVendors() {
  const { role } = useAuth()
  return !!role && VENDOR_ADMIN_ROLES.includes(role)
}

/** Maker-checker: whoever entered the change can't verify it, and the
 * checker must be from the other department (finance ↔ procurement; admin
 * counts as either). Mirrors verify_vendor_record(). */
export function canVerifyVendor(myRole: string | null | undefined, myId: string | null | undefined, enteredBy: string | null, enteredByRole: string | null) {
  if (!myRole || !myId || !enteredBy || myId === enteredBy) return false
  const fin = (r: string | null) => r === 'finance' || r === 'admin'
  const proc = (r: string | null) => r === 'procurement_officer' || r === 'admin'
  return (fin(enteredByRole) && proc(myRole)) || (proc(enteredByRole) && fin(myRole))
}

export interface VendorType {
  code: string; hint: string; gives_vat_receipt: boolean; sort_order: number
  /** Who the party is (migration 587). */
  party: Party | null
  /** For businesses: the tax receipt they give. */
  receipt: Receipt | null
}

export type Party = 'business' | 'service' | 'contractor' | 'labour' | 'person' | 'foreign' | 'facilitation' | 'government' | 'staff' | 'store' | 'refund' | 'other'
export type Receipt = 'vat' | 'tot' | 'none' | 'unknown'

/** The first question on the type picker, in the order it's asked. */
export const PARTY: { value: Party; label: string; hint: string }[] = [
  { value: 'business', label: 'Business', hint: 'Sells us goods or services and bills us' },
  { value: 'service', label: 'Service provider', hint: 'Repairs, installation, rentals' },
  { value: 'contractor', label: 'Contractor', hint: 'Takes on part of a project' },
  { value: 'labour', label: 'Labour broker', hint: 'Supplies workers' },
  { value: 'person', label: 'Individual', hint: 'A person, not a business' },
  { value: 'foreign', label: 'Foreign supplier', hint: 'Outside Ethiopia' },
  { value: 'facilitation', label: 'Receipt facilitator', hint: 'Handles receipts or clearance' },
  { value: 'government', label: 'Government', hint: 'Tax, fees, permits' },
  { value: 'staff', label: 'Staff', hint: 'One of our own staff' },
  { value: 'store', label: 'Our store', hint: 'Used to move stock' },
  { value: 'refund', label: 'Refund', hint: 'Someone we pay back' },
  { value: 'other', label: 'Other', hint: '' },
]
export const PARTY_LABEL = Object.fromEntries(PARTY.map(p => [p.value, p.label])) as Record<Party, string>

/** The second question, for businesses. */
export const RECEIPT: { value: Receipt; label: string; short: string }[] = [
  { value: 'vat', label: 'VAT receipt', short: 'VAT' },
  { value: 'tot', label: 'TOT receipt', short: 'TOT' },
  { value: 'none', label: 'No receipt', short: 'No receipt' },
  { value: 'unknown', label: 'Not checked yet', short: 'Receipt?' },
]
export const RECEIPT_LABEL = Object.fromEntries(RECEIPT.map(r => [r.value, r.label])) as Record<Receipt, string>

export function useVendorTypes() {
  return useQuery({
    queryKey: ['vendor-types'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vendor_types').select('code, hint, gives_vat_receipt, sort_order, party, receipt').eq('active', true).order('sort_order')
      if (error) throw error
      return (data ?? []) as VendorType[]
    },
  })
}

export interface VendorMoney {
  vendor_id: string
  paid: number
  sent_awaiting_bank: number
  advances_open: number
  owed: number
  awaiting_approval: number
  committed: number
  credit_left: number
  expense_count: number
  po_count: number
  last_used_on: string | null
  first_expense_on: string | null
}

const num = (r: Record<string, unknown>): VendorMoney => ({
  vendor_id: String(r.vendor_id),
  paid: Number(r.paid ?? 0), sent_awaiting_bank: Number(r.sent_awaiting_bank ?? 0), advances_open: Number(r.advances_open ?? 0),
  owed: Number(r.owed ?? 0), awaiting_approval: Number(r.awaiting_approval ?? 0), committed: Number(r.committed ?? 0),
  credit_left: Number(r.credit_left ?? 0), expense_count: Number(r.expense_count ?? 0), po_count: Number(r.po_count ?? 0),
  last_used_on: (r.last_used_on as string) ?? null, first_expense_on: (r.first_expense_on as string) ?? null,
})

export function useVendorMoneyMap() {
  return useQuery({
    queryKey: ['vendor-money'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_vendor_money').select('*')
      if (error) throw error
      return new Map((data ?? []).map(r => [String(r.vendor_id), num(r)]))
    },
  })
}

export function useVendorMoney(vendorId: string | undefined) {
  return useQuery({
    queryKey: ['vendor-money', vendorId],
    enabled: !!vendorId,
    queryFn: async () => {
      const { data, error } = await supabase.from('v_vendor_money').select('*').eq('vendor_id', vendorId!).maybeSingle()
      if (error) throw error
      return data ? num(data) : null
    },
  })
}

/** Vendors whose TIN or bank details were entered or changed and not yet
 * checked by the other department — flagged wherever money is sent. */
export function useUnverifiedVendorIds() {
  return useQuery({
    queryKey: ['unverified-vendor-ids'],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vendors').select('id').eq('verification_status', 'pending_verification')
      if (error) throw error
      return new Set((data ?? []).map(r => r.id as string))
    },
  })
}

export interface VendorChange { field: 'tin' | 'bank_account' | 'bank'; old: string | null; new: string | null; at: string }
export interface VerificationRow {
  id: string
  vendor_name: string
  vendor_type: string | null
  tin: string | null
  bank_account: string | null
  bank_id: string | null
  bank_name: string | null
  entered_by: string | null
  entered_by_name: string | null
  entered_by_role: string | null
  entered_at: string | null
  changes: VendorChange[]
  paid: number
  owed: number
  awaiting_approval: number
  paid_since_change: number
}

export function useVerificationQueue() {
  return useQuery({
    queryKey: ['vendor-verification-queue'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_vendor_verification_queue').select('*').order('entered_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as VerificationRow[]
    },
  })
}

export const CHANGE_LABEL: Record<VendorChange['field'], string> = { tin: 'TIN', bank_account: 'Account number', bank: 'Bank' }

export interface VendorMatch { id: string; vendor_name: string; active: boolean; reasons: string[]; name_score: number }

export const MATCH_REASON: Record<string, string> = {
  same_bank_account: 'same bank account',
  same_tin: 'same TIN',
  same_name: 'same name',
  similar_name: 'similar name',
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const h = setTimeout(() => setV(value), ms)
    return () => clearTimeout(h)
  }, [value, ms])
  return v
}

/** Existing vendors that look like the one being entered. */
export function useVendorMatches(name: string, tin: string, bankAccount: string, excludeId?: string) {
  const args = useDebounced({ name: name.trim(), tin: tin.trim(), acct: bankAccount.trim() }, 350)
  return useQuery({
    queryKey: ['vendor-matches', args, excludeId],
    enabled: args.name.length >= 3 || args.tin.length >= 6 || args.acct.length >= 6,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('find_vendor_matches', {
        p_name: args.name, p_tin: args.tin || null, p_bank_account: args.acct || null, p_exclude: excludeId ?? null,
      })
      if (error) throw error
      return (data ?? []) as VendorMatch[]
    },
  })
}

// ── Categories (migration 587): a managed list in groups ─────────────────
export interface CategoryGroup { code: string; label: string; kind: 'goods' | 'services' | 'other'; section: string | null; hint: string | null; sort_order: number }
export interface VendorCategory { name: string; group_code: string; hint: string | null; sort_order: number; active: boolean }

export const GROUP_KIND_LABEL: Record<CategoryGroup['kind'], string> = { goods: 'Materials & goods', services: 'Services', other: 'Other' }

export function useVendorCategoryList() {
  const q = useQuery({
    queryKey: ['vendor-categories'],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const [g, c] = await Promise.all([
        supabase.from('vendor_category_groups').select('*').order('sort_order'),
        supabase.from('vendor_categories').select('name, group_code, hint, sort_order, active').order('sort_order'),
      ])
      if (g.error) throw g.error
      if (c.error) throw c.error
      return { groups: (g.data ?? []) as CategoryGroup[], categories: (c.data ?? []) as VendorCategory[] }
    },
  })
  return useMemo(() => {
    const groups = q.data?.groups ?? []
    const categories = q.data?.categories ?? []
    const groupByCode = new Map(groups.map(g => [g.code, g]))
    const groupOfCategory = new Map(categories.map(c => [c.name, groupByCode.get(c.group_code) ?? null]))
    const inGroup = (code: string) => categories.filter(c => c.group_code === code)
    return {
      ...q, groups, categories, inGroup,
      groupOf: (category: string | null | undefined) => (category ? groupOfCategory.get(category) ?? null : null),
      group: (code: string | null | undefined) => (code ? groupByCode.get(code) ?? null : null),
    }
  }, [q])
}

// ── Bank accounts and contacts (migration 588) ───────────────────────────
export interface VendorBankAccount {
  id: string; vendor_id: string; bank_id: string | null; account_number: string; account_holder: string | null
  label: string | null; is_primary: boolean; is_active: boolean; notes: string | null
  verification_status: 'pending_verification' | 'verified'; entered_by: string | null; entered_at: string | null
  verified_by: string | null; verified_at: string | null; created_at: string
  bank: { account_name: string } | null
}

export function useVendorBankAccounts(vendorId: string | null | undefined) {
  return useQuery({
    queryKey: ['vendor-bank-accounts', vendorId],
    enabled: !!vendorId,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vendor_bank_accounts')
        .select('*, bank:accounts!vendor_bank_accounts_bank_id_fkey(account_name)')
        .eq('vendor_id', vendorId!)
        .order('is_primary', { ascending: false }).order('is_active', { ascending: false }).order('created_at')
      if (error) throw error
      return (data ?? []) as VendorBankAccount[]
    },
  })
}

export interface VendorContact {
  id: string; vendor_id: string; name: string; role: string | null; phone: string | null; email: string | null
  is_primary: boolean; notes: string | null; created_at: string
}

export function useVendorContacts(vendorId: string | null | undefined) {
  return useQuery({
    queryKey: ['vendor-contacts', vendorId],
    enabled: !!vendorId,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vendor_contacts').select('*').eq('vendor_id', vendorId!)
        .order('is_primary', { ascending: false }).order('created_at')
      if (error) throw error
      return (data ?? []) as VendorContact[]
    },
  })
}

export interface AccountCheckRow {
  id: string; vendor_id: string; vendor_name: string; account_number: string; bank_id: string | null; bank_name: string | null
  label: string | null; account_holder: string | null; entered_by: string | null; entered_by_name: string | null
  entered_by_role: string | null; entered_at: string | null; times_paid: number
}

/** Extra (non-primary) accounts waiting for the other department's check. */
export function useAccountChecks() {
  return useQuery({
    queryKey: ['vendor-account-checks'],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_vendor_account_checks').select('*').order('entered_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as AccountCheckRow[]
    },
  })
}

/** Everything that shows vendor accounts or contacts. */
export const VENDOR_DETAIL_KEYS = ['vendors', 'vendors-lookup', 'vendor', 'vendor-money', 'unverified-vendor-ids', 'vendor-verification-queue',
  'vendor-missing-details', 'vendor-bank-accounts', 'vendor-contacts', 'vendor-account-checks', 'vendor-category-suggestions']
