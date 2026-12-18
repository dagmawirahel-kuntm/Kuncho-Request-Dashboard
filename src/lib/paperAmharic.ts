// Paper forms filled by hand on site and in the workshop: Amharic first, with
// a small English line under it for the office that types them in.
import { toEthiopian } from '@/lib/ethiopianCalendar'

export const AM_MONTHS = ['መስከረም', 'ጥቅምት', 'ኅዳር', 'ታኅሣሥ', 'ጥር', 'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', 'ሰኔ', 'ሐምሌ', 'ነሐሴ', 'ጳጉሜ']
/** Monday to Saturday. */
export const AM_DAYS = ['ሰኞ', 'ማክሰኞ', 'ረቡዕ', 'ሐሙስ', 'ዓርብ', 'ቅዳሜ']

/** An ISO day as an Ethiopian date in Amharic, e.g. "12 ታኅሣሥ 2019". */
export function ecAm(iso: string, withYear = true) {
  const e = toEthiopian(iso)
  return `${e.day} ${AM_MONTHS[e.month - 1]}${withYear ? ` ${e.year}` : ''}`
}
/** The Ethiopian day of the month alone. */
export const ecDay = (iso: string) => toEthiopian(iso).day

/** Amharic with its English under it (a label or a column head). Both are trusted text. */
export const bi = (am: string, en: string) => `${am}<span class="en">${en}</span>`
/** Amharic with its English beside it, in a sentence or a footer. */
export const biInline = (am: string, en: string) => `${am} <span class="en-i">${en}</span>`

/** The styles bi() and biInline() need, and fonts that carry Ethiopic on Windows, Mac and Android. */
export const PAPER_FONT = `"Noto Sans Ethiopic", "Abyssinica SIL", Ebrima, Nyala, "Kefa", Arial, sans-serif`
export const BI_CSS = `.en { display: block; font-size: 7.5px; font-weight: 400; color: #666; text-transform: none; letter-spacing: 0; line-height: 1.15; }
  .en-i { font-size: 8px; color: #666; }`
