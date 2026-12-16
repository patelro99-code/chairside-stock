// Booking in a delivery from the supplier's shipping notice (ASN). Pure: the screen keeps the rows in state.
//
// The ASN pre-fills what should be in the box, but it never replaces scanning for batch-tracked items:
//   - implants, components and biomaterials: every unit is scanned (each one is traced to a patient);
//   - other batch-tracked items: one scan per lot, then confirm the count;
//   - everything else: one "Everything matches the box" tap books the expected quantity.
// A scanned lot that isn't on the ASN is kept (the scan wins) and receiveGoods() records an asn_mismatch.

import type { AdvanceShipNotice, Category, Product } from './types'
import type { ReceiveInput } from './purchasing'

export const SCAN_EVERY_UNIT: Category[] = ['implant', 'component', 'biomaterial']

export type RowMode = 'each' | 'lot' | 'match'

export interface LotEntry { lot?: string; expiry?: string; units: number; expected: number; onAsn: boolean; confirmed: boolean }

export interface AsnRow {
  productId: string
  name: string
  mode: RowMode
  expected: number
  /** What the ASN says, lot by lot (batch items). */
  asnLots: { lot?: string; expiry?: string; units: number }[]
  /** What was actually scanned or confirmed. */
  lots: LotEntry[]
  /** Non-batch: "Everything matches the box" was tapped. */
  matched: boolean
  /** Someone said fewer arrived than the ASN says: book what was scanned. */
  short: boolean
}

export function modeFor(p: Pick<Product, 'trackBatch' | 'category'> | undefined): RowMode {
  if (!p?.trackBatch) return 'match'
  return SCAN_EVERY_UNIT.includes(p.category) ? 'each' : 'lot'
}

export function buildAsnPlan(asn: AdvanceShipNotice, products: Map<string, Product>): AsnRow[] {
  const rows = new Map<string, AsnRow>()
  for (const l of asn.lines) {
    const p = products.get(l.productId)
    const row = rows.get(l.productId) ?? { productId: l.productId, name: p?.name ?? l.sku, mode: modeFor(p), expected: 0, asnLots: [], lots: [], matched: false, short: false }
    row.expected += l.units
    row.asnLots.push({ lot: l.lot, expiry: l.expiry, units: l.units })
    rows.set(l.productId, row)
  }
  return [...rows.values()]
}

export const scannedUnits = (r: AsnRow) => r.lots.reduce((n, l) => n + l.units, 0)

/** Units this row will book in now. */
export function bookUnits(r: AsnRow): number {
  if (r.mode === 'match') return r.matched ? r.expected : 0
  if (r.mode === 'lot') return r.lots.filter((l) => l.confirmed).reduce((n, l) => n + l.units, 0)
  return scannedUnits(r)
}

export function rowReady(r: AsnRow): boolean {
  if (r.mode === 'match') return r.matched || r.short
  if (r.mode === 'lot') return r.lots.every((l) => l.confirmed) && (r.short || bookUnits(r) >= r.expected)
  return r.short || scannedUnits(r) >= r.expected
}

export function lotMismatches(rows: AsnRow[]): { productId: string; name: string; lot?: string }[] {
  return rows.flatMap((r) => r.lots.filter((l) => !l.onAsn && r.mode !== 'match').map((l) => ({ productId: r.productId, name: r.name, lot: l.lot })))
}

export type ScanOutcome = 'counted' | 'confirm_count' | 'already_scanned' | 'lot_not_on_asn' | 'matched' | 'not_on_shipment' | 'no_lot'

/** One scan of a box. Returns the new rows and what to tell the person. */
export function applyScan(rows: AsnRow[], scan: { productId: string; lot?: string; expiry?: string }): { rows: AsnRow[]; outcome: ScanOutcome } {
  const i = rows.findIndex((r) => r.productId === scan.productId)
  if (i < 0) return { rows, outcome: 'not_on_shipment' }
  const r = { ...rows[i], lots: rows[i].lots.map((l) => ({ ...l })) }
  const next = [...rows]
  next[i] = r
  if (r.mode === 'match') { r.matched = true; return { rows: next, outcome: 'matched' } }
  if (!scan.lot) return { rows, outcome: 'no_lot' }
  const asnLot = r.asnLots.find((l) => l.lot === scan.lot)
  const onAsn = !!asnLot
  const existing = r.lots.find((l) => l.lot === scan.lot)
  if (r.mode === 'each') {
    if (existing) existing.units += 1
    else r.lots.push({ lot: scan.lot, expiry: scan.expiry ?? asnLot?.expiry, units: 1, expected: asnLot?.units ?? 0, onAsn, confirmed: true })
    return { rows: next, outcome: onAsn ? 'counted' : 'lot_not_on_asn' }
  }
  if (existing) return { rows, outcome: 'already_scanned' }
  r.lots.push({ lot: scan.lot, expiry: scan.expiry ?? asnLot?.expiry, units: asnLot?.units ?? 0, expected: asnLot?.units ?? 0, onAsn, confirmed: false })
  return { rows: next, outcome: onAsn ? 'confirm_count' : 'lot_not_on_asn' }
}

/** Non-batch lines only: book the full expected quantity. Batch-tracked lines are left alone. */
export function matchEverything(rows: AsnRow[]): AsnRow[] {
  return rows.map((r) => (r.mode === 'match' ? { ...r, matched: true } : r))
}

/** "One scan per lot, then confirm the count." */
export function confirmLot(rows: AsnRow[], productId: string, lot: string | undefined, units: number): AsnRow[] {
  return rows.map((r) => (r.productId !== productId ? r : { ...r, lots: r.lots.map((l) => (l.lot === lot ? { ...l, units: Math.max(0, units), confirmed: true } : l)) }))
}

/**
 * Confirm a row without scanning. Allowed only for non-batch rows: an implant, component or biomaterial can only be
 * booked one scan per unit, and other batch items need their lot scanned.
 */
export function confirmWithoutScan(rows: AsnRow[], productId: string): AsnRow[] {
  const r = rows.find((x) => x.productId === productId)
  if (!r) throw new Error('That item is not on this shipment')
  if (r.mode === 'each') throw new Error(`Scan every ${r.name.split(' ')[0]} unit: each one is traced to a patient`)
  if (r.mode === 'lot') throw new Error('Scan the lot on the box first, then confirm the count')
  return rows.map((x) => (x === r ? { ...x, matched: true } : x))
}

export function markShort(rows: AsnRow[], productId: string): AsnRow[] {
  return rows.map((r) => (r.productId === productId ? { ...r, short: true, lots: r.lots.map((l) => ({ ...l, confirmed: true })) } : r))
}

/** What receiveGoods() needs. Lots go in exactly as scanned (never the ASN's lot for a batch item). */
export function toReceiveInput(rows: AsnRow[], homeOf: (productId: string) => string | undefined): ReceiveInput[] {
  const out: ReceiveInput[] = []
  for (const r of rows) {
    const locationId = homeOf(r.productId)
    if (r.mode === 'match') { if (r.matched) out.push({ productId: r.productId, units: r.expected, locationId }); continue }
    for (const l of r.lots) if ((r.mode === 'each' || l.confirmed) && l.units > 0) out.push({ productId: r.productId, units: l.units, lot: l.lot, expiry: l.expiry, locationId })
  }
  return out
}
