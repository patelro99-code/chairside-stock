// v5 milestone 4: top-up shelves. Gloves, bibs, cotton rolls and the like live on a shelf in each surgery with a
// fill-to level. Nobody logs them per patient. The nurse tops the shelf up from the store (a transfer, source
// 'restock') and once a week checks the shelf in about 30 seconds: what went missing since the last check is the use.
//
// Forecasting, without double counting: a restock is a transfer, which demandSeries already leaves out of demand; the
// shelf check's gap (last level plus restocks minus the new count) is the only place top-up use enters demand.
// Top-up shelf stock counts as issued, so supplier reordering looks at the store only (purchasing.positionsForSite).
//
// Pure functions: the writes are restockShelf and saveShelfCheck in repo.ts.

import { descendants } from './stock'
import { usableLots } from './backflush'
import type { Batch, Location, Movement, ShelfCheck, StockLevelRule } from './types'

export interface TopUpLine { productId: string; onShelf: number; fillTo: number; fraction: number }
export interface ShelfStatus { shelf: Location; lines: TopUpLine[]; fraction: number; belowHalf: boolean }

/** Every top-up shelf at a site. */
export const topUpShelves = (locations: Location[], siteId: string) => {
  const site = descendants(locations, siteId)
  return locations.filter((l) => l.topUp && site.has(l.id))
}

/** How full a shelf is, item by item, against its fill-to levels (the rules on the shelf: max is fill-to). */
export function shelfStatus(shelf: Location, rules: StockLevelRule[], levels: Map<string, number>): ShelfStatus {
  const onShelf = new Map<string, number>()
  for (const [k, q] of levels) { const [loc, pid] = k.split('|'); if (loc === shelf.id) onShelf.set(pid, (onShelf.get(pid) ?? 0) + q) }
  const lines = rules.filter((r) => r.locationId === shelf.id && r.max > 0).map((r) => {
    const on = Math.max(0, onShelf.get(r.productId) ?? 0)
    return { productId: r.productId, onShelf: on, fillTo: r.max, fraction: Math.min(1, on / r.max) }
  }).sort((a, b) => a.fraction - b.fraction || a.productId.localeCompare(b.productId))
  const fraction = lines.length ? lines.reduce((s, l) => s + l.fraction, 0) / lines.length : 1
  return { shelf, lines, fraction, belowHalf: fraction < 0.5 }
}

export interface RestockMove { productId: string; fromId: string; batchId?: string; qty: number }

/**
 * What to bring from the store to fill a shelf back to its fill-to levels: first-expiry-first, never expired,
 * recalled or quarantined lots, never more than the store holds. Items the store can't cover are listed as short.
 */
export function restockPlan(shelf: Location, status: ShelfStatus, locations: Location[], movements: Movement[], batches: Batch[], today = new Date()) {
  const site = locations.find((l) => l.kind === 'site' && descendants(locations, l.id).has(shelf.id))
  const store = new Set<string>()
  for (const l of locations) if (l.store && site && descendants(locations, site.id).has(l.id)) for (const id of descendants(locations, l.id)) if (!locations.find((x) => x.id === id)?.topUp) store.add(id)
  const lots = usableLots(movements, batches, store, today)
  const moves: RestockMove[] = []
  const short: { productId: string; qty: number }[] = []
  for (const line of status.lines) {
    let need = line.fillTo - line.onShelf
    if (need <= 0) continue
    const mine = lots.filter((l) => l.productId === line.productId)
    const ordered = [...mine].sort((a, b) => (a.expiry ?? '9999').localeCompare(b.expiry ?? '9999') || a.locationId.localeCompare(b.locationId))
    for (const lot of ordered) {
      if (need <= 0) break
      const take = Math.min(need, lot.qty)
      moves.push({ productId: line.productId, fromId: lot.locationId, batchId: lot.batchId, qty: take })
      need -= take
    }
    if (need > 0) short.push({ productId: line.productId, qty: need })
  }
  return { moves, short }
}

/** The most recent check day (0 Sunday … 6 Saturday) at or before now, at midnight local time. */
export function lastCheckDay(day: number, now = new Date()): Date {
  const d = new Date(now); d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() - ((d.getDay() - day + 7) % 7))
  return d
}

/** A shelf is due when it has not been checked since this week's check day. */
export function checkDue(shelfId: string, checks: Pick<ShelfCheck, 'locationId' | 'at'>[], day = 1, now = new Date()): boolean {
  const since = lastCheckDay(day, now).toISOString()
  return !checks.some((c) => c.locationId === shelfId && c.at >= since)
}

export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
