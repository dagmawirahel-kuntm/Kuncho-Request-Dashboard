// Reading a signed sign-in sheet from a photo, in the browser.
//
// Every printed page frames its table of names with four black corner marks
// and puts a strip of small squares under it: a fixed start pattern, the page
// number and a check code made from the exact list of people (and days) on
// that page. To read a photo we find the four marks, work out how the page
// sits in the photo (perspective included, any way up), read the strip to
// know which page this is, then look inside every signature box and late box
// for ink. Nothing leaves the browser; HR checks what was read before saving.
//
// The page layouts (column widths, row heights) live here too, so the print
// and the reader always agree.

// ---------- layout: shared by the printed pages and the reader ----------

/** Marks: 6 mm black squares, 1 mm left and right of the table, level with its top and bottom rows. */
const MARK = 6, MARK_GAP = 1
/** The code strip under the table: 20 squares of 2.6 mm, 4 mm apart, starting 2 mm below it. */
const BIT = 2.6, BIT_PITCH = 4, BIT_TOP = 2, N_BITS = 20
const SYNC = [1, 1, 0, 1]

export type ScanCell = { row: number; day: number; half: 'am' | 'pm'; what: 'sign' | 'late'; x0: number; y0: number; x1: number; y1: number }
export type ScanLayout = { width: number; height: number; cells: ScanCell[] }

/** The daily page (A4 portrait): # · name · morning signature · late · after-lunch signature · late · remark. */
export const DAY_COLS = { num: 6, name: 42, sig: 34, late: 10, rem: 24 }
export const DAY_ROW = 7.6
export const DAY_WIDTH = DAY_COLS.num + DAY_COLS.name + 2 * (DAY_COLS.sig + DAY_COLS.late) + DAY_COLS.rem // 160 mm

export function dayLayout(rows: number): ScanLayout {
  const c = DAY_COLS, cells: ScanCell[] = []
  const xAm = c.num + c.name, xPm = xAm + c.sig + c.late
  for (let r = 0; r < rows; r++) {
    const y0 = r * DAY_ROW, y1 = y0 + DAY_ROW
    cells.push({ row: r, day: 0, half: 'am', what: 'sign', x0: xAm, x1: xAm + c.sig, y0, y1 })
    cells.push({ row: r, day: 0, half: 'am', what: 'late', x0: xAm + c.sig, x1: xAm + c.sig + c.late, y0, y1 })
    cells.push({ row: r, day: 0, half: 'pm', what: 'sign', x0: xPm, x1: xPm + c.sig, y0, y1 })
    cells.push({ row: r, day: 0, half: 'pm', what: 'late', x0: xPm + c.sig, x1: xPm + c.sig + c.late, y0, y1 })
  }
  return { width: DAY_WIDTH, height: rows * DAY_ROW, cells }
}

/**
 * The weekly page (A4 landscape): # · name · then for each day a morning and
 * an after-lunch signature box, each followed by a narrow box where HR writes L.
 */
export const WEEK_COLS = { num: 6, name: 40 }
export const WEEK_ROW = 7.8
export const WEEK_WIDTH = 250
export const WEEK_LATE = 4 // the L box after each signature box
/** Width of one signature box when the page has this many days. */
export const weekSignWidth = (days: number) => (WEEK_WIDTH - WEEK_COLS.num - WEEK_COLS.name) / (2 * days) - WEEK_LATE

export function weekLayout(rows: number, days: number): ScanLayout {
  const sw = weekSignWidth(days), x00 = WEEK_COLS.num + WEEK_COLS.name, cells: ScanCell[] = []
  for (let r = 0; r < rows; r++) {
    const y0 = r * WEEK_ROW, y1 = y0 + WEEK_ROW
    for (let d = 0; d < days; d++) {
      ;(['am', 'pm'] as const).forEach((half, k) => {
        const x0 = x00 + (2 * d + k) * (sw + WEEK_LATE)
        cells.push({ row: r, day: d, half, what: 'sign', x0, x1: x0 + sw, y0, y1 })
        cells.push({ row: r, day: d, half, what: 'late', x0: x0 + sw, x1: x0 + sw + WEEK_LATE, y0, y1 })
      })
    }
  }
  return { width: WEEK_WIDTH, height: rows * WEEK_ROW, cells }
}

// ---------- the code strip ----------

function hash10(s: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return (h ^ (h >>> 10) ^ (h >>> 20)) & 1023
}
const bin = (n: number, w: number) => Array.from({ length: w }, (_, i) => (n >> (w - 1 - i)) & 1)

/** The 20 squares printed under a page: start pattern, page (0-15), day/week, check code, end. */
export function pageBits(kind: 'day' | 'week', page: number, key: string) {
  return [...SYNC, ...bin(page & 15, 4), kind === 'week' ? 1 : 0, ...bin(hash10(key), 10), 1]
}

/**
 * Wraps a page's table of names in the corner marks and puts the code strip
 * under it. Drawn as SVG: it prints solid and to the exact size (CSS borders
 * get rounded, backgrounds are left out when printing).
 */
export function framedTable(tableHtml: string, widthMm: number, bits: number[]) {
  const mark = (cls: string) => `<svg class="mk ${cls}" viewBox="0 0 ${MARK} ${MARK}"><rect width="${MARK}" height="${MARK}" fill="#000"/></svg>`
  const stripW = (N_BITS - 1) * BIT_PITCH + BIT
  const strip = `<svg class="bits" viewBox="0 0 ${stripW} ${BIT}" style="width:${stripW}mm;height:${BIT}mm">${bits.map((b, k) => b
    ? `<rect x="${k * BIT_PITCH}" y="0" width="${BIT}" height="${BIT}" fill="#000"/>`
    : `<rect x="${k * BIT_PITCH + 0.1}" y="0.1" width="${BIT - 0.2}" height="${BIT - 0.2}" fill="none" stroke="#bbb" stroke-width="0.15"/>`).join('')}</svg>`
  return `<div class="scan-frame" style="width:${widthMm}mm">
    <div class="scan-body">${tableHtml}${mark('tl')}${mark('tr')}${mark('bl')}${mark('br')}</div>
    <div class="scan-bits">${strip}<span>Kuncho reads this page from a photo: keep the four black corner marks in the picture.</span></div>
  </div>`
}

export const FRAME_CSS = `
    /* The marks sit in the frame's own side padding, and table + marks stay under
       the width a browser leaves with half-inch margins (184 mm portrait, 271 mm
       landscape): a browser that prints with its own margins cuts off anything
       past them, and a cut mark can't be found. */
    .scan-frame { margin: 0 auto; padding: 0 ${MARK + MARK_GAP}mm; }
    .scan-body { position: relative; }
    .scan-body .mk { position: absolute; width: ${MARK}mm; height: ${MARK}mm; }
    .scan-body .tl { left: -${MARK + MARK_GAP}mm; top: 0; } .scan-body .tr { right: -${MARK + MARK_GAP}mm; top: 0; }
    .scan-body .bl { left: -${MARK + MARK_GAP}mm; bottom: 0; } .scan-body .br { right: -${MARK + MARK_GAP}mm; bottom: 0; }
    .scan-bits { display: flex; align-items: flex-start; margin-top: ${BIT_TOP}mm; }
    .scan-bits svg { flex: none; display: block; }
    .scan-bits span { margin-left: 3mm; font-size: 7px; color: #888; }
`

// ---------- the reader ----------

export type ScanTarget = { kind: 'day' | 'week'; page: number; key: string; layout: ScanLayout }
/**
 * What was read from one box. Late boxes also say whether pen strokes cross
 * their left edge (into the signature box before them, `crossL`) or their
 * right edge (into the next signature box, `crossR`), as the share of the
 * box's height where ink sits on both sides of that line. An L that HR writes
 * stays inside its box; a signature that runs on into it crosses the line.
 */
export type CellRead = { cell: ScanCell; ink: number; on: boolean; unsure: boolean; crossL?: number; crossR?: number }
export type ScanResult =
  | { ok: true; target: ScanTarget; cells: CellRead[] }
  | { ok: false; reason: 'no-marks' | 'no-code' | 'no-match'; detail?: string }

type Img = { w: number; h: number; g: Uint8Array; mean: Float32Array }

async function loadGray(blob: Blob, maxSide = 2000): Promise<Img> {
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions)
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s)
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h
  const ctx = cv.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(bmp, 0, 0, w, h)
  const px = ctx.getImageData(0, 0, w, h).data
  const g = new Uint8Array(w * h)
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8
  // The local brightness of the paper around each point (a wide box blur), so
  // shadows and uneven light don't read as ink.
  const ii = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y++) {
    let row = 0
    for (let x = 0; x < w; x++) { row += g[y * w + x]; ii[(y + 1) * (w + 1) + x + 1] = ii[y * (w + 1) + x + 1] + row }
  }
  const r = Math.max(8, Math.round(Math.min(w, h) / 16)), mean = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1)
      const sum = ii[y1 * (w + 1) + x1] - ii[y0 * (w + 1) + x1] - ii[y1 * (w + 1) + x0] + ii[y0 * (w + 1) + x0]
      mean[y * w + x] = sum / ((x1 - x0) * (y1 - y0))
    }
  }
  return { w, h, g, mean }
}

type Blob2 = { x: number; y: number; area: number }

/** Solid dark squares in the photo: candidates for the corner marks. */
function findSquares(im: Img): Blob2[] {
  const { w, h, g, mean } = im
  const dark = new Uint8Array(w * h)
  for (let i = 0; i < dark.length; i++) dark[i] = g[i] < mean[i] * 0.55 && g[i] < 110 ? 1 : 0
  const seen = new Uint8Array(w * h), out: Blob2[] = [], stack: number[] = []
  const maxArea = w * h * 0.02
  for (let s = 0; s < dark.length; s++) {
    if (!dark[s] || seen[s]) continue
    let area = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0
    seen[s] = 1; stack.push(s)
    while (stack.length) {
      const p = stack.pop()!, x = p % w, y = (p - x) / w
      area++; sx += x; sy += y
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
      if (x > 0 && dark[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1) }
      if (x < w - 1 && dark[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1) }
      if (y > 0 && dark[p - w] && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w) }
      if (y < h - 1 && dark[p + w] && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w) }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1
    if (bw < 7 || bh < 7 || area > maxArea) continue
    if (bw / bh < 0.55 || bw / bh > 1.8) continue
    if (area / (bw * bh) < 0.5) continue
    out.push({ x: sx / area, y: sy / area, area })
  }
  return out.sort((a, b) => b.area - a.area).slice(0, 14)
}

type Pt = { x: number; y: number }

/** The 3×3 matrix taking page millimetres to photo pixels, from four matching points. */
function homography(src: Pt[], dst: Pt[]) {
  const A: number[][] = []
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i], { x: u, y: v } = dst[i]
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u])
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v])
  }
  for (let c = 0; c < 8; c++) { // Gaussian elimination with partial pivoting
    let p = c
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r
    ;[A[c], A[p]] = [A[p], A[c]]
    if (Math.abs(A[c][c]) < 1e-12) return null
    for (let r = 0; r < 8; r++) {
      if (r === c) continue
      const f = A[r][c] / A[c][c]
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k]
    }
  }
  const m = A.map((row, i) => row[8] / row[i])
  return (x: number, y: number): Pt => {
    const d = m[6] * x + m[7] * y + 1
    return { x: (m[0] * x + m[1] * y + m[2]) / d, y: (m[3] * x + m[4] * y + m[5]) / d }
  }
}

const area4 = (p: Pt[]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % 4]; return s + a.x * b.y - b.x * a.y }, 0)) / 2

/** Of the dark squares, the four that make the biggest four-cornered shape, in clockwise order. */
function pickCorners(sq: Blob2[]): Pt[] | null {
  let best: Pt[] | null = null, bestA = 0
  const n = sq.length
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
    const q = [sq[a], sq[b], sq[c], sq[d]]
    const mx = Math.max(...q.map(s => s.area)), mn = Math.min(...q.map(s => s.area))
    if (mx > mn * 3.5) continue
    const cx = q.reduce((s, p) => s + p.x, 0) / 4, cy = q.reduce((s, p) => s + p.y, 0) / 4
    const o = [...q].sort((p1, p2) => Math.atan2(p1.y - cy, p1.x - cx) - Math.atan2(p2.y - cy, p2.x - cx))
    const ar = area4(o)
    if (ar > bestA) { bestA = ar; best = o }
  }
  return best
}

/**
 * How much of a box's height has ink just left and just right of the
 * vertical line at x (mm): a pen stroke crossing that line. A printed border
 * read slightly off would show ink on one side in every row, never a stroke on
 * both, and if both sides are inked nearly all the way down it is taken to be
 * the border itself, not a stroke.
 */
function crossing(im: Img, map: (x: number, y: number) => Pt, x: number, y0: number, y1: number) {
  // A slanted stroke meets the two sides at slightly different heights, so each side looks a little up and down.
  const off = 0.7, hit = (cx: number, y: number) => inkIn(im, map, cx - 0.3, y - 0.6, cx + 0.3, y + 0.6, 0.75) > 0.02
  let rows = 0, both = 0
  // Kept clear of the row's own top and bottom lines.
  for (let y = y0 + 1.4; y <= y1 - 1.4; y += 0.2) { rows++; if (hit(x - off, y) && hit(x + off, y)) both++ }
  const share = rows ? both / rows : 0
  return share > 0.85 ? 0 : share
}

/** Share of sample points in a page rectangle (mm) that are ink. */
function inkIn(im: Img, map: (x: number, y: number) => Pt, x0: number, y0: number, x1: number, y1: number, level = 0.7) {
  const step = 0.2
  let n = 0, ink = 0
  for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) {
    const p = map(x, y), px = Math.round(p.x), py = Math.round(p.y)
    if (px < 0 || py < 0 || px >= im.w || py >= im.h) continue
    const i = py * im.w + px
    n++
    if (im.g[i] < im.mean[i] * level) ink++
  }
  return n ? ink / n : 0
}

/**
 * Read one photo. `targets` are the pages it could be (each with its check
 * code key and layout); the strip says which one it is.
 */
export async function scanSheetPhoto(blob: Blob, targets: ScanTarget[]): Promise<ScanResult> {
  const im = await loadGray(blob)
  const corners = pickCorners(findSquares(im))
  if (!corners) return { ok: false, reason: 'no-marks' }
  const byBits = new Map(targets.map(t => [pageBits(t.kind, t.page, t.key).join(''), t]))
  let anyCode: string | null = null
  // The page may be any way up in the photo: try each turn and keep the one whose strip reads.
  for (let turn = 0; turn < 4; turn++) {
    for (const t of targets) {
      const W = t.layout.width, H = t.layout.height
      const half = MARK / 2
      const page: Pt[] = [
        { x: -MARK_GAP - half, y: half }, { x: W + MARK_GAP + half, y: half },
        { x: W + MARK_GAP + half, y: H - half }, { x: -MARK_GAP - half, y: H - half },
      ]
      const map = homography(page, [0, 1, 2, 3].map(i => corners[(i + turn) % 4]))
      if (!map) continue
      const bits = Array.from({ length: N_BITS }, (_, k) => {
        const cx = BIT / 2 + k * BIT_PITCH, cy = H + BIT_TOP + BIT / 2
        return inkIn(im, map, cx - 0.6, cy - 0.6, cx + 0.6, cy + 0.6, 0.6) > 0.5 ? 1 : 0
      })
      if (SYNC.some((b, i) => bits[i] !== b) || bits[N_BITS - 1] !== 1) continue
      const code = bits.join('')
      anyCode = code
      const hit = byBits.get(code)
      if (hit !== t) continue
      // Empty boxes read as no ink at all, so even a faint pen line counts;
      // anything near the line is flagged for HR to check.
      const cells = t.layout.cells.map(cell => {
        const sign = cell.what === 'sign'
        const inset = sign ? 1.1 : t.kind === 'week' ? 0.7 : 1.4
        const ink = inkIn(im, map, cell.x0 + inset, cell.y0 + inset, cell.x1 - inset, cell.y1 - inset, sign ? 0.82 : 0.75)
        const [lo, hi] = sign ? [0.0015, 0.008] : [0.012, 0.05]
        const on = ink >= (sign ? 0.004 : 0.025)
        const extra = sign || !on ? {} : { crossL: crossing(im, map, cell.x0, cell.y0, cell.y1), crossR: crossing(im, map, cell.x1, cell.y0, cell.y1) }
        return { cell, ink, on, unsure: ink > lo && ink < hi, ...extra }
      })
      return { ok: true, target: t, cells }
    }
  }
  return anyCode ? { ok: false, reason: 'no-match', detail: anyCode } : { ok: false, reason: 'no-code' }
}

// ---------- turning the boxes of one half-day into a mark ----------

/** An L box this full of ink was scratched out: HR cancelled the L. */
export const SCRATCHED_OUT = 0.35
/** A pen stroke crosses into the L box when ink sits on both sides of its edge over at least this share of the row. */
const CROSS = 0.03
export type HalfRead = { mark: 'signed' | 'late' | 'absent'; doubt: boolean; why: 'spill' | 'scratched' | null }

/**
 * One person's morning or after-lunch: their signature box, the L box after
 * it and (when there is one) the next signature box along the row, whose
 * signature can run back into the L box too.
 *  - an L box scratched out (nearly solid ink) is not late;
 *  - ink in the L box that crosses over from a signature is that signature,
 *    not an L (if there is an L as well, HR taps Late);
 * both are read as signed and flagged for HR to check against the photo.
 */
export function readHalf(sg: CellRead, lt: CellRead, next?: CellRead): HalfRead {
  const signed = sg.on
  if (!lt.on) return { mark: signed ? 'signed' : 'absent', doubt: sg.unsure || lt.unsure, why: null }
  if (lt.ink >= SCRATCHED_OUT) return { mark: signed ? 'signed' : 'absent', doubt: true, why: 'scratched' }
  const fromLeft = signed && (lt.crossL ?? 0) >= CROSS
  const fromRight = !!next?.on && (lt.crossR ?? 0) >= CROSS
  if (fromLeft || fromRight) return { mark: signed ? 'signed' : 'absent', doubt: true, why: 'spill' }
  return { mark: 'late', doubt: sg.unsure || lt.unsure, why: null }
}
