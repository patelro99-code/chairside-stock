// Pure stock logic: derive levels from the movement ledger, reorder suggestions,
// supplier basket splitting, expiry alerts and first-expiry-first-out picking.

import type {
  Batch, Location, Movement, OrderLine, Product, StockLevelRule, Supplier, SupplierItem,
} from './types'

type Key = string
const key = (locationId: string, productId: string, batchId?: string): Key =>
  `${locationId}|${productId}|${batchId ?? ''}`

/**
 * Current quantity per (location, product, batch).
 * A 'count' resets the level to the counted quantity at that moment; deltas apply after it.
 * Movements are applied in time order, so offline edits synced late still land in the right place.
 */
export function deriveLevels(movements: Movement[]): Map<Key, number> {
  const sorted = [...movements].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  const levels = new Map<Key, number>()
  for (const m of sorted) {
    const k = key(m.locationId, m.productId, m.batchId)
    if (m.type === 'count') levels.set(k, m.qty)
    else levels.set(k, (levels.get(k) ?? 0) + m.qty)
  }
  return levels
}

export function levelAt(levels: Map<Key, number>, locationId: string, productId: string): number {
  let total = 0
  const prefix = `${locationId}|${productId}|`
  for (const [k, v] of levels) if (k.startsWith(prefix)) total += v
  return total
}

export function levelByBatch(levels: Map<Key, number>, locationId: string, productId: string) {
  const out: { batchId?: string; qty: number }[] = []
  const prefix = `${locationId}|${productId}|`
  for (const [k, v] of levels) {
    if (k.startsWith(prefix) && v !== 0) out.push({ batchId: k.slice(prefix.length) || undefined, qty: v })
  }
  return out
}

/** All descendant location ids, including the root. */
export function descendants(locations: Location[], rootId: string): Set<string> {
  const out = new Set([rootId])
  let added = true
  while (added) {
    added = false
    for (const l of locations) if (l.parentId && out.has(l.parentId) && !out.has(l.id)) { out.add(l.id); added = true }
  }
  return out
}

export function siteOf(locations: Location[], locationId: string): string | undefined {
  const byId = new Map(locations.map((l) => [l.id, l]))
  let cur = byId.get(locationId)
  while (cur) {
    if (cur.kind === 'site') return cur.id
    cur = cur.parentId ? byId.get(cur.parentId) : undefined
  }
  return undefined
}

/**
 * v5: rules that drive ordering from suppliers. A surgery's top-up shelf is filled from the site's own store, so its
 * fill-to levels never trigger a supplier order (that would order the same gloves twice).
 */
export function supplyRules(rules: StockLevelRule[], locations: Pick<Location, 'id' | 'topUp'>[]): StockLevelRule[] {
  const topUp = new Set(locations.filter((l) => l.topUp).map((l) => l.id))
  return topUp.size ? rules.filter((r) => !topUp.has(r.locationId)) : rules
}

export interface ReorderNeed {
  productId: string
  ruleId: string
  locationId: string
  onHand: number
  min: number
  max: number
  needed: number // units to bring the location back to max
}

/** Locations at or below their minimum, topped up to maximum. Quarantined stock does not count. */
export function reorderNeeds(
  rules: StockLevelRule[], levels: Map<Key, number>, quarantinedBatchIds: Set<string> = new Set(),
): ReorderNeed[] {
  const needs: ReorderNeed[] = []
  for (const r of rules) {
    const usable = levelByBatch(levels, r.locationId, r.productId)
      .filter((b) => !b.batchId || !quarantinedBatchIds.has(b.batchId))
      .reduce((s, b) => s + b.qty, 0)
    if (usable <= r.min) needs.push({
      productId: r.productId, ruleId: r.id, locationId: r.locationId,
      onHand: usable, min: r.min, max: r.max, needed: Math.max(0, r.max - usable),
    })
  }
  return needs
}

export interface BasketOptions {
  strategy: 'cheapest' | 'preferred'
  tickedSupplierIds: string[]
  /** productId → preferred supplierId, used by the 'preferred' strategy (falls back to cheapest). */
  preferred?: Record<string, string>
}

export interface BasketResult {
  lines: OrderLine[]
  /** Products no ticked supplier stocks, so a person must source them. */
  unsourced: { productId: string; units: number }[]
  /** What the same basket would cost at each ticked supplier that stocks everything in it, for comparison. */
  totalPence: number
}

/** Price per single product unit, used to compare suppliers with different pack sizes. */
export const unitPrice = (si: SupplierItem) => si.pricePence / Math.max(1, si.packQty)

/**
 * Split the needed units across the ticked suppliers.
 * Aggregates needs per product, picks a supplier per product, rounds up to whole packs.
 */
export function buildBasket(
  needs: { productId: string; needed: number }[], items: SupplierItem[], opts: BasketOptions,
): BasketResult {
  const units = new Map<string, number>()
  for (const n of needs) if (n.needed > 0) units.set(n.productId, (units.get(n.productId) ?? 0) + n.needed)

  const ticked = new Set(opts.tickedSupplierIds)
  const lines: OrderLine[] = []
  const unsourced: BasketResult['unsourced'] = []

  for (const [productId, u] of units) {
    const offers = items.filter((i) => i.productId === productId && ticked.has(i.supplierId))
    if (!offers.length) { unsourced.push({ productId, units: u }); continue }
    let pick: SupplierItem | undefined
    if (opts.strategy === 'preferred' && opts.preferred?.[productId]) {
      pick = offers.find((o) => o.supplierId === opts.preferred![productId])
    }
    if (!pick) {
      // cheapest per unit; tie-break on the cheaper total for the packs actually needed
      pick = [...offers].sort((a, b) =>
        unitPrice(a) - unitPrice(b) ||
        Math.ceil(u / a.packQty) * a.pricePence - Math.ceil(u / b.packQty) * b.pricePence)[0]
    }
    lines.push({
      productId, supplierItemId: pick.id, supplierId: pick.supplierId,
      packs: Math.ceil(u / pick.packQty), unitPricePence: pick.pricePence,
    })
  }
  const totalPence = lines.reduce((s, l) => s + l.packs * l.unitPricePence, 0)
  return { lines, unsourced, totalPence }
}

/** Per-supplier totals for showing a price comparison next to the chosen split. */
export function compareSuppliers(
  needs: { productId: string; needed: number }[], items: SupplierItem[], supplierIds: string[],
) {
  return supplierIds.map((sid) => {
    let total = 0
    let missing = 0
    const units = new Map<string, number>()
    for (const n of needs) units.set(n.productId, (units.get(n.productId) ?? 0) + n.needed)
    for (const [pid, u] of units) {
      const it = items.find((i) => i.productId === pid && i.supplierId === sid)
      if (!it) { missing++; continue }
      total += Math.ceil(u / it.packQty) * it.pricePence
    }
    return { supplierId: sid, totalPence: total, missing }
  })
}

export function groupBySupplier(lines: OrderLine[]): Map<string, OrderLine[]> {
  const m = new Map<string, OrderLine[]>()
  for (const l of lines) m.set(l.supplierId, [...(m.get(l.supplierId) ?? []), l])
  return m
}

export type ExpiryBucket = 'expired' | '7' | '30' | '90' | 'ok' | 'none'

export function daysUntil(iso: string, today: Date = new Date()): number {
  const t = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  const [y, m, d] = iso.split('-').map(Number)
  return Math.round((Date.UTC(y, m - 1, d) - t) / 86400000)
}

export function expiryBucket(expiry: string | undefined, today: Date = new Date()): ExpiryBucket {
  if (!expiry) return 'none'
  const d = daysUntil(expiry, today)
  if (d < 0) return 'expired'
  if (d <= 7) return '7'
  if (d <= 30) return '30'
  if (d <= 90) return '90'
  return 'ok'
}

/** Batches in the order they should be used: earliest expiry first, quarantined never. */
export function fefo(batches: Batch[]): Batch[] {
  return batches
    .filter((b) => !b.quarantined && !b.recalled)
    .sort((a, b) => (a.expiry ?? '9999-12-31').localeCompare(b.expiry ?? '9999-12-31'))
}

/** Map supplier → product lookup for display. */
export function cheapestOffer(productId: string, items: SupplierItem[], supplierIds?: string[]) {
  const offers = items.filter((i) => i.productId === productId && (!supplierIds || supplierIds.includes(i.supplierId)))
  return offers.sort((a, b) => unitPrice(a) - unitPrice(b))[0]
}

export const formatGBP = (pence: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100)

export type { Product, Supplier }

// ---------- site-level reorder position (on hand + on order) ----------

export interface Position {
  productId: string
  onHand: number
  /** Units on open POs not yet received: counted so the same need is never ordered twice. */
  onOrder: number
  min: number
  max: number
  /** Units to order now (0 when on hand + on order is at or above the reorder point). */
  toOrder: number
  belowMin: boolean
  /** v4: no rule and no learned level yet. Never reorders from the global defaults. */
  learning?: boolean
}

export interface OpenPOLine { productId: string; units: number; receivedUnits: number }

/**
 * Reorder maths per site: position = usable on hand + on order. When the position is below the
 * reorder point (min), order enough to bring it back to max. Expired, recalled and quarantined
 * stock does not count as usable.
 */
export function sitePositions(args: {
  siteLocationIds: Set<string>
  levels: Map<string, number>
  rules: StockLevelRule[]
  batches: Batch[]
  openLines: OpenPOLine[]
  defaults: { min: number; max: number }
  /** Products stocked at the site with no rule get the defaults. */
  stockedProductIds?: string[]
  /**
   * v4: what an unruled stocked product gets. 'defaults' (the original behaviour) uses the global min and max;
   * 'learning' marks it as learning: it shows in positions but never orders from the defaults, which suit gloves,
   * not implants or emergency drugs.
   */
  unruled?: 'defaults' | 'learning'
  today?: Date
}): Position[] {
  const unusable = new Set(args.batches.filter((b) => b.quarantined || b.recalled || (b.expiry && daysUntil(b.expiry, args.today) < 0)).map((b) => b.id))
  const onHand = new Map<string, number>()
  for (const [k, v] of args.levels) {
    const [loc, pid, bid] = k.split('|')
    if (!args.siteLocationIds.has(loc) || (bid && unusable.has(bid))) continue
    onHand.set(pid, (onHand.get(pid) ?? 0) + v)
  }
  const onOrder = new Map<string, number>()
  for (const l of args.openLines) onOrder.set(l.productId, (onOrder.get(l.productId) ?? 0) + Math.max(0, l.units - l.receivedUnits))
  const limits = new Map<string, { min: number; max: number }>()
  for (const r of args.rules) {
    if (!args.siteLocationIds.has(r.locationId)) continue
    const cur = limits.get(r.productId) ?? { min: 0, max: 0 }
    limits.set(r.productId, { min: cur.min + r.min, max: cur.max + r.max })
  }
  const learning = new Set<string>()
  for (const pid of args.stockedProductIds ?? []) if (!limits.has(pid)) {
    if (args.unruled === 'learning') { learning.add(pid); limits.set(pid, { min: 0, max: 0 }) } else limits.set(pid, args.defaults)
  }
  const out: Position[] = []
  for (const [productId, lim] of limits) {
    const h = Math.max(0, onHand.get(productId) ?? 0)
    const o = onOrder.get(productId) ?? 0
    if (learning.has(productId)) { out.push({ productId, onHand: h, onOrder: o, min: 0, max: 0, belowMin: false, toOrder: 0, learning: true }); continue }
    const belowMin = h + o < lim.min
    out.push({ productId, onHand: h, onOrder: o, min: lim.min, max: lim.max, belowMin, toOrder: belowMin ? Math.max(0, lim.max - h - o) : 0 })
  }
  return out
}

// ---------- picking checks ----------

export type PickIssue =
  | { level: 'block'; code: 'expired' | 'recalled' | 'quarantined' | 'wrong_item' | 'no_batch_photo'; message: string }
  | { level: 'warn'; code: 'short_dated' | 'not_fefo' | 'no_batch'; message: string }

/** Checks a nurse sees before a unit leaves the cupboard. Blocks are hard stops; warnings need a tap to continue. */
export function pickChecks(args: {
  expectedProductId: string
  productId: string
  batch?: Batch
  trackBatch: boolean
  /** Other usable batches of the same product on hand at this site, for FEFO. */
  alternatives: Batch[]
  today?: Date
  /** v4: 'photo' when the item was identified from a picture. A picture never gives the lot (A3). */
  source?: 'barcode' | 'photo'
}): PickIssue[] {
  const issues: PickIssue[] = []
  if (args.productId !== args.expectedProductId) issues.push({ level: 'block', code: 'wrong_item', message: 'That is not the requested item' })
  const b = args.batch
  if (b?.recalled) issues.push({ level: 'block', code: 'recalled', message: `Batch ${b.lot} is recalled${b.recallRef ? ` (${b.recallRef})` : ''}. Put it in quarantine.` })
  else if (b?.quarantined) issues.push({ level: 'block', code: 'quarantined', message: `Batch ${b.lot} is quarantined${b.quarantineReason ? `: ${b.quarantineReason}` : ''}` })
  if (b?.expiry) {
    const d = daysUntil(b.expiry, args.today)
    if (d < 0) issues.push({ level: 'block', code: 'expired', message: `Batch ${b.lot} expired on ${b.expiry}` })
    else if (d <= 7) issues.push({ level: 'warn', code: 'short_dated', message: `Batch ${b.lot} expires in ${d} day${d === 1 ? '' : 's'}` })
  }
  if (!b && args.trackBatch && args.source === 'photo') issues.push({ level: 'block', code: 'no_batch_photo', message: 'The picture found the item, but not its lot. Scan the barcode on the box before using it.' })
  else if (!b && args.trackBatch) issues.push({ level: 'warn', code: 'no_batch', message: 'No batch scanned. Scan the GS1 code on the box to record lot and expiry.' })
  if (b?.expiry) {
    const earlier = fefo(args.alternatives).find((x) => x.id !== b.id && !x.recalled && x.expiry && x.expiry < b.expiry! && daysUntil(x.expiry, args.today) >= 0)
    if (earlier) issues.push({ level: 'warn', code: 'not_fefo', message: `Batch ${earlier.lot} expires sooner (${earlier.expiry}). Use that first if you can.` })
  }
  return issues
}

/** Products with stock at these locations now, or any movement there in the last 90 days. */
export function stockedAt(siteIds: Set<string>, levels: Map<string, number>, movements: Movement[], now = Date.now()): string[] {
  const out = new Set<string>()
  for (const [k, q] of levels) { const [loc, pid] = k.split('|'); if (q > 0 && siteIds.has(loc)) out.add(pid) }
  const since = new Date(now - 90 * 86400000).toISOString()
  for (const m of movements) if (m.at >= since && siteIds.has(m.locationId)) out.add(m.productId)
  return [...out]
}
