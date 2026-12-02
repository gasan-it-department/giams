import { update as formatValue, type Sheet } from '@fortune-sheet/core'

/**
 * Prints one spreadsheet sheet the way it looks: the editor's own cells laid
 * out as a page with their column widths, row heights, merges, borders,
 * fonts, alignment and fills, scaled to the paper's width.
 *
 * Printed from a frame of its own, so nothing of the app around it (menus,
 * toolbars, the editor's canvas) reaches the paper.
 */

export type Orientation = 'portrait' | 'landscape'

export interface PrintSetup {
  orientation: Orientation
  /** Excel's paper code: 1 Letter, 5 Legal, 9 A4, 14 Folio (8.5 x 13). */
  paperSize?: number
  /** cells ("row_col", from 0) the file marks shrink-to-fit, which the editor doesn't keep */
  shrink?: Set<string>
}

// inches, portrait
const PAPER: Record<number, [number, number]> = {
  1: [8.5, 11], 5: [8.5, 14], 9: [8.27, 11.69], 14: [8.5, 13],
}
const MARGIN_IN = 0.3
const PX_PER_IN = 96

type Cell = NonNullable<NonNullable<Sheet['data']>[number][number]>
type Side = { style?: number; color?: string }
type Sides = { l?: Side; r?: Side; t?: Side; b?: Side }

export function printSheet(sheet: Sheet, setup: PrintSetup): void {
  const html = sheetHtml(sheet, setup)
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  document.body.append(frame)
  frame.srcdoc = html
  frame.onload = () => {
    const win = frame.contentWindow
    if (!win) return
    win.focus()
    win.print()
    // the dialog blocks until it's closed; the frame goes after
    setTimeout(() => frame.remove(), 1000)
  }
}

// ── the page ────────────────────────────────────────────────────────────────

export function sheetHtml(sheet: Sheet, setup: PrintSetup): string {
  const data = sheet.data ?? []
  const config = sheet.config ?? {}
  const defaultW = sheet.defaultColWidth ?? 72
  const defaultH = sheet.defaultRowHeight ?? 19
  const colHidden = (config.colhidden ?? {}) as Record<string, number>
  const rowHidden = (config.rowhidden ?? {}) as Record<string, number>

  const borders = collectBorders(config.borderInfo ?? [])
  const { lastRow, lastCol } = usedRange(data, borders)

  const cols: number[] = []
  for (let c = 0; c <= lastCol; c++) if (colHidden[c] === undefined) cols.push(c)
  const width = (c: number) => Number(config.columnlen?.[c] ?? defaultW)
  const height = (r: number) => Number(config.rowlen?.[r] ?? defaultH)

  const tableWidth = cols.reduce((sum, c) => sum + width(c), 0)
  const [pw, ph] = PAPER[setup.paperSize ?? 1] ?? PAPER[1]!
  const [pageW, pageH] = setup.orientation === 'landscape' ? [ph, pw] : [pw, ph]
  const printable = (pageW - 2 * MARGIN_IN) * PX_PER_IN
  const zoom = Math.min(1, printable / Math.max(tableWidth, 1))

  const rows: string[] = []
  for (let r = 0; r <= lastRow; r++) {
    if (rowHidden[r] !== undefined) continue
    const cells: string[] = []
    for (const c of cols) {
      const cell = data[r]?.[c] ?? null
      // covered by a merge started elsewhere
      if (cell?.mc && cell.mc.rs === undefined) continue
      const rs = cell?.mc?.rs ?? 1
      const cs = cell?.mc?.cs ?? 1
      const span = cs > 1 ? cols.filter((x) => x >= c && x < c + cs).length : 1
      const rowSpan = rs > 1 ? countVisible(r, rs, rowHidden) : 1
      // what Excel does with text wider than its cell: it runs on over empty
      // cells to the right, and shrinks (the forms' cells are shrink-to-fit,
      // which the editor doesn't keep) when the next cell has something in it
      const spanned = cols.filter((x) => x >= c && x < c + cs)
      const room = spanned.reduce((sum, x) => sum + width(x), 0)
      const next = cols.find((x) => x >= c + cs)
      const nextCell = next === undefined ? null : data[r]?.[next] ?? null
      const crowded = !!nextCell && (displayText(nextCell) !== '' || !!nextCell.mc)
      const shrink = setup.shrink?.has(`${r}_${c}`) ?? false
      cells.push(td(cell, r, c, rs, cs, span, rowSpan, borders, { room, crowded, shrink }))
    }
    rows.push(`<tr style="height:${height(r)}px">${cells.join('')}</tr>`)
  }

  const colgroup = cols.map((c) => `<col style="width:${width(c)}px">`).join('')

  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(sheet.name)}</title><style>
@page { size: ${pageW}in ${pageH}in; margin: ${MARGIN_IN}in; }
html, body { margin: 0; padding: 0; background: #fff; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
table { border-collapse: collapse; table-layout: fixed; width: ${tableWidth}px; zoom: ${zoom}; }
td { padding: 0 2px; overflow: visible; white-space: pre; vertical-align: bottom;
     font: 10pt Arial, sans-serif; color: #000; box-sizing: border-box; }
td.wrap { white-space: pre-wrap; overflow-wrap: anywhere; }
tr { break-inside: avoid; page-break-inside: avoid; }
</style></head><body><table><colgroup>${colgroup}</colgroup><tbody>${rows.join('')}</tbody></table></body></html>`
}

function td(
  cell: Cell | null, r: number, c: number, rs: number, cs: number, span: number, rowSpan: number,
  borders: Map<string, Sides>, fit: { room: number; crowded: boolean; shrink: boolean },
): string {
  const css: string[] = []
  // a merged block takes its outer edges from the cells along them
  const edge = (side: keyof Sides) => {
    if (rs === 1 && cs === 1) return borders.get(`${r}_${c}`)?.[side]
    const cells: [number, number][] = []
    if (side === 't') for (let x = c; x < c + cs; x++) cells.push([r, x])
    if (side === 'b') for (let x = c; x < c + cs; x++) cells.push([r + rs - 1, x])
    if (side === 'l') for (let y = r; y < r + rs; y++) cells.push([y, c])
    if (side === 'r') for (let y = r; y < r + rs; y++) cells.push([y, c + cs - 1])
    for (const [y, x] of cells) {
      const s = borders.get(`${y}_${x}`)?.[side]
      if (s?.style) return s
    }
    return undefined
  }
  for (const [side, prop] of [['t', 'top'], ['b', 'bottom'], ['l', 'left'], ['r', 'right']] as const) {
    const s = edge(side)
    if (s?.style) css.push(`border-${prop}:${borderCss(s)}`)
  }

  let text = ''
  let numeric = false
  if (cell) {
    text = displayText(cell)
    numeric = cell.ct?.t === 'n' || typeof cell.v === 'number'
    if (cell.bl) css.push('font-weight:bold')
    if (cell.it) css.push('font-style:italic')
    const deco = [cell.un ? 'underline' : '', cell.cl ? 'line-through' : ''].filter(Boolean).join(' ')
    if (deco) css.push(`text-decoration:${deco}`)
    const family = typeof cell.ff === 'string' && cell.ff ? cell.ff.replace(/['"]/g, '') : 'Arial'
    let size = cell.fs ? Number(cell.fs) : 10
    const wraps = String(cell.tb ?? '') === '2'
    // left-aligned text may run on; centred or right-aligned would spill both ways
    const leftAligned = cell.ht === undefined || cell.ht === null ? !numeric : Number(cell.ht) === 1
    if (text && !wraps && (fit.shrink || fit.crowded || !leftAligned || cs > 1)) {
      const room = fit.room - 4 // the cell's padding
      const wide = textWidth(text, `${cell.it ? 'italic ' : ''}${cell.bl ? 'bold ' : ''}${size}pt '${family}'`)
      if (wide > room && room > 0) {
        size = Math.max(size * 0.5, Math.floor((size * room / wide) * 10) / 10)
        css.push('overflow:hidden')
      }
    }
    if (cell.fs || size !== 10) css.push(`font-size:${size}pt`)
    // single quotes: this sits inside a double-quoted style attribute
    if (cell.ff && typeof cell.ff === 'string') css.push(`font-family:'${family}',Arial,sans-serif`)
    if (cell.fc) css.push(`color:${cell.fc}`)
    if (cell.bg) css.push(`background:${cell.bg}`)
    const ht = cell.ht === undefined || cell.ht === null ? null : Number(cell.ht)
    css.push(`text-align:${ht === 0 ? 'center' : ht === 2 ? 'right' : ht === 1 ? 'left' : numeric ? 'right' : 'left'}`)
    const vt = cell.vt === undefined || cell.vt === null ? null : Number(cell.vt)
    if (vt !== null) css.push(`vertical-align:${vt === 0 ? 'middle' : vt === 1 ? 'top' : 'bottom'}`)
  }
  const wrap = cell && String(cell.tb ?? '') === '2' ? ' class="wrap"' : ''
  const spans = `${span > 1 ? ` colspan="${span}"` : ''}${rowSpan > 1 ? ` rowspan="${rowSpan}"` : ''}`
  return `<td${spans}${wrap}${css.length ? ` style="${css.join(';')}"` : ''}>${esc(text)}</td>`
}

let measurer: CanvasRenderingContext2D | null = null

/** how wide `text` is in px at a CSS font, as the page will draw it */
function textWidth(text: string, font: string): number {
  measurer ??= document.createElement('canvas').getContext('2d')
  if (!measurer) return 0
  measurer.font = font
  return Math.max(...text.split('\n').map((line) => measurer!.measureText(line).width))
}

function displayText(cell: Cell): string {
  const ct = cell.ct as { t?: string; fa?: string; s?: { v?: string }[] } | undefined
  if (ct?.t === 'inlineStr' && Array.isArray(ct.s)) return ct.s.map((run) => run.v ?? '').join('')
  if (cell.m !== undefined && cell.m !== null) return String(cell.m)
  if (cell.v === undefined || cell.v === null || cell.v === '') return ''
  // cells opened from a file carry the value and its format but no display
  // text yet: format it the way the grid does (1,500.00, "-" for a zero)
  if (ct?.t === 'n' && ct.fa && ct.fa !== 'General') {
    try {
      return String(formatValue(ct.fa, cell.v))
    } catch {
      // fall through to the plain value
    }
  }
  return String(cell.v)
}

// ── borders ─────────────────────────────────────────────────────────────────

function borderCss(side: Side): string {
  const color = side.color || '#000'
  switch (Number(side.style)) {
    case 2: return `1px solid ${color}`
    case 3: return `1px dotted ${color}`
    case 4: case 5: case 6: return `1px dashed ${color}`
    case 7: return `3px double ${color}`
    case 8: return `2px solid ${color}`
    case 9: case 10: case 11: case 12: return `2px dashed ${color}`
    case 13: return `3px solid ${color}`
    default: return `1px solid ${color}`
  }
}

type BorderInfo = {
  rangeType?: string
  value?: { row_index: number; col_index: number } & Sides
  borderType?: string
  style?: number | string
  color?: string
  range?: { row: [number, number]; column: [number, number] }[]
}

/** Every cell's four sides, from both kinds of entry the editor keeps. */
function collectBorders(info: BorderInfo[]): Map<string, Sides> {
  const map = new Map<string, Sides>()
  const put = (r: number, c: number, side: keyof Sides, s: Side | undefined) => {
    const key = `${r}_${c}`
    const cur = map.get(key) ?? {}
    cur[side] = s
    map.set(key, cur)
  }
  for (const b of info) {
    if (b.rangeType === 'cell' && b.value) {
      const { row_index: r, col_index: c } = b.value
      for (const side of ['l', 'r', 't', 'b'] as const) if (b.value[side]) put(r, c, side, b.value[side])
      continue
    }
    // a border drawn with the toolbar across a selection
    const style: Side = { style: Number(b.style ?? 1), color: b.color ?? '#000' }
    const none = b.borderType === 'border-none'
    for (const range of b.range ?? []) {
      const [r1, r2] = range.row
      const [c1, c2] = range.column
      for (let r = r1; r <= r2; r++) {
        for (let c = c1; c <= c2; c++) {
          const s = none ? undefined : style
          const t = b.borderType
          if (none || t === 'border-all') { put(r, c, 't', s); put(r, c, 'b', s); put(r, c, 'l', s); put(r, c, 'r', s) }
          if (t === 'border-outside') {
            if (r === r1) put(r, c, 't', s)
            if (r === r2) put(r, c, 'b', s)
            if (c === c1) put(r, c, 'l', s)
            if (c === c2) put(r, c, 'r', s)
          }
          if (t === 'border-inside' || t === 'border-horizontal') if (r < r2) put(r, c, 'b', s)
          if (t === 'border-inside' || t === 'border-vertical') if (c < c2) put(r, c, 'r', s)
          if (t === 'border-top' && r === r1) put(r, c, 't', s)
          if (t === 'border-bottom' && r === r2) put(r, c, 'b', s)
          if (t === 'border-left' && c === c1) put(r, c, 'l', s)
          if (t === 'border-right' && c === c2) put(r, c, 'r', s)
        }
      }
    }
  }
  // a right border is the next cell's left, a bottom the next row's top;
  // keeping both sides means a ruled edge prints whichever cell owns it
  for (const [key, sides] of [...map]) {
    const [r, c] = key.split('_').map(Number) as [number, number]
    if (sides.r) put(r, c + 1, 'l', map.get(`${r}_${c + 1}`)?.l ?? sides.r)
    if (sides.b) put(r + 1, c, 't', map.get(`${r + 1}_${c}`)?.t ?? sides.b)
  }
  return map
}

// ── extent ──────────────────────────────────────────────────────────────────

/** The last row and column holding text, a merge or a rule. */
function usedRange(data: NonNullable<Sheet['data']>, borders: Map<string, Sides>): { lastRow: number; lastCol: number } {
  let lastRow = 0
  let lastCol = 0
  data.forEach((row, r) => row?.forEach((cell, c) => {
    if (!cell) return
    const text = displayText(cell).trim()
    const mergeEnd = cell.mc?.rs ? { r: r + cell.mc.rs - 1, c: c + (cell.mc.cs ?? 1) - 1 } : null
    if (text || cell.bg) { lastRow = Math.max(lastRow, r); lastCol = Math.max(lastCol, c) }
    if (mergeEnd) { lastRow = Math.max(lastRow, mergeEnd.r); lastCol = Math.max(lastCol, mergeEnd.c) }
  }))
  for (const [key, sides] of borders) {
    if (!sides.t?.style && !sides.b?.style && !sides.l?.style && !sides.r?.style) continue
    const [r, c] = key.split('_').map(Number) as [number, number]
    // the extra left/top copies above sit one past the real edge
    lastRow = Math.max(lastRow, sides.b?.style || sides.l?.style || sides.r?.style ? r : r - 1)
    lastCol = Math.max(lastCol, sides.r?.style || sides.t?.style || sides.b?.style ? c : c - 1)
  }
  return { lastRow, lastCol }
}

function countVisible(r: number, rs: number, hidden: Record<string, number>): number {
  let n = 0
  for (let y = r; y < r + rs; y++) if (hidden[y] === undefined) n++
  return Math.max(n, 1)
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}
