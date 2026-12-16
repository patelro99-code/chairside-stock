// v5 milestone 3: backflushing. When an appointment is marked done, its kit is taken off stock, the way manufacturers
// record what a finished job used. Pure functions here (tests call them directly); the writes are in repo.ts.
//
// Rules (docs/v5-chairside-flow.md):
// - Only kit items are deducted (A9). Top-up items never are (their use comes from the weekly shelf check), instruments
//   never are (readiness only), and traceable items are never deducted without a scan or a confirmed lot (A3).
// - Order: the appointment's surgery first, then the site's store, first-expiry-first within each, never from expired,
//   recalled or quarantined batches.
// - Stock never goes below zero. If a place holds less than the kit says, what exists is deducted and the gap is
//   reported, so someone recounts: a negative level would be a guess dressed as a fact.

import { descendants, deriveLevels, daysUntil } from './stock'
import { lineKey, lineLabel, lineProducts, preferenceFor, usageModeOf } from './kits'
import type { Appointment, Batch, ClinicianPreference, KitTemplate, KitTemplateLine, Location, Movement, Product } from './types'

export interface Lot { locationId: string; productId: string; batchId?: string; qty: number; expiry?: string }

export interface PlannedMove { match: string; productId: string; locationId: string; batchId?: string; qty: number }

export interface KitShortfall { match: string; label: string; productIds: string[]; needed: number; short: number }

export interface DeductionPlan {
  moves: PlannedMove[]
  shortfalls: KitShortfall[]
  /** Traceable lines: scanned one by one in the end check, never deducted here. */
  scanLines: KitTemplateLine[]
  /** Instruments: readiness only. */
  checkLines: KitTemplateLine[]
  /** Deduct lines that found no kit item (only top-up or traceable products match): never deducted (A9). */
  skipped: { match: string; reason: string }[]
}

type ProductLite = Pick<Product, 'id' | 'name' | 'category' | 'archived' | 'usageMode'> & Partial<Pick<Product, 'genericId' | 'mergedInto' | 'productLine' | 'variantLabel'>>

/** Where kit is taken from, in order: the surgery the appointment is in, then the site's store. Top-up shelves never. */
export function deductionPlaces(appointment: Pick<Appointment, 'siteId' | 'roomId'>, locations: Location[]): Set<string>[] {
  const topUp = new Set(locations.filter((l) => l.topUp).map((l) => l.id))
  const site = descendants(locations, appointment.siteId)
  const room = appointment.roomId && site.has(appointment.roomId) ? descendants(locations, appointment.roomId) : new Set<string>()
  const store = new Set<string>()
  for (const l of locations) if (l.store && site.has(l.id)) for (const id of descendants(locations, l.id)) store.add(id)
  const strip = (s: Set<string>) => new Set([...s].filter((id) => !topUp.has(id)))
  return [strip(room), strip(new Set([...store].filter((id) => !room.has(id))))]
}

/** Lots that may be used on a date: positive, not quarantined or recalled, not expired. */
export function usableLots(movements: Movement[], batches: Batch[], places: Set<string>, today = new Date()): Lot[] {
  const byId = new Map(batches.map((b) => [b.id, b]))
  const out: Lot[] = []
  for (const [k, qty] of deriveLevels(movements)) {
    if (qty <= 0) continue
    const [locationId, productId, batchId] = k.split('|')
    if (!places.has(locationId)) continue
    const b = batchId ? byId.get(batchId) : undefined
    if (b && (b.quarantined || b.recalled)) continue
    if (b?.expiry && daysUntil(b.expiry, today) < 0) continue
    out.push({ locationId, productId, batchId: batchId || undefined, qty, expiry: b?.expiry })
  }
  return out
}

const fefo = (a: Lot, b: Lot) => (a.expiry ?? '9999-12-31').localeCompare(b.expiry ?? '9999-12-31') || a.locationId.localeCompare(b.locationId) || a.productId.localeCompare(b.productId)

/** Take `qty` of any of the products from the places in order, first-expiry-first within each place. */
export function takeFrom(qty: number, productIds: string[], ordered: Lot[][], used: Map<string, number>, prefer?: string): { moves: Omit<PlannedMove, 'match'>[]; short: number } {
  let left = qty
  const moves: Omit<PlannedMove, 'match'>[] = []
  // v6: within each place, the dentist's usual product goes first, then first-expiry-first as before.
  const rank = (l: Lot) => (prefer && l.productId === prefer ? 0 : 1)
  for (const lots of ordered) {
    for (const lot of lots.filter((l) => productIds.includes(l.productId)).sort((a, b) => rank(a) - rank(b) || fefo(a, b))) {
      if (left <= 0) break
      const key = `${lot.locationId}|${lot.productId}|${lot.batchId ?? ''}`
      const free = lot.qty - (used.get(key) ?? 0)
      if (free <= 0) continue
      const take = Math.min(left, free)
      used.set(key, (used.get(key) ?? 0) + take)
      left -= take
      const prev = moves.find((m) => m.locationId === lot.locationId && m.productId === lot.productId && m.batchId === lot.batchId)
      if (prev) prev.qty += take
      else moves.push({ productId: lot.productId, locationId: lot.locationId, batchId: lot.batchId, qty: take })
    }
  }
  return { moves, short: Math.max(0, left) }
}

/**
 * Which batch of which kit item to deduct, and from where, for one appointment.
 * Pure: give it the appointment, its kit and the stock; nothing is written.
 */
export function planDeduction(
  appointment: Pick<Appointment, 'siteId' | 'roomId'>, kit: KitTemplate,
  stock: { movements: Movement[]; batches: Batch[]; products: ProductLite[] }, locations: Location[], today = new Date(),
  /** v6: the dentists' usual products; the appointment's clinician's preference picks and narrows (never a disallowed product). */
  opts: { preferences?: ClinicianPreference[]; clinicianId?: string } = {},
): DeductionPlan {
  const places = deductionPlaces(appointment, locations)
  const ordered = places.map((p) => usableLots(stock.movements, stock.batches, p, today))
  const used = new Map<string, number>()
  const plan: DeductionPlan = { moves: [], shortfalls: [], scanLines: [], checkLines: [], skipped: [] }
  for (const line of kit.lines) {
    if (line.mode === 'scan') { plan.scanLines.push(line); continue }
    if (line.mode === 'check') { plan.checkLines.push(line); continue }
    const pref = preferenceFor(line, opts.preferences, opts.clinicianId)
    const matched = lineProducts(line, stock.products, pref)
    const kitItems = matched.filter((p) => usageModeOf(p) === 'kit')
    if (!kitItems.length) {
      const modes = new Set(matched.map((p) => usageModeOf(p)))
      plan.skipped.push({ match: line.match, reason: !matched.length ? 'No product matches this kit line' : modes.has('top_up') ? 'Top-up items are counted at the weekly shelf check, not per patient' : modes.has('traceable') ? 'Traceable items are scanned, never deducted from a kit' : 'Instruments are never deducted' })
      continue
    }
    const ids = kitItems.map((p) => p.id)
    const got = takeFrom(line.perCase, ids, ordered, used, pref.prefer)
    plan.moves.push(...got.moves.map((m) => ({ ...m, match: line.match })))
    if (got.short > 0) plan.shortfalls.push({ match: line.match, label: lineLabel(line), productIds: ids, needed: line.perCase, short: got.short })
  }
  return plan
}

/** Deterministic id for a kit movement: two phones marking the same appointment done offline write the same rows. */
export const kitMovementId = (appointmentId: string, m: Pick<PlannedMove, 'productId' | 'locationId' | 'batchId'>) =>
  `kit:${appointmentId}:${m.productId}:${m.locationId}:${m.batchId ?? ''}`

/**
 * Where "not used" goes back to: the places this appointment's kit movements took the product from, most recent first.
 * Returns the adjust movements (positive) to write, capped at what the kit took.
 */
export function returnPlan(kitMoves: Pick<Movement, 'locationId' | 'productId' | 'batchId' | 'qty'>[], productId: string, qty: number) {
  const out: { locationId: string; batchId?: string; qty: number }[] = []
  let left = qty
  for (const m of [...kitMoves].reverse()) {
    if (left <= 0) break
    if (m.productId !== productId || m.qty >= 0) continue
    const back = Math.min(left, -m.qty)
    out.push({ locationId: m.locationId, batchId: m.batchId, qty: back })
    left -= back
  }
  return { moves: out, unreturned: Math.max(0, left) }
}

/** Plain-words row for the end check: one per deduct line, with what was actually taken. */
export interface EndCheckRow {
  match: string; label: string; productId: string; productName: string; deducted: number
  /** v6: when the kit used an allowed equivalent, e.g. "Kit used Gradia Direct A2 instead of Venus Diamond A2". */
  instead?: string
}

const shortName = (p?: ProductLite & { productLine?: string; variantLabel?: string }) =>
  p ? (p.productLine && p.variantLabel && !p.variantLabel.includes('·') ? `${p.productLine} ${p.variantLabel}` : p.name) : ''

export function endCheckRows(
  kit: KitTemplate, kitMoves: Pick<Movement, 'productId' | 'qty' | 'note'>[], products: (ProductLite & { productLine?: string; variantLabel?: string })[],
  opts: { preferences?: ClinicianPreference[]; clinicianId?: string } = {},
): EndCheckRow[] {
  const byId = new Map(products.map((p) => [p.id, p]))
  const rows: EndCheckRow[] = []
  for (const line of kit.lines.filter((l) => l.mode === 'deduct')) {
    const pref = preferenceFor(line, opts.preferences, opts.clinicianId)
    const ids = lineProducts(line, products, pref).filter((p) => usageModeOf(p) === 'kit').map((p) => p.id)
    if (!ids.length) continue
    const taken = kitMoves.filter((m) => ids.includes(m.productId) && m.qty < 0)
    const productId = taken[0]?.productId ?? ids[0]
    const row: EndCheckRow = { match: line.match, label: lineLabel(line), productId, productName: byId.get(productId)?.name ?? line.match, deducted: taken.reduce((s, m) => s - m.qty, 0) }
    const usual = pref.prefer ?? line.productId
    if (usual && taken.length && productId !== usual && byId.has(usual)) row.instead = `Kit used ${shortName(byId.get(productId))} instead of ${shortName(byId.get(usual))}`
    rows.push(row)
  }
  return rows
}

export { lineKey }
