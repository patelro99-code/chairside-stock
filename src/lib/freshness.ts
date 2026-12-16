// Stock freshness for portal suppliers: their in-stock flag is only trusted for 48 hours.
// Pure; pricing.ts is unchanged, this only decides what the screens say next to an offer.

import type { PracticeSupplierAccount, SupplierItem } from './types'

export const STOCK_FRESH_MS = 48 * 60 * 60 * 1000

/** false when a portal supplier hasn't confirmed this item's stock in the last 48 hours. Non-portal suppliers: always true (nothing to confirm). */
export function stockConfirmed(item: Pick<SupplierItem, 'stockUpdatedAt'>, account: Pick<PracticeSupplierAccount, 'portal'> | undefined, now = Date.now()): boolean {
  if (account?.portal !== 'active') return true
  if (!item.stockUpdatedAt) return false
  return now - Date.parse(item.stockUpdatedAt) <= STOCK_FRESH_MS
}

export const STOCK_NOT_CONFIRMED = 'stock not confirmed'
