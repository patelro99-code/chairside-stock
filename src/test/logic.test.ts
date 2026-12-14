import { describe, expect, it } from 'vitest'
import { gs1Date, isValidGtin, parseBarcode } from '../lib/gs1'
import { buildBasket, compareSuppliers, deriveLevels, expiryBucket, fefo, levelAt, reorderNeeds } from '../lib/stock'
import { adapterFor, parseCatalogueCsv, splitCsv } from '../lib/adapters'
import { can } from '../lib/permissions'
import { validCaseRef } from '../lib/repo'
import type { Batch, Movement, Product, Supplier, SupplierItem } from '../lib/types'

describe('scanning: GS1 and EAN parsing', () => {
  it('validates GTIN check digits', () => {
    expect(isValidGtin('5012345678900')).toBe(true)
    expect(isValidGtin('5012345678901')).toBe(false)
  })
  it('reads a plain EAN-13 as a GTIN-14', () => {
    expect(parseBarcode('5012345678900')).toMatchObject({ kind: 'gtin', gtin: '05012345678900' })
  })
  it('reads a DataMatrix element string with GS separators', () => {
    const r = parseBarcode('0105012345678900172712311' + '0ABC123\u001d21SN9')
    expect(r).toMatchObject({ kind: 'gs1', gtin: '05012345678900', expiry: '2027-12-31', lot: 'ABC123', serial: 'SN9' })
  })
  it('reads a DataMatrix with symbology prefix and lot last', () => {
    const r = parseBarcode(']d2010501234567890017280600' + '10LOT-77')
    expect(r.expiry).toBe('2028-06-30') // DD=00 → last day of month
    expect(r.lot).toBe('LOT-77')
  })
  it('reads bracketed human-readable form', () => {
    const r = parseBarcode('(01)05012345678900(17)270131(10)XYZ')
    expect(r).toMatchObject({ gtin: '05012345678900', expiry: '2027-01-31', lot: 'XYZ' })
  })
  it('recognises our shelf QR codes', () => {
    expect(parseBarcode('CSLOC:N-SURG1-C1-SH2')).toMatchObject({ kind: 'location', locationCode: 'N-SURG1-C1-SH2' })
  })
  it('rejects bad dates and unknown input', () => {
    expect(gs1Date('271331')).toBeUndefined()
    expect(parseBarcode('hello').kind).toBe('unknown')
  })
})

const mv = (p: Partial<Movement>): Movement => ({
  id: Math.random().toString(36), practiceId: 'p', locationId: 'L1', productId: 'P1', type: 'count', qty: 0,
  userId: 'u', at: '2026-01-01T10:00:00Z', ...p,
})

describe('stock ledger and offline sync ordering', () => {
  it('a count resets the level and later deltas apply on top', () => {
    const lv = deriveLevels([
      mv({ type: 'count', qty: 10, at: '2026-01-01T10:00:00Z' }),
      mv({ type: 'use', qty: -2, at: '2026-01-01T11:00:00Z' }),
      mv({ type: 'use', qty: -1, at: '2026-01-01T09:00:00Z' }), // before the count: superseded
    ])
    expect(levelAt(lv, 'L1', 'P1')).toBe(8)
  })
  it('movements synced late from another phone land in time order', () => {
    const phoneA = [mv({ type: 'count', qty: 5, at: '2026-01-02T08:00:00Z' })]
    const phoneB = [mv({ type: 'transfer_in', qty: 3, at: '2026-01-02T09:00:00Z' })]
    expect(levelAt(deriveLevels([...phoneB, ...phoneA]), 'L1', 'P1')).toBe(8)
  })
  it('a transfer moves stock between rooms without changing the total', () => {
    const lv = deriveLevels([
      mv({ locationId: 'A', qty: 6 }), mv({ locationId: 'B', qty: 0 }),
      mv({ locationId: 'A', type: 'transfer_out', qty: -2, at: '2026-01-01T12:00:00Z' }),
      mv({ locationId: 'B', type: 'transfer_in', qty: 2, at: '2026-01-01T12:00:00Z' }),
    ])
    expect(levelAt(lv, 'A', 'P1')).toBe(4)
    expect(levelAt(lv, 'B', 'P1')).toBe(2)
  })
})

describe('reordering logic', () => {
  const items: SupplierItem[] = [
    { id: 'i1', productId: 'P1', supplierId: 'S1', sku: 'A', pricePence: 400, packQty: 1, priceUpdatedAt: '' },
    { id: 'i2', productId: 'P1', supplierId: 'S2', sku: 'B', pricePence: 350, packQty: 1, priceUpdatedAt: '' },
    { id: 'i3', productId: 'P1', supplierId: 'S3', sku: 'C', pricePence: 1500, packQty: 5, priceUpdatedAt: '' }, // 300/unit
    { id: 'i4', productId: 'P2', supplierId: 'S1', sku: 'D', pricePence: 900, packQty: 1, priceUpdatedAt: '' },
  ]
  it('flags shelves at or below min and tops up to max', () => {
    const lv = deriveLevels([mv({ qty: 2 })])
    expect(reorderNeeds([{ id: 'r', locationId: 'L1', productId: 'P1', min: 3, max: 10 }], lv)).toMatchObject([{ needed: 8 }])
    expect(reorderNeeds([{ id: 'r', locationId: 'L1', productId: 'P1', min: 1, max: 10 }], lv)).toHaveLength(0)
  })
  it('ignores quarantined batches when deciding what is usable', () => {
    const lv = deriveLevels([mv({ qty: 9, batchId: 'bad' })])
    expect(reorderNeeds([{ id: 'r', locationId: 'L1', productId: 'P1', min: 3, max: 10 }], lv, new Set(['bad']))[0].needed).toBe(10)
  })
  it('picks the cheapest per unit among ticked suppliers only, rounding to packs', () => {
    const b = buildBasket([{ productId: 'P1', needed: 8 }], items, { strategy: 'cheapest', tickedSupplierIds: ['S1', 'S2', 'S3'] })
    expect(b.lines[0]).toMatchObject({ supplierId: 'S3', packs: 2 })
    const b2 = buildBasket([{ productId: 'P1', needed: 8 }], items, { strategy: 'cheapest', tickedSupplierIds: ['S1', 'S2'] })
    expect(b2.lines[0]).toMatchObject({ supplierId: 'S2', packs: 8 })
  })
  it('honours a preferred supplier and reports unsourced items', () => {
    const b = buildBasket(
      [{ productId: 'P1', needed: 2 }, { productId: 'P2', needed: 1 }], items,
      { strategy: 'preferred', tickedSupplierIds: ['S1', 'S2'], preferred: { P1: 'S1' } },
    )
    expect(b.lines.find((l) => l.productId === 'P1')?.supplierId).toBe('S1')
    const b2 = buildBasket([{ productId: 'P2', needed: 1 }], items, { strategy: 'cheapest', tickedSupplierIds: ['S2'] })
    expect(b2.unsourced).toEqual([{ productId: 'P2', units: 1 }])
  })
  it('compares whole-basket cost per supplier', () => {
    const c = compareSuppliers([{ productId: 'P1', needed: 2 }, { productId: 'P2', needed: 1 }], items, ['S1', 'S2'])
    expect(c).toEqual([{ supplierId: 'S1', totalPence: 1700, missing: 0 }, { supplierId: 'S2', totalPence: 700, missing: 1 }])
  })
})

describe('expiry and batches', () => {
  const today = new Date(2026, 0, 1)
  it('buckets at 90, 30 and 7 days', () => {
    expect(expiryBucket('2025-12-31', today)).toBe('expired')
    expect(expiryBucket('2026-01-05', today)).toBe('7')
    expect(expiryBucket('2026-01-20', today)).toBe('30')
    expect(expiryBucket('2026-03-01', today)).toBe('90')
    expect(expiryBucket('2026-12-01', today)).toBe('ok')
  })
  it('uses oldest stock first and never quarantined stock', () => {
    const b: Batch[] = [
      { id: '1', productId: 'P', lot: 'a', expiry: '2027-01-01', quarantined: false },
      { id: '2', productId: 'P', lot: 'b', expiry: '2026-06-01', quarantined: true },
      { id: '3', productId: 'P', lot: 'c', expiry: '2026-09-01', quarantined: false },
    ]
    expect(fefo(b).map((x) => x.id)).toEqual(['3', '1'])
  })
})

describe('supplier adapters', () => {
  const products = new Map<string, Product>([['P1', { id: 'P1', practiceId: 'p', name: 'Gloves, M', category: 'consumable', unit: 'box', trackBatch: false }]])
  const items = new Map<string, SupplierItem>([['i1', { id: 'i1', productId: 'P1', supplierId: 'S', sku: 'GL-1', pricePence: 399, packQty: 1, priceUpdatedAt: '' }]])
  const ctx = { products, items, practiceName: 'Demo', siteName: 'North', orderRef: 'CS-1' }
  const lines = [{ productId: 'P1', supplierItemId: 'i1', supplierId: 'S', packs: 3, unitPricePence: 399 }]

  it('Tier C gives a checklist and homepage links when no basket URL is supported', () => {
    const s: Supplier = { id: 'S', name: 'Acme', tier: 'C', website: 'https://acme.example' }
    const h = adapterFor(s).buildHandoff(s, lines, ctx)
    expect(h.mode).toBe('assisted_checklist')
    expect(h.basketUrl).toBeUndefined()
    expect(h.lineLinks[0].url).toBe('https://acme.example')
    expect(h.checklist).toContain('[ ] GL-1  x3')
    expect(h.totalPence).toBe(1197)
  })
  it('uses a search URL template and a verified basket template when set', () => {
    const s: Supplier = { id: 'S', name: 'Acme', tier: 'C', website: 'https://acme.example', searchUrlTemplate: 'https://acme.example/s?q={q}', basketUrlTemplate: 'https://acme.example/cart?add={items}' }
    const h = adapterFor(s).buildHandoff(s, lines, ctx)
    expect(h.lineLinks[0].url).toBe('https://acme.example/s?q=GL-1')
    expect(h.basketUrl).toBe('https://acme.example/cart?add=GL-1:3')
    expect(h.mode).toBe('basket_link')
  })
  it('Tier B builds an email order and quotes CSV cells with commas', () => {
    const s: Supplier = { id: 'S', name: 'Acme', tier: 'B', website: 'https://acme.example', orderEmail: 'orders@acme.example' }
    const h = adapterFor(s).buildHandoff(s, lines, ctx)
    expect(h.mode).toBe('email_order')
    expect(h.mailto).toMatch(/^mailto:orders@acme\.example\?subject=/)
    expect(h.csv).toContain('"Gloves, M"')
  })
  it('Tier A never sends anything automatically without a contracted integration', () => {
    const s: Supplier = { id: 'S', name: 'Acme', tier: 'A', website: 'https://acme.example' }
    const h = adapterFor(s).buildHandoff(s, lines, ctx)
    expect(['assisted_checklist', 'email_order', 'basket_link']).toContain(h.mode)
  })
  it('imports a supplier catalogue CSV with loose headers', () => {
    const r = parseCatalogueCsv('Product Code,Description,EAN,Pack Qty,Price\nGL-1,"Gloves, M",5012345678900,1,£3.99\n,,,,\nX,,,1,abc')
    expect(r.rows).toEqual([{ sku: 'GL-1', name: 'Gloves, M', gtin: '5012345678900', packQty: 1, pricePence: 399, productUrl: undefined }])
    expect(r.errors).toHaveLength(1)
    expect(splitCsv('a,"b""c"\r\nd,e')).toEqual([['a', 'b"c'], ['d', 'e']])
  })
})

describe('roles and data minimisation', () => {
  it('only managers and owners approve orders', () => {
    expect(can('nurse', 'approve_order')).toBe(false)
    expect(can('associate', 'draft_order')).toBe(false)
    expect(can('manager', 'approve_order')).toBe(true)
  })
  it('accepts pseudonymised case refs and blocks names and NHS numbers', () => {
    expect(validCaseRef('IMP-2026-014')).toBe(true)
    expect(validCaseRef('943 476 5919')).toBe(false)
    expect(validCaseRef('John Smith')).toBe(false)
  })
})

import { nextCursor, cursorWithOverlap } from '../lib/sync'

describe('review fixes', () => {
  it('rejects NHS-number-shaped case refs written with separators', () => {
    expect(validCaseRef('943-476-5919')).toBe(false)
    expect(validCaseRef('9434765919')).toBe(false)
    expect(validCaseRef('IMP-2026-042')).toBe(true)
  })
  it('advances the pull cursor from server timestamps, not the device clock', () => {
    const c = nextCursor('2026-12-13T10:00:00.000Z', [
      { updated_at: '2026-12-13T10:05:00.000Z' }, { updated_at: '2026-12-13T10:02:00.000Z' }])
    expect(c).toBe('2026-12-13T10:05:00.000Z')
    expect(nextCursor(c, [])).toBe(c)
    expect(cursorWithOverlap(c)).toBe('2026-12-13T10:04:55.000Z')
  })
})
