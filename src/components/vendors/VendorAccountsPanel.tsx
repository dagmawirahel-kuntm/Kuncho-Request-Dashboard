import { useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { useAccounts } from '@/hooks/useLookups'
import { Panel, Pill } from '@/components/record/Record'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { BankGuessHint } from '@/lib/bankGuess'
import { formatDate } from '@/lib/utils'
import {
  useVendorBankAccounts, useVendorContacts, useCanManageVendors, canVerifyVendor, VENDOR_DETAIL_KEYS,
  type VendorBankAccount, type VendorContact,
} from '@/lib/vendors'
import { Landmark, Plus, Star, ShieldCheck, ShieldAlert, Pencil, Power, Users, Phone, Mail, Trash2, Copy } from 'lucide-react'

// A vendor's bank accounts and contact people (migration 588). The primary
// account is the one on the vendor record that every payment uses by default;
// extra accounts can be picked on a bill. Each extra account is checked by
// the other department (finance ↔ procurement) like the primary is.

const input = 'w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'
const smallBtn = 'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-brand hover:text-brand dark:border-slate-600 dark:text-slate-300'

function useRefresh() {
  const qc = useQueryClient()
  return () => { for (const k of VENDOR_DETAIL_KEYS) qc.invalidateQueries({ queryKey: [k] }) }
}

// ── Bank accounts ───────────────────────────────────────────────────────────
export function VendorAccountsPanel({ vendorId, vendorName }: { vendorId: string; vendorName: string }) {
  const { data: accounts = [], isLoading } = useVendorBankAccounts(vendorId)
  const canManage = useCanManageVendors()
  const [editing, setEditing] = useState<VendorBankAccount | 'new' | null>(null)
  const [showOff, setShowOff] = useState(false)
  const active = accounts.filter(a => a.is_active)
  const off = accounts.filter(a => !a.is_active)

  return (
    <Panel title="Bank accounts" icon={Landmark} count={active.length || null} id="accounts"
      action={canManage && editing === null ? <button onClick={() => setEditing('new')} className={smallBtn}><Plus className="h-3 w-3" /> Add</button> : undefined}>
      {isLoading ? <p className="text-sm text-slate-400">Loading…</p> : (
        <div className="space-y-2">
          {active.length === 0 && editing === null && <p className="text-sm text-amber-600">No bank account on file.</p>}
          {active.map(a => editing !== 'new' && editing?.id === a.id
            ? <AccountForm key={a.id} vendorId={vendorId} vendorName={vendorName} account={a} onDone={() => setEditing(null)} />
            : <AccountRow key={a.id} a={a} canManage={canManage} onEdit={() => setEditing(a)} />)}
          {editing === 'new' && <AccountForm vendorId={vendorId} vendorName={vendorName} onDone={() => setEditing(null)} />}
          {off.length > 0 && (
            <div>
              <button onClick={() => setShowOff(s => !s)} className="text-[11px] text-slate-400 hover:text-brand">
                {showOff ? 'Hide' : 'Show'} {off.length} switched-off account{off.length > 1 ? 's' : ''}
              </button>
              {showOff && <div className="mt-2 space-y-2 opacity-70">{off.map(a => <AccountRow key={a.id} a={a} canManage={canManage} onEdit={() => setEditing(a)} />)}</div>}
            </div>
          )}
        </div>
      )}
    </Panel>
  )
}

function AccountRow({ a, canManage, onEdit }: { a: VendorBankAccount; canManage: boolean; onEdit: () => void }) {
  const { toast } = useToast()
  const { profile, role } = useAuth()
  const refresh = useRefresh()
  const [busy, setBusy] = useState(false)
  const pending = a.verification_status === 'pending_verification'
  const { data: makerRole } = useMakerRole(a.entered_by)
  // The primary account is checked through the vendor itself.
  const iCanCheck = pending && !a.is_primary && a.is_active && (a.entered_by
    ? canVerifyVendor(role, profile?.id, a.entered_by, makerRole ?? null)
    : ['finance', 'procurement_officer', 'admin'].includes(role ?? ''))

  async function run(label: string, fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(true)
    const { error } = await fn()
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(label, 'success')
    refresh()
  }

  return (
    <div className={`rounded-lg border px-3 py-2 dark:border-slate-700 ${a.is_primary && a.is_active ? 'border-brand/40 bg-brand/5' : ''}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 font-mono text-sm font-semibold text-slate-800 dark:text-slate-100">
            {a.account_number}
            <button title="Copy" onClick={() => { navigator.clipboard?.writeText(a.account_number); toast('Copied', 'success') }} className="text-slate-300 hover:text-brand"><Copy className="h-3 w-3" /></button>
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {a.bank?.account_name ?? <span className="text-amber-600">bank not set</span>}
            {a.label && ` · ${a.label}`}{a.account_holder && ` · in the name of ${a.account_holder}`}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          {a.is_primary && a.is_active && <Pill tone="blue" icon={Star}>Main</Pill>}
          {!a.is_active ? <Pill>Off</Pill> : pending
            ? <Pill tone="red" icon={ShieldAlert} title={a.is_primary ? 'Checked with the vendor’s TIN and bank details' : undefined}>Not checked</Pill>
            : <Pill tone="green" icon={ShieldCheck} title={a.verified_at ? `Checked ${formatDate(a.verified_at)}` : undefined}>Checked</Pill>}
        </div>
      </div>
      {canManage && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {iCanCheck && (
            <button disabled={busy} className="inline-flex items-center gap-1 rounded-md border border-emerald-500 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-900/20"
              onClick={() => run('Account checked', () => supabase.rpc('verify_vendor_bank_account', { p_id: a.id }))}>
              <ShieldCheck className="h-3 w-3" /> I've checked it
            </button>
          )}
          {!(a.is_primary && a.is_active) && (
            <button disabled={busy} className={smallBtn}
              onClick={() => run('Main account changed: payments now default to it', () => supabase.rpc('set_vendor_primary_account', { p_id: a.id }))}>
              <Star className="h-3 w-3" /> Make main
            </button>
          )}
          <button disabled={busy} className={smallBtn} onClick={onEdit}><Pencil className="h-3 w-3" /> Edit</button>
          {a.is_active ? (
            <button disabled={busy} className={smallBtn} onClick={() => {
              if (!window.confirm(a.is_primary
                ? 'Switch off the main account? The next account on the list becomes the main one.'
                : 'Switch off this account? It stays listed but can no longer be picked for payments.')) return
              run('Account switched off', () => supabase.from('vendor_bank_accounts').update({ is_active: false, is_primary: false }).eq('id', a.id))
            }}><Power className="h-3 w-3" /> Switch off</button>
          ) : (
            <button disabled={busy} className={smallBtn}
              onClick={() => run('Account switched back on', () => supabase.from('vendor_bank_accounts').update({ is_active: true }).eq('id', a.id))}>
              <Power className="h-3 w-3" /> Switch on
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function useMakerRole(userId: string | null) {
  return useQuery({
    queryKey: ['user-role', userId],
    enabled: !!userId,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data } = await supabase.from('user_profiles').select('role').eq('id', userId!).maybeSingle()
      return (data?.role as string | undefined) ?? null
    },
  })
}

function AccountForm({ vendorId, vendorName, account, onDone }: { vendorId: string; vendorName: string; account?: VendorBankAccount; onDone: () => void }) {
  const { toast } = useToast()
  const refresh = useRefresh()
  const { data: banks = [] } = useAccounts()
  const bankOptions = useMemo(() => (banks as { id: string; account_name: string }[]).map(b => ({ id: b.id, label: b.account_name })), [banks])
  const [number, setNumber] = useState(account?.account_number ?? '')
  const [bankId, setBankId] = useState<string | null>(account?.bank_id ?? null)
  const [label, setLabel] = useState(account?.label ?? '')
  const [holder, setHolder] = useState(account?.account_holder ?? '')
  const [busy, setBusy] = useState(false)
  const changesNumber = !!account && (number.replace(/\s/g, '') !== account.account_number || bankId !== account.bank_id)

  async function save() {
    if (!number.trim()) { toast('Give the account number', 'error'); return }
    if (!bankId) { toast('Pick the bank: payment schedules are split by bank', 'error'); return }
    setBusy(true)
    const row = { account_number: number.trim(), bank_id: bankId, label: label.trim() || null, account_holder: holder.trim() || null }
    const { error } = account
      ? await supabase.from('vendor_bank_accounts').update(row).eq('id', account.id)
      : await supabase.from('vendor_bank_accounts').insert({ ...row, vendor_id: vendorId })
    setBusy(false)
    if (error) {
      toast(error.message.includes('duplicate') ? 'This vendor already has that account' : error.message, 'error')
      return
    }
    toast(account
      ? (changesNumber ? 'Account changed: it goes to the other department to check' : 'Account updated')
      : 'Account added: the other department checks it before it’s used without a warning', 'success')
    refresh(); onDone()
  }

  return (
    <div className="space-y-2 rounded-lg border border-brand/30 bg-brand/5 p-2.5 dark:border-brand/40">
      <div className="grid grid-cols-1 gap-2">
        <label className="text-[11px] text-slate-500">Bank
          <SearchableSelect value={bankId} onChange={setBankId} options={bankOptions} placeholder="Select bank…" />
        </label>
        <label className="text-[11px] text-slate-500">Account number
          <input className={input} inputMode="numeric" value={number} onChange={e => setNumber(e.target.value)} />
          <BankGuessHint number={number} bankId={bankId} onUse={setBankId} />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px] text-slate-500">Label <span className="text-slate-400">(optional)</span>
            <input className={input} value={label} onChange={e => setLabel(e.target.value)} placeholder="e.g. Merkato shop" />
          </label>
          <label className="text-[11px] text-slate-500">In the name of <span className="text-slate-400">(if not {vendorName.split(' ')[0]})</span>
            <input className={input} value={holder} onChange={e => setHolder(e.target.value)} />
          </label>
        </div>
      </div>
      {(changesNumber || !account) && (
        <p className="text-[11px] text-sky-700 dark:text-sky-300">The other department (finance ↔ procurement) checks the number before payments to it stop showing a warning.</p>
      )}
      <div className="flex gap-2">
        <button disabled={busy} onClick={save} className="rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50">{account ? 'Save' : 'Add account'}</button>
        <button onClick={onDone} className="rounded-md border px-2.5 py-1 text-xs dark:border-slate-600">Cancel</button>
      </div>
    </div>
  )
}

// ── Contacts ────────────────────────────────────────────────────────────────
export function VendorContactsPanel({ vendorId, extra }: { vendorId: string; extra?: React.ReactNode }) {
  const { data: contacts = [], isLoading } = useVendorContacts(vendorId)
  const canManage = useCanManageVendors()
  const [editing, setEditing] = useState<VendorContact | 'new' | null>(null)

  return (
    <Panel title="Contacts" icon={Users} count={contacts.length || null} id="contacts"
      action={canManage && editing === null ? <button onClick={() => setEditing('new')} className={smallBtn}><Plus className="h-3 w-3" /> Add person</button> : undefined}>
      {isLoading ? <p className="text-sm text-slate-400">Loading…</p> : (
        <div className="space-y-2">
          {contacts.length === 0 && editing === null && <p className="text-sm text-slate-400">No contact people yet.</p>}
          {contacts.map(c => editing !== 'new' && editing?.id === c.id
            ? <ContactForm key={c.id} vendorId={vendorId} contact={c} onDone={() => setEditing(null)} />
            : <ContactRow key={c.id} c={c} canManage={canManage} onEdit={() => setEditing(c)} />)}
          {editing === 'new' && <ContactForm vendorId={vendorId} first={contacts.length === 0} onDone={() => setEditing(null)} />}
          {extra && <div className="border-t pt-2 dark:border-slate-700">{extra}</div>}
        </div>
      )}
    </Panel>
  )
}

function ContactRow({ c, canManage, onEdit }: { c: VendorContact; canManage: boolean; onEdit: () => void }) {
  const { toast } = useToast()
  const refresh = useRefresh()
  async function run(label: string, fn: () => PromiseLike<{ error: { message: string } | null }>) {
    const { error } = await fn()
    if (error) { toast(error.message, 'error'); return }
    toast(label, 'success'); refresh()
  }
  return (
    <div className="rounded-lg border px-3 py-2 dark:border-slate-700">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">{c.name}{c.role && <span className="font-normal text-slate-500"> · {c.role}</span>}</p>
          <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
            {c.phone && <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 text-brand hover:underline"><Phone className="h-3 w-3" />{c.phone}</a>}
            {c.email && <a href={`mailto:${c.email}`} className="inline-flex items-center gap-1 text-brand hover:underline"><Mail className="h-3 w-3" />{c.email}</a>}
          </div>
          {c.notes && <p className="mt-0.5 text-[11px] text-slate-400">{c.notes}</p>}
        </div>
        {c.is_primary && <Pill tone="blue" icon={Star}>Main</Pill>}
      </div>
      {canManage && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {!c.is_primary && (
            <button className={smallBtn} onClick={async () => {
              const off = await supabase.from('vendor_contacts').update({ is_primary: false }).eq('vendor_id', c.vendor_id).eq('is_primary', true)
              if (off.error) { toast(off.error.message, 'error'); return }
              run('Main contact changed', () => supabase.from('vendor_contacts').update({ is_primary: true }).eq('id', c.id))
            }}><Star className="h-3 w-3" /> Make main</button>
          )}
          <button className={smallBtn} onClick={onEdit}><Pencil className="h-3 w-3" /> Edit</button>
          <button className={smallBtn} onClick={() => window.confirm(`Remove ${c.name} from the contacts?`)
            && run('Contact removed', () => supabase.from('vendor_contacts').delete().eq('id', c.id))}>
            <Trash2 className="h-3 w-3" /> Remove
          </button>
        </div>
      )}
    </div>
  )
}

function ContactForm({ vendorId, contact, first, onDone }: { vendorId: string; contact?: VendorContact; first?: boolean; onDone: () => void }) {
  const { toast } = useToast()
  const refresh = useRefresh()
  const [f, setF] = useState({ name: contact?.name ?? '', role: contact?.role ?? '', phone: contact?.phone ?? '', email: contact?.email ?? '', notes: contact?.notes ?? '' })
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF(x => ({ ...x, [k]: e.target.value }))

  async function save() {
    if (!f.name.trim()) { toast('Give the person’s name', 'error'); return }
    setBusy(true)
    const row = {
      name: f.name.trim(), role: f.role.trim() || null, phone: f.phone.trim() || null,
      email: f.email.trim().toLowerCase() || null, notes: f.notes.trim() || null, updated_at: new Date().toISOString(),
    }
    const { error } = contact
      ? await supabase.from('vendor_contacts').update(row).eq('id', contact.id)
      : await supabase.from('vendor_contacts').insert({ ...row, vendor_id: vendorId, is_primary: !!first })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(contact ? 'Contact updated' : 'Contact added', 'success')
    refresh(); onDone()
  }

  return (
    <div className="space-y-2 rounded-lg border border-brand/30 bg-brand/5 p-2.5 dark:border-brand/40">
      <div className="grid grid-cols-2 gap-2">
        <label className="text-[11px] text-slate-500">Name<input className={input} value={f.name} onChange={set('name')} autoFocus /></label>
        <label className="text-[11px] text-slate-500">Role<input className={input} value={f.role} onChange={set('role')} placeholder="e.g. Sales, Owner, Driver" /></label>
        <label className="text-[11px] text-slate-500">Phone<input className={input} type="tel" value={f.phone} onChange={set('phone')} placeholder="09…" /></label>
        <label className="text-[11px] text-slate-500">Email<input className={input} type="email" value={f.email} onChange={set('email')} /></label>
      </div>
      <label className="block text-[11px] text-slate-500">Note<input className={input} value={f.notes} onChange={set('notes')} placeholder="e.g. Call for price quotes; Saturday mornings only" /></label>
      <div className="flex gap-2">
        <button disabled={busy} onClick={save} className="rounded-md bg-brand px-2.5 py-1 text-xs font-medium text-white disabled:opacity-50">{contact ? 'Save' : 'Add person'}</button>
        <button onClick={onDone} className="rounded-md border px-2.5 py-1 text-xs dark:border-slate-600">Cancel</button>
      </div>
    </div>
  )
}
