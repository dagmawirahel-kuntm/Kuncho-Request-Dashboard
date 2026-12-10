// Which of a vendor's accounts a payment goes to (migration 588).
//
// A bill can name the account it's paid into (expenses.vendors_bank_account,
// picked on the expense form). If that's one of the vendor's active accounts,
// it wins, with that account's bank. Otherwise the vendor's main account is
// used, as before: an old bill's copied number, or one typed by hand that
// isn't on file, doesn't override the checked account on the vendor record.

export type VendorPayRef = {
  bank_account: string | null
  bank: { account_name: string } | null
  vendor_bank_accounts?: { account_number: string; is_active: boolean; bank: { account_name: string } | null }[] | null
} | null | undefined

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')

/** The account number and bank to pay. With no vendor record, the typed number and no bank. */
export function vendorPayAccount(vendor: VendorPayRef, chosen: string | null | undefined): { number: string | null; bank: string | null } {
  if (!vendor) return { number: chosen?.trim() || null, bank: null }
  const d = digits(chosen)
  if (d) {
    const match = vendor.vendor_bank_accounts?.find(a => a.is_active && digits(a.account_number) === d)
    if (match) return { number: match.account_number, bank: match.bank?.account_name ?? null }
  }
  if (vendor.bank_account) return { number: vendor.bank_account, bank: vendor.bank?.account_name ?? null }
  return { number: chosen?.trim() || null, bank: null }
}
