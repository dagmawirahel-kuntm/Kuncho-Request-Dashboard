import { useState } from 'react'

// The drivers' trip screens (My Trips and the start/end sheet) in English,
// Amharic, or both — so a driver understands what each step records and why
// a trip ends where and when it really ended. The choice is per phone, like
// the role pages' (roles.ts). Both is the default.

export type TripLang = 'en' | 'am' | 'both'
export const TRIP_LANGS: [TripLang, string][] = [['both', 'English + አማርኛ'], ['am', 'አማርኛ'], ['en', 'English']]
const KEY = 'trips-lang'
const isLang = (v: unknown): v is TripLang => v === 'en' || v === 'am' || v === 'both'

export function useTripLang() {
  const [lang, setState] = useState<TripLang>(() => {
    try { const v = localStorage.getItem(KEY); if (isLang(v)) return v } catch { /* storage unavailable */ }
    return 'both'
  })
  const setLang = (l: TripLang) => {
    setState(l)
    try { localStorage.setItem(KEY, l) } catch { /* applied, not remembered */ }
  }
  return [lang, setLang] as const
}

/** Words that take something in: [English, Amharic], each a function. */
type Fn = (...a: string[]) => string
const W = {
  myTrips: ['My trips', 'የእኔ ጉዞዎች'],
  startTrip: ['Start a trip', 'ጉዞ ጀምር'],
  endTrip: ['End the trip', 'ጉዞውን ጨርስ'],
  startThisTrip: ['Start this trip', 'ይህን ጉዞ ጀምር'],
  startHere: ['Start the trip here', 'ጉዞውን እዚህ ጀምር'],
  endHere: ['End the trip here', 'ጉዞውን እዚህ ጨርስ'],
  start: ['Start', 'ጀምር'],
  arrivedDone: ['I’ve arrived — done', 'ደርሻለሁ — ጨርሻለሁ'],
  fuel: ['Fuel', 'ነዳጅ'],
  allJobs: ['All jobs', 'ሁሉም ስራዎች'],
  onTheRoad: ['On the road', 'በመንገድ ላይ'],
  upNext: ['Up next', 'ቀጣይ ስራዎች'],
  doneToday: ['Done today', 'ዛሬ የተጠናቀቁ'],
  nothingWaiting: ['Nothing waiting — press Start a trip whenever you drive somewhere for work', 'የሚጠብቅ ስራ የለም — ለስራ በሄዱ ቁጥር «ጉዞ ጀምር» ይጫኑ'],
  papersCurrent: ['Papers all current', 'ሰነዶች ሁሉ ወቅታዊ ናቸው'],
  papersToFix: ['Papers to sort before you get stopped', 'ሳይያዙ በፊት መታደስ ያለባቸው ሰነዶች'],
  startedNoLocation: ['started without a location', 'ያለ ቦታ መረጃ ተጀምሯል'],
  startedByMistake: ['Started by mistake?', 'በስህተት ተጀመረ?'],
  loaders: ['Loaders', 'ጫኚዎች'],
  loadersForTrip: ['Loaders for this trip', 'ለዚህ ጉዞ ጫኚዎች'],
  tripStarted: ['Trip started — drive safe', 'ጉዞ ተጀመረ — በሰላም ይንዱ'],
  tripEnded: ['Trip ended', 'ጉዞ ተጠናቀቀ'],
  doneNice: ['Done — nice one', 'ተጠናቋል — ጎበዝ'],
  takenBack: ['Trip taken back', 'ጉዞው ተሰርዟል'],
  notLinked: ['Your sign-in isn’t linked to a staff record yet, so there are no trips to show. Ask HR or admin to link it.',
    'የመግቢያ መለያዎ ከሰራተኛ መዝገብ ጋር ገና አልተገናኘም፤ ስለዚህ የሚታይ ጉዞ የለም። HR ወይም አስተዳዳሪን ያገናኙልኝ ይበሉ።'],
  // How a trip is recorded
  howTitle: ['How a trip is recorded', 'ጉዞ እንዴት ይመዘገባል'],
  how1: ['Press Start a trip when you set off. Where you are is recorded as the start.', 'ሲነሱ «ጉዞ ጀምር» ይጫኑ። ያሉበት ቦታ እንደ መነሻ ይመዘገባል።'],
  how2: ['Press End the trip as soon as you arrive, before you leave the place. The time and place you press it are what is recorded.', 'እንደደረሱ፣ ቦታውን ሳይለቁ «ጉዞውን ጨርስ» ይጫኑ። የሚጫኑበት ሰዓትና ቦታ ነው የሚመዘገበው።'],
  how3: ['Ending it later — the next morning, or from the office — records the wrong time and place, and the trip looks hours longer than it was.', 'በኋላ መጨረስ — በማግስቱ ጠዋት ወይም ከቢሮ — የተሳሳተ ሰዓትና ቦታ ይመዘግባል፤ ጉዞውም ከነበረው በብዙ ሰዓት ረዝሞ ይታያል።'],
  how4: ['Forgot to end it? End it now, and tell logistics the real time and place you arrived.', 'መጨረስ ረሱ? አሁን ይጨርሱት፤ የደረሱበትን ትክክለኛ ሰዓትና ቦታ ለሎጂስቲክስ ይንገሩ።'],
  how5: ['Every trip you record is kept under your name: it is your work record.', 'የሚመዘግቡት እያንዳንዱ ጉዞ በስምዎ ይቀመጣል፤ የስራ ማስረጃዎ ነው።'],
  // Trip sheet
  finding: ['Finding where you are…', 'ያሉበትን ቦታ በመፈለግ ላይ…'],
  allowLocation: ['Allow location when the phone asks.', 'ስልኩ ሲጠይቅ ቦታ እንዲያይ ይፍቀዱ።'],
  checkingPlace: ['Checking the place…', 'ቦታውን በማረጋገጥ ላይ…'],
  locationFound: ['Location found', 'ቦታ ተገኝቷል'],
  whereIsThis: ['Where is this?', 'ይህ የት ነው?'],
  optional: ['(optional)', '(ካስፈለገ)'],
  neededNoDest: ['(needed — the trip was sent without a destination)', '(ያስፈልጋል — ጉዞው መድረሻ ሳይኖረው ተልኳል)'],
  anotherPlace: ['Another saved place', 'ሌላ የተመዘገበ ቦታ'],
  typeName: ['…or type its name, e.g. Bole garage', '…ወይም ስሙን ይጻፉ፣ ለምሳሌ ቦሌ ጋራዥ'],
  vehicle: ['Vehicle', 'ተሽከርካሪ'],
  pickVehicle: ['Pick the vehicle', 'ተሽከርካሪውን ይምረጡ'],
  tripFor: ['What is the trip for?', 'ጉዞው ለምንድን ነው?'],
  whichSite: ['Which site?', 'የትኛው ሳይት?'],
  youreAtIt: ['(you’re at it)', '(እዚያው ነዎት)'],
  pickSite: ['Pick the site', 'ሳይቱን ይምረጡ'],
  odometer: ['Odometer now', 'የኪሎሜትር ቆጣሪ አሁን'],
  odometerHint: ['(km, if you can read it)', '(ኪ.ሜ.፣ ማንበብ ከቻሉ)'],
  numbersOnly: ['Numbers only', 'ቁጥር ብቻ'],
  battery: ['Battery now', 'ባትሪ አሁን'],
  batteryHint: ['(as the display shows it)', '(ማሳያው እንደሚያሳየው)'],
  between0and100: ['Between 0 and 100', 'ከ0 እስከ 100'],
  noteEnd: ['Note, e.g. what you dropped off (optional)', 'ማስታወሻ፣ ለምሳሌ ያወረዱት (ካስፈለገ)'],
  noteStart: ['Note, e.g. what you’re carrying (optional)', 'ማስታወሻ፣ ለምሳሌ የጫኑት (ካስፈለገ)'],
  endNow: ['Press this now, where you arrived — not later.', 'ይህን አሁን፣ በደረሱበት ቦታ ይጫኑ — በኋላ አይደለም።'],
} satisfies Record<string, [string, string]>

const F = {
  tripsThisMonth: [(n: string) => `${n} trip${n === '1' ? '' : 's'} done this month`, (n: string) => `በዚህ ወር ${n} ጉዞ ተጠናቋል`],
  tripFrom: [(p: string) => `Trip from ${p}`, (p: string) => `ከ${p} የተነሳ ጉዞ`],
  since: [(t: string) => `On the road since ${t}`, (t: string) => `ከ${t} ጀምሮ በመንገድ ላይ`],
  longOpen: [(h: string) => `On the road for ${h} hours. Already arrived? End it now and tell logistics when you really got there.`,
    (h: string) => `ለ${h} ሰዓት በመንገድ ላይ ነው። አስቀድመው ደርሰዋል? አሁን ይጨርሱትና በትክክል የደረሱበትን ሰዓት ለሎጂስቲክስ ይንገሩ።`],
  youreAt: [(p: string) => `You’re at ${p}`, (p: string) => `${p} ላይ ነዎት`],
  noLocation: [(what: string) => `No location, so the trip can’t ${what === 'end' ? 'end' : 'start'}`,
    (what: string) => `ቦታ ስላልተገኘ ጉዞው ${what === 'end' ? 'ሊጠናቀቅ' : 'ሊጀመር'} አይችልም`],
  startedAt: [(p: string) => `(started at ${p}%)`, (p: string) => `(በ${p}% ተጀምሯል)`],
} satisfies Record<string, [Fn, Fn]>

export type TripWord = keyof typeof W
export type TripPhrase = keyof typeof F

/** The two halves of a word, for showing them on separate lines. */
export function tripParts(lang: TripLang, k: TripWord): { main: string; sub: string | null } {
  const [en, am] = W[k]
  return lang === 'en' ? { main: en, sub: null } : lang === 'am' ? { main: am, sub: null } : { main: en, sub: am }
}

/** One line: English, Amharic, or "English · Amharic". */
export function tw(lang: TripLang, k: TripWord): string {
  const [en, am] = W[k]
  return lang === 'en' ? en : lang === 'am' ? am : `${en} · ${am}`
}

/** Example text inside a field: one language only, so it isn't cut off — Amharic when both are shown, as the label above already has the English. */
export function tph(lang: TripLang, k: TripWord): string {
  const [en, am] = W[k]
  return lang === 'en' ? en : am
}

/** A phrase with something in it, on one line. */
export function tp(lang: TripLang, k: TripPhrase, ...a: string[]): string {
  const [en, am] = F[k] as [Fn, Fn]
  return lang === 'en' ? en(...a) : lang === 'am' ? am(...a) : `${en(...a)} · ${am(...a)}`
}

/** A phrase's two halves, for separate lines. */
export function tpParts(lang: TripLang, k: TripPhrase, ...a: string[]): { main: string; sub: string | null } {
  const [en, am] = F[k] as [Fn, Fn]
  return lang === 'en' ? { main: en(...a), sub: null } : lang === 'am' ? { main: am(...a), sub: null } : { main: en(...a), sub: am(...a) }
}

/** Trip purposes in Amharic (fleetTrips.TRIP_PURPOSES). */
export const PURPOSE_AM: Record<string, { label: string; hint: string }> = {
  site: { label: 'ወደ ሳይት ወይም ከሳይት', hint: 'ለፕሮጀክት እቃ፣ መሳሪያ ወይም ሰዎች' },
  purchase: { label: 'ግዢ / መረከብ', hint: 'ከአቅራቢ ወይም ከገበያ መረከብ' },
  office: { label: 'የቢሮ ጉዳይ', hint: 'ሰነድ፣ ባንክ፣ የቢሮ ስራ' },
  staff: { label: 'ሰራተኞችን ማድረስ', hint: 'ሰዎችን ወደ ስራ ወይም ከስራ ማድረስ' },
  fuel: { label: 'ነዳጅ', hint: 'ወደ ነዳጅ ማደያ' },
  garage: { label: 'ጋራዥ / ጥገና', hint: 'ሰርቪስ፣ ጥገና ወይም ምርመራ' },
}
