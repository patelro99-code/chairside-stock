// v6 milestone 9: a synthetic distributor price file for the dry run. Every row is invented: fictional makers marked
// "(demo)", GTINs under the demo prefix, REFs starting DEMO-, made-up prices. It is shaped like a distributor's
// customer price file (one row per supplier code, mixed pack levels) and carries the faults real files have:
// duplicate rows, case-level GTINs with no level stated, wrong check digits and wrong pack sizes.
//
// Rows that point at the demo catalogue reuse its own demo GTINs and REFs; rows that mention a real product line
// (to exercise fuzzy matching) carry no GTIN at all, so no real-looking code is ever invented for a real product.

import { gtinCheckDigit } from './gs1'
import { DEMO_GTIN_PREFIX } from './catalogue'
import type { Manufacturer, Product, SupplierItem } from './types'

export const SYNTHETIC_HEADERS = [
  'Supplier code', 'Description', 'Manufacturer', 'Brand', 'Manufacturer REF', 'GTIN', 'GTIN level', 'Pack', 'Units per pack', 'Price ex VAT', 'List price', 'VAT rate', 'Category',
]

/** What the generator put in, so the dry run can compare the match report with the truth. */
export interface SyntheticPlan {
  lines: number
  known: { byGtinEach: number; byGtinPack: number; caseNoLevel: number; byRef: number; skuHistory: number }
  faults: { badCheckDigit: number; duplicateSameCode: number; duplicateGtinTwoCodes: number; wrongPackSize: number; wrongPrice: number }
  fuzzy: number
  newItems: number
}

type CatalogueIn = { products: Product[]; items: SupplierItem[]; manufacturers: Manufacturer[] }

// Small deterministic generator (mulberry32) so the file is the same every run.
function rng(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

const demoGtin = (n: number) => { const body = `${DEMO_GTIN_PREFIX}${String(n).padStart(6, '0')}`; return `${body}${gtinCheckDigit(body)}` }
const breakCheckDigit = (g: string) => g.slice(0, -1) + String((Number(g.at(-1)) + 3) % 10)
const csvCell = (v: string | number | undefined) => { const s = v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
const pounds = (p: number) => (p / 100).toFixed(2)

const MAKERS = ['Greystone Dental (demo)', 'Harbour Medical (demo)', 'Kestrel Clinical (demo)', 'Larchfield Supplies (demo)', 'Moorgate Dental (demo)', 'Ashby Instruments (demo)']
const KINDS: { what: string; cat: string; unit: string; packs: number[]; price: [number, number] }[] = [
  { what: 'Nitrile examination gloves', cat: 'Gloves', unit: 'glove', packs: [100, 200], price: [399, 899] },
  { what: 'Patient bibs 2-ply', cat: 'Disposables', unit: 'bib', packs: [125, 500], price: [650, 2100] },
  { what: 'Cotton rolls size 2', cat: 'Disposables', unit: 'roll', packs: [300, 1000], price: [250, 900] },
  { what: 'Saliva ejectors', cat: 'Disposables', unit: 'each', packs: [100], price: [180, 420] },
  { what: 'Diamond bur FG round', cat: 'Burs', unit: 'bur', packs: [5, 10], price: [600, 1800] },
  { what: 'Tungsten carbide bur RA', cat: 'Burs', unit: 'bur', packs: [5], price: [700, 1600] },
  { what: 'Matrix bands 0.04mm', cat: 'Restorative', unit: 'band', packs: [12, 50], price: [500, 2400] },
  { what: 'Wooden wedges assorted', cat: 'Restorative', unit: 'wedge', packs: [100], price: [350, 900] },
  { what: 'Impression tray stock size M', cat: 'Prosthetics', unit: 'tray', packs: [10, 50], price: [800, 3200] },
  { what: 'Sterilisation pouches 90x230', cat: 'Infection control', unit: 'pouch', packs: [200], price: [600, 1400] },
  { what: 'Surface wipes', cat: 'Infection control', unit: 'tub', packs: [1, 6], price: [450, 2600] },
  { what: 'Paper points ISO 25', cat: 'Endodontics', unit: 'point', packs: [120, 200], price: [300, 900] },
  { what: 'Gutta percha points ISO 30', cat: 'Endodontics', unit: 'point', packs: [120], price: [400, 1100] },
  { what: 'Prophy paste medium', cat: 'Hygiene', unit: 'cup', packs: [200], price: [1500, 3800] },
  { what: 'Micro applicators fine', cat: 'Restorative', unit: 'applicator', packs: [100, 400], price: [300, 1200] },
]

/**
 * Build the file. `lines` counts data rows (the header is extra). Fault counts scale with the file size.
 * The supplier the import is for is passed so SKU-history rows reuse that supplier's own codes.
 */
export function makeDistributorFile(cat: CatalogueIn, supplierId: string, lines = 5000, seed = 6): { text: string; plan: SyntheticPlan } {
  const r = rng(seed)
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const between = (lo: number, hi: number) => Math.round(lo + r() * (hi - lo))
  const maker = (p: Product) => cat.manufacturers.find((m) => m.id === p.manufacturerId)?.name ?? p.brand ?? ''
  const rows: (string | number | undefined)[][] = []
  const plan: SyntheticPlan = {
    lines, known: { byGtinEach: 0, byGtinPack: 0, caseNoLevel: 0, byRef: 0, skuHistory: 0 },
    faults: { badCheckDigit: 0, duplicateSameCode: 0, duplicateGtinTwoCodes: 0, wrongPackSize: 0, wrongPrice: 0 }, fuzzy: 0, newItems: 0,
  }
  let code = 100000
  const nextCode = () => `NF-${code++}`

  // 1. rows for products already in the demo catalogue (branded, with demo GTINs and DEMO- REFs)
  const branded = cat.products.filter((p) => p.demo && p.refNorm && (p.gtins?.length ?? 0) >= 2)
  for (const p of branded) {
    const each = p.gtins!.find((g) => g.level === 'each')
    const pack = p.gtins!.find((g) => g.level === 'pack')
    const kase = p.gtins!.find((g) => g.level === 'case')
    const offer = cat.items.find((i) => i.productId === p.id)
    const unitPrice = offer ? offer.pricePence / Math.max(1, offer.unitsPerPack ?? offer.packQty ?? 1) : 200
    const mk = maker(p)
    if (each) { rows.push([nextCode(), `${p.name} single`, mk, p.brand, p.ref, each.gtin14, 'each', 'Single', 1, pounds(Math.round(unitPrice * 1.1)), '', '20', '']); plan.known.byGtinEach++ }
    if (pack) {
      rows.push([nextCode(), `${p.name} box`, mk, p.brand, p.ref, pack.gtin14, 'box', `Box of ${pack.unitsPerLevel}`, pack.unitsPerLevel, pounds(Math.round(unitPrice * pack.unitsPerLevel)), '', '20', '']); plan.known.byGtinPack++
      // pack-size error: the box GTIN with the wrong units per pack
      rows.push([nextCode(), `${p.name} box`, mk, p.brand, p.ref, pack.gtin14, 'box', 'Box', 1, pounds(Math.round(unitPrice * pack.unitsPerLevel)), '', '20', '']); plan.faults.wrongPackSize++
    }
    if (kase) { rows.push([nextCode(), `${p.name} case`, mk, p.brand, p.ref, kase.gtin14, '', `Case of ${kase.unitsPerLevel}`, kase.unitsPerLevel, pounds(Math.round(unitPrice * kase.unitsPerLevel * 0.92)), '', '20', '']); plan.known.caseNoLevel++ }
    // matched by maker + REF only (no GTIN in the row)
    rows.push([nextCode(), `${p.name}`, mk, p.brand, p.ref?.toLowerCase().replace(/-/g, ' '), '', '', pack ? `Box of ${pack.unitsPerLevel}` : 'Single', pack?.unitsPerLevel ?? 1, pounds(Math.round(unitPrice * (pack?.unitsPerLevel ?? 1))), '', '20', '']); plan.known.byRef++
  }
  // 2. this supplier's own codes, already linked to products (no GTIN or REF in the row)
  for (const i of cat.items.filter((x) => x.supplierId === supplierId && !x.gtin14).slice(0, 40)) {
    const p = cat.products.find((x) => x.id === i.productId)
    if (!p || p.archived) continue
    rows.push([i.sku, p.name, '', '', '', '', '', `Pack of ${i.packQty}`, i.packQty, pounds(i.pricePence), '', '20', '']); plan.known.skuHistory++
  }
  // 3. fuzzy rows: a known product line and its attributes in words, with no GTIN (never invent one for a real line)
  const lined = branded.filter((p) => p.productLine)
  for (let k = 0; k < 60; k++) {
    const p = lined[k % lined.length]
    const shade = pick(['A1', 'A2', 'A3', 'A3.5', 'B2'])
    const usp = pick(['3-0', '4-0', '5-0'])
    const words = p.attributes?.shade !== undefined ? `${p.productLine} ${shade} compule` : p.attributes?.usp !== undefined ? `${p.productLine} ${usp} 45cm` : `${p.productLine} ${p.variantLabel ?? ''}`
    rows.push([nextCode(), words, '', p.brand, `DEMO-FZ-${7000 + k}`, '', '', 'Box', '', pounds(between(1500, 6000)), '', '20', '']); plan.fuzzy++
  }
  // 4. a wrong price: the box GTIN priced as if it were a single
  for (const p of branded.slice(0, 8)) {
    const pack = p.gtins!.find((g) => g.level === 'pack')!
    const offer = cat.items.find((i) => i.productId === p.id)
    const unitPrice = offer ? offer.pricePence / Math.max(1, offer.unitsPerPack ?? 1) : 200
    rows.push([nextCode(), `${p.name} box`, maker(p), p.brand, p.ref, pack.gtin14, 'box', `Box of ${pack.unitsPerLevel}`, pack.unitsPerLevel, pounds(Math.max(1, Math.round(unitPrice / 4))), '', '20', '']); plan.faults.wrongPrice++
  }
  // 5. new items from fictional makers, until the file is full, with faults mixed in
  let g = 900001
  const target = lines
  while (rows.length < target) {
    const k = pick(KINDS)
    const mk = pick(MAKERS)
    const per = pick(k.packs)
    const ref = `DEMO-${mk.slice(0, 3).toUpperCase()}-${10000 + g - 900001}`
    const gtin = demoGtin(g++)
    const price = between(k.price[0], k.price[1])
    const row: (string | number | undefined)[] = [nextCode(), `${k.what} (${mk})`, mk, mk.replace(' (demo)', ''), ref, gtin, per > 1 ? 'box' : 'each', per > 1 ? `Box of ${per}` : 'Single', per, pounds(price), pounds(Math.round(price * 1.25)), '20', k.cat]
    const roll = r()
    if (roll < 0.01) { row[5] = breakCheckDigit(gtin); plan.faults.badCheckDigit++; rows.push(row); continue }
    rows.push(row); plan.newItems++
    if (roll < 0.02 && rows.length < target) { rows.push([...row]); plan.faults.duplicateSameCode++; continue }
    if (roll < 0.03 && rows.length < target) { const dup = [...row]; dup[0] = nextCode(); rows.push(dup); plan.faults.duplicateGtinTwoCodes++ }
  }
  rows.length = target
  const text = [SYNTHETIC_HEADERS, ...rows].map((x) => x.map(csvCell).join(',')).join('\r\n') + '\r\n'
  return { text, plan }
}
