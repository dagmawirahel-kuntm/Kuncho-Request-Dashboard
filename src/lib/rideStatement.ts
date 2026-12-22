// Reads a Ride Plus statement (Excel, CSV or pasted rows) into rides. The
// statement's layout isn't fixed, so columns are guessed and can be corrected.

export type Col = 'when' | 'time' | 'name' | 'phone' | 'from' | 'to' | 'fare' | 'ref'
export const COL_LABEL: Record<Col, string> = { when: 'Date', time: 'Time (if apart)', name: 'Rider', phone: 'Phone', from: 'From', to: 'To', fare: 'Fare', ref: 'Trip number' }
export type Cell = string | number | Date | null
export interface Table { headers: string[]; rows: Cell[][] }
export interface StatementLine { ref: string | null; rider_name: string | null; phone: string | null; ride_at: string | null; has_time: boolean; from_text: string | null; to_text: string | null; fare: number }

const WORDS: Record<Col, RegExp> = {
  fare: /fare|amount|price|cost|total|birr|etb/i,
  phone: /phone|mobile|msisdn|tel/i,
  when: /date|requested|pick ?up time|start|created|day/i,
  time: /^time$|start time|pickup time|hour/i,
  name: /rider|passenger|employee|staff|user|customer|name/i,
  from: /from|pick ?up|origin|start (location|address|point)/i,
  to: /\bto\b|drop|destination|end (location|address|point)/i,
  // Not a plain "No": that is the row's number, and repeats on every statement.
  ref: /trip.*(id|no|number|code)|booking|order.*(id|no)|reference|\bref\b/i,
}
const ORDER: Col[] = ['ref', 'phone', 'fare', 'from', 'to', 'time', 'when', 'name']

export function guessColumns(headers: string[]): Partial<Record<Col, number>> {
  const out: Partial<Record<Col, number>> = {}
  const used = new Set<number>()
  for (const c of ORDER) {
    const i = headers.findIndex((h, k) => !used.has(k) && WORDS[c].test(h)
      && !(c === 'fare' && /distance|km|time/i.test(h)) && !(c === 'from' && /time|date/i.test(h)) && !(c === 'to' && /time|date|total/i.test(h)) && !(c === 'name' && /driver|vehicle|company/i.test(h)))
    if (i >= 0) { out[c] = i; used.add(i) }
  }
  return out
}

/** The first row with several known words is the header; anything above it is a title. */
export function toTable(all: Cell[][]): Table | null {
  const rows = all.filter(r => r.some(c => c != null && String(c).trim() !== ''))
  const at = rows.findIndex(r => Object.keys(guessColumns(r.map(c => String(c ?? '')))).length >= 3)
  if (at < 0) return null
  const headers = rows[at].map((c, i) => String(c ?? '').trim() || `Column ${i + 1}`)
  return { headers, rows: rows.slice(at + 1) }
}

export function parseText(text: string): Cell[][] {
  const first = text.split(/\r?\n/).find(l => l.trim()) ?? ''
  const sep = first.includes('\t') ? '\t' : (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ','
  const rows: Cell[][] = []
  let row: Cell[] = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === sep) { row.push(cell); cell = '' }
    else if (ch === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = '' }
    else cell += ch
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows
}

export async function readFile(file: File): Promise<Cell[][]> {
  if (!/\.xlsx$/i.test(file.name)) return parseText(await file.text())
  const ExcelJS = (await import('exceljs')).default
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await file.arrayBuffer())
  const out: Cell[][] = []
  wb.worksheets[0]?.eachRow(r => {
    const vals: Cell[] = []
    for (let i = 1; i <= r.cellCount; i++) {
      const v = r.getCell(i).value as unknown
      vals.push(v == null ? null : v instanceof Date || typeof v === 'number' || typeof v === 'string' ? v
        : typeof v === 'object' && 'result' in v ? (v as { result: Cell }).result
        : typeof v === 'object' && 'text' in v ? String((v as { text: unknown }).text) : String(r.getCell(i).text ?? ''))
    }
    out.push(vals)
  })
  return out
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
type Ymd = { y: number; m: number; d: number }

function readDate(v: Cell, monthFirst: boolean): Ymd | null {
  if (v == null) return null
  // Excel keeps the wall clock as if it were UTC.
  if (v instanceof Date) return { y: v.getUTCFullYear(), m: v.getUTCMonth() + 1, d: v.getUTCDate() }
  if (typeof v === 'number') return v > 20000 && v < 80000 ? readDate(new Date(Math.round((v - 25569) * 86_400_000)), false) : null
  const s = v.trim()
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)
  if (m) return { y: +m[1], m: +m[2], d: +m[3] }
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/)
  if (m) {
    const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]
    return monthFirst ? { y, m: +m[1], d: +m[2] } : { y, m: +m[2], d: +m[1] }
  }
  const w = s.toLowerCase().match(/(\d{1,2})[\s-]*([a-z]{3})[a-z]*[\s,-]*(\d{4})/) ?? null
  if (w && MONTHS.includes(w[2])) return { y: +w[3], m: MONTHS.indexOf(w[2]) + 1, d: +w[1] }
  const u = s.toLowerCase().match(/([a-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})/) ?? null
  if (u && MONTHS.includes(u[1])) return { y: +u[3], m: MONTHS.indexOf(u[1]) + 1, d: +u[2] }
  return null
}
function readTime(v: Cell): [number, number] | null {
  if (v == null) return null
  if (v instanceof Date) return v.getUTCHours() || v.getUTCMinutes() ? [v.getUTCHours(), v.getUTCMinutes()] : null
  if (typeof v === 'number') { const f = v % 1; const min = Math.round(f * 1440); return min ? [Math.floor(min / 60) % 24, min % 60] : null }
  const m = v.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?/i)
  if (!m) return null
  let h = +m[1]
  if (m[3]) { const pm = /p/i.test(m[3]); h = pm ? (h % 12) + 12 : h % 12 }
  return h < 24 && +m[2] < 60 ? [h, +m[2]] : null
}
export function readMoney(v: Cell): number | null {
  if (typeof v === 'number') return v
  if (v == null || v instanceof Date) return null
  const n = parseFloat(v.replace(/[^\d.-]/g, ''))
  return Number.isFinite(n) ? n : null
}

/** 3/14/2026 can only be month first; that settles the whole column. */
export function isMonthFirst(rows: Cell[][], col: number | undefined): boolean {
  if (col == null) return false
  return rows.some(r => { const m = typeof r[col] === 'string' ? (r[col] as string).match(/^\s*(\d{1,2})[-/.](\d{1,2})[-/.]\d{2,4}/) : null; return !!m && +m[2] > 12 && +m[1] <= 12 })
}

const two = (n: number) => String(n).padStart(2, '0')
const text = (v: Cell | undefined) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 16) : String(v).trim() || null)

export function toLines(t: Table, c: Partial<Record<Col, number>>): { lines: StatementLine[]; skipped: number } {
  const mf = isMonthFirst(t.rows, c.when)
  const at = (r: Cell[], k: Col) => (c[k] == null ? null : r[c[k]!] ?? null)
  const lines: StatementLine[] = []
  let skipped = 0
  for (const r of t.rows) {
    const fare = readMoney(at(r, 'fare')); const day = readDate(at(r, 'when'), mf)
    // A total row has money but no date.
    if (!fare || fare <= 0 || !day || day.m > 12 || day.d > 31) { skipped++; continue }
    const time = readTime(at(r, 'time')) ?? readTime(at(r, 'when'))
    lines.push({
      ref: text(at(r, 'ref')), rider_name: text(at(r, 'name')), phone: text(at(r, 'phone')), from_text: text(at(r, 'from')), to_text: text(at(r, 'to')), fare,
      has_time: !!time, ride_at: `${day.y}-${two(day.m)}-${two(day.d)}T${time ? `${two(time[0])}:${two(time[1])}` : '12:00'}:00+03:00`,
    })
  }
  return { lines, skipped }
}
