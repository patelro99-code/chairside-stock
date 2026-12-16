// v6 milestone 2: importers. Pure parsing only (tests call these directly); writes are in catalogueRepo.ts.
//
// C1: catalogue data enters only through a file a person uploads, a supplier portal price list, a licensed feed
// recorded as a DataSource, or manual entry. Nothing in this file (or anywhere in src/) fetches a supplier's or a
// manufacturer's web page; src/test/v6-import.test.ts greps the source to keep it that way.
//
// Accepted: comma-, tab- or pipe-delimited text (CSV, TSV, TXT). Not accepted: .xlsx, which would need a parser
// library (a new runtime dependency): that is a question for Rohit.

import { checkGtin } from './catalogue'
import type { GtinLevel } from './types'

// ---------- splitting ----------

export type Delimiter = ',' | '\t' | '|'

/** Strip a UTF-8 byte order mark. */
export const stripBom = (text: string) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

/** The delimiter used in the first non-empty line, counted outside quotes. Ties go to comma. */
export function detectDelimiter(text: string): Delimiter {
  const line = stripBom(text).split(/\r?\n/).find((l) => l.trim()) ?? ''
  const count: Record<Delimiter, number> = { ',': 0, '\t': 0, '|': 0 }
  let q = false
  for (const ch of line) {
    if (ch === '"') q = !q
    else if (!q && (ch === ',' || ch === '\t' || ch === '|')) count[ch]++
  }
  if (count['\t'] > count[','] && count['\t'] >= count['|']) return '\t'
  if (count['|'] > count[',']) return '|'
  return ','
}

/** Split delimited text into rows of cells. Quoted cells may hold the delimiter, quotes ("") and line breaks. */
export function splitDelimited(text: string, delim: Delimiter = ','): string[][] {
  const s = stripBom(text)
  const out: string[][] = []
  let row: string[] = []
  let cell = ''
  let q = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"' && cell === '') q = true
    else if (ch === delim) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++
      row.push(cell); out.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell || row.length) { row.push(cell); out.push(row) }
  return out
}

// ---------- the fields a supplier file can carry ----------

export const RICH_FIELDS = [
  'sku', 'description', 'manufacturer', 'brand', 'ref', 'gtin', 'gtinLevel', 'packDescription', 'unitsPerPack', 'unit',
  'price', 'listPrice', 'vatRate', 'productUrl', 'imageUrl', 'category',
] as const
export type RichField = typeof RICH_FIELDS[number]
/** field → column index (absent = not in the file). */
export type ColumnMapping = Partial<Record<RichField, number>>

export const FIELD_LABEL: Record<RichField, string> = {
  sku: 'Supplier code', description: 'Description', manufacturer: 'Manufacturer', brand: 'Brand', ref: 'Manufacturer REF', gtin: 'GTIN / EAN',
  gtinLevel: 'GTIN level', packDescription: 'Pack', unitsPerPack: 'Units per pack', unit: 'Unit', price: 'Price ex VAT', listPrice: 'List price',
  vatRate: 'VAT rate', productUrl: 'Product link', imageUrl: 'Image link', category: 'Category',
}

/** Header words for each field, most specific first. Extends parseCatalogueCsv's loose matching. */
const HINTS: [RichField, string[]][] = [
  ['gtinLevel', ['gtin level', 'barcode level', 'pack level', 'level']],
  ['listPrice', ['list price', 'rrp', 'list']],
  ['unitsPerPack', ['units per pack', 'pack qty', 'pack quantity', 'qty per pack', 'units', 'pack size', 'per pack']],
  ['packDescription', ['pack description', 'pack desc', 'packaging', 'pack']],
  ['ref', ['manufacturer ref', 'mfr ref', 'manufacturer code', 'mfr code', 'catalogue number', 'catalog number', 'cat no', 'ref', 'mpn', 'part number']],
  ['sku', ['supplier code', 'sku', 'product code', 'item code', 'stock code', 'our code', 'code', 'item']],
  ['gtin', ['gtin', 'ean', 'barcode', 'upc']],
  ['manufacturer', ['manufacturer', 'maker', 'mfr', 'make']],
  ['brand', ['brand', 'range']],
  ['description', ['description', 'product name', 'name', 'product', 'title']],
  ['price', ['price ex vat', 'net price', 'your price', 'unit price', 'price', 'cost', 'pence']],
  ['vatRate', ['vat rate', 'vat %', 'vat code', 'vat', 'tax']],
  ['unit', ['unit of measure', 'uom', 'unit']],
  ['imageUrl', ['image url', 'image', 'picture', 'photo']],
  ['productUrl', ['product url', 'url', 'link']],
  ['category', ['category', 'group', 'type']],
]

/** Guess which column is which from the header row. Each column is used once, specific names first. */
export function guessMapping(headers: string[]): ColumnMapping {
  const h = headers.map((x) => x.toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim())
  const taken = new Set<number>()
  const out: ColumnMapping = {}
  // exact header matches win over partial ones
  for (const pass of ['exact', 'partial'] as const) {
    for (const [field, words] of HINTS) {
      if (out[field] !== undefined) continue
      for (const w of words) {
        const i = h.findIndex((x, idx) => !taken.has(idx) && (pass === 'exact' ? x === w : x.includes(w)))
        if (i >= 0) { out[field] = i; taken.add(i); break }
      }
    }
  }
  return out
}

/** "Price (pence)" or "price_p" means the column is already in pence. */
export const headerSaysPence = (header: string | undefined) => !!header && /\bpence\b|\(p\)|_p$|\bin p\b/i.test(header)

/**
 * Money to pence. Accepts "£1,234.50", "1234.5", "12" and "€3,99"-free UK forms. With inPence, the cell is whole pence.
 * Returns undefined for anything that is not a clear number (never a guess).
 */
export function parsePrice(raw: string | undefined, inPence = false): number | undefined {
  if (raw === undefined) return undefined
  const s = raw.trim().replace(/^£/, '').replace(/,/g, '').replace(/\s/g, '').replace(/^GBP/i, '')
  if (!s) return undefined
  if (!/^-?\d+(\.\d+)?$/.test(s)) return undefined
  const n = Number(s)
  if (!Number.isFinite(n) || n < 0) return undefined
  return inPence ? Math.round(n) : Math.round(n * 100)
}

/** VAT as a fraction: "20%", "20", "0.2", "Z" (zero), "S" (standard). Unknown codes stay undefined. */
export function parseVat(raw: string | undefined): number | undefined {
  if (!raw?.trim()) return undefined
  const s = raw.trim().toUpperCase()
  if (s === 'S') return 0.2
  if (s === 'Z' || s === 'E') return 0
  const n = Number(s.replace('%', ''))
  if (!Number.isFinite(n)) return undefined
  return n > 1 ? n / 100 : n
}

const LEVELS: Record<string, GtinLevel> = { each: 'each', unit: 'each', ea: 'each', inner: 'inner', pack: 'pack', box: 'pack', bx: 'pack', case: 'case', carton: 'case', cs: 'case', outer: 'case' }
export const parseLevel = (raw: string | undefined): GtinLevel | undefined => (raw ? LEVELS[raw.trim().toLowerCase()] : undefined)

/** "Box of 12", "12 x 1", "Pack 50", "Case of 200 (10 x 20)" → units. Only clear forms; otherwise undefined. */
export function unitsFromPackText(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const s = raw.toLowerCase()
  const times = s.match(/(\d+)\s*x\s*(\d+)/)
  if (times) return Number(times[1]) * Number(times[2])
  const of = s.match(/(?:of|pack|box|case|bag|tub|tube|pk)\s*(\d+)/)
  if (of) return Number(of[1])
  const bare = s.match(/^\s*(\d+)\s*$/)
  return bare ? Number(bare[1]) : undefined
}

// ---------- the richer parser, beside parseCatalogueCsv ----------

export interface RichCatalogueRow {
  rowNo: number
  sku: string
  description: string
  manufacturer?: string
  brand?: string
  ref?: string
  gtin?: string
  gtinLevel?: GtinLevel
  packDescription?: string
  unitsPerPack?: number
  unit?: string
  pricePence?: number
  listPricePence?: number
  vatRate?: number
  productUrl?: string
  /** Kept only as text. Ignored unless the file's DataSource carries an image licence (C5), and never hot-linked. */
  imageUrl?: string
  categoryHint?: string
}

export interface RowError { rowNo: number; message: string }

export interface ParseResult {
  rows: RichCatalogueRow[]
  errors: RowError[]
  headers: string[]
  mapping: ColumnMapping
  delimiter: Delimiter
  pricesInPence: boolean
}

export interface ParseOptions { mapping?: ColumnMapping; delimiter?: Delimiter; pricesInPence?: boolean }

/** Turn one split line into a row, or an error. */
function toRow(cols: string[], rowNo: number, m: ColumnMapping, pence: boolean): { row?: RichCatalogueRow; error?: string } {
  const get = (f: RichField) => (m[f] !== undefined ? cols[m[f]!]?.trim() || undefined : undefined)
  const sku = get('sku')
  if (!sku) return { error: 'No supplier code' }
  const priceRaw = get('price')
  const pricePence = parsePrice(priceRaw, pence)
  if (priceRaw !== undefined && pricePence === undefined) return { error: `Price "${priceRaw}" is not a number` }
  const listRaw = get('listPrice')
  const listPricePence = parsePrice(listRaw, pence)
  if (listRaw !== undefined && listPricePence === undefined) return { error: `List price "${listRaw}" is not a number` }
  const g = checkGtin(get('gtin'))
  if (g.error) return { error: g.error }
  const packDescription = get('packDescription')
  const upRaw = get('unitsPerPack')
  const unitsPerPack = upRaw !== undefined ? (Number.isFinite(Number(upRaw)) && Number(upRaw) > 0 ? Math.round(Number(upRaw)) : undefined) : unitsFromPackText(packDescription)
  if (upRaw !== undefined && unitsPerPack === undefined) return { error: `Units per pack "${upRaw}" is not a whole number` }
  const levelRaw = get('gtinLevel')
  const gtinLevel = parseLevel(levelRaw)
  const row: RichCatalogueRow = {
    rowNo, sku, description: get('description') ?? sku, manufacturer: get('manufacturer'), brand: get('brand'), ref: get('ref'),
    gtin: g.gtin14, gtinLevel, packDescription, unitsPerPack, unit: get('unit'), pricePence, listPricePence, vatRate: parseVat(get('vatRate')),
    productUrl: get('productUrl'), imageUrl: get('imageUrl'), categoryHint: get('category'),
  }
  for (const k of Object.keys(row) as (keyof RichCatalogueRow)[]) if (row[k] === undefined) delete row[k]
  return { row }
}

/**
 * Parse a supplier price file: comma, tab or pipe delimited, quoted cells, a BOM and Windows line ends. GTINs are
 * checked (a wrong check digit is an error, never silently fixed) and normalised to GTIN-14. Rows that fail are
 * reported with their row number; the rest are returned.
 */
export function parseCatalogueFile(text: string, opts: ParseOptions = {}): ParseResult {
  const delimiter = opts.delimiter ?? detectDelimiter(text)
  const lines = splitDelimited(text, delimiter)
  const headers = (lines[0] ?? []).map((h) => h.trim())
  const mapping = opts.mapping ?? guessMapping(headers)
  const pricesInPence = opts.pricesInPence ?? headerSaysPence(mapping.price !== undefined ? headers[mapping.price] : undefined)
  const rows: RichCatalogueRow[] = []
  const errors: RowError[] = []
  if (!lines.length) return { rows, errors: [{ rowNo: 0, message: 'Empty file' }], headers, mapping, delimiter, pricesInPence }
  if (mapping.sku === undefined) errors.push({ rowNo: 1, message: 'No supplier code column: choose one' })
  else for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]
    if (cols.every((c) => !c.trim())) continue
    const r = toRow(cols, i + 1, mapping, pricesInPence)
    if (r.row) rows.push(r.row)
    else errors.push({ rowNo: i + 1, message: r.error! })
  }
  return { rows, errors, headers, mapping, delimiter, pricesInPence }
}

/**
 * The same parse in chunks, yielding to the page between them, so a 50,000-line file never freezes the screen.
 * The Web Worker (importWorker.ts) runs this off the main thread; without a Worker (tests, old browsers) it still
 * yields every chunk.
 */
export async function parseInChunks(text: string, opts: ParseOptions & { chunk?: number; onProgress?: (done: number, total: number) => void } = {}): Promise<ParseResult> {
  const delimiter = opts.delimiter ?? detectDelimiter(text)
  const lines = splitDelimited(text, delimiter)
  const headers = (lines[0] ?? []).map((h) => h.trim())
  const mapping = opts.mapping ?? guessMapping(headers)
  const pricesInPence = opts.pricesInPence ?? headerSaysPence(mapping.price !== undefined ? headers[mapping.price] : undefined)
  const rows: RichCatalogueRow[] = []
  const errors: RowError[] = []
  const chunk = opts.chunk ?? 2000
  if (mapping.sku === undefined) return { rows, errors: [{ rowNo: 1, message: 'No supplier code column: choose one' }], headers, mapping, delimiter, pricesInPence }
  for (let start = 1; start < lines.length; start += chunk) {
    for (let i = start; i < Math.min(lines.length, start + chunk); i++) {
      const cols = lines[i]
      if (cols.every((c) => !c.trim())) continue
      const r = toRow(cols, i + 1, mapping, pricesInPence)
      if (r.row) rows.push(r.row)
      else errors.push({ rowNo: i + 1, message: r.error! })
    }
    opts.onProgress?.(Math.min(lines.length - 1, start + chunk - 1), lines.length - 1)
    await new Promise((res) => setTimeout(res, 0))
  }
  return { rows, errors, headers, mapping, delimiter, pricesInPence }
}

// ---------- the practice's own invoices: "last price paid" ----------

export interface InvoiceLineRow { rowNo: number; sku: string; description?: string; qty: number; unitPricePence: number; date: string }

/** A CSV of the practice's own past invoice lines: supplier code, description, quantity, unit price, date. */
export function parseInvoiceLines(text: string): { rows: InvoiceLineRow[]; errors: RowError[] } {
  const delimiter = detectDelimiter(text)
  const lines = splitDelimited(text, delimiter)
  const h = (lines[0] ?? []).map((x) => x.toLowerCase().trim())
  const col = (...names: string[]) => { for (const n of names) { const i = h.findIndex((x) => x.includes(n)); if (i >= 0) return i } return -1 }
  const iSku = col('supplier code', 'code', 'sku'), iDesc = col('description', 'name'), iQty = col('qty', 'quantity'), iPrice = col('unit price', 'price'), iDate = col('date')
  const errors: RowError[] = []
  if (iSku < 0 || iPrice < 0 || iDate < 0) return { rows: [], errors: [{ rowNo: 1, message: 'Need supplier code, unit price and date columns' }] }
  const rows: InvoiceLineRow[] = []
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i]
    if (c.every((x) => !x.trim())) continue
    const price = parsePrice(c[iPrice])
    const date = (c[iDate] ?? '').trim()
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : /^(\d{2})\/(\d{2})\/(\d{4})$/.test(date) ? date.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, '$3-$2-$1') : undefined
    if (!c[iSku]?.trim() || price === undefined || !iso) { errors.push({ rowNo: i + 1, message: 'Missing code, price or a date (YYYY-MM-DD or DD/MM/YYYY)' }); continue }
    rows.push({ rowNo: i + 1, sku: c[iSku].trim(), description: iDesc >= 0 ? c[iDesc]?.trim() : undefined, qty: iQty >= 0 ? Number(c[iQty]) || 1 : 1, unitPricePence: price, date: iso })
  }
  return { rows, errors }
}

/** The latest price paid per supplier code. */
export function lastPricePaid(rows: InvoiceLineRow[]): Map<string, { pence: number; date: string }> {
  const out = new Map<string, { pence: number; date: string }>()
  for (const r of rows) { const cur = out.get(r.sku); if (!cur || r.date >= cur.date) out.set(r.sku, { pence: r.unitPricePence, date: r.date }) }
  return out
}

// ---------- public device data: the AccessGUDID delimited download format ----------
//
// Implemented against small hand-written fixtures only (src/test/fixtures/gudid-*.txt). Nothing is downloaded.
// The column names follow the AccessGUDID "delimited" full release as we understand it (pipe-delimited device.txt and
// identifiers.txt); they must be confirmed against a real release before use, and are listed as unconfirmed in the
// write-up. Licensing: D-U-N-S labeler fields are dropped (their terms restrict commercial use), and GMDN terms are
// dropped (a GMDN Agency licence is needed for commercial services built on them). Every GUDID-derived field is a US
// record and is marked "US record, confirm for UK packs".

export const GUDID_DROPPED = /duns|gmdn/i

export const US_RECORD_NOTE = 'US record, confirm for UK packs'

export interface GudidRow extends RichCatalogueRow { usRecord: true; publicDeviceRecordKey?: string }

/** Parse device.txt and identifiers.txt into one row per device, with GTINs per pack level. Drops D-U-N-S and GMDN fields. */
export function parseGudid(deviceTxt: string, identifiersTxt = ''): { rows: GudidRow[]; errors: RowError[]; dropped: string[] } {
  const dev = splitDelimited(deviceTxt, '|')
  const head = (dev[0] ?? []).map((h) => h.trim())
  const dropped = head.filter((h) => GUDID_DROPPED.test(h))
  const at = (name: string) => head.findIndex((h) => h.toLowerCase() === name.toLowerCase())
  const iDi = at('primaryDi'), iKey = at('publicDeviceRecordKey'), iBrand = at('brandName'), iModel = at('versionModelNumber'), iCat = at('catalogNumber'), iCompany = at('companyName'), iDesc = at('deviceDescription')
  const errors: RowError[] = []
  if (iDi < 0) return { rows: [], errors: [{ rowNo: 1, message: 'Not an AccessGUDID device file (no primaryDi column)' }], dropped }
  const ids = splitDelimited(identifiersTxt, '|')
  const ih = (ids[0] ?? []).map((h) => h.trim().toLowerCase())
  const j = (n: string) => ih.indexOf(n.toLowerCase())
  const jKey = j('primaryDi'), jDi = j('deviceId'), jType = j('deviceIdType'), jContains = j('containsDINumber'), jQty = j('pkgQuantity')
  const packs = new Map<string, { di: string; contains: string; qty: number }[]>()
  for (const r of ids.slice(1)) {
    if (jKey < 0 || jDi < 0) break
    if ((r[jType] ?? '').trim().toLowerCase() !== 'package') continue
    const list = packs.get(r[jKey]) ?? []
    list.push({ di: r[jDi].trim(), contains: (r[jContains] ?? '').trim(), qty: Number(r[jQty]) || 0 })
    packs.set(r[jKey], list)
  }
  const rows: GudidRow[] = []
  dev.slice(1).forEach((c, n) => {
    if (c.every((x) => !x.trim())) return
    const g = checkGtin(c[iDi]?.trim())
    if (g.error || !g.gtin14) { errors.push({ rowNo: n + 2, message: g.error ?? 'No device identifier' }); return }
    const get = (i: number) => (i >= 0 ? c[i]?.trim() || undefined : undefined)
    const base: GudidRow = {
      rowNo: n + 2, sku: get(iCat) ?? g.gtin14, description: get(iDesc) ?? get(iBrand) ?? g.gtin14, manufacturer: get(iCompany), brand: get(iBrand),
      ref: get(iCat), gtin: g.gtin14, gtinLevel: 'each', unitsPerPack: 1, usRecord: true, publicDeviceRecordKey: get(iKey),
      ...(get(iModel) ? { packDescription: `Model ${get(iModel)}` } : {}),
    }
    rows.push(base)
    // package levels: units = quantity x the units of what the package contains
    const units = new Map<string, number>([[c[iDi].trim(), 1]])
    const list = [...(packs.get(c[iDi].trim()) ?? [])]
    for (let guard = 0; guard < 4 && list.length; guard++) {
      for (const p of [...list]) {
        const inner = units.get(p.contains)
        if (inner === undefined) continue
        const pg = checkGtin(p.di)
        list.splice(list.indexOf(p), 1)
        if (!pg.gtin14) { errors.push({ rowNo: n + 2, message: `Package identifier ${p.di}: ${pg.error}` }); continue }
        units.set(p.di, inner * p.qty)
        rows.push({ ...base, sku: `${base.sku}#${pg.gtin14}`, gtin: pg.gtin14, gtinLevel: inner === 1 ? 'pack' : 'case', unitsPerPack: inner * p.qty })
      }
    }
  })
  return { rows, errors, dropped }
}

// ---------- placeholders that refuse ----------

export const NOT_SET_UP = "Not set up: needs Rohit's go-ahead and an access agreement"

export interface GtinCheckService { check(gtin: string): Promise<{ valid: boolean; owner?: string }> }
export interface UdiRegistry { lookup(udiDi: string): Promise<RichCatalogueRow | undefined> }

/** GS1 UK GTIN check: access is for members or partners and may cost money. Refuses until Rohit agrees. */
export const gs1UkGtinCheck: GtinCheckService = { async check() { throw new Error(NOT_SET_UP) } }
/** EUDAMED: whether a public bulk download exists, and on what terms, is unconfirmed. Refuses until agreed. */
export const eudamedRegistry: UdiRegistry = { async lookup() { throw new Error(NOT_SET_UP) } }
