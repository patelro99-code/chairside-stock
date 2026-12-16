// v6 demo data (seed 9): generic items, manufacturers, branded variants with pack GTINs, demo supplier offers,
// clinician preferences, data sources and one demo image licence. New ids only. Existing products keep every id,
// price, pack size, quantity and GTIN: they only gain a genericId (they become the "unbranded" variant).
//
// Rules for this file (rule 4 and C4):
// - Real brand and product-line names appear only as factual names (Venus Diamond, Gradia Direct, Vicryl, Prolene...).
// - Every REF is invented and starts "DEMO-". Every GTIN uses the seed's invented prefix 509900. Every price is invented,
//   sits on a fictional demo supplier (Northfield, Apex) and is marked demo. No logo, no real pack picture.
// - Where a brand's real attributes are not certain, plain values are used and the write-up flags it.

import { gtinCheckDigit } from './gs1'
import { ATTRIBUTE_SCHEMAS, normaliseProduct, normRef } from './catalogue'
import { demoSourceRows, realSourceRows } from './catalogueSources'
import type {
  AttrValue, Batch, ChairsideRequest, ClinicianPreference, GenericItem, ImageAsset, ImageLicence, Manufacturer, Movement, Product, Substitution, SupplierItem,
} from './types'

export const V6_PREFIX = 'prod-v6-'

const gtin = (n: number) => { const body = `509900${String(n).padStart(6, '0')}`; return `${body}${gtinCheckDigit(body)}`.padStart(14, '0') }

export const MANUFACTURERS: Manufacturer[] = [
  { id: 'mf-kulzer', name: 'Kulzer', country: 'Germany', demo: true, notes: 'Factual name only. No real REF, GTIN or price is stored.' },
  { id: 'mf-gc', name: 'GC', country: 'Japan', demo: true, notes: 'Factual name only.' },
  { id: 'mf-ethicon', name: 'Ethicon', country: 'United States', demo: true, notes: 'Factual name only.' },
  { id: 'mf-dentsply', name: 'Dentsply Sirona', country: 'United States', demo: true, notes: 'Factual name only.' },
  { id: 'mf-septodont', name: 'Septodont', country: 'France', demo: true, notes: 'Factual name only.' },
  // the implant makers already in the seed (brand strings since v1)
  { id: 'mf-straumann', name: 'Straumann', country: 'Switzerland', demo: true },
  { id: 'mf-nobel', name: 'Nobel Biocare', country: 'Switzerland', demo: true },
  { id: 'mf-osstem', name: 'Osstem', country: 'South Korea', demo: true },
  { id: 'mf-apex', name: 'Apex (demo)', notes: 'Fictional demo maker.', demo: true },
  { id: 'mf-northfield', name: 'Northfield (demo)', notes: 'Fictional demo own brand.', demo: true },
]

type G = Omit<GenericItem, 'practiceId' | 'demo'>
const N1 = { needleShape: '3/8 circle', needlePoint: 'reverse cutting', needleLengthMm: 19 }
const N2 = { needleShape: '1/2 circle', needlePoint: 'reverse cutting', needleLengthMm: 13 }
const NEEDLES = { n1: N1, n2: N2 } as const
const needleText = (n: typeof N1) => `${n.needleShape.replace(' circle', '')} ${n.needlePoint} · ${n.needleLengthMm}mm`

const comp = (shade: string, opacity: string): G => ({
  id: `gen-comp-${shade.toLowerCase()}-cpl`, name: `Universal composite, ${shade}, compule`, category: 'consumable', discipline: 'restorative', attributeSchemaId: 'schema-composite',
  attributes: { shade, delivery: 'compule', viscosity: 'universal', ...(opacity ? { opacity } : {}) }, defaultSubstitution: 'any_equivalent', clinicalUnit: 'compule', family: 'Universal composite (compule)',
})
const suture = (abs: boolean, usp: string, nk: 'n1' | 'n2'): G => ({
  id: `gen-sut-${abs ? 'abs-braid' : 'nonabs-mono'}-${usp.replace('-', '')}-${nk}`,
  name: `${abs ? 'Absorbable braided' : 'Non-absorbable monofilament'} suture ${usp}, ${needleText(NEEDLES[nk])}`,
  category: 'consumable', discipline: 'oral_surgery', attributeSchemaId: 'schema-suture',
  attributes: { absorbable: abs, filament: abs ? 'braided' : 'mono', usp, ...NEEDLES[nk] }, defaultSubstitution: 'listed', clinicalUnit: 'suture',
  family: abs ? 'Absorbable braided suture' : 'Non-absorbable monofilament suture',
})

export const GENERICS: G[] = [
  comp('A2', ''), comp('A3', ''), { ...comp('OL', 'opaque'), name: 'Universal composite, OL (opaque), compule' },
  { id: 'gen-comp-a2-syr', name: 'Universal composite, A2, syringe', category: 'consumable', discipline: 'restorative', attributeSchemaId: 'schema-composite', attributes: { shade: 'A2', delivery: 'syringe' }, defaultSubstitution: 'any_equivalent', clinicalUnit: 'syringe', family: 'Universal composite (syringe)' },
  ...(['3-0', '4-0', '5-0'] as const).flatMap((u) => [suture(true, u, 'n1'), suture(true, u, 'n2'), suture(false, u, 'n1'), suture(false, u, 'n2')]),
  { id: 'gen-sut-ptfe-40', name: 'PTFE suture 4-0', category: 'consumable', discipline: 'oral_surgery', attributeSchemaId: 'schema-suture', attributes: { absorbable: false, filament: 'mono', material: 'PTFE', usp: '4-0' }, defaultSubstitution: 'exact', clinicalUnit: 'box', family: 'PTFE suture' },
  { id: 'gen-endo-25-06-21', name: 'Rotary file 25/.06, 21mm', category: 'consumable', discipline: 'endodontic', attributeSchemaId: 'schema-endo-file', attributes: { size: 25, taper: '.06', lengthMm: 21 }, defaultSubstitution: 'listed', clinicalUnit: 'pack', family: 'Endo files' },
  { id: 'gen-endo-25-07-21', name: 'Reciprocating file 25/.07, 21mm', category: 'consumable', discipline: 'endodontic', attributeSchemaId: 'schema-endo-file', attributes: { size: 25, taper: '.07', lengthMm: 21 }, defaultSubstitution: 'listed', clinicalUnit: 'file', family: 'Endo files' },
  { id: 'gen-endo-25-07-25', name: 'Reciprocating file 25/.07, 25mm', category: 'consumable', discipline: 'endodontic', attributeSchemaId: 'schema-endo-file', attributes: { size: 25, taper: '.07', lengthMm: 25 }, defaultSubstitution: 'listed', clinicalUnit: 'file', family: 'Endo files' },
  { id: 'gen-la-mepi-3', name: 'Mepivacaine 3% plain, cartridge', category: 'medicine', discipline: 'restorative', attributeSchemaId: 'schema-anaesthetic', attributes: { drug: 'mepivacaine', strength: '3%', vasoconstrictor: 'none' }, defaultSubstitution: 'exact', clinicalUnit: 'cartridge', family: 'Local anaesthetic' },
]

interface BP {
  slug: string; name: string; brand: string; mf: string; line: string; variant: string; generic: string; cat?: Product['category']
  unit: string; attrs: Record<string, AttrValue>; per: number; perCase?: number; offers: [string, number][]; caseOffer?: [string, number]; batch?: boolean; image?: string
}

const vd = (shade: string, opacity?: string): BP => ({ slug: `vd-${shade.toLowerCase()}`, name: `Venus Diamond ${shade} compule`, brand: 'Kulzer', mf: 'mf-kulzer', line: 'Venus Diamond', variant: shade, generic: `gen-comp-${shade.toLowerCase()}-cpl`, unit: 'compule', attrs: { shade, delivery: 'compule', viscosity: 'universal', shadeSystem: 'Venus Diamond shade guide', ...(opacity ? { opacity } : {}) }, per: 20, offers: [['sup-nf', shade === 'OL' ? 5600 : 5200], ['sup-ax', 5450]], batch: true })
const gd = (shade: string): BP => ({ slug: `gd-${shade.toLowerCase()}`, name: `Gradia Direct ${shade} compule`, brand: 'GC', mf: 'mf-gc', line: 'Gradia Direct', variant: shade, generic: `gen-comp-${shade.toLowerCase()}-cpl`, unit: 'compule', attrs: { shade, delivery: 'compule', viscosity: 'universal', shadeSystem: 'Gradia Direct shade guide' }, per: 20, offers: [['sup-nf', 4260]], batch: true })
const sut = (line: 'Vicryl' | 'Prolene', usp: string, nk: 'n1' | 'n2'): BP => {
  const abs = line === 'Vicryl'
  const n = NEEDLES[nk]
  return {
    slug: `${line.toLowerCase()}-${usp.replace('-', '')}-${nk}`, name: `${line} ${usp} ${needleText(n)}`, brand: 'Ethicon', mf: 'mf-ethicon', line, variant: `${usp} · ${needleText(n)} · 45cm`,
    generic: `gen-sut-${abs ? 'abs-braid' : 'nonabs-mono'}-${usp.replace('-', '')}-${nk}`, unit: 'suture',
    attrs: { material: abs ? 'polyglactin 910' : 'polypropylene', absorbable: abs, filament: abs ? 'braided' : 'mono', usp, ...n, threadLengthCm: 45, dyed: true },
    per: 12, perCase: 36, offers: [['sup-nf', abs ? 4500 : 3900], ['sup-ax', abs ? 4700 : 4100]], batch: true,
    ...(abs && usp === '4-0' && nk === 'n1' ? { caseOffer: ['sup-ax', 13200] as [string, number] } : {}),
  }
}

export const BRANDED: BP[] = [
  vd('A2'), vd('A3'), vd('OL', 'opaque'),
  { slug: 'vp-a2', name: 'Venus Pearl A2 compule', brand: 'Kulzer', mf: 'mf-kulzer', line: 'Venus Pearl', variant: 'A2', generic: 'gen-comp-a2-cpl', unit: 'compule', attrs: { shade: 'A2', delivery: 'compule', viscosity: 'universal', shadeSystem: 'Venus Pearl shade guide' }, per: 20, offers: [['sup-nf', 5100]], batch: true },
  gd('A2'), gd('A3'),
  ...(['3-0', '4-0', '5-0'] as const).flatMap((u) => [sut('Vicryl', u, 'n1'), sut('Vicryl', u, 'n2'), sut('Prolene', u, 'n1'), sut('Prolene', u, 'n2')]),
  { slug: 'nf-pg910-40-n1', name: 'Northfield polyglactin 910 suture 4-0 3/8 reverse cutting · 19mm (demo)', brand: 'Northfield (demo)', mf: 'mf-northfield', line: 'Northfield sutures (demo)', variant: `4-0 · ${needleText(N1)} · 45cm`, generic: 'gen-sut-abs-braid-40-n1', unit: 'suture', attrs: { material: 'polyglactin 910', absorbable: true, filament: 'braided', usp: '4-0', ...N1, threadLengthCm: 45, dyed: true }, per: 12, offers: [['sup-nf', 3300]], batch: true, image: 'lic' },
  { slug: 'wog-primary-21', name: 'WaveOne Gold Primary 21mm', brand: 'Dentsply Sirona', mf: 'mf-dentsply', line: 'WaveOne Gold', variant: 'Primary · 25/.07 · 21mm', generic: 'gen-endo-25-07-21', unit: 'file', attrs: { system: 'WaveOne Gold', size: 25, taper: '.07', lengthMm: 21 }, per: 6, offers: [['sup-nf', 5400]], batch: true },
  { slug: 'wog-primary-25', name: 'WaveOne Gold Primary 25mm', brand: 'Dentsply Sirona', mf: 'mf-dentsply', line: 'WaveOne Gold', variant: 'Primary · 25/.07 · 25mm', generic: 'gen-endo-25-07-25', unit: 'file', attrs: { system: 'WaveOne Gold', size: 25, taper: '.07', lengthMm: 25 }, per: 6, offers: [['sup-nf', 5400]], batch: true },
  { slug: 'scandonest-3', name: 'Scandonest 3% plain cartridge', brand: 'Septodont', mf: 'mf-septodont', line: 'Scandonest', variant: '3% plain', generic: 'gen-la-mepi-3', cat: 'medicine', unit: 'cartridge', attrs: { drug: 'mepivacaine', strength: '3%', vasoconstrictor: 'none' }, per: 50, offers: [['sup-nf', 3350]], batch: true },
]

/** Existing (pre-v6) products that become the unbranded variant of a generic. Name → generic, attributes, maker. */
export const LEGACY_LINKS: Record<string, { genericId?: string; attributes?: Record<string, AttrValue>; manufacturerId?: string; variantLabel?: string }> = {
  'Composite compule A2': { genericId: 'gen-comp-a2-cpl', attributes: { shade: 'A2', delivery: 'compule', viscosity: 'universal' }, variantLabel: 'A2 (unbranded)' },
  'Universal composite A2': { genericId: 'gen-comp-a2-syr', attributes: { shade: 'A2', delivery: 'syringe' }, variantLabel: 'A2 syringe (unbranded)' },
  // The older sutures never recorded their needle, so they are not called equivalent to anything (C7: no guessing).
  'Suture pack 4-0 resorbable (single)': { genericId: 'gen-sut-abs-braid-40-n1', attributes: { absorbable: true, usp: '4-0' }, variantLabel: '4-0 (needle not recorded)' },
  'Sutures 5-0 resorbable': { genericId: 'gen-sut-abs-braid-50-n1', attributes: { absorbable: true, usp: '5-0' }, variantLabel: '5-0 (needle not recorded)' },
  'Sutures 4-0 PTFE': { genericId: 'gen-sut-ptfe-40', attributes: { absorbable: false, filament: 'mono', material: 'PTFE', usp: '4-0' }, variantLabel: '4-0 PTFE (unbranded)' },
  'NiTi rotary files 25/.06 21mm': { genericId: 'gen-endo-25-06-21', attributes: { size: 25, taper: '.06', lengthMm: 21 }, variantLabel: '25/.06 21mm (unbranded)' },
  'Mepivacaine 3% plain cartridge': { genericId: 'gen-la-mepi-3', attributes: { drug: 'mepivacaine', strength: '3%', vasoconstrictor: 'none' }, variantLabel: '3% plain (unbranded)' },
  'BLX implant 4.0 x 10mm': { manufacturerId: 'mf-straumann' }, 'BLX implant 4.5 x 12mm': { manufacturerId: 'mf-straumann' },
  'Healing abutment 4.5 x 3mm': { manufacturerId: 'mf-straumann' }, 'NobelActive 4.3 x 11.5mm': { manufacturerId: 'mf-nobel' },
  'TSIII 4.0 x 10mm': { manufacturerId: 'mf-osstem' }, 'Cover screw': { manufacturerId: 'mf-osstem' },
  'Apex Tapered implant 4.0 x 10mm (demo)': { manufacturerId: 'mf-apex' }, 'Apex Tapered implant 4.0 x 11.5mm (demo)': { manufacturerId: 'mf-apex' },
  'Apex healing cap 4.0 x 4mm (demo)': { manufacturerId: 'mf-apex' }, 'Apex healing cap 4.0 x 5mm (demo)': { manufacturerId: 'mf-apex' },
  'Apex bovine bone granules 0.5g (demo)': { manufacturerId: 'mf-apex' },
}

/** Where the branded stock sits (product slug → [Northgate store, Southbank store, Northgate surgery 1]). Venus Diamond A2 is out at Northgate on purpose. */
const STOCK: Record<string, [number, number, number]> = {
  'vd-a2': [0, 10, 0], 'vd-a3': [0, 6, 0], 'vd-ol': [0, 4, 0], 'vp-a2': [4, 0, 0], 'gd-a2': [6, 4, 2], 'gd-a3': [4, 0, 0],
  'vicryl-40-n1': [12, 12, 0], 'vicryl-30-n1': [6, 0, 0], 'vicryl-50-n2': [6, 0, 0], 'prolene-40-n1': [6, 6, 0], 'nf-pg910-40-n1': [12, 0, 0],
  'wog-primary-21': [4, 2, 0], 'scandonest-3': [0, 50, 0],
}

const isoIn = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10) }

export const pidV6 = (slug: string) => `${V6_PREFIX}${slug}`

export interface CatalogueSeed {
  generics: GenericItem[]; manufacturers: Manufacturer[]; products: Product[]; items: SupplierItem[]; batches: Batch[]; movements: Movement[]
  preferences: ClinicianPreference[]; requests: ChairsideRequest[]; licences: ImageLicence[]; images: ImageAsset[]
}

/** Build the v6 rows. `existing` is the seed's product list, which gains genericId and friends in place (same ids). */
export function buildCatalogueSeed(practiceId: string, existing: Product[], at: string): CatalogueSeed & { sources: ReturnType<typeof realSourceRows> } {
  const generics: GenericItem[] = GENERICS.map((g) => ({ ...g, practiceId, demo: true }))
  for (const p of existing) {
    const link = LEGACY_LINKS[p.name]
    if (link) Object.assign(p, link)
    Object.assign(p, normaliseProduct(p))
  }
  const products: Product[] = []
  const items: SupplierItem[] = []
  const batches: Batch[] = []
  const movements: Movement[] = []
  BRANDED.forEach((b, i) => {
    const id = pidV6(b.slug)
    const each = gtin(600001 + i), box = gtin(700001 + i), kase = gtin(800001 + i)
    const ref = `DEMO-${b.line.replace(/[^A-Za-z]/g, '').slice(0, 4).toUpperCase()}-${String(1000 + i * 13)}`
    products.push(normaliseProduct({
      id, practiceId, name: b.name, brand: b.brand, category: b.cat ?? 'consumable', unit: b.unit, trackBatch: !!b.batch,
      genericId: b.generic, manufacturerId: b.mf, productLine: b.line, variantLabel: b.variant, attributes: b.attrs, ref, refNorm: normRef(ref),
      gtin: each, gtins: [{ gtin14: each, level: 'each', unitsPerLevel: 1 }, { gtin14: box, level: 'pack', unitsPerLevel: b.per }, ...(b.perCase ? [{ gtin14: kase, level: 'case' as const, unitsPerLevel: b.perCase }] : [])],
      provenance: { name: 'ds-demo', ref: 'ds-demo', gtins: 'ds-demo' }, demo: true,
      ...(b.cat === 'medicine' ? { usageMode: 'kit' as const } : {}),
      ...(b.image === 'lic' ? { imageId: `img-${b.slug}` } : {}),
    }))
    b.offers.forEach(([sid, price], j) => items.push({
      id: `si-v6-${b.slug}-${j}`, productId: id, supplierId: sid, sku: `${sid.slice(4).toUpperCase()}-V6-${2000 + i * 5 + j}`, pricePence: price, packQty: b.per, unitsPerPack: b.per,
      gtin14: box, manufacturerRef: ref, packDescription: `Box of ${b.per}`, priceUpdatedAt: at, vatRate: 0.2, inStock: true, stockUpdatedAt: at,
      priceSource: 'demo', priceSourceId: 'ds-demo', demo: true,
    }))
    if (b.caseOffer) items.push({
      id: `si-v6-${b.slug}-case`, productId: id, supplierId: b.caseOffer[0], sku: `${b.caseOffer[0].slice(4).toUpperCase()}-V6-${2000 + i * 5 + 4}`, pricePence: b.caseOffer[1], packQty: b.perCase!, unitsPerPack: b.perCase!,
      gtin14: kase, manufacturerRef: ref, packDescription: `Case of ${b.perCase}`, priceUpdatedAt: at, vatRate: 0.2, inStock: true, stockUpdatedAt: at, priceSource: 'demo', priceSourceId: 'ds-demo', demo: true,
    })
    const stock = STOCK[b.slug]
    if (!stock) return
    const batchId = b.batch ? `b-v6-${b.slug}` : undefined
    if (batchId) batches.push({ id: batchId, productId: id, lot: `DEMO${String(4100 + i)}`, expiry: isoIn(240 + i * 7), quarantined: false })
    const put = (loc: string, qty: number, k: string) => { if (qty > 0) movements.push({ id: `m6-${b.slug}-${k}`, practiceId, locationId: loc, productId: id, batchId, type: 'count', qty, userId: 'u-nurse', at }) }
    put('site-n-stock-c1-sh1', stock[0], 'n'); put('site-s-stock-c1-sh1', stock[1], 's'); put('site-n-surg1-c1-sh2', stock[2], 'n1')
  })
  const pref = (id: string, userId: string, genericId: string, slug: string, substitution: Substitution, listed?: string[]): ClinicianPreference =>
    ({ id, userId, genericId, productId: pidV6(slug), substitution, ...(listed ? { listedProductIds: listed.map(pidV6) } : {}), updatedAt: at })
  const preferences = [
    pref('pref-shah-comp-a2', 'u-dentist', 'gen-comp-a2-cpl', 'vd-a2', 'any_equivalent'),
    pref('pref-shah-sut-40', 'u-dentist', 'gen-sut-abs-braid-40-n1', 'vicryl-40-n1', 'listed', ['nf-pg910-40-n1']),
    pref('pref-okafor-sut-40', 'u-assoc', 'gen-sut-abs-braid-40-n1', 'vicryl-40-n1', 'exact'),
  ]
  // One open "any equivalent" request for the nurse: Venus Diamond A2 is not at Northgate, so equivalents are offered.
  const requests: ChairsideRequest[] = [{
    id: 'rq-v6-1', siteId: 'site-n', roomId: 'site-n-surg2', productId: pidV6('vd-a2'), genericId: 'gen-comp-a2-cpl', substitution: 'any_equivalent',
    qty: 1, urgent: false, status: 'requested', requestedBy: 'u-dentist', requestedAt: new Date(Date.now() - 4 * 60000).toISOString(), version: 1,
  }]
  const licences: ImageLicence[] = [{
    id: 'lic-demo-nf', grantor: 'Northfield Dental Supply (demo)', scope: { practiceOnly: true, brands: ['Northfield (demo)'] },
    evidence: { note: 'Fictional licence for the demo: "You may show our own-brand product images in your stock app" (demo email).' },
    attributionText: 'Image: Northfield (demo)', expiresAt: '2027-06-30', status: 'active', addedBy: 'u-pm', addedAt: at,
  }]
  const images: ImageAsset[] = [{
    id: 'img-nf-pg910-40-n1', productId: pidV6('nf-pg910-40-n1'), origin: 'licensed', licenceId: 'lic-demo-nf', attribution: 'Image: Northfield (demo)',
    hash: 'demo-nf-suture-svg', width: 128, height: 128, path: '/demo/licensed/northfield-suture.svg', addedBy: 'u-pm', addedAt: at,
  }]
  const sources = [...demoSourceRows(practiceId, at), ...realSourceRows(practiceId, at)]
  return { generics, manufacturers: MANUFACTURERS, products, items, batches, movements, preferences, requests, licences, images, sources }
}

export { ATTRIBUTE_SCHEMAS }
