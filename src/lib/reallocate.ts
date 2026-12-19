// v8: use it before it expires. For every dated batch, compare what is on the shelf with what that site will
// realistically use before the expiry date. Anything left over is offered to a site that will use it in time;
// what no site can use is shown as likely waste, early enough to do something about it.
// Pure: give it the records, get back suggestions. A person always decides and makes the move (the Move screen).

import { daysUntil, deriveLevels, siteOf } from './stock'
import type { Batch, Location, Movement } from './types'

export interface ReallocationInput {
  batches: Batch[]
  movements: Movement[]
  locations: Location[]
  /** Pence per unit, for the value at risk. */
  unitCost?: (productId: string) => number
  today?: Date
  /** Look this many days ahead for expiries. */
  horizonDays?: number
  /** Usage is averaged over this many days. */
  usageDays?: number
}

export interface Reallocation {
  batchId: string
  productId: string
  lot: string
  expiry: string
  daysLeft: number
  fromSiteId: string
  /** Where the surplus sits now, largest first. */
  fromLocations: { locationId: string; qty: number }[]
  /** Units this site will not get through before the expiry date. */
  surplus: number
  /** A site that will use them in time. Absent when nowhere can. */
  toSiteId?: string
  /** Units worth moving. */
  moveQty: number
  /** Units nobody is expected to use in time. */
  likelyWaste: number
  valueAtRiskPence: number
}

const DAY = 86_400_000

export function reallocations(input: ReallocationInput): Reallocation[] {
  const today = input.today ?? new Date()
  const horizon = input.horizonDays ?? 90
  const usageDays = input.usageDays ?? 60
  const cost = input.unitCost ?? (() => 0)
  const site = (loc: string) => siteOf(input.locations, loc)

  // Average daily use per site and product, from what was actually taken.
  const since = today.getTime() - usageDays * DAY
  const used = new Map<string, number>()
  for (const m of input.movements) {
    if (m.type !== 'use' || m.qty >= 0 || Date.parse(m.at) < since) continue
    const s = site(m.locationId)
    if (s) used.set(`${s}|${m.productId}`, (used.get(`${s}|${m.productId}`) ?? 0) - m.qty)
  }
  const perDay = (s: string, p: string) => (used.get(`${s}|${p}`) ?? 0) / usageDays

  // Usable stock per site, product and batch.
  const batchById = new Map(input.batches.map((b) => [b.id, b]))
  const held = new Map<string, { locationId: string; qty: number }[]>() // site|batch
  const sites = new Set<string>()
  for (const [k, qty] of deriveLevels(input.movements)) {
    const [loc, , batchId] = k.split('|')
    const b = batchId ? batchById.get(batchId) : undefined
    const s = site(loc)
    if (!b || !s || qty <= 0 || b.quarantined || b.recalled) continue
    sites.add(s)
    held.set(`${s}|${b.id}`, [...(held.get(`${s}|${b.id}`) ?? []), { locationId: loc, qty }])
  }
  for (const k of used.keys()) sites.add(k.split('|')[0])
  const siteQty = (s: string, batchId: string) => (held.get(`${s}|${batchId}`) ?? []).reduce((n, x) => n + x.qty, 0)

  /** What a site can still use of a product by a date, after first using its own stock that expires sooner or no later. */
  const room = (s: string, productId: string, expiry: string, ownBatchId?: string) => {
    const days = Math.max(0, daysUntil(expiry, today))
    let ahead = 0
    for (const b of input.batches) {
      if (b.productId !== productId || b.id === ownBatchId || !b.expiry || b.expiry > expiry) continue
      if (daysUntil(b.expiry, today) < 0) continue
      ahead += siteQty(s, b.id)
    }
    return Math.max(0, Math.floor(perDay(s, productId) * days) - ahead)
  }

  const out: Reallocation[] = []
  const dated = input.batches.filter((b) => b.expiry && !b.quarantined && !b.recalled).sort((a, b) => a.expiry!.localeCompare(b.expiry!))
  // Capacity promised to earlier-expiring batches is not offered twice.
  const promised = new Map<string, number>()
  for (const b of dated) {
    const daysLeft = daysUntil(b.expiry!, today)
    if (daysLeft < 0 || daysLeft > horizon) continue
    for (const s of sites) {
      const qty = siteQty(s, b.id)
      if (!qty) continue
      const surplus = qty - Math.min(qty, room(s, b.productId, b.expiry!, b.id))
      if (surplus <= 0) continue
      let best: { siteId: string; cap: number } | undefined
      for (const other of sites) {
        if (other === s) continue
        // A move takes a day: the other site gets one day fewer to use it.
        const cap = Math.max(0, room(other, b.productId, b.expiry!) - Math.ceil(perDay(other, b.productId)) - (promised.get(`${other}|${b.productId}`) ?? 0))
        if (cap > 0 && (!best || cap > best.cap)) best = { siteId: other, cap }
      }
      const moveQty = best ? Math.min(surplus, best.cap) : 0
      if (best && moveQty) promised.set(`${best.siteId}|${b.productId}`, (promised.get(`${best.siteId}|${b.productId}`) ?? 0) + moveQty)
      out.push({
        batchId: b.id, productId: b.productId, lot: b.lot, expiry: b.expiry!, daysLeft, fromSiteId: s,
        fromLocations: [...(held.get(`${s}|${b.id}`) ?? [])].sort((x, y) => y.qty - x.qty),
        surplus, toSiteId: moveQty ? best!.siteId : undefined, moveQty, likelyWaste: surplus - moveQty,
        valueAtRiskPence: surplus * cost(b.productId),
      })
    }
  }
  return out.sort((a, b) => b.valueAtRiskPence - a.valueAtRiskPence || a.daysLeft - b.daysLeft)
}
