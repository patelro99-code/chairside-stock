import { db } from './db'
import { parseBarcode, toGtin14 } from './gs1'
import { findOrCreateBatch } from './repo'
import { UNASSIGNED_RE } from './install'
import { gtinLevelOf } from './catalogue'
import type { Batch, GtinLevel, Location, Product } from './types'

export type ScanResult =
  | { kind: 'location'; location: Location }
  /** v6: level and units say what was scanned: a box of 20 is 20 units. Absent for SKU lookups. */
  | { kind: 'product'; product: Product; batch?: Batch; expiry?: string; lot?: string; level?: GtinLevel; units?: number }
  | { kind: 'unknown_product'; gtin?: string; lot?: string; expiry?: string; raw: string }
  | { kind: 'unknown'; raw: string }
  /** v4: a pre-printed install label not yet tied to a place. In install mode, scanning it creates the place. */
  | { kind: 'unassigned_label'; code: string; raw: string }

/** Turn a raw scan into a location, a product (with batch from GS1 data) or an unknown code. */
export async function resolveScan(raw: string): Promise<ScanResult> {
  const p = parseBarcode(raw)
  if (p.kind === 'location' && p.locationCode) {
    const loc = await db.locations.where('code').equals(p.locationCode).first()
    if (loc) return { kind: 'location', location: loc }
    return UNASSIGNED_RE.test(p.locationCode) ? { kind: 'unassigned_label', code: p.locationCode, raw } : { kind: 'unknown', raw }
  }
  if (p.gtin) {
    const g14 = toGtin14(p.gtin)
    // The main GTIN first (as before v6), then every pack level (v6: inner, box, case), never a merged-away product.
    const product = (await db.products.where('gtin').equals(g14).toArray()).find((x) => !x.mergedInto)
      ?? (await db.products.where('gtinList').equals(g14).toArray()).find((x) => !x.mergedInto)
    if (!product) return { kind: 'unknown_product', gtin: p.gtin, lot: p.lot, expiry: p.expiry, raw }
    let batch: Batch | undefined
    if (p.lot) batch = await findOrCreateBatch(product.id, p.lot, p.expiry, p.serial)
    const lv = gtinLevelOf(product, g14) ?? { level: 'each' as const, units: 1 }
    return { kind: 'product', product, batch, lot: p.lot, expiry: p.expiry, level: lv.level, units: lv.units }
  }
  // Supplier SKU typed or scanned from a shelf-edge label
  const si = await db.supplierItems.where('sku').equals(raw.trim()).first()
  if (si) {
    const product = await db.products.get(si.productId)
    if (product) return { kind: 'product', product }
  }
  return { kind: 'unknown', raw }
}
