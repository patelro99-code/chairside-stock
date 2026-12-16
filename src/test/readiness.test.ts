// Milestone 1: Tomorrow's list. Pure readiness maths first, then the seeded practice.

import { beforeEach, describe, expect, it } from 'vitest'
import { computeReadiness, isoDay, shortfallSentence, surgicalReadiness } from '../lib/readiness'
import { resolveKits } from '../lib/kits'
import { KIT_BY_TREATMENT as FROM_SEED } from '../lib/seed'
import { KIT_BY_TREATMENT } from '../lib/kits'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { PermissionError, setCurrentUser } from '../lib/repo'
import { orderFastest } from '../lib/purchasing'
import type { Appointment, Batch, Location, Movement } from '../lib/types'

const locations: Location[] = [
  { id: 'p', practiceId: 'x', parentId: null, kind: 'practice', name: 'P', code: 'P' },
  { id: 's1', practiceId: 'x', parentId: 'p', kind: 'site', name: 'North', code: 'N' },
  { id: 'r1', practiceId: 'x', parentId: 's1', kind: 'room', name: 'Implant suite', code: 'N-IMP' },
  { id: 'c1', practiceId: 'x', parentId: 'r1', kind: 'cupboard', name: 'Cupboard 1', code: 'N-IMP-C1' },
  { id: 'sh1', practiceId: 'x', parentId: 'c1', kind: 'shelf', name: 'Shelf 1', code: 'N-IMP-C1-SH1' },
  { id: 's2', practiceId: 'x', parentId: 'p', kind: 'site', name: 'South', code: 'S' },
  { id: 'sh2', practiceId: 'x', parentId: 's2', kind: 'shelf', name: 'Shelf', code: 'S-SH' },
]
const kits = { 'Bone graft': [{ match: 'collagen membrane', perCase: 1 }, { match: 'sutures', perCase: 1 }] }
const products = [
  { id: 'mem', name: 'Collagen membrane 25x30' },
  { id: 'su4', name: 'Sutures 4-0 PTFE' },
  { id: 'su5', name: 'Sutures 5-0 resorbable' },
]
const day = isoDay(3)
const appt = (id: string, date = day, siteId = 's1'): Appointment => ({ id, siteId, date, treatment: 'Bone graft' })
let mid = 0
const count = (loc: string, productId: string, qty: number, batchId?: string): Movement =>
  ({ id: `m${mid++}`, practiceId: 'x', locationId: loc, productId, batchId, type: 'count', qty, userId: 'u', at: '2026-01-01T00:00:00Z' })
const batch = (id: string, productId: string, expiry: string, extra: Partial<Batch> = {}): Batch => ({ id, productId, lot: id.toUpperCase(), expiry, quarantined: false, ...extra })
const base = { siteId: 's1', date: day, products, locations, kits }

describe("tomorrow's list (pure)", () => {
  it('KIT_BY_TREATMENT moved to kits.ts and is still re-exported from seed.ts', () => {
    expect(FROM_SEED).toBe(KIT_BY_TREATMENT)
    const r = resolveKits(products, kits)
    expect(r.products.get('sutures')).toEqual(['su4', 'su5']) // any suture will do
  })

  it('no shortfall when stock is enough', () => {
    const r = computeReadiness({ ...base, appointments: [appt('a'), appt('b')], batches: [], movements: [count('sh1', 'mem', 2), count('sh1', 'su5', 3)] })
    expect(r.shortfalls).toEqual([])
    expect(r.pick.map((p) => [p.productId, p.qty, p.path])).toEqual([['mem', 2, 'Implant suite › Cupboard 1 › Shelf 1'], ['su5', 2, 'Implant suite › Cupboard 1 › Shelf 1']])
  })

  it('two appointments sharing one membrane: counted once, one short', () => {
    const r = computeReadiness({ ...base, appointments: [appt('a'), appt('b'), appt('other-day', isoDay(9)), appt('other-site', day, 's2')], batches: [], movements: [count('sh1', 'mem', 1), count('sh1', 'su4', 1), count('sh1', 'su5', 1), count('sh2', 'mem', 5)] })
    expect(r.shortfalls).toHaveLength(1)
    expect(r.shortfalls[0]).toMatchObject({ match: 'collagen membrane', needed: 2, available: 1, short: 1 })
    expect(shortfallSentence(r, 'Thursday')).toBe("Thursday's 2 bone grafts are short 1 collagen membrane")
  })

  it('a batch expiring before the appointment does not count; first expiry is picked first', () => {
    const batches = [batch('soon', 'mem', isoDay(1)), batch('later', 'mem', isoDay(200)), batch('latest', 'mem', isoDay(400)), batch('rec', 'mem', isoDay(500), { recalled: true, quarantined: true })]
    const r = computeReadiness({ ...base, appointments: [appt('a'), appt('b')], batches, movements: [count('sh1', 'mem', 3, 'soon'), count('sh1', 'mem', 1, 'later'), count('sh1', 'mem', 4, 'latest'), count('sh1', 'mem', 9, 'rec'), count('sh1', 'su4', 2)] })
    expect(r.shortfalls).toEqual([])
    const mem = r.pick.filter((p) => p.productId === 'mem')
    expect(mem.map((p) => [p.lot, p.qty])).toEqual([['LATER', 1], ['LATEST', 1]])
    const r2 = computeReadiness({ ...base, appointments: [appt('a'), appt('b')], batches, movements: [count('sh1', 'mem', 3, 'soon'), count('sh1', 'mem', 1, 'later'), count('sh1', 'su4', 2)] })
    expect(r2.shortfalls[0]).toMatchObject({ short: 1 })
  })

  it('a kit line that matches no product is reported', () => {
    const r = computeReadiness({ ...base, kits: { 'Bone graft': [...kits['Bone graft'], { match: 'piezo tip', perCase: 1 }] }, appointments: [appt('a')], batches: [], movements: [count('sh1', 'mem', 1), count('sh1', 'su4', 1)] })
    expect(r.unmatched).toEqual([{ treatment: 'Bone graft', match: 'piezo tip' }])
    expect(r.shortfalls).toEqual([])
  })
})

let n = 0
describe("tomorrow's list (seeded practice)", () => {
  beforeEach(async () => { useDatabase(`rd-${n++}`); await seedDemo(true) })

  it('Northgate is one healing abutment short tomorrow; Order now puts the fastest offer on an urgent draft', async () => {
    const r = await surgicalReadiness('site-n', isoDay(1))
    expect(r.byTreatment).toEqual({ 'Implant placement': 4, 'Surgical extraction': 1 })
    expect(r.shortfalls.map((s) => [s.label, s.short])).toEqual([['healing abutment', 1]])
    expect(shortfallSentence(r)).toBe("Tomorrow's 4 implant placements are short 1 healing abutment")
    await setCurrentUser('u-assoc')
    await expect(orderFastest('site-n', [{ productIds: r.shortfalls[0].productIds, units: 1 }], r.date)).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('u-nurse')
    const res = await orderFastest('site-n', [{ productIds: r.shortfalls[0].productIds, units: 1 }], r.date)
    expect(res.orders).toHaveLength(1)
    expect(res.orders[0]).toMatchObject({ status: 'draft', urgent: true, neededBy: r.date, siteId: 'site-n' })
    expect((await db.pos.get(res.orders[0].id))!.lines.some((l) => r.shortfalls[0].productIds.includes(l.productId))).toBe(true)
  })
})
