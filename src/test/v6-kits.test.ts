// v6 milestone 5: kit lines, dentists' usual products, requests and readiness use generic items (C8).

import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { lineProducts, preferenceFor } from '../lib/kits'
import { endCheckRows, planDeduction } from '../lib/backflush'
import { computeTreatmentReadiness, shortfallSentence } from '../lib/readiness'
import { allowedFor, createRequest, equivalentOptions, fulfilFromCupboard, PickBlockedError, routeToCupboard, startRoomCheck } from '../lib/requests'
import { pidV6 } from '../lib/seedCatalogue'
import type { Appointment, ClinicianPreference, KitTemplate, Location, Movement, Product } from '../lib/types'

// ---------- pure ----------

type P = Pick<Product, 'id' | 'name' | 'category' | 'usageMode' | 'genericId' | 'productLine' | 'variantLabel'>
const products: P[] = [
  { id: 'vd', name: 'Venus Diamond A2 compule', category: 'consumable', usageMode: 'kit', genericId: 'g-a2', productLine: 'Venus Diamond', variantLabel: 'A2' },
  { id: 'gd', name: 'Gradia Direct A2 compule', category: 'consumable', usageMode: 'kit', genericId: 'g-a2', productLine: 'Gradia Direct', variantLabel: 'A2' },
  { id: 'vd3', name: 'Venus Diamond A3 compule', category: 'consumable', usageMode: 'kit', genericId: 'g-a3', productLine: 'Venus Diamond', variantLabel: 'A3' },
  { id: 'old', name: 'Composite compule A2', category: 'consumable', usageMode: 'kit' },
  { id: 'oldA3', name: 'Composite compule A3', category: 'consumable', usageMode: 'kit', genericId: 'g-a3' },
  { id: 'imp1', name: 'Fixture implant 4.0', category: 'implant', genericId: 'g-imp' },
  { id: 'imp2', name: 'Other implant 4.0', category: 'implant', genericId: 'g-imp' },
]
const ids = (xs: { id: string }[]) => xs.map((x) => x.id)

describe('lineProducts: resolution order', () => {
  it('a v5 line (no generic, no product) still matches by name, unchanged', () => {
    expect(ids(lineProducts({ match: 'composite compule' }, products))).toEqual(['old', 'oldA3'])
  })
  it('a generic line takes every product filed under it, plus unfiled name matches, never another generic', () => {
    const got = ids(lineProducts({ match: 'composite compule', genericId: 'g-a2', substitution: 'any_equivalent' }, products))
    expect(got).toEqual(['vd', 'gd', 'old'])
    expect(got).not.toContain('oldA3')
    expect(got).not.toContain('vd3')
  })
  it('a line naming a product with exact takes only that product', () => {
    expect(ids(lineProducts({ match: 'x', productId: 'vd', substitution: 'exact' }, products))).toEqual(['vd'])
    expect(ids(lineProducts({ match: 'x', productId: 'vd' }, products))).toEqual(['vd']) // no policy means exact
  })
  it('listed takes the named and listed products only', () => {
    expect(ids(lineProducts({ match: 'x', productId: 'vd', substitution: 'listed', listedProductIds: ['gd'] }, products))).toEqual(['vd', 'gd'])
  })
  it('any equivalent from a named product takes its generic siblings, named first', () => {
    expect(ids(lineProducts({ match: 'x', productId: 'gd', substitution: 'any_equivalent' }, products))).toEqual(['gd', 'vd'])
  })
  it('implants are always exact, even when a line says any equivalent', () => {
    expect(ids(lineProducts({ match: 'x', productId: 'imp1', substitution: 'any_equivalent', genericId: 'g-imp' }, products))).toEqual(['imp1'])
    expect(ids(lineProducts({ match: 'zzz', genericId: 'g-imp', substitution: 'any_equivalent' }, products))).toEqual([])
  })
})

describe('usual products and backflush', () => {
  const L = (id: string, parentId: string | null, kind: Location['kind'], extra: Partial<Location> = {}): Location => ({ id, practiceId: 'x', parentId, kind, name: id, code: id, ...extra })
  const locations = [L('p', null, 'practice'), L('s1', 'p', 'site'), L('r1', 's1', 'room'), L('c1', 'r1', 'cupboard'), L('st', 's1', 'room', { store: true }), L('st1', 'st', 'shelf')]
  let mid = 0
  const count = (loc: string, productId: string, qty: number): Movement => ({ id: `m${mid++}`, practiceId: 'x', locationId: loc, productId, type: 'count', qty, userId: 'u', at: '2026-01-01T00:00:00Z' })
  const kit: KitTemplate = { id: 'k', practiceId: 'x', treatment: 'Filling', discipline: 'restorative', version: 1, lines: [{ match: 'composite compule', perCase: 2, mode: 'deduct', genericId: 'g-a2', substitution: 'any_equivalent' }] }
  const prefs: ClinicianPreference[] = [
    { id: 'a', userId: 'shah', genericId: 'g-a2', productId: 'vd', substitution: 'any_equivalent', updatedAt: '' },
    { id: 'b', userId: 'okafor', genericId: 'g-a2', productId: 'vd', substitution: 'exact', updatedAt: '' },
  ]
  const today = new Date('2026-06-01T09:00:00Z')

  it('the usual product is taken first in each place', () => {
    const movements = [count('c1', 'gd', 5), count('c1', 'vd', 5)]
    const plan = planDeduction({ siteId: 's1', roomId: 'r1' }, kit, { movements, batches: [], products }, locations, today, { preferences: prefs, clinicianId: 'shah' })
    expect(plan.moves.map((m) => [m.productId, m.qty])).toEqual([['vd', 2]])
  })
  it('when the usual product is out, an allowed equivalent is used and the end check says so', () => {
    const movements = [count('c1', 'gd', 5)]
    const plan = planDeduction({ siteId: 's1', roomId: 'r1' }, kit, { movements, batches: [], products }, locations, today, { preferences: prefs, clinicianId: 'shah' })
    expect(plan.moves.map((m) => [m.productId, m.qty])).toEqual([['gd', 2]])
    const rows = endCheckRows(kit, plan.moves.map((m) => ({ productId: m.productId, qty: -m.qty })), products, { preferences: prefs, clinicianId: 'shah' })
    expect(rows[0].instead).toBe('Kit used Gradia Direct A2 instead of Venus Diamond A2')
  })
  it('a dentist who wants exactly their product never gets a disallowed one: it is a shortfall instead', () => {
    const movements = [count('c1', 'gd', 5)]
    const plan = planDeduction({ siteId: 's1', roomId: 'r1' }, kit, { movements, batches: [], products }, locations, today, { preferences: prefs, clinicianId: 'okafor' })
    expect(plan.moves).toEqual([])
    expect(plan.shortfalls.map((s) => [s.productIds, s.short])).toEqual([[['vd'], 2]])
  })
  it('no preference: the v5 behaviour, first-expiry-first across what the line allows, and no "instead" line', () => {
    const plan = planDeduction({ siteId: 's1', roomId: 'r1' }, kit, { movements: [count('c1', 'gd', 5)], batches: [], products }, locations, today)
    expect(plan.moves.map((m) => m.productId)).toEqual(['gd'])
    expect(endCheckRows(kit, [{ productId: 'gd', qty: -2 }], products)[0].instead).toBeUndefined()
  })
  it('preferenceFor ignores lines that name an exact product and other dentists', () => {
    expect(preferenceFor({ match: 'x', genericId: 'g-a2', productId: 'gd' }, prefs, 'shah')).toEqual({})
    expect(preferenceFor({ match: 'x', genericId: 'g-a2' }, prefs, 'nobody')).toEqual({})
    expect(preferenceFor({ match: 'x', genericId: 'g-a2' }, prefs, 'okafor')).toEqual({ prefer: 'vd', only: ['vd'] })
  })
  it('readiness sums every allowed variant and names the need, not a brand', () => {
    const appts = [1, 2, 3].map((i): Appointment => ({ id: `a${i}`, practiceId: 'x', siteId: 's1', roomId: 'r1', date: '2026-06-02', treatment: 'Filling', status: 'booked' } as Appointment))
    const r = computeTreatmentReadiness({
      siteId: 's1', date: '2026-06-02', appointments: appts, products, batches: [], locations,
      movements: [count('st1', 'vd', 2), count('st1', 'gd', 2)], templates: [kit],
      generics: [{ id: 'g-a2', name: 'Universal composite, A2, compule', clinicalUnit: 'compule' }],
    })
    expect(r.shortfalls.map((s) => [s.needed, s.available, s.short])).toEqual([[6, 4, 2]])
    expect(shortfallSentence(r)).toBe("Tomorrow's 3 fillings are short 2 compules of universal composite, A2 (any brand)")
  })
})

// ---------- with the demo data ----------

let n = 0
beforeEach(async () => { useDatabase(`v6k-${n++}`); await seedDemo(true) })

describe('requests: the nurse may use what the dentist allows', () => {
  it('the seeded Venus Diamond request offers the A2 equivalents with where they are', async () => {
    const r = (await db.requests.get('rq-v6-1'))!
    const allowed = await allowedFor(r)
    expect(allowed[0]).toBe(pidV6('vd-a2'))
    expect(allowed).toEqual(expect.arrayContaining([pidV6('gd-a2'), pidV6('vp-a2')]))
    expect(allowed).not.toContain(pidV6('vd-a3'))
    const opts = await equivalentOptions(r)
    expect(opts.find((o) => o.productId === pidV6('vd-a2'))!.cupboard.total).toBe(0) // none at Northgate
    expect(opts.find((o) => o.productId === pidV6('gd-a2'))!.cupboard.total).toBeGreaterThan(0)
  })
  it('filling it with Gradia Direct A2 takes Gradia off the shelf and records the swap', async () => {
    setCurrentUser('u-nurse')
    await startRoomCheck('rq-v6-1')
    await routeToCupboard('rq-v6-1')
    const r = (await db.requests.get('rq-v6-1'))!
    const gd = (await equivalentOptions(r)).find((o) => o.productId === pidV6('gd-a2'))!
    const spot = gd.cupboard.spots[0]
    const res = await fulfilFromCupboard('rq-v6-1', { locationId: spot.locationId, productId: pidV6('gd-a2'), batchId: spot.batch?.id })
    expect(res.request.fulfilledProductId).toBe(pidV6('gd-a2'))
    const m = (await db.movements.where('groupId').equals('rq-v6-1').toArray())[0]
    expect(m.productId).toBe(pidV6('gd-a2'))
  })
  it('a different shade is still blocked', async () => {
    setCurrentUser('u-nurse')
    await startRoomCheck('rq-v6-1')
    await routeToCupboard('rq-v6-1')
    const spot = (await db.movements.where('productId').equals(pidV6('vd-a3')).first())!
    await expect(fulfilFromCupboard('rq-v6-1', { locationId: spot.locationId, productId: pidV6('vd-a3'), batchId: spot.batchId })).rejects.toBeInstanceOf(PickBlockedError)
  })
  it('a medicine asked for "any equivalent" is stored as exact', async () => {
    setCurrentUser('u-dentist')
    const r = await createRequest({ roomId: 'site-n-surg1', productId: pidV6('scandonest-3'), substitution: 'any_equivalent' })
    expect(r.substitution).toBe('exact')
    expect(await allowedFor(r)).toEqual([pidV6('scandonest-3')])
  })
  it('a v5 request (no policy) allows only itself', async () => {
    setCurrentUser('u-dentist')
    const r = await createRequest({ roomId: 'site-n-surg1', productId: pidV6('vd-a2') })
    expect(r.substitution).toBeUndefined()
    expect(await allowedFor(r)).toEqual([pidV6('vd-a2')])
  })
  it('the seeded kit composite line now accepts every A2 compule, and the legacy one still', async () => {
    const t = (await db.kitTemplates.toArray()).flatMap((k) => k.lines).find((l) => l.match === 'composite compule')!
    expect(t.genericId).toBe('gen-comp-a2-cpl')
    const got = lineProducts(t, await db.products.toArray()).map((p) => p.name)
    expect(got).toEqual(expect.arrayContaining(['Venus Diamond A2 compule', 'Gradia Direct A2 compule', 'Composite compule A2']))
    expect(got).not.toContain('Venus Diamond A3 compule')
  })
})
