// v6 milestone 3: matching and de-duplication. Pure functions (tests call them directly); writes are in catalogueRepo.ts.
//
// The order, strongest evidence first:
//   1. GTIN at the right pack level (a GTIN names one trade item at one packaging level; a box is not the each)
//   2. manufacturer + normalised REF, with no conflicting GTIN at the same level
//   3. this supplier's own SKU, already mapped to a product
//   4. a fuzzy suggestion (brand, product line, parsed attributes) that a person must confirm
// C7: only 1 and 2 ever link a row by themselves. A wrong automatic merge is worse than a duplicate, so anything
// weaker is a suggestion, and anything contradictory is a conflict for a person, never resolved automatically.

import { normRef, unitsPerPack } from './catalogue'
import type { AttrValue, CatalogueEntry, GtinLevel, Manufacturer, MatchKind, Product, SupplierItem } from './types'

// ---------- attribute parsers: descriptions → attributes, each with a confidence word ----------

export type Sure = 'sure' | 'probably' | 'check'
export interface ParsedAttributes {
  kind: 'suture' | 'composite' | 'endo_file' | 'needle' | 'anaesthetic' | 'unknown'
  attributes: Record<string, AttrValue>
  confidence: Record<string, Sure>
  /** Text kept as text, never interpreted: a manufacturer's needle code, for one. */
  keptAsText?: Record<string, string>
}

/** Suture materials whose absorbability and filament are textbook facts. Brand names map to their generic material. */
const SUTURE_MATERIAL: [RegExp, string, boolean, 'mono' | 'braided'][] = [
  [/\bvicryl\b|polyglactin/i, 'polyglactin 910', true, 'braided'],
  [/\bmonocryl\b|poliglecaprone/i, 'poliglecaprone 25', true, 'mono'],
  [/\bpds\b|polydioxanone/i, 'polydioxanone', true, 'mono'],
  [/\bpga\b|polyglycolic/i, 'polyglycolic acid', true, 'braided'],
  [/\bprolene\b|polypropylene/i, 'polypropylene', false, 'mono'],
  [/\bethilon\b|\bnylon\b|polyamide/i, 'nylon', false, 'mono'],
  [/\bptfe\b|cytoplast/i, 'PTFE', false, 'mono'],
  [/\bsilk\b/i, 'silk', false, 'braided'],
]

export function parseSuture(desc: string): ParsedAttributes {
  const a: Record<string, AttrValue> = {}
  const c: Record<string, Sure> = {}
  const kept: Record<string, string> = {}
  const usp = desc.match(/\b(\d{1,2})\s*[-/]\s*0\b/)
  if (usp) { a.usp = `${Number(usp[1])}-0`; c.usp = 'sure' } else c.usp = 'check'
  const mat = SUTURE_MATERIAL.find(([re]) => re.test(desc))
  if (mat) {
    a.material = mat[1]; c.material = 'sure'
    a.absorbable = mat[2]; c.absorbable = 'sure'
    a.filament = mat[3]; c.filament = 'probably'
  } else if (/\bnon[- ]?(?:re)?absorbable\b/i.test(desc)) { a.absorbable = false; c.absorbable = 'probably'; c.material = 'check' }
  else if (/\b(?:re)?absorbable\b|\bresorbable\b/i.test(desc)) { a.absorbable = true; c.absorbable = 'probably'; c.material = 'check' }
  else { c.material = 'check'; c.absorbable = 'check' }
  if (/\bbraided\b/i.test(desc)) { a.filament = 'braided'; c.filament = 'sure' }
  else if (/\bmono(?:filament)?\b/i.test(desc)) { a.filament = 'mono'; c.filament = 'sure' }
  const shape = desc.match(/\b(1\/2|3\/8|1\/4|5\/8)\s*(circle|c\b)?/i)
  if (shape) { a.needleShape = `${shape[1]} circle`; c.needleShape = shape[2] ? 'sure' : 'probably' } else c.needleShape = 'check'
  if (/reverse[- ]cutting|\brev(?:erse)?\.?\s*cut\b/i.test(desc)) { a.needlePoint = 'reverse cutting'; c.needlePoint = 'sure' }
  else if (/\bRC\b/.test(desc)) { a.needlePoint = 'reverse cutting'; c.needlePoint = 'probably' }
  else if (/\btaper(?:ed)?\s*point\b|\btaper\b/i.test(desc)) { a.needlePoint = 'taper point'; c.needlePoint = 'sure' }
  else if (/\bTP\b/.test(desc)) { a.needlePoint = 'taper point'; c.needlePoint = 'probably' }
  else if (/\bcutting\b/i.test(desc)) { a.needlePoint = 'cutting'; c.needlePoint = 'probably' }
  else c.needlePoint = 'check'
  const mm = desc.match(/\b(\d{1,2}(?:\.\d)?)\s*mm\b/i)
  if (mm) { a.needleLengthMm = Number(mm[1]); c.needleLengthMm = 'sure' } else c.needleLengthMm = 'check'
  const cm = desc.match(/\b(\d{2,3})\s*cm\b/i)
  if (cm) { a.threadLengthCm = Number(cm[1]); c.threadLengthCm = 'sure' }
  // A manufacturer's needle code (FS-2, P-3, SH-1, DS19...) means a specific needle in that maker's chart. We never
  // guess what it means: it is kept as text, and the needle fields stay "check this" unless the text spells them out.
  const code = desc.match(/\b(FS|PS|P|SH|RB|CT|DS|DSM|PRE|C|X)-?\d{1,2}\b/)
  if (code && !/^\d/.test(code[0])) kept.needleCode = code[0]
  return { kind: 'suture', attributes: a, confidence: c, ...(Object.keys(kept).length ? { keptAsText: kept } : {}) }
}

export function parseComposite(desc: string): ParsedAttributes {
  const a: Record<string, AttrValue> = {}
  const c: Record<string, Sure> = {}
  const shade = desc.match(/\b(A[1-4](?:\.5)?|B[1-4]|C[1-4]|D[2-4]|OA[1-3]|OL|OM|BL(?:-?[LMXT])?|XL|XLB|INC|incisal)\b/i)
  if (shade) {
    const s = shade[1].toUpperCase()
    a.shade = s
    c.shade = /^[ABCD]\d/.test(s) ? 'sure' : 'probably' // non-VITA names vary by brand
  } else c.shade = 'check'
  if (/\bflow(?:able)?\b/i.test(desc)) { a.viscosity = 'flowable'; c.viscosity = 'sure' }
  else if (/\bpackable\b|\bcondensable\b/i.test(desc)) { a.viscosity = 'packable'; c.viscosity = 'sure' }
  else if (/\buniversal\b/i.test(desc)) { a.viscosity = 'universal'; c.viscosity = 'sure' }
  else c.viscosity = 'check'
  if (/\bsyringe\b/i.test(desc)) { a.delivery = 'syringe'; c.delivery = 'sure' }
  else if (/\bcompules?\b|\bcapsules?\b|\bunidose\b|\bunit[- ]dose\b/i.test(desc)) { a.delivery = 'compule'; c.delivery = 'sure' }
  else if (/\bPLTs?\b|\bunitips?\b|\btips?\b/i.test(desc)) { a.delivery = 'compule'; c.delivery = 'probably' }
  else c.delivery = 'check'
  if (/\bopaque\b|\bdentin(?:e)?\b/i.test(desc)) { a.opacity = /\bopaque\b/i.test(desc) ? 'opaque' : 'dentine'; c.opacity = 'sure' }
  else if (/\benamel\b/i.test(desc)) { a.opacity = 'enamel'; c.opacity = 'sure' }
  const g = desc.match(/\b(\d+(?:\.\d+)?)\s*g\b/i)
  if (g) { a.netWeightG = Number(g[1]); c.netWeightG = 'sure' }
  return { kind: 'composite', attributes: a, confidence: c }
}

export function parseEndoFile(desc: string): ParsedAttributes {
  const a: Record<string, AttrValue> = {}
  const c: Record<string, Sure> = {}
  const st = desc.match(/\b(\d{2,3})\s*\/\s*\.?0?(\d{2})\b/)
  if (st) { a.size = Number(st[1]); a.taper = `.${st[2].padStart(2, '0')}`; c.size = 'sure'; c.taper = 'sure' }
  else {
    const iso = desc.match(/\b(?:iso|size|#)\s*(\d{2,3})\b/i)
    if (iso) { a.size = Number(iso[1]); c.size = 'sure' } else c.size = 'check'
    c.taper = 'check'
  }
  const len = desc.match(/\b(21|25|28|31)\s*mm\b/i)
  if (len) { a.lengthMm = Number(len[1]); c.lengthMm = 'sure' } else c.lengthMm = 'check'
  return { kind: 'endo_file', attributes: a, confidence: c }
}

export function parseNeedle(desc: string): ParsedAttributes {
  const a: Record<string, AttrValue> = {}
  const c: Record<string, Sure> = {}
  const g = desc.match(/\b(\d{2})\s*(?:g|ga|gauge)\b/i)
  if (g) { a.gauge = Number(g[1]); c.gauge = 'sure' } else c.gauge = 'check'
  const mm = desc.match(/\b(\d{1,2}(?:\.\d)?)\s*mm\b/i)
  if (mm) { a.lengthMm = Number(mm[1]); c.lengthMm = 'sure' } else if (/\b(short|long|extra short)\b/i.test(desc)) c.lengthMm = 'check'
  else c.lengthMm = 'check'
  return { kind: 'needle', attributes: a, confidence: c }
}

const DRUGS: [RegExp, string][] = [[/articaine/i, 'articaine'], [/lidocaine|lignocaine/i, 'lidocaine'], [/mepivacaine/i, 'mepivacaine'], [/prilocaine/i, 'prilocaine'], [/bupivacaine/i, 'bupivacaine']]

export function parseAnaesthetic(desc: string): ParsedAttributes {
  const a: Record<string, AttrValue> = {}
  const c: Record<string, Sure> = {}
  const d = DRUGS.find(([re]) => re.test(desc))
  if (d) { a.drug = d[1]; c.drug = 'sure' } else c.drug = 'check'
  const pct = desc.match(/\b(\d(?:\.\d)?)\s*%/)
  if (pct) { a.strength = `${pct[1]}%`; c.strength = 'sure' } else c.strength = 'check'
  const ratio = desc.match(/\b1\s*:\s*(\d{2,3})\s*(?:,?\s*000|k)\b/i)
  if (ratio) { a.vasoconstrictor = `adrenaline 1:${Number(ratio[1])},000`; c.vasoconstrictor = /adrenaline|epinephrine|\badr\b/i.test(desc) ? 'sure' : 'probably' }
  else if (/felypressin|octapressin/i.test(desc)) { a.vasoconstrictor = 'felypressin'; c.vasoconstrictor = 'sure' }
  else if (/\bplain\b|without (?:adrenaline|vasoconstrictor)/i.test(desc)) { a.vasoconstrictor = 'none'; c.vasoconstrictor = 'sure' }
  else c.vasoconstrictor = 'check'
  const ml = desc.match(/\b(\d(?:\.\d)?)\s*ml\b/i)
  if (ml) { a.cartridgeMl = Number(ml[1]); c.cartridgeMl = 'sure' } else c.cartridgeMl = 'check'
  return { kind: 'anaesthetic', attributes: a, confidence: c }
}

/** Guess what a description is, then parse it. Unknown kinds return no attributes rather than a guess. */
export function parseAttributes(desc: string): ParsedAttributes {
  if (/sutur|vicryl|prolene|monocryl|ethilon|\bpds\b|polyglactin|polypropylene|\b\d-0\b/i.test(desc)) return parseSuture(desc)
  if (/composite|venus|gradia|filtek|tetric|\bshade\b|compule/i.test(desc)) return parseComposite(desc)
  if (/\bfile|rotary|reciproc|waveone|protaper|reciproc|\bk-file|h-file/i.test(desc)) return parseEndoFile(desc)
  if (/articaine|lidocaine|lignocaine|mepivacaine|prilocaine|bupivacaine|cartridge/i.test(desc)) return parseAnaesthetic(desc)
  if (/\bneedle\b|\bgauge\b|\b\d{2}\s*g\b/i.test(desc)) return parseNeedle(desc)
  return { kind: 'unknown', attributes: {}, confidence: {} }
}

// ---------- matching one row against the catalogue ----------

export interface MatchCatalogue {
  products: Pick<Product, 'id' | 'name' | 'brand' | 'productLine' | 'manufacturerId' | 'refNorm' | 'gtin' | 'gtins' | 'gtinList' | 'attributes' | 'archived' | 'genericId'>[]
  manufacturers: Pick<Manufacturer, 'id' | 'name'>[]
  /** Supplier offers already in the catalogue: SKU history, and other prices for the 3x check. */
  items: Pick<SupplierItem, 'productId' | 'supplierId' | 'sku' | 'pricePence' | 'packQty' | 'unitsPerPack'>[]
}

export interface MatchResult {
  kind: MatchKind
  productId?: string
  matchedBy?: 'gtin' | 'ref'
  /** For pack_of: the level and units the row's GTIN stands for on the product. */
  level?: GtinLevel
  units?: number
  score?: number
  reasons: string[]
  conflict?: 'gtin_two_products' | 'ref_two_gtins' | 'pack_units' | 'price' | 'level' | 'ref_two_products'
  /** Attributes parsed from the description, with confidence. */
  parsed?: ParsedAttributes
}

/** Thresholds, kept here so the write-up and the tests read the same numbers. */
export const FUZZY_SUGGEST_MIN = 0.5
export const PRICE_OUTLIER_FACTOR = 3

export interface MatchIndex {
  byGtin: Map<string, { productId: string; level: GtinLevel; units: number }[]>
  byRef: Map<string, string[]>
  bySku: Map<string, string>
  products: Map<string, MatchCatalogue['products'][number]>
  makerName: Map<string, string>
  unitPrices: Map<string, number[]>
}

const normName = (s?: string) => (s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Build the lookup maps once per import (50,000 rows must not rescan the catalogue). */
export function buildIndex(cat: MatchCatalogue): MatchIndex {
  const byGtin = new Map<string, { productId: string; level: GtinLevel; units: number }[]>()
  const byRef = new Map<string, string[]>()
  const live = cat.products.filter((p) => !p.archived && !(p as { mergedInto?: string }).mergedInto)
  for (const p of live) {
    const levels = new Map<string, { level: GtinLevel; units: number }>()
    for (const g of p.gtins ?? []) levels.set(g.gtin14, { level: g.level, units: g.unitsPerLevel })
    if (p.gtin && !levels.has(p.gtin)) levels.set(p.gtin, { level: 'each', units: 1 })
    for (const [g, l] of levels) byGtin.set(g, [...(byGtin.get(g) ?? []), { productId: p.id, ...l }])
    if (p.refNorm) byRef.set(p.refNorm, [...(byRef.get(p.refNorm) ?? []), p.id])
  }
  const bySku = new Map<string, string>()
  const unitPrices = new Map<string, number[]>()
  for (const i of cat.items) {
    bySku.set(`${i.supplierId}|${i.sku.toLowerCase()}`, i.productId)
    unitPrices.set(i.productId, [...(unitPrices.get(i.productId) ?? []), i.pricePence / unitsPerPack(i)])
  }
  return { byGtin, byRef, bySku, products: new Map(live.map((p) => [p.id, p])), makerName: new Map(cat.manufacturers.map((m) => [m.id, normName(m.name)])), unitPrices }
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0 }

type EntryLike = Pick<CatalogueEntry, 'supplierId' | 'sku' | 'description' | 'manufacturer' | 'brand' | 'ref' | 'refNorm' | 'gtin14' | 'gtinLevel' | 'unitsPerPack' | 'pricePence'>

/** Is this row's price per unit more than 3 times away from the product's other offers (a likely pack-size error)? */
function priceOutlier(e: EntryLike, productId: string, units: number | undefined, idx: MatchIndex): string | undefined {
  const others = idx.unitPrices.get(productId)
  if (!others?.length || e.pricePence === undefined) return undefined
  const per = e.pricePence / Math.max(1, units ?? e.unitsPerPack ?? 1)
  const m = median(others)
  if (m > 0 && (per > m * PRICE_OUTLIER_FACTOR || per < m / PRICE_OUTLIER_FACTOR)) {
    return `Price per unit ${(per / 100).toFixed(2)} is more than ${PRICE_OUTLIER_FACTOR} times away from this product's other offers (${(m / 100).toFixed(2)}). Is the pack size right?`
  }
  return undefined
}

/** Match one staged row. Never writes; never merges. */
export function matchEntry(e: EntryLike, idx: MatchIndex): MatchResult {
  const reasons: string[] = []
  const ref = e.refNorm ?? (e.ref ? normRef(e.ref) : undefined)
  const finish = (r: MatchResult): MatchResult => {
    if (r.productId && (r.kind === 'exact' || r.kind === 'pack_of' || r.kind === 'sku_history')) {
      const out = priceOutlier(e, r.productId, r.units, idx)
      if (out) return { ...r, kind: 'conflict', conflict: 'price', reasons: [...r.reasons, out] }
    }
    return r
  }

  // 1. GTIN at the right level
  if (e.gtin14) {
    const hits = idx.byGtin.get(e.gtin14) ?? []
    const products = [...new Set(hits.map((h) => h.productId))]
    if (products.length > 1) return { kind: 'conflict', conflict: 'gtin_two_products', reasons: [`GTIN ${e.gtin14} is on ${products.length} products`], productId: products[0] }
    if (products.length === 1) {
      const h = hits[0]
      const p = idx.products.get(h.productId)!
      if (e.gtinLevel && e.gtinLevel !== h.level) return { kind: 'conflict', conflict: 'level', productId: p.id, reasons: [`The file says this GTIN is a ${e.gtinLevel}; the catalogue has it as the ${h.level} of ${p.name}`] }
      if (e.unitsPerPack && h.units > 1 && e.unitsPerPack !== h.units) return { kind: 'conflict', conflict: 'pack_units', productId: p.id, reasons: [`GTIN ${e.gtin14} is a pack of ${h.units} of ${p.name}, but the file says ${e.unitsPerPack}`] }
      if (ref && p.refNorm && ref !== p.refNorm) reasons.push(`REF ${e.ref} differs from the catalogue's; the GTIN decides`)
      if (h.level === 'each' || e.gtinLevel === h.level) return finish({ kind: 'exact', matchedBy: 'gtin', productId: p.id, level: h.level, units: h.units, reasons: [`Same GTIN at the ${h.level} level`, ...reasons] })
      return finish({ kind: 'pack_of', matchedBy: 'gtin', productId: p.id, level: h.level, units: h.units, reasons: [`GTIN is the ${h.level} of ${h.units} of a known product`, ...reasons] })
    }
  }

  // 2. manufacturer + normalised REF, with no conflicting GTIN at the same level
  if (ref) {
    const ids = idx.byRef.get(ref) ?? []
    const maker = normName(e.manufacturer ?? e.brand)
    const sameMaker = ids.filter((id) => {
      const p = idx.products.get(id)!
      const mk = p.manufacturerId ? idx.makerName.get(p.manufacturerId) : undefined
      return !!maker && (mk === maker || normName(p.brand) === maker || (!!mk && (mk.includes(maker) || maker.includes(mk))))
    })
    if (sameMaker.length > 1) return { kind: 'conflict', conflict: 'ref_two_products', productId: sameMaker[0], reasons: [`REF ${e.ref} from ${e.manufacturer ?? e.brand} is on ${sameMaker.length} products`] }
    if (sameMaker.length === 1) {
      const p = idx.products.get(sameMaker[0])!
      if (e.gtin14) {
        const level: GtinLevel = e.gtinLevel ?? ((e.unitsPerPack ?? 1) > 1 ? 'pack' : 'each')
        const known = (p.gtins ?? []).filter((g) => g.level === level).map((g) => g.gtin14).concat(level === 'each' && p.gtin && !(p.gtins ?? []).some((g) => g.level === 'each') ? [p.gtin] : [])
        // A GTIN with no stated level and more than one unit could be the box or the case: never attach it by guess.
        if (!e.gtinLevel && (e.unitsPerPack ?? 1) > 1) return { kind: 'suggested', productId: p.id, score: 0.8, reasons: [`Same maker and REF; the GTIN's pack level is not stated, so a person should confirm it`] }
        if (known.length && !known.includes(e.gtin14)) return { kind: 'conflict', conflict: 'ref_two_gtins', productId: p.id, reasons: [`REF ${e.ref} already has GTIN ${known[0]} at the ${level} level; the file gives ${e.gtin14}`] }
      }
      return finish({ kind: 'exact', matchedBy: 'ref', productId: p.id, units: e.unitsPerPack, reasons: ['Same manufacturer and REF, no conflicting GTIN'] })
    }
    if (ids.length && !maker) reasons.push(`REF ${e.ref} is known, but the file names no manufacturer: a REF alone is not enough`)
  }

  // 3. this supplier's SKU history
  if (e.supplierId && e.sku) {
    const pid = idx.bySku.get(`${e.supplierId}|${e.sku.toLowerCase()}`)
    if (pid && idx.products.has(pid)) return finish({ kind: 'sku_history', productId: pid, units: e.unitsPerPack, reasons: ['This supplier code is already linked to this product', ...reasons] })
  }

  // 4. fuzzy: brand + product line + parsed attributes. A suggestion at best.
  const parsed = parseAttributes(e.description)
  let best: { id: string; score: number; why: string[] } | undefined
  const text = e.description.toLowerCase()
  const brand = normName(e.brand ?? e.manufacturer)
  for (const p of idx.products.values()) {
    if (!p.productLine && !p.brand) continue
    let score = 0
    const why: string[] = []
    const mk = p.manufacturerId ? idx.makerName.get(p.manufacturerId) : undefined
    if (brand && (normName(p.brand) === brand || mk === brand)) { score += 0.3; why.push('same maker') }
    if (p.productLine && text.includes(p.productLine.toLowerCase())) { score += 0.35; why.push(`mentions ${p.productLine}`) }
    const pa = p.attributes ?? {}
    let agree = 0, disagree = 0
    for (const [k, v] of Object.entries(parsed.attributes)) {
      if (pa[k] === undefined) continue
      if (pa[k] === v) agree++
      else disagree++
    }
    if (agree) { score += Math.min(0.35, agree * 0.1); why.push(`${agree} attribute${agree > 1 ? 's' : ''} agree`) }
    if (disagree) { score -= disagree * 0.25; why.push(`${disagree} attribute${disagree > 1 ? 's' : ''} differ`) }
    if (score > (best?.score ?? 0)) best = { id: p.id, score, why }
  }
  if (best && best.score >= FUZZY_SUGGEST_MIN) return { kind: 'suggested', productId: best.id, score: Math.round(best.score * 100) / 100, reasons: [...best.why, ...reasons], parsed }
  return { kind: 'new', reasons: reasons.length ? reasons : ['No match: new to this practice'], parsed }
}

/** Duplicate rows inside one file: a repeated row, the same GTIN on two codes, or one REF with two GTINs at the same level. */
export function fileConflicts(entries: Pick<CatalogueEntry, 'id' | 'gtin14' | 'refNorm' | 'gtinLevel' | 'sku' | 'manufacturer'>[]): Map<string, string> {
  const out = new Map<string, string>()
  const byGtin = new Map<string, string>()
  const refLevel = new Map<string, { gtin: string; id: string }>()
  const seen = new Set<string>()
  for (const e of entries) {
    // the same supplier code and GTIN twice: a repeated row (found by the 5,000-line dry run)
    const rowKey = `${e.sku ?? ''}|${e.gtin14 ?? ''}|${e.refNorm ?? ''}`
    if (e.sku && seen.has(rowKey)) { out.set(e.id, `Supplier code ${e.sku} appears twice in this file`); continue }
    if (e.sku) seen.add(rowKey)
    if (e.gtin14) {
      const prev = byGtin.get(e.gtin14)
      if (prev && prev !== e.sku) out.set(e.id, `GTIN ${e.gtin14} is on two codes in this file (${prev} and ${e.sku})`)
      else byGtin.set(e.gtin14, e.sku ?? '')
    }
    if (e.refNorm && e.gtin14) {
      const k = `${normName(e.manufacturer)}|${e.refNorm}|${e.gtinLevel ?? '?'}`
      const prev = refLevel.get(k)
      if (prev && prev.gtin !== e.gtin14 && e.gtinLevel) out.set(e.id, `REF ${e.refNorm} has two GTINs at the ${e.gtinLevel} level in this file`)
      else if (!prev) refLevel.set(k, { gtin: e.gtin14, id: e.id })
    }
  }
  return out
}

export interface MatchCounts { exact: number; byGtin: number; byRef: number; packOf: number; skuHistory: number; suggested: number; new: number; conflicts: number; errors: number }

export function countMatches(results: Pick<MatchResult, 'kind' | 'matchedBy'>[], errors = 0): MatchCounts {
  const c: MatchCounts = { exact: 0, byGtin: 0, byRef: 0, packOf: 0, skuHistory: 0, suggested: 0, new: 0, conflicts: 0, errors }
  for (const r of results) {
    if (r.kind === 'exact') { c.exact++; if (r.matchedBy === 'gtin') c.byGtin++; else c.byRef++ }
    else if (r.kind === 'pack_of') { c.packOf++; c.byGtin++ }
    else if (r.kind === 'sku_history') c.skuHistory++
    else if (r.kind === 'suggested') c.suggested++
    else if (r.kind === 'new') c.new++
    else c.conflicts++
  }
  return c
}
