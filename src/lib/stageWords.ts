import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ecAm } from '@/lib/paperAmharic'
import { daysBetween, shortDay, todayISO, workDone, type StageOrder } from '@/lib/workshopPackages'
import type { TripLang } from '@/lib/tripWords'

// My Stages, a lead's phone view, in English, Amharic or both: the same
// three choices as the drivers' trip screens (tripWords.ts). A link can carry
// it (?lang=am, as sent on Telegram); the choice is then kept on the phone.
// Both is the default. Amharic dates are Ethiopian.

export type StageLang = TripLang
const KEY = 'stages-lang'
const isLang = (v: unknown): v is StageLang => v === 'en' || v === 'am' || v === 'both'

export function useStageLang() {
  const [params] = useSearchParams()
  const [lang, setState] = useState<StageLang>(() => {
    const fromLink = params.get('lang')
    if (isLang(fromLink)) { try { localStorage.setItem(KEY, fromLink) } catch { /* applied, not remembered */ } return fromLink }
    try { const v = localStorage.getItem(KEY); if (isLang(v)) return v } catch { /* storage unavailable */ }
    return 'both'
  })
  const setLang = (l: StageLang) => {
    setState(l)
    try { localStorage.setItem(KEY, l) } catch { /* applied, not remembered */ }
  }
  return [lang, setLang] as const
}

const W = {
  workPlans: ['Work plans', 'የስራ እቅዶች'],
  myStages: ['My stages', 'የእኔ ስራዎች'],
  theirStages: ['Their stages', 'የሳቸው ስራዎች'],
  seeLead: ["See a lead's view", 'የአንድ ኃላፊን ገጽ ይመልከቱ'],
  pickLead: ['Pick a lead', 'ኃላፊ ይምረጡ'],
  loading: ['Loading…', 'በመጫን ላይ…'],
  notLinked: ['Your sign-in is not linked to a staff record, so there are no stages to show. Ask an admin to link it.',
    'የመግቢያ መለያዎ ከሰራተኛ መዝገብ ጋር ገና አልተገናኘም፤ ስለዚህ የሚታይ ስራ የለም። አስተዳዳሪው እንዲያገናኘው ይጠይቁ።'],
  noneMine: ['No stages for you on a work plan right now.', 'አሁን በስራ እቅድ ላይ የእርስዎ ስራ የለም።'],
  noneTheirs: ['No stages for this lead on a work plan right now.', 'አሁን በስራ እቅድ ላይ የዚህ ኃላፊ ስራ የለም።'],
  onTime: ['Everything on time', 'ሁሉም በሰዓቱ ነው'],
  howFar: ['How far', 'የደረሰበት'],
  done: ['Done', 'ጨርሻለሁ'],
  start: ['Start work', 'ስራ ጀምሬያለሁ'],
  heldUp: ['Held up by…', 'ምን አዘገየው?'],
  addPhoto: ['Add a photo', 'ፎቶ ጨምር'],
  atRisk: ['at risk', 'ሊዘገይ ይችላል'],
  comingMe: ['Coming to me', 'ወደ እኔ የሚመጡ'],
  comingThem: ['Coming to them', 'ወደ ሳቸው የሚመጡ'],
  doneMonth: ['Done this month', 'በዚህ ወር የተጠናቀቁ'],
  pmCloses: ['PM to close', 'ፒኤሙ ይዘጋዋል'],
  noDue: ['No due date set', 'የማለቂያ ቀን አልተሰጠም'],
  wholeEvent: ['The whole event', 'ሙሉው ዝግጅት'],
  // The note sheet
  whatHolds: ['What holds it up?', 'ምን አዘገየው?'],
  onTimeline: ["goes on the work order's timeline", 'በስራ ትዕዛዙ ታሪክ ላይ ይመዘገባል'],
  anythingToAdd: ['Anything to add? (optional)', 'የሚጨመር ነገር አለ? (ካለ)'],
  whatShows: ['What does it show? (optional)', 'ፎቶው ምን ያሳያል? (ካለ)'],
  photo: ['Photo', 'ፎቶ'],
  back: ['Back', 'ተመለስ'],
  save: ['Save', 'አስቀምጥ'],
  saving: ['Saving…', 'በማስቀመጥ ላይ…'],
  noted: ['Noted on the work order. The PM sees it.', 'በስራ ትዕዛዙ ላይ ተመዝግቧል። ፒኤሙ ያየዋል።'],
  photoAdded: ['Photo added', 'ፎቶ ተጨምሯል'],
  close: ['Close', 'ዝጋ'],
  // Sending the page
  sendTitle: ['Send them their page', 'ገጻቸውን ይላኩላቸው'],
  sendHint: ['They open it on their phone and sign in with their own account. It shows their stages, not yours.',
    'በስልካቸው ከፍተው በራሳቸው መለያ ይገባሉ። የሚያሳየው የእነሱን ስራዎች ነው፤ የእርስዎን አይደለም።'],
  linkLang: ['Language of the link', 'የሊንኩ ቋንቋ'],
  telegram: ['Send on Telegram', 'በቴሌግራም ላክ'],
  copyLink: ['Copy the link', 'ሊንኩን ቅዳ'],
  copied: ['Link copied. Paste it in a message to them.', 'ሊንኩ ተቀድቷል። በመልዕክት ይለጥፉላቸው።'],
  cantCopy: ['Could not copy on this phone', 'በዚህ ስልክ መቅዳት አልተቻለም'],
  shareMine: ['Send this page', 'ይህን ገጽ ላክ'],
} satisfies Record<string, [string, string]>

type Fn = (...a: string[]) => string
const F = {
  nLate: [(n: string) => `${n === '1' ? '1 stage is' : `${n} stages are`} late`, (n: string) => `${n} ስራ ዘግይቷል`],
  lateText: [(t: string, d: string, p: string) => `${t} was due ${d} and is at ${p}%.`, (t: string, d: string, p: string) => `${t} እስከ ${d} ማለቅ ነበረበት፤ አሁን ${p}% ላይ ነው።`],
  nRisk: [(n: string) => `${n === '1' ? '1 stage' : `${n} stages`} at risk`, (n: string) => `${n} ስራ ሊዘገይ ይችላል`],
  riskText: [(t: string, p: string, left: string) => `${t} is ${p}% done and ${left}.`, (t: string, p: string, left: string) => `${t} ${p}% ተሰርቷል፤ ${left}።`],
  toWorkOn: [(n: string) => `${n === '1' ? '1 stage' : `${n} stages`} to work on.`, (n: string) => `የሚሰሩ ${n} ስራዎች አሉ።`],
  parts: [(c: string) => `Update the parts on ${c}`, (c: string) => `ክፍሎቹን በ${c} ላይ ያዘምኑ`],
  beforeDone: [(s: string, who: string) => `${s} by ${who}: done.`, (s: string, who: string) => `${s}፦ ${who} — ተጠናቋል።`],
  beforeAt: [(s: string, who: string, p: string) => `${s} by ${who}: ${p}%.`, (s: string, who: string, p: string) => `${s}፦ ${who} — ${p}% ላይ ነው።`],
  next: [(s: string) => `Next after you: ${s}.`, (s: string) => `ከእርስዎ ቀጥሎ፦ ${s}።`],
  startsWhen: [(who: string, s: string, p: string) => `Starts when ${who} finishes ${s} (${p}% now).`, (who: string, s: string, p: string) => `${who} ${s} ሲጨርሱ ይጀመራል (አሁን ${p}%)።`],
  startedOn: [(d: string) => d ? `Started ${d}` : 'Started', (d: string) => d ? `${d} ተጀምሯል` : 'ተጀምሯል'],
  savedStart: [(c: string) => `${c}: started`, (c: string) => `${c}፦ ተጀምሯል`],
  savedPct: [(c: string, p: string) => `${c}: ${p}%`, (c: string, p: string) => `${c}፦ ${p}%`],
  savedDone: [(c: string) => `${c} is done. The PM closes it.`, (c: string) => `${c} ተጠናቋል። ፒኤሙ ይዘጋዋል።`],
  sendTo: [(n: string) => `Send ${n} their page`, (n: string) => `ለ${n} ገጻቸውን ይላኩ`],
  message: [(n: string) => `${n}, here are the stages you lead on the work plans. Tap Start work when you begin one, then 25%, 50%, 75% or Done to say how far it is.`,
    (n: string) => `${n}፣ በስራ እቅዶቹ ላይ የሚመሩዋቸው ስራዎች እዚህ አሉ። አንዱን ሲጀምሩ «ስራ ጀምሬያለሁ» ይጫኑ፤ ከዚያ የት እንደደረሰ 25%፣ 50%፣ 75% ወይም «ጨርሻለሁ» ይጫኑ።`],
} satisfies Record<string, [Fn, Fn]>

export type StageWord = keyof typeof W
export type StagePhrase = keyof typeof F

/** The two halves of a word, for separate lines. */
export function swParts(lang: StageLang, k: StageWord): { main: string; sub: string | null } {
  const [en, am] = W[k]
  return lang === 'en' ? { main: en, sub: null } : lang === 'am' ? { main: am, sub: null } : { main: en, sub: am }
}
/** One line: English, Amharic, or "English · Amharic". */
export function sw(lang: StageLang, k: StageWord): string {
  const [en, am] = W[k]
  return lang === 'en' ? en : lang === 'am' ? am : `${en} · ${am}`
}
/** One language only, for short places (a placeholder, a toast): Amharic unless English alone is picked. */
export function sw1(lang: StageLang, k: StageWord): string {
  return lang === 'en' ? W[k][0] : W[k][1]
}
/** A phrase's two halves, for separate lines. */
export function spParts(lang: StageLang, k: StagePhrase, ...a: string[]): { main: string; sub: string | null } {
  const [en, am] = F[k] as [Fn, Fn]
  return lang === 'en' ? { main: en(...a), sub: null } : lang === 'am' ? { main: am(...a), sub: null } : { main: en(...a), sub: am(...a) }
}
/** A phrase in one language only, for short places. */
export function sp1(lang: StageLang, k: StagePhrase, ...a: string[]): string {
  const [en, am] = F[k] as [Fn, Fn]
  return lang === 'en' ? en(...a) : am(...a)
}
/** A phrase, given its English and Amharic arguments separately (a stage name, a date). */
export function spBi(lang: StageLang, k: StagePhrase, en: string[], am: string[]): { main: string; sub: string | null } {
  const [fe, fa] = F[k] as [Fn, Fn]
  return lang === 'en' ? { main: fe(...en), sub: null } : lang === 'am' ? { main: fa(...am), sub: null } : { main: fe(...en), sub: fa(...am) }
}

/** Stage names, and what comes next on a piece, in Amharic (workshop words). */
export const STAGE_AM: Record<string, string> = {
  fabrication: 'ፋብሪኬሽን', finishing: 'ፊኒሺንግ', install: 'ገጠማ', dismantle: 'መፍታት', repair: 'ጥገና', work: 'ስራ',
  delivery: 'ማድረስ', QC: 'የጥራት ፍተሻ', 'bring back': 'መመለስ', 'back in the store': 'ወደ መጋዘን መመለስ',
}

/** Reasons a stage is held up: English goes on the order (the office reads it), the Amharic is shown. */
export const HELD_UP: [string, string][] = [
  ['Waiting for material', 'እቃ እየጠበቅን ነው'],
  ['Waiting on the stage before', 'ከፊቱ ያለውን ስራ እየጠበቅን ነው'],
  ['Not enough people', 'በቂ ሰው የለም'],
  ['A machine or tool is down', 'ማሽን ወይም መሳሪያ ተበላሽቷል'],
  ['Waiting on the client or the PM', 'ደንበኛውን ወይም ፒኤሙን እየጠበቅን ነው'],
]

const AM_WEEK = ['እሑድ', 'ሰኞ', 'ማክሰኞ', 'ረቡዕ', 'ሐሙስ', 'ዓርብ', 'ቅዳሜ']
const enDay = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
const amDay = (iso: string) => `${AM_WEEK[new Date(`${iso}T00:00:00`).getDay()]} ${ecAm(iso, false)}`
const enDays = (n: number) => `${n} day${n === 1 ? '' : 's'}`

/** A date short, in each language: "23 Dec" and the Ethiopian "14 ታኅሣሥ". */
export const dayBi = (iso: string): [string, string] => [shortDay(iso), ecAm(iso, false)]

/** When a stage is due, in each language: "Due Wed 23 Dec · 2 days left", "እስከ ረቡዕ 14 ታኅሣሥ · 2 ቀን ቀርቷል". */
export function dueBi(w: Pick<StageOrder, 'status' | 'target_completion_date' | 'current_progress_pct'>, today = todayISO()): { en: string; am: string; left: [string, string] | null } {
  const due = w.target_completion_date
  if (workDone(w)) return { en: 'Done', am: 'ተጠናቋል', left: null }
  if (!due) return { en: W.noDue[0], am: W.noDue[1], left: null }
  const n = daysBetween(today, due)
  if (n < 0) return { en: `${enDays(-n)} late · was due ${enDay(due)}`, am: `${-n} ቀን ዘግይቷል · እስከ ${amDay(due)} ነበር`, left: null }
  if (n === 0) return { en: `Due today, ${enDay(due)}`, am: `ዛሬ ማለቅ አለበት፣ ${amDay(due)}`, left: ['due today', 'ዛሬ ማለቅ አለበት'] }
  return { en: `Due ${enDay(due)} · ${enDays(n)} left`, am: `እስከ ${amDay(due)} · ${n} ቀን ቀርቷል`, left: [`${enDays(n)} left`, `${n} ቀን ቀርቷል`] }
}
