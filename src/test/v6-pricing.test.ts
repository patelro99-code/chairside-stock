// v6 milestone 4: price per clinical unit, provenance, equivalents, freshness and "Demo" labels.

import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { compareEquivalents, compareOffers, perUnitText, planBasket, priceProvenance, suggestCheaperEquivalents, PRICE_FRESH_DAYS } from '../lib/pricing'
import { adapterFor, isDemoPrice } from '../lib/adapters'
import { poEmail, poRows } from '../lib/podoc'
import { pidV6 } from '../lib/seedCatalogue'
import type { PurchaseOrder, SupplierItem } from '../lib/types'

let n = 0
beforeEach(async () => { useDatabase(`v6p-${n++}`); await seedDemo(true) })

const NOW = '2026-12-16T12:00:00.000Z'
const ctx = async () => ({
  products: await db.products.toArray(), generics: await db.genericItems.toArray(), items: await db.supplierItems.toArray(),
  suppliers: await db.suppliers.toArray(), sources: await db.dataSources.toArray(), now: NOW,
})
const item = (over: Partial<SupplierItem>): SupplierItem => ({ id: 'i', productId: 'p', supplierId: 's', sku: 'X', pricePence: 1000, packQty: 10, priceUpdatedAt: NOW, ...over })

describe('provenance and freshness (C3)', () => {
  it('a demo price says Demo, and a fresh file price names its source and date', () => {
    const d = priceProvenance(item({ priceSource: 'demo', demo: true, priceUpdatedAt: '2026-12-01T00:00:00Z' }), NOW)
    expect(d).toMatchObject({ demo: true, label: 'Demo', stale: false })
    expect(d.text).toBe('Demo price · 1 Dec')
    const f = priceProvenance(item({ priceSource: 'supplier_file', priceUpdatedAt: '2026-11-20T00:00:00Z' }), NOW)
    expect(f.text).toBe('Supplier price file · 20 Nov')
  })
  it('a file price goes stale after 90 days and a portal price after 30', () => {
    expect(PRICE_FRESH_DAYS.supplier_file).toBe(90)
    expect(PRICE_FRESH_DAYS.portal).toBe(30)
    const old = priceProvenance(item({ priceSource: 'supplier_file', priceUpdatedAt: '2026-09-04T00:00:00Z' }), NOW)
    expect(old.stale).toBe(true)
    expect(old.text).toBe('Price from 4 Sept, may have changed')
    expect(priceProvenance(item({ priceSource: 'portal', priceUpdatedAt: '2026-11-10T00:00:00Z' }), NOW).stale).toBe(true)
    expect(priceProvenance(item({ priceSource: 'supplier_file', priceUpdatedAt: '2026-11-10T00:00:00Z' }), NOW).stale).toBe(false)
  })
  it('a source can set its own freshness window', () => {
    const p = priceProvenance(item({ priceSource: 'supplier_file', priceSourceId: 'ds-x', priceUpdatedAt: '2026-12-01T00:00:00Z' }), NOW, [{ id: 'ds-x', priceFreshDays: 7 }])
    expect(p.stale).toBe(true)
  })
  it('rows from before v6 count as typed in, not as a supplier quote', () => {
    expect(priceProvenance(item({}), NOW).label).toBe('Typed in')
  })
  it('per-unit text carries Demo for demo prices', () => {
    expect(perUnitText(260, 'compule', true)).toBe('£2.60 per compule (Demo)')
    expect(perUnitText(213, 'compule', false)).toBe('£2.13 per compule')
  })
  it('every seeded price is marked demo', async () => {
    const items = await db.supplierItems.toArray()
    expect(items.length).toBeGreaterThan(0)
    expect(items.every((i) => isDemoPrice(i))).toBe(true)
  })
})

describe('compareEquivalents', () => {
  it('any equivalent: every A2 universal compule, cheapest per compule first', async () => {
    const c = await ctx()
    const offers = compareEquivalents({ ...c, productId: pidV6('vd-a2'), genericId: 'gen-comp-a2-cpl', substitution: 'any_equivalent' })
    const ids = [...new Set(offers.map((o) => o.product.id))]
    expect(ids).toEqual(expect.arrayContaining([pidV6('vd-a2'), pidV6('gd-a2'), pidV6('vp-a2')]))
    expect(ids).not.toContain(pidV6('vd-a3'))
    expect(offers[0].product.id).toBe(pidV6('gd-a2'))
    expect(offers[0].perUnitPence).toBeCloseTo(213)
    expect(offers.every((o) => o.provenance.demo)).toBe(true)
    expect(offers.find((o) => o.product.id === pidV6('vd-a2'))!.asked).toBe(true)
  })
  it('exact: only the asked product', async () => {
    const c = await ctx()
    const offers = compareEquivalents({ ...c, productId: pidV6('vd-a2'), substitution: 'exact' })
    expect(new Set(offers.map((o) => o.product.id))).toEqual(new Set([pidV6('vd-a2')]))
  })
  it('listed: the asked product plus the listed ones only', async () => {
    const c = await ctx()
    const offers = compareEquivalents({ ...c, productId: pidV6('vicryl-40-n1'), substitution: 'listed', listedProductIds: [pidV6('nf-pg910-40-n1')] })
    expect(new Set(offers.map((o) => o.product.id))).toEqual(new Set([pidV6('vicryl-40-n1'), pidV6('nf-pg910-40-n1')]))
  })
  it('medicines are always exact, whatever was asked', async () => {
    const c = await ctx()
    const offers = compareEquivalents({ ...c, productId: pidV6('scandonest-3'), genericId: 'gen-la-mepi-3', substitution: 'any_equivalent' })
    expect(new Set(offers.map((o) => o.product.id))).toEqual(new Set([pidV6('scandonest-3')]))
  })
  it('implants are always exact', async () => {
    const c = await ctx()
    const implant = c.products.find((p) => p.category === 'implant' && c.items.some((i) => i.productId === p.id))!
    const offers = compareEquivalents({ ...c, productId: implant.id, substitution: 'any_equivalent' })
    expect(new Set(offers.map((o) => o.product.id))).toEqual(new Set([implant.id]))
  })
  it('a box price and a case price compare per suture, not per pack', async () => {
    const c = await ctx()
    const offers = compareEquivalents({ ...c, productId: pidV6('vicryl-40-n1'), substitution: 'exact' })
    const caseOffer = offers.find((o) => o.item.id.endsWith('-case'))!
    expect(caseOffer.unitsPerPack).toBe(36)
    expect(caseOffer.perUnitPence).toBeCloseTo(13200 / 36)
    expect(offers[0].perUnitPence).toBeLessThanOrEqual(offers[offers.length - 1].perUnitPence)
  })
})

describe('compareOffers is unchanged and planBasket never swaps (C8)', () => {
  it('compareOffers still only compares the one product', async () => {
    const c = await ctx()
    const offers = compareOffers(pidV6('vd-a2'), 20, c.items, c.suppliers)
    expect(offers.every((o) => o.item.productId === pidV6('vd-a2'))).toBe(true)
  })
  it('the basket keeps Venus Diamond and offers Gradia Direct as a separate suggestion', async () => {
    const c = await ctx()
    const plan = planBasket({ needs: [{ productId: pidV6('vd-a2'), units: 20 }], items: c.items, suppliers: c.suppliers, ticked: c.suppliers.map((s) => s.id), strategy: 'best_value' })
    expect(plan.bySupplier.flatMap((s) => s.lines).map((l) => l.productId)).toEqual([pidV6('vd-a2')])
    const tips = suggestCheaperEquivalents(plan, [{ productId: pidV6('vd-a2'), genericId: 'gen-comp-a2-cpl', substitution: 'any_equivalent', allowedBy: 'Dr Shah' }], {
      ...c, clinicalUnitOf: (g) => c.generics.find((x) => x.id === g)?.clinicalUnit,
    })
    expect(tips).toHaveLength(1)
    expect(tips[0].text).toBe('Gradia Direct A2 is 18% cheaper per compule at Northfield (demo). Dr Shah allows any equivalent.')
    // and the plan is still Venus Diamond: the suggestion changed nothing
    expect(plan.bySupplier[0].lines[0].productId).toBe(pidV6('vd-a2'))
  })
  it('no suggestion when the dentist asked for exactly this one', async () => {
    const c = await ctx()
    const plan = planBasket({ needs: [{ productId: pidV6('vd-a2'), units: 20 }], items: c.items, suppliers: c.suppliers, ticked: c.suppliers.map((s) => s.id), strategy: 'best_value' })
    expect(suggestCheaperEquivalents(plan, [{ productId: pidV6('vd-a2'), substitution: 'exact' }], c)).toEqual([])
  })
  it('no suggestion for a medicine even if someone asked for any equivalent', async () => {
    const c = await ctx()
    const plan = planBasket({ needs: [{ productId: pidV6('scandonest-3'), units: 50 }], items: c.items, suppliers: c.suppliers, ticked: c.suppliers.map((s) => s.id), strategy: 'best_value' })
    expect(suggestCheaperEquivalents(plan, [{ productId: pidV6('scandonest-3'), substitution: 'any_equivalent' }], c)).toEqual([])
  })
})

describe('"Demo" in exports and order drafts (C3)', () => {
  it('the checklist, CSV, email and PDF rows all mark demo prices', async () => {
    const c = await ctx()
    const vd = c.items.find((i) => i.productId === pidV6('vd-a2') && i.supplierId === 'sup-nf')!
    const supplier = c.suppliers.find((s) => s.id === 'sup-nf')!
    const lines = [{ productId: vd.productId, supplierItemId: vd.id, supplierId: 'sup-nf', packs: 1, unitPricePence: vd.pricePence }]
    const h = adapterFor(supplier).buildHandoff(supplier, lines, {
      orderRef: 'PO-1', practiceName: 'Demo practice', siteName: 'Northgate',
      items: new Map(c.items.map((i) => [i.id, i])), products: new Map(c.products.map((p) => [p.id, p])),
    })
    expect(h.checklist).toContain('(Demo price)')
    expect(h.checklist).toContain('They are not quotes.')
    expect(h.csv.split('\n')[0]).toContain('Price note')
    expect(h.csv.split('\n')[1].endsWith('Demo')).toBe(true)
    const po = { id: 'po', ref: 'PO-1', lines, subtotalPence: 5200, deliveryPence: 0, vatPence: 1040, totalPence: 6240, status: 'approved', createdAt: NOW } as unknown as PurchaseOrder
    const pctx = { po, supplier, products: new Map(c.products.map((p) => [p.id, p])), items: new Map(c.items.map((i) => [i.id, i])), practiceName: 'Demo practice', deliveryAddress: '1 Demo Road' }
    expect(poRows(pctx)[0].demo).toBe(true)
    expect(poEmail(pctx).body).toContain('(Demo price)')
  })
})
