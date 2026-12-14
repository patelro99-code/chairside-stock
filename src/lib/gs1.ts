// GS1 barcode parsing: EAN-8/EAN-13/UPC-A/GTIN-14 and GS1 element strings
// (DataMatrix / GS1-128) carrying GTIN (01), expiry (17), batch (10) and serial (21).

export interface ParsedBarcode {
  raw: string
  kind: 'gtin' | 'gs1' | 'location' | 'unknown'
  gtin?: string
  lot?: string
  expiry?: string // ISO yyyy-mm-dd
  serial?: string
  /** For our own shelf/location QR codes. */
  locationCode?: string
}

const GS = '\u001d'

/** Fixed-length AIs (length of data, excluding the AI itself). */
const FIXED: Record<string, number> = {
  '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2,
}
/** Variable-length AIs we care about, with their max length. */
const VARIABLE: Record<string, number> = { '10': 20, '21': 20, '240': 30, '241': 30, '30': 8, '37': 8 }

export function gtinCheckDigit(body: string): number {
  // body = all digits except the check digit
  let sum = 0
  for (let i = 0; i < body.length; i++) {
    const d = Number(body[body.length - 1 - i])
    sum += i % 2 === 0 ? d * 3 : d
  }
  return (10 - (sum % 10)) % 10
}

export function isValidGtin(code: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(code)) return false
  return gtinCheckDigit(code.slice(0, -1)) === Number(code[code.length - 1])
}

export function toGtin14(code: string): string {
  return code.padStart(14, '0')
}

/** GS1 dates are YYMMDD; DD=00 means end of month. Years 00-49 → 20xx, 50-99 → 19xx (GS1 rule simplified). */
export function gs1Date(yymmdd: string): string | undefined {
  if (!/^\d{6}$/.test(yymmdd)) return undefined
  const yy = Number(yymmdd.slice(0, 2))
  const mm = Number(yymmdd.slice(2, 4))
  let dd = Number(yymmdd.slice(4, 6))
  if (mm < 1 || mm > 12) return undefined
  const year = yy < 50 ? 2000 + yy : 1900 + yy
  if (dd === 0) dd = new Date(Date.UTC(year, mm, 0)).getUTCDate()
  return `${year}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`
}

function applyAi(out: ParsedBarcode, ai: string, value: string) {
  if (ai === '01' || ai === '02') out.gtin = value
  else if (ai === '17') out.expiry = gs1Date(value)
  else if (ai === '10') out.lot = value
  else if (ai === '21') out.serial = value
}

/** Parse "(01)05012345678900(17)271231(10)ABC123" human-readable form. */
function parseBracketed(s: string, out: ParsedBarcode) {
  const re = /\((\d{2,4})\)([^(]*)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) applyAi(out, m[1], m[2].trim())
}

/** Parse a raw element string with optional GS separators. */
function parseRaw(s: string, out: ParsedBarcode) {
  let i = 0
  while (i < s.length) {
    if (s[i] === GS) { i++; continue }
    let ai = ''
    let len: number | undefined
    let variableMax: number | undefined
    for (const n of [2, 3, 4]) {
      const cand = s.slice(i, i + n)
      if (FIXED[cand] !== undefined) { ai = cand; len = FIXED[cand]; break }
      if (VARIABLE[cand] !== undefined) { ai = cand; variableMax = VARIABLE[cand]; break }
    }
    if (!ai) return // unknown AI: stop rather than guess
    i += ai.length
    let value: string
    if (len !== undefined) {
      value = s.slice(i, i + len)
      i += len
    } else {
      const end = s.indexOf(GS, i)
      const stop = end === -1 ? Math.min(s.length, i + (variableMax ?? 20)) : end
      value = s.slice(i, stop)
      i = stop
    }
    applyAi(out, ai, value)
  }
}

export function parseBarcode(input: string): ParsedBarcode {
  // Strip symbology identifiers some scanners prepend, e.g. "]d2" (DataMatrix) or "]C1" (GS1-128).
  let raw = input.replace(/^\][A-Za-z]\d/, '').trim()
  const out: ParsedBarcode = { raw: input, kind: 'unknown' }

  if (raw.startsWith('CSLOC:')) {
    return { raw: input, kind: 'location', locationCode: raw.slice(6) }
  }
  if (/^\d{8}$|^\d{12,14}$/.test(raw)) {
    if (isValidGtin(raw)) return { raw: input, kind: 'gtin', gtin: toGtin14(raw) }
    return out
  }
  if (raw.startsWith('(')) {
    parseBracketed(raw, out)
  } else if (/^(01|02)\d{14}/.test(raw) || raw.includes(GS)) {
    parseRaw(raw, out)
  }
  if (out.gtin) {
    out.kind = 'gs1'
    if (!isValidGtin(out.gtin)) out.gtin = undefined
  }
  return out
}

export function locationQrPayload(code: string): string {
  return `CSLOC:${code}`
}
