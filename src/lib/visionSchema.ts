// v4 vision layer: the contract between the app and any photo-checking provider.
// Pure and dependency-free, so the server function (api/vision.ts) and the app share one validator.
//
// Rules this file enforces (see docs/v4-onboarding-ai.md):
// - The provider may only name products from the candidate list it was sent, or null ("something else").
// - Every number is range-checked; anything out of shape is rejected (the caller retries once, then gives up).
// - There is no free-text field the app acts on. Names are shown to a person, never used to pick a product.
// - Lot and expiry read from a label are "label text": a person must confirm or scan them (A3).
// - Hidden or opaque packs are estimates with lower confidence (A5).

export type PhotoQualityWord = 'ok' | 'blurry' | 'dark' | 'partial'
export type ConfidenceWord = 'sure' | 'probably' | 'check'

export interface VisionCandidate {
  productId: string
  name: string
  brand?: string
  /** Catalogue unit, e.g. "box of 100". */
  unit: string
  /** Units in one pack as stored on the shelf. Counts become units by multiplying, never by the model (A5). */
  unitsPerPack: number
  category: string
  /** Demo stand-in only: what the shelf is expected to hold, in packs. Stripped before any real provider call. */
  hintPacks?: number
}

export interface Box { x: number; y: number; w: number; h: number }

export interface IdentifyMatch { productId: string | null; name: string; confidence: number }
export interface IdentifyResult {
  matches: IdentifyMatch[]
  personalData: boolean
  quality: PhotoQualityWord
  labelLot: string | null
  labelExpiry: string | null
}

export interface ShelfItem {
  productId: string | null
  name: string
  packsVisible: number
  /** Packs partly hidden, stacked behind others or in opaque containers: the count is an estimate. */
  hidden: boolean
  confidence: number
  box: Box | null
  labelLot: string | null
  labelExpiry: string | null
}
export interface ShelfResult { items: ShelfItem[]; personalData: boolean; quality: PhotoQualityWord }

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

export const MAX_CANDIDATES = 60
export const MAX_ITEMS = 60
export const MAX_MATCHES = 3
const QUALITIES: PhotoQualityWord[] = ['ok', 'blurry', 'dark', 'partial']
const LOT_RE = /^[A-Za-z0-9][A-Za-z0-9\-/. ]{0,39}$/
const EXPIRY_RE = /^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?$/

/** Confidence in words (standing rule 5). Thresholds are deliberately conservative. */
export const SURE_AT = 0.85
export const PROBABLY_AT = 0.6
export function confidenceWord(c: number): ConfidenceWord {
  return c >= SURE_AT ? 'sure' : c >= PROBABLY_AT ? 'probably' : 'check'
}
export const CONFIDENCE_TEXT: Record<ConfidenceWord, string> = { sure: 'sure', probably: 'probably', check: 'check this' }

/** A5: hidden or opaque packs never read as "sure". */
export function adjustForHidden(item: ShelfItem): ShelfItem {
  return item.hidden ? { ...item, confidence: Math.min(item.confidence * 0.75, SURE_AT - 0.01) } : item
}

/** The count a review screen may pre-fill, in units. "Check this" never pre-fills (A1). */
export function prefillUnits(item: Pick<ShelfItem, 'confidence' | 'packsVisible'>, unitsPerPack: number): number | null {
  if (confidenceWord(item.confidence) === 'check') return null
  return item.packsVisible * Math.max(1, unitsPerPack)
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num01 = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v.trim() : undefined
}
function optLabel(v: unknown, re: RegExp): string | null | 'bad' {
  if (v === null || v === undefined || v === '') return null
  return typeof v === 'string' && re.test(v.trim()) ? v.trim() : 'bad'
}
function box(v: unknown): Box | null | 'bad' {
  if (v === null || v === undefined) return null
  if (!isObj(v)) return 'bad'
  const { x, y, w, h } = v
  if (![x, y, w, h].every(num01)) return 'bad'
  const b = { x: x as number, y: y as number, w: w as number, h: h as number }
  if (b.w <= 0 || b.h <= 0 || b.x + b.w > 1.01 || b.y + b.h > 1.01) return 'bad'
  return b
}
function head(v: Record<string, unknown>): { personalData: boolean; quality: PhotoQualityWord } | string {
  if (typeof v.personalData !== 'boolean') return 'personalData must be true or false'
  if (!QUALITIES.includes(v.quality as PhotoQualityWord)) return 'quality is not one of ok, blurry, dark, partial'
  return { personalData: v.personalData, quality: v.quality as PhotoQualityWord }
}

export function parseIdentify(raw: unknown, candidateIds: ReadonlySet<string>): Parsed<IdentifyResult> {
  if (!isObj(raw)) return { ok: false, error: 'not an object' }
  const h = head(raw)
  if (typeof h === 'string') return { ok: false, error: h }
  if (!Array.isArray(raw.matches) || raw.matches.length > MAX_MATCHES) return { ok: false, error: 'matches must be a list of at most 3' }
  const matches: IdentifyMatch[] = []
  for (const m of raw.matches) {
    if (!isObj(m)) return { ok: false, error: 'match is not an object' }
    const productId = m.productId === null ? null : typeof m.productId === 'string' && candidateIds.has(m.productId) ? m.productId : undefined
    if (productId === undefined) return { ok: false, error: 'match names a product that was not offered' }
    const name = str(m.name, 120)
    if (!name) return { ok: false, error: 'match name missing' }
    if (!num01(m.confidence)) return { ok: false, error: 'confidence must be between 0 and 1' }
    matches.push({ productId, name, confidence: m.confidence as number })
  }
  const labelLot = optLabel(raw.labelLot, LOT_RE)
  const labelExpiry = optLabel(raw.labelExpiry, EXPIRY_RE)
  if (labelLot === 'bad' || labelExpiry === 'bad') return { ok: false, error: 'label text is not a lot number or a date' }
  matches.sort((a, b) => b.confidence - a.confidence)
  return { ok: true, value: { matches, ...h, labelLot, labelExpiry } }
}

export function parseShelf(raw: unknown, candidateIds: ReadonlySet<string>): Parsed<ShelfResult> {
  if (!isObj(raw)) return { ok: false, error: 'not an object' }
  const h = head(raw)
  if (typeof h === 'string') return { ok: false, error: h }
  if (!Array.isArray(raw.items) || raw.items.length > MAX_ITEMS) return { ok: false, error: 'items must be a list of at most 60' }
  const items: ShelfItem[] = []
  for (const it of raw.items) {
    if (!isObj(it)) return { ok: false, error: 'item is not an object' }
    const productId = it.productId === null ? null : typeof it.productId === 'string' && candidateIds.has(it.productId) ? it.productId : undefined
    if (productId === undefined) return { ok: false, error: 'item names a product that was not offered' }
    const name = str(it.name, 120)
    if (!name) return { ok: false, error: 'item name missing' }
    if (typeof it.packsVisible !== 'number' || !Number.isInteger(it.packsVisible) || it.packsVisible < 0 || it.packsVisible > 500) return { ok: false, error: 'packsVisible must be a whole number from 0 to 500' }
    if (typeof it.hidden !== 'boolean') return { ok: false, error: 'hidden must be true or false' }
    if (!num01(it.confidence)) return { ok: false, error: 'confidence must be between 0 and 1' }
    const b = box(it.box)
    if (b === 'bad') return { ok: false, error: 'box must be fractions of the photo' }
    const labelLot = optLabel(it.labelLot, LOT_RE)
    const labelExpiry = optLabel(it.labelExpiry, EXPIRY_RE)
    if (labelLot === 'bad' || labelExpiry === 'bad') return { ok: false, error: 'label text is not a lot number or a date' }
    items.push(adjustForHidden({ productId, name, packsVisible: it.packsVisible, hidden: it.hidden, confidence: it.confidence as number, box: b, labelLot, labelExpiry }))
  }
  return { ok: true, value: { items, ...h } }
}

// ---------- what a provider is asked ----------

const nullable = (t: object) => ({ anyOf: [t, { type: 'null' }] })
const BOX_SCHEMA = { type: 'object', additionalProperties: false, required: ['x', 'y', 'w', 'h'], properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } } }
const HEAD_PROPS = { personalData: { type: 'boolean' }, quality: { type: 'string', enum: QUALITIES } }

/** JSON Schema sent to providers that support structured output. The app re-validates every answer anyway. */
export const SHELF_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['items', 'personalData', 'quality'],
  properties: {
    ...HEAD_PROPS,
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['productId', 'name', 'packsVisible', 'hidden', 'confidence', 'box', 'labelLot', 'labelExpiry'],
        properties: {
          productId: nullable({ type: 'string' }), name: { type: 'string' }, packsVisible: { type: 'integer' }, hidden: { type: 'boolean' },
          confidence: { type: 'number' }, box: nullable(BOX_SCHEMA), labelLot: nullable({ type: 'string' }), labelExpiry: nullable({ type: 'string' }),
        },
      },
    },
  },
} as const

export const IDENTIFY_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['matches', 'personalData', 'quality', 'labelLot', 'labelExpiry'],
  properties: {
    ...HEAD_PROPS,
    labelLot: nullable({ type: 'string' }), labelExpiry: nullable({ type: 'string' }),
    matches: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['productId', 'name', 'confidence'], properties: { productId: nullable({ type: 'string' }), name: { type: 'string' }, confidence: { type: 'number' } } },
    },
  },
} as const

/** The candidate list as a provider sees it: no prices, no stock levels, no hints. */
export function candidateLines(candidates: VisionCandidate[]): string {
  return candidates.slice(0, MAX_CANDIDATES).map((c) => `- id=${c.productId} | ${c.brand ? `${c.brand} ` : ''}${c.name} | ${c.unit}`).join('\n')
}

const COMMON_RULES = `Rules:
- Only use product ids from the list. If something is not on the list, use productId null and describe it briefly in name.
- Set personalData to true if any person, face, hand with a name band, patient name, appointment list or other paperwork about a person is visible.
- Set quality to blurry, dark or partial if that stops you reading the labels; otherwise ok.
- labelLot and labelExpiry: copy them only if they are clearly printed on the label; otherwise null. Expiry as YYYY-MM or YYYY-MM-DD.
- confidence is a number from 0 to 1 for how sure you are of the product (and, for shelves, the count).`

export function shelfPrompt(candidates: VisionCandidate[]): string {
  return `This is a photo of one shelf, drawer or cupboard in a UK dental practice store room.
List each product you can see and how many packs are visible.
Products this place may hold:
${candidateLines(candidates)}

${COMMON_RULES}
- Count packs (boxes, bottles, pouches) you can actually see. Do not guess units inside packs.
- Set hidden to true when packs are stacked behind others, partly covered or in an opaque container, so the count is an estimate.
- box is the area of the photo holding that product, as fractions of width and height from the top left.`
}

export function identifyPrompt(candidates: VisionCandidate[]): string {
  return `This is a photo of one dental product, held up to the camera.
Which product from this list is it? Give up to three matches, best first.
${candidateLines(candidates)}

${COMMON_RULES}`
}

/** Strip demo-only hints before anything leaves the device. */
export function forProvider(candidates: VisionCandidate[]): VisionCandidate[] {
  return candidates.slice(0, MAX_CANDIDATES).map(({ hintPacks: _hint, ...c }) => c)
}
