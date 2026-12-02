import type ExcelJS from 'exceljs'
import { saveFile, XLSX_TYPE } from '@/lib/saveFile'
import type { Amount } from '@/lib/money'

/**
 * Fills the office's own Excel forms with an entry's data and hands back the
 * file to print.
 *
 * This is deliberately not a re-creation of the forms. The workbook the office
 * submitted (`Accounting forms.xlsx`) is bundled unchanged and loaded at run
 * time; we write values into the exact cells and write nothing else, so every
 * border, font, merge and column width stays theirs. What comes out is their
 * form — because it is their form — with the entry typed in.
 *
 * ExcelJS keeps a cell's existing style when only its `.value` is set, which is
 * the whole reason this works: setting `H13` to a number leaves `H13`'s borders
 * and number format exactly as the template drew them.
 */

const TEMPLATE_URL = '/templates/accounting-forms.xlsx'

export interface JevExcelLine {
  code: string
  account: string
  particulars: string
  debit: Amount
  credit: Amount
}

export interface JevExcelData {
  jevNo: string | null
  date: string
  /** GJ, CRJ, CKDJ or CDJ: ticks its box on the form */
  journalType?: string
  /** what the entry is for: written under the accounts, as the form's column says */
  explanation?: string
  lines: JevExcelLine[]
  totalDebit: Amount
  totalCredit: Amount
}

/** JEV sheet layout, read from the template: data rows 13–28, totals on 29. */
const JEV = {
  sheet: 'JEV',
  no: 'J5',
  date: 'J6',
  lgu: 'B5',
  lguLine: 'B5:H5',
  types: 'B8',
  totalLabel: 'B29:G29',
  firstRow: 13,
  lastRow: 28,
  totalDebit: 'H29',
  totalCredit: 'K29',
  cell: (col: string, row: number) => `${col}${row}`,
} as const

/** the LGU line, as the printed voucher has it */
export const LGU_NAME = 'Municipality of Gasan'

const JOURNAL_TYPES = [
  ['CRJ', 'Collection'],
  ['CKDJ', 'Check Disbursement'],
  ['CDJ', 'Cash Disbursement'],
  ['GJ', 'Others'],
] as const

/**
 * Builds the filled JEV workbook and prompts the browser to save it.
 *
 * Amounts are written as numbers so the template's own number format renders
 * them (12,500.00) and Excel treats the column as figures. A single peso amount
 * to two places is exact as a number; the float rule this system enforces is
 * about *arithmetic*, and no arithmetic happens here — the totals are computed
 * upstream in exact centavos and passed in already summed.
 */
export async function downloadJevExcel(data: JevExcelData): Promise<void> {
  const form = await buildJevWorkbook(data)
  saveFile(new Blob([form.buffer], { type: XLSX_TYPE }), form.filename)
}

/** A filled form, ready to download or to open in the spreadsheet editor. */
export interface FilledForm {
  buffer: ArrayBuffer
  filename: string
}

export async function buildJevWorkbook(data: JevExcelData): Promise<FilledForm> {
  const workbook = await loadTemplate()
  const sheet = workbook.getWorksheet(JEV.sheet)
  if (!sheet) throw new Error('The JEV sheet is missing from the form template.')

  sheet.getCell(JEV.no).value = data.jevNo ?? ''
  // J is a sliver of a column: centred, the date ran under "Date:" and lost
  // its year. Left-aligned it runs on into the empty K and L
  const date = sheet.getCell(JEV.date)
  date.value = data.date
  date.style = { ...date.style, alignment: { ...date.style.alignment, horizontal: 'left' } }

  // merges here and below keep each cell's own borders; plain mergeCells
  // copies the first cell's onto the rest and drops the right-hand rules

  // the template draws the LGU line, the type boxes and "T O T A L" as
  // shapes, which neither the spreadsheet editor nor the download keeps:
  // written into the cells instead
  sheet.mergeCellsWithoutStyle(JEV.lguLine)
  const lgu = sheet.getCell(JEV.lgu)
  lgu.value = LGU_NAME
  lgu.style = {
    ...lgu.style,
    // accounting underline: ExcelJS writes a plain single one with no kind
    // named, and the spreadsheet editor then reads it as none
    font: { name: 'Times New Roman', size: 10, underline: 'singleAccounting' },
    alignment: { horizontal: 'center', vertical: 'bottom' },
  }

  const types = sheet.getCell(JEV.types)
  types.value = JOURNAL_TYPES
    .map(([code, label]) => `${data.journalType === code ? '☑' : '☐'} ${label}`)
    .join('            ')
  types.style = { ...types.style, alignment: { ...types.style.alignment, horizontal: 'center' } }

  unmerge(sheet, 'F29:G29')
  sheet.mergeCellsWithoutStyle(JEV.totalLabel)
  const total = sheet.getCell('B29')
  total.value = 'T O T A L   ➡'
  total.style = {
    ...total.style,
    font: { name: 'Times New Roman', size: 11, bold: true },
    alignment: { horizontal: 'center', vertical: 'middle' },
  }

  // the signature rules are shapes too: a line over each name, centred
  for (const range of ['C33:D33', 'H33:K33']) {
    sheet.mergeCellsWithoutStyle(range)
    const { top, left, right } = bounds(sheet, range)
    for (let c = left; c <= right; c++) {
      const cell = sheet.getCell(top, c)
      cell.style = { ...cell.style, border: { ...cell.style.border, top: { style: 'thin' } } }
    }
    const label = sheet.getCell(top, left)
    label.style = { ...label.style, alignment: { ...label.style.alignment, horizontal: 'center' } }
  }

  const rows = JEV.lastRow - JEV.firstRow + 1
  data.lines.slice(0, rows).forEach((line, i) => {
    const row = JEV.firstRow + i
    sheet.getCell(JEV.cell('C', row)).value = line.account
    sheet.getCell(JEV.cell('F', row)).value = line.code
    if (isPositive(line.debit)) money(sheet.getCell(JEV.cell('H', row)), line.debit)
    if (isPositive(line.credit)) money(sheet.getCell(JEV.cell('K', row)), line.credit)
  })

  // "Accounts and Explanation": the explanation goes a line under the last
  // account, when the form still has room for it
  const explanation = data.explanation?.trim()
  const written = Math.min(data.lines.length, rows)
  const explanationRow = JEV.firstRow + written + 1
  const explained = !!explanation && explanationRow <= JEV.lastRow
  if (explained) {
    // across the whole Accounts and Explanation column (C to E), not just C:D
    const wide = `C${explanationRow}:E${explanationRow}`
    if ((sheet.model.merges ?? []).includes(`C${explanationRow}:D${explanationRow}`)) {
      unmerge(sheet, `C${explanationRow}:D${explanationRow}`)
    }
    sheet.mergeCellsWithoutStyle(wide)
    const cell = sheet.getCell(JEV.cell('C', explanationRow))
    cell.value = explanation
    cell.style = {
      ...cell.style,
      alignment: { ...cell.style.alignment, wrapText: true, vertical: 'top', horizontal: 'left' },
    }
    // the row is a fixed height in the template: give it one line of height
    // for each line the wrapped explanation takes (C:E holds ~1 character a
    // unit of column width in the form's 10pt Times)
    const width = 1.1 * ['C', 'D', 'E'].reduce((sum, col) => sum + (sheet.getColumn(col).width ?? 9), 0)
    const wrapped = explanation.split('\n').reduce((n, part) => n + Math.max(1, Math.ceil(part.length / width)), 0)
    sheet.getRow(explanationRow).height = Math.max(15, wrapped * 13)
  }

  money(sheet.getCell(JEV.totalDebit), data.totalDebit)
  money(sheet.getCell(JEV.totalCredit), data.totalCredit)

  // The office's blank template runs wider than one portrait page, so the
  // Credit column spills onto a second sheet. Fit the columns to one page
  // width so a voucher prints on a single sheet, as it is meant to.
  //
  // Margins are pulled in tight and the form centred, so with fit-to-width the
  // voucher fills the sheet rather than sitting small inside wide default
  // margins. 0.2" clears the unprintable edge on ordinary office printers.
  sheet.pageSetup.fitToPage = true
  sheet.pageSetup.fitToWidth = 1
  sheet.pageSetup.fitToHeight = 1
  sheet.pageSetup.horizontalCentered = true
  sheet.pageSetup.verticalCentered = true
  sheet.pageSetup.margins = {
    left: 0.2, right: 0.2, top: 0.2, bottom: 0.2, header: 0, footer: 0,
  }

  // Only the JEV goes to the printer, so the other forms in the workbook are
  // dropped. Done by name to leave the JEV — and its ruled arrow — untouched.
  for (const ws of [...workbook.worksheets]) {
    if (ws.name !== JEV.sheet) workbook.removeWorksheet(ws.id)
  }

  // only the rows the entry uses: its lines, the gap and the explanation.
  // last, so the totals and signatures written above move up with their rows
  const used = Math.max(1, explained ? explanationRow - JEV.firstRow + 1 : written)
  removeRows(sheet, JEV.firstRow + used, rows - used)
  // the form closes its ruled rows with a medium line over TOTAL (row 28's);
  // the last row kept takes it over
  const lastKept = JEV.firstRow + used - 1
  for (const col of 'BCDEFGHIJKL') {
    const cell = sheet.getCell(JEV.cell(col, lastKept))
    cell.style = { ...cell.style, border: { ...cell.style.border, bottom: { style: 'medium' } } }
  }

  const name = data.jevNo ? `JEV-${data.jevNo}` : `JEV-${data.date}`
  return toForm(workbook, `${name}.xlsx`)
}

/** a range's corners as row and column numbers, "C33:D33" -> 33, 3, 33, 4 */
function bounds(ws: ExcelJS.Worksheet, range: string) {
  const [first = range, last = first] = range.split(':')
  const from = ws.getCell(first)
  const to = ws.getCell(last)
  return { top: Number(from.row), left: Number(from.col), bottom: Number(to.row), right: Number(to.col) }
}

/** unMergeCells wipes the borders of every cell in the range; these keep theirs */
function unmerge(ws: ExcelJS.Worksheet, range: string): void {
  const { top, left, bottom, right } = bounds(ws, range)
  const kept: [number, number, Partial<ExcelJS.Borders>][] = []
  for (let r = top; r <= bottom; r++) {
    for (let c = left; c <= right; c++) {
      kept.push([r, c, { ...ws.getCell(r, c).border }])
    }
  }
  ws.unMergeCells(range)
  for (const [r, c, border] of kept) {
    const cell = ws.getCell(r, c)
    cell.style = { ...cell.style, border }
  }
}

/**
 * Takes rows out and closes the gap. ExcelJS moves the cells but not the
 * merged ranges, so the ones at or below the cut are taken apart and put
 * back where their rows went; ranges inside the cut go with it.
 */
export function removeRows(ws: ExcelJS.Worksheet, start: number, count: number): void {
  if (count <= 0) return
  const end = start + count - 1
  const span = (range: string) => (range.match(/\d+/g) ?? []).map(Number)
  const affected = (ws.model.merges ?? []).filter((m) => Math.max(...span(m)) >= start)
  affected.forEach((m) => unmerge(ws, m))
  const lastRow = ws.rowCount
  ws.spliceRows(start, count)
  // splice leaves the borders on the rows it emptied at the bottom
  for (let r = lastRow - count + 1; r <= lastRow; r++) {
    ws.getRow(r).eachCell({ includeEmpty: true }, (cell) => {
      cell.value = null
      cell.style = {}
    })
  }
  for (const m of affected) {
    const [top, bottom] = [Math.min(...span(m)), Math.max(...span(m))]
    if (top >= start && bottom <= end) continue
    const moved = top > end ? m.replace(/([A-Z]+)(\d+)/g, (_, col: string, row: string) => `${col}${Number(row) - count}`) : m
    ws.mergeCellsWithoutStyle(moved)
  }
}

/**
 * Gives `row` the bottom rules of `from`: the line a form closes its ruled rows
 * with, for when the rows after `row` are about to go.
 */
export function closeRowsWith(ws: ExcelJS.Worksheet, row: number, from: number): void {
  if (row === from) return
  for (let c = 1; c <= ws.columnCount; c++) {
    const bottom = ws.getCell(from, c).border?.bottom
    if (!bottom?.style) continue
    const cell = ws.getCell(row, c)
    cell.style = { ...cell.style, border: { ...cell.style.border, bottom: { ...bottom } } }
  }
}

/** The last row with anything on it, a value or a rule: where printing stops. */
export function lastUsedRow(ws: ExcelJS.Worksheet): number {
  let last = 1
  // includeEmpty: a cell carrying only a rule counts as empty otherwise
  ws.eachRow({ includeEmpty: true }, (row, r) => {
    row.eachCell({ includeEmpty: true }, (cell) => {
      const b = cell.border
      const ruled = !!(b?.top?.style || b?.bottom?.style || b?.left?.style || b?.right?.style)
      if ((cell.value !== null && cell.value !== undefined && cell.value !== '') || ruled) last = Math.max(last, r)
    })
  })
  return last
}

export async function toForm(workbook: ExcelJS.Workbook, filename: string): Promise<FilledForm> {
  return { buffer: (await workbook.xlsx.writeBuffer()) as ArrayBuffer, filename }
}

export async function loadTemplate(): Promise<ExcelJS.Workbook> {
  const response = await fetch(TEMPLATE_URL)
  if (!response.ok) {
    throw new Error('The form template could not be loaded. Reload the page and try again.')
  }
  const buffer = await response.arrayBuffer()
  // loaded on first export rather than at startup: it is most of the bundle
  const { default: Excel } = await import('exceljs')
  const workbook = new Excel.Workbook()
  await workbook.xlsx.load(buffer)
  return workbook
}

export async function save(workbook: ExcelJS.Workbook, filename: string): Promise<void> {
  const buffer = await workbook.xlsx.writeBuffer()
  saveFile(new Blob([buffer], { type: XLSX_TYPE }), filename)
}

/**
 * Writes an amount as a number the office's way: grouped, two decimals.
 *
 * The one place an amount becomes a JavaScript number, deliberately. An .xlsx
 * stores every number as a double whatever writes it, so a string would only
 * turn the column into text Excel cannot total. Nothing is added or multiplied
 * here — the totals arrive already summed in exact centavos — and a peso
 * figure of up to fifteen digits survives the conversion unchanged.
 */
export function money(cell: ExcelJS.Cell, amount: Amount): void {
  cell.value = Number(amount) // check-money: allow — written once to a cell Excel keeps as a double
  cell.numFmt = '#,##0.00'
}

export function isPositive(amount: Amount): boolean {
  return !!amount && amount !== '0.00' && !amount.startsWith('-')
}
