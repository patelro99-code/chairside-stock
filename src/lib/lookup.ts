import { db } from './db'
import { parseBarcode, toGtin14 } from './gs1'
import { findOrCreateBatch } from './repo'
import type { Batch, Location, Product } from './types'

export type ScanResult =
  | { kind: 'location'; location: Location }
  | { kind: 'product'; product: Product; batch?: Batch; expiry?: string; lot?: string }
  | { kind: 'unknown_product'; gtin?: string; lot?: string; expiry?: string; raw: string }
  | { kind: 'unknown'; raw: string }

/** Turn a raw scan into a location, a product (with batch from GS1 data) or an unknown code. */
export async function resolveScan(raw: string): Promise<ScanResult> {
  const p = parseBarcode(raw)
  if (p.kind === 'location' && p.locationCode) {
    const loc = await db.locations.where('code').equals(p.locationCode).first()
    return loc ? { kind: 'location', location: loc } : { kind: 'unknown', raw }
  }
  if (p.gtin) {
    const product = await db.products.where('gtin').equals(toGtin14(p.gtin)).first()
    if (!product) return { kind: 'unknown_product', gtin: p.gtin, lot: p.lot, expiry: p.expiry, raw }
    let batch: Batch | undefined
    if (p.lot) batch = await findOrCreateBatch(product.id, p.lot, p.expiry, p.serial)
    return { kind: 'product', product, batch, lot: p.lot, expiry: p.expiry }
  }
  // Supplier SKU typed or scanned from a shelf-edge label
  const si = await db.supplierItems.where('sku').equals(raw.trim()).first()
  if (si) {
    const product = await db.products.get(si.productId)
    if (product) return { kind: 'product', product }
  }
  return { kind: 'unknown', raw }
}
