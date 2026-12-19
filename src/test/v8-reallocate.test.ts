// v8: use it before it expires. Suggestions to move dated stock to a site that will use it in time.

import { describe, expect, it } from 'vitest'
import { reallocations } from '../lib/reallocate'
import type { Batch, Location, Movement } from '../lib/types'

const today = new Date('2027-01-01T12:00:00Z')
const day = (n: number) => new Date(today.getTime() + n * 86_400_000).toISOString().slice(0, 10)
const locations = [
  { id: 'A', kind: 'site', name: 'North' }, { id: 'A1', kind: 'room', name: 'Surgery 1', parentId: 'A' },
  { id: 'B', kind: 'site', name: 'South' }, { id: 'B1', kind: 'room', name: 'Surgery 1', parentId: 'B' },
] as unknown as Location[]
const batch = (id: string, productId: string, expiry: string, extra: Partial<Batch> = {}) => ({ id, productId, lot: id.toUpperCase(), expiry, ...extra }) as Batch
let seq = 0
const mv = (locationId: string, productId: string, qty: number, type: Movement['type'], batchId?: string, daysAgo = 0) =>
  ({ id: `m${seq++}`, practiceId: 'p', locationId, productId, qty, type, batchId, userId: 'u', at: new Date(today.getTime() - daysAgo * 86_400_000 - 1000).toISOString() }) as Movement
/** n units used, spread over the last 60 days. */
const usage = (loc: string, productId: string, n: number) => Array.from({ length: n }, (_, i) => mv(loc, productId, -1, 'use', undefined, (i * 59) / Math.max(1, n - 1)))

describe('expiry reallocation', () => {
  it('moves surplus to the site that will use it in time, and counts the rest as likely waste', () => {
    // North holds 40, expiring in 30 days, and uses about 0.5 a day (15 in time). South uses 1 a day and has none.
    const r = reallocations({
      today, locations, batches: [batch('b1', 'bone', day(30))],
      movements: [mv('A1', 'bone', 40, 'receive', 'b1', 70), ...usage('A1', 'bone', 30), ...usage('B1', 'bone', 60)].map((m) => (m.type === 'use' && m.locationId === 'A1' ? { ...m, batchId: undefined } : m)),
      unitCost: () => 5000,
    })
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ batchId: 'b1', fromSiteId: 'A', toSiteId: 'B', daysLeft: 30, surplus: 25, moveQty: 25, likelyWaste: 0, valueAtRiskPence: 125000 })
    expect(r[0].fromLocations[0]).toEqual({ locationId: 'A1', qty: 40 })
  })

  it('says so when nobody can use it: no move, all likely waste', () => {
    const r = reallocations({ today, locations, batches: [batch('b1', 'membrane', day(10))], movements: [mv('A1', 'membrane', 6, 'receive', 'b1', 70)] })
    expect(r[0]).toMatchObject({ surplus: 6, moveQty: 0, likelyWaste: 6, toSiteId: undefined })
  })

  it("does not offer the other site more than it can use after its own earlier-dated stock", () => {
    // South uses 1 a day but already holds 25 that expire sooner: only a little room is left in 30 days.
    const r = reallocations({
      today, locations, batches: [batch('n1', 'bone', day(30)), batch('s1', 'bone', day(20))],
      movements: [mv('A1', 'bone', 20, 'receive', 'n1', 70), mv('B1', 'bone', 25, 'receive', 's1', 70), ...usage('B1', 'bone', 60)],
    })
    const north = r.find((x) => x.batchId === 'n1')!
    expect(north.surplus).toBe(20)
    expect(north.moveQty).toBe(4) // 30 days of use, less the 25 ahead in the queue, less a day for the move
    expect(north.likelyWaste).toBe(16)
    // South's own batch: it will use 20 of the 25 in time, so 5 are surplus there, and North does not use the product at all
    expect(r.find((x) => x.batchId === 's1')).toMatchObject({ fromSiteId: 'B', surplus: 5, moveQty: 0 })
  })

  it('leaves alone stock that will be used in time, expired, quarantined, recalled, undated or far off', () => {
    const r = reallocations({
      today, locations,
      batches: [batch('ok', 'gel', day(30)), batch('old', 'gel2', day(-2)), batch('q', 'gel3', day(10), { quarantined: true }), batch('rc', 'gel4', day(10), { recalled: true }), batch('far', 'gel5', day(200)), { id: 'nd', productId: 'gel6', lot: 'ND' } as Batch],
      movements: [
        mv('A1', 'gel', 10, 'receive', 'ok', 70), ...usage('A1', 'gel', 60),
        ...['old', 'q', 'rc', 'far', 'nd'].map((b, i) => mv('A1', `gel${i + 2}`, 9, 'receive', b, 70)),
      ],
    })
    expect(r).toEqual([])
  })

  it('never promises the same room at the other site to two batches', () => {
    const r = reallocations({
      today, locations, batches: [batch('x1', 'bone', day(20)), batch('x2', 'bone', day(21))],
      movements: [mv('A1', 'bone', 30, 'receive', 'x1', 70), mv('A1', 'bone', 30, 'receive', 'x2', 70), ...usage('B1', 'bone', 60)],
    })
    const total = r.reduce((s, x) => s + x.moveQty, 0)
    expect(total).toBeLessThanOrEqual(20) // South gets through about 20 in the time
    expect(r.reduce((s, x) => s + x.likelyWaste, 0)).toBe(60 - total)
  })
})
