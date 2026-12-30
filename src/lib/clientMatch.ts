/** Finding a client who is already on the list, however the name was spelled. */
export interface KnownClient { id: string; client_name: string; tin: string | null; phone_number: string | null }
export interface ClientMatch { client: KnownClient; why: 'name' | 'tin' | 'phone' }

// Words that say what kind of company it is, not which one.
const COMMON = /\b(plc|pvt|ltd|llc|inc|s ?c|share company|private limited company|trading|general|business|group|holding|the|ethiopia|ethiopian|international|company)\b/g
const plain = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()
/** The part of the name that tells it apart; the whole name when nothing else is left. */
const core = (s: string) => { const p = plain(s); return p.replace(COMMON, ' ').replace(/\s+/g, ' ').trim() || p }
const pairs = (s: string) => { const t = ` ${s} `; return Array.from({ length: t.length - 1 }, (_, i) => t.slice(i, i + 2)) }

/** 0 to 1: how many letter pairs two names share. */
export function nameLikeness(a: string, b: string): number {
  if (plain(a) === plain(b)) return 1
  const x = core(a), y = core(b)
  if (x === y) return 1
  if (x.length < 4 || y.length < 4) return 0
  const px = pairs(x), left = pairs(y)
  const total = px.length + left.length
  let shared = 0
  for (const p of px) { const i = left.indexOf(p); if (i >= 0) { shared++; left.splice(i, 1) } }
  const score = (2 * shared) / total
  // Typing the start of a longer name counts: "Flawless" is the Flawless on the list.
  return x.length >= 5 && y.startsWith(`${x} `) ? Math.max(score, 0.85) : score
}

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '')
/** The last nine digits, the same whether typed 09… or +251 9…. */
const line = (s: string | null | undefined) => { const d = digits(s); return d.length >= 9 ? d.slice(-9) : '' }

export const LIKELY = 0.76
/** Clients that look like the one being added, best first: the same TIN or phone, or nearly the same name. */
export function findClients(list: KnownClient[], typed: { name?: string; tin?: string; phone?: string }, most = 3): ClientMatch[] {
  const tin = digits(typed.tin), phone = line(typed.phone)
  const found: (ClientMatch & { score: number })[] = []
  for (const client of list) {
    if (tin.length === 10 && digits(client.tin) === tin) found.push({ client, why: 'tin', score: 3 })
    else if (phone && line(client.phone_number) === phone) found.push({ client, why: 'phone', score: 2 })
    else {
      const score = typed.name && plain(typed.name).length > 1 ? nameLikeness(typed.name, client.client_name) : 0
      if (score >= LIKELY) found.push({ client, why: 'name', score })
    }
  }
  return found.sort((a, b) => b.score - a.score).slice(0, most).map(({ client, why }) => ({ client, why }))
}
