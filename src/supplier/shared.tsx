// Small shared bits for the supplier portal. Like every file here, it never imports src/lib/db:
// all reads and writes go through src/lib/supplierPortal.ts.

import { useLiveQuery } from 'dexie-react-hooks'
import { listOrders, supplierHome, catalogue, listReturns } from '../lib/supplierPortal'

export const isoDay = (offset = 0) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
export const niceDay = (iso?: string) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '')
export const gbp = (p: number) => `£${(p / 100).toFixed(2)}`
export const shortItem = (name: string) => name.replace(/ \(demo\)$/, '')

/** Errors from the portal are shown as they are; a refused read becomes undefined. */
async function safe<T>(fn: () => Promise<T>): Promise<T | undefined> {
  try { return await fn() } catch { return undefined }
}

export const useHome = () => useLiveQuery(() => safe(supplierHome), [])
export const useOrders = () => useLiveQuery(() => safe(listOrders), [])
export const useCatalogue = () => useLiveQuery(() => safe(catalogue), [])
export const useReturns = () => useLiveQuery(() => safe(listReturns), [])

export const CARRIERS = ['Royal Mail', 'DPD', 'DHL', 'Parcelforce', 'UPS', 'Own van']
