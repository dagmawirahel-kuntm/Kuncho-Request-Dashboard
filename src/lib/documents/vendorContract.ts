import { formatDate } from '@/lib/utils'
import { amountInWords } from '@/lib/amountInWords'
import { companyAddress, companyName, docProfile } from '@/lib/documentTheme'
import type { ContractSpec } from '@/lib/documents/contractLayout'

export type VendorContractFields = {
  contractRef: string; contractDate: string; kunchoRep: string; kunchoTitle: string
  vendorName: string; vendorTin: string; vendorAddress: string; vendorPhone: string; contactPerson: string
  scope: string; contractValue: string; paymentTerms: string; startDate: string; endDate: string; noticeDays: string
  specialConditions: string; bundleCode: string; linkedExpenses?: string
}

const dateOrNull = (d: string) => (d ? formatDate(d) : null)

// The vendor agreement as a ContractSpec (contractLayout.ts): the same page
// as the client contract, from the other side of the table. The internal
// "high value" flag stays on this screen, not on the vendor's copy.
export function vendorContractSpec(f: VendorContractFields): ContractSpec {
  const profile = docProfile()
  const val = parseFloat(f.contractValue) || 0
  const special = f.specialConditions.trim()
  const notice = parseInt(f.noticeDays, 10)
  const ourRef = [f.bundleCode && `Purchase order ${f.bundleCode}`, f.linkedExpenses && `Expenses ${f.linkedExpenses}`].filter(Boolean).join(' · ')
  return {
    title: 'Service / Procurement Agreement',
    titleAm: 'የአገልግሎት / የግዢ ስምምነት',
    number: f.contractRef || null,
    date: dateOrNull(f.contractDate),
    gradient: 'vendorContract',
    parties: [
      {
        role: 'Party A — Client', name: companyName(), address: companyAddress(), tin: profile.tin, phone: profile.phone, email: profile.email,
        signatory: f.kunchoRep || null, signatoryTitle: f.kunchoTitle || null,
      },
      {
        role: 'Party B — Vendor / Contractor', name: f.vendorName, address: f.vendorAddress, tin: f.vendorTin, phone: f.vendorPhone,
        signatory: f.contactPerson || null,
      },
    ],
    intro: `This Service / Procurement Agreement (the "Agreement") is made ${f.contractDate ? `on ${formatDate(f.contractDate)}` : 'as of the date of signing'} between ${companyName()} ("Party A", the Client) and ${f.vendorName || 'the Vendor / Contractor'} ("Party B", the Vendor / Contractor).`,
    keyTerms: [
      { label: 'Scope of services / goods', value: f.scope.trim() ? 'As described in Annex A' : null },
      { label: 'Contract value', value: val > 0 ? `ETB ${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : null, note: val > 0 ? `${amountInWords(val)} only` : null },
      { label: 'Payment terms', value: f.paymentTerms.trim() || null },
      { label: 'Start date', value: dateOrNull(f.startDate) },
      { label: 'End date', value: dateOrNull(f.endDate) },
      { label: 'Notice to terminate', value: notice > 0 ? `${notice} days’ written notice` : null },
      { label: 'Our reference', value: ourRef || null, optional: true },
    ],
    clauses: [
      {
        title: 'Contract documents',
        items: [
          `This Agreement consists of these Key Terms and Conditions, the signature page and Annex A (Scope of services / goods)${special ? ' and Annex B (Special conditions)' : ''}.`,
          ...(special ? ['If they disagree, the Special Conditions in Annex B take precedence over these Conditions.'] : []),
        ],
      },
      {
        title: 'Scope and quality',
        items: [`The Vendor/Contractor shall complete the scope of work in Annex A within the dates stated in the Key Terms and to the quality standards of ${companyName()}.`],
      },
      {
        title: 'Price and payment',
        items: [
          'Party A shall pay the Contract Value stated in the Key Terms, on the payment terms stated there.',
          'Payment will be released upon satisfactory completion of each milestone, submission of a valid VAT invoice, and provision of all required receipts.',
          'The Vendor/Contractor shall comply with all applicable Ethiopian tax obligations, including Withholding Tax (WHT) where applicable.',
        ],
      },
      {
        title: 'Variations',
        items: ['Any changes to the scope, timeline, or contract value must be documented via a written variation order signed by both parties.'],
      },
      {
        title: 'Termination',
        items: ['Either party may terminate this agreement by giving the written notice stated in the Key Terms in the event of a material breach that remains unremedied.'],
      },
      {
        title: 'Confidentiality',
        items: ['Both parties agree to keep the terms of this agreement and any shared business information confidential.'],
      },
      {
        title: 'Dispute resolution',
        items: ['Disputes shall be resolved through mutual negotiation. If unresolved within 30 days, the matter shall be referred to Ethiopian commercial arbitration under the Arbitration and Conciliation Proclamation No. 1237/2021.'],
      },
      {
        title: 'Governing law',
        items: ['This agreement is governed by the laws of the Federal Democratic Republic of Ethiopia.'],
      },
    ],
    annexes: [
      { letter: 'A', title: 'Scope of services / goods', text: f.scope.trim() || '' },
      ...(special ? [{ letter: 'B', title: 'Special conditions', text: special }] : []),
    ],
  }
}
