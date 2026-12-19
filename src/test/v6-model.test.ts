// v6 milestone 1: the catalogue model and the demo brands (Dexie 8, seed 9).

import { beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import 'fake-indexeddb/auto'
import { ChairsideDB, db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { resolveScan } from '../lib/lookup'
import { setCurrentUser, upsertProduct } from '../lib/repo'
import {
  allowedProducts, attributeProblems, checkGtin, clinicallyEquivalent, effectiveSubstitution, gtinLevelOf, isDemoGtin, normRef, schemaById, searchProducts,
} from '../lib/catalogue'
import { BRANDED, GENERICS, pidV6 } from '../lib/seedCatalogue'
import { gtinCheckDigit } from '../lib/gs1'
import { SYNCED_TABLES } from '../lib/sync'
import type { GenericItem, Product } from '../lib/types'

let n = 0
beforeEach(async () => { useDatabase(`v6m-${n++}`); await seedDemo(true) })

describe('Dexie 8', () => {
  it('a version 7 database opens at version 8 with old product rows unchanged', async () => {
    const name = `v7-${n++}`
    const v7 = new Dexie(name)
    const probe = new ChairsideDB(`probe-${n++}`)
    const stores: Record<string, string> = {}
    for (const t of probe.tables) stores[t.name] = [t.schema.primKey.src, ...t.schema.indexes.map((i) => i.src)].join(', ')
    for (const t of ['genericItems', 'attributeSchemas', 'manufacturers', 'dataSources', 'catalogueImports', 'catalogueEntries', 'matchSuggestions', 'imageAssets', 'imageLicences', 'clinicianPreferences', 'productAliases', 'mappingTemplates']) delete stores[t]
    stores.products = 'id, gtin, category'
    v7.version(7).stores(stores)
    await v7.open()
    const old = { id: 'p-old', practiceId: 'p', name: 'Old gloves', category: 'consumable', gtin: '05099000000017', unit: 'box', trackBatch: false }
    await v7.table('products').add(old)
    v7.close()
    const up = new ChairsideDB(name)
    await up.open()
    expect(up.verno).toBe(9) // v8: Dexie 9
    expect(await up.products.get('p-old')).toEqual(old)
    expect(await up.products.where('gtin').equals('05099000000017').count()).toBe(1)
    expect(await up.genericItems.count()).toBe(0)
    up.close()
  })

  it('catalogueEntries never syncs through the outbox; the decisions around it do', () => {
    expect(SYNCED_TABLES).not.toContain('catalogue_entries')
    for (const t of ['generic_items', 'manufacturers', 'data_sources', 'catalogue_imports', 'match_suggestions', 'image_assets', 'image_licences', 'clinician_preferences', 'product_aliases']) expect(SYNCED_TABLES).toContain(t)
  })
})

describe('scanning knows the pack level', () => {
  it('Product.gtin still resolves by scan, as before v6', async () => {
    const p = (await db.products.get('prod-1'))!
    const r = await resolveScan(p.gtin!.slice(1))
    expect(r).toMatchObject({ kind: 'product', level: 'each', units: 1 })
    expect(r.kind === 'product' && r.product.id).toBe('prod-1')
  })

  it('a box GTIN returns the box level and its unit count; a case GTIN the case', async () => {
    const vicryl = (await db.products.get(pidV6('vicryl-40-n1')))!
    const box = vicryl.gtins!.find((g) => g.level === 'pack')!
    const kase = vicryl.gtins!.find((g) => g.level === 'case')!
    const r = await resolveScan(box.gtin14)
    expect(r).toMatchObject({ kind: 'product', level: 'pack', units: 12 })
    expect(r.kind === 'product' && r.product.id).toBe(vicryl.id)
    expect(await resolveScan(`(01)${kase.gtin14}(17)271231(10)LOT9`)).toMatchObject({ kind: 'product', level: 'case', units: 36, lot: 'LOT9' })
    expect(gtinLevelOf(vicryl, vicryl.gtin!)).toEqual({ level: 'each', units: 1 })
  })

  it('upsertProduct keeps the scan index (gtinList) and refNorm in step', async () => {
    await setCurrentUser('u-pm')
    const body = '509900990001'
    const g = `0${body}${gtinCheckDigit(body)}`
    await upsertProduct({ id: 'p-new', practiceId: 'practice-demo', name: 'New thing', category: 'consumable', unit: 'each', trackBatch: false, ref: 'demo-12.3 4', gtins: [{ gtin14: g, level: 'pack', unitsPerLevel: 10 }] })
    const p = (await db.products.get('p-new'))!
    expect(p.refNorm).toBe('DEMO1234')
    expect(p.gtinList).toEqual([g])
    expect(await resolveScan(g)).toMatchObject({ kind: 'product', level: 'pack', units: 10 })
  })
})

describe('seed 9: demo brands', () => {
  it('every seeded branded product has a generic, a manufacturer, valid attributes, a DEMO- REF and a demo GTIN', async () => {
    const [products, generics, makers, schemas] = await Promise.all([db.products.toArray(), db.genericItems.toArray(), db.manufacturers.toArray(), db.attributeSchemas.toArray()])
    const branded = products.filter((p) => p.id.startsWith('prod-v6-'))
    expect(branded).toHaveLength(BRANDED.length)
    for (const p of branded) {
      const g = generics.find((x) => x.id === p.genericId)
      expect(g, p.name).toBeTruthy()
      expect(makers.some((m) => m.id === p.manufacturerId), p.name).toBe(true)
      expect(attributeProblems(p.attributes, schemaById(g!.attributeSchemaId, schemas)!), p.name).toEqual([])
      expect(p.ref).toMatch(/^DEMO-/)
      expect(p.refNorm).toBe(normRef(p.ref!))
      expect(p.demo).toBe(true)
      for (const gt of p.gtinList!) expect(isDemoGtin(gt), `${p.name} ${gt}`).toBe(true)
    }
    for (const g of generics) expect(GENERICS.some((x) => x.id === g.id)).toBe(true)
  })

  it('no seeded GTIN anywhere uses a real (non-demo) prefix', async () => {
    const [products, items] = await Promise.all([db.products.toArray(), db.supplierItems.toArray()])
    const all = [...products.flatMap((p) => [p.gtin, ...(p.gtinList ?? [])]), ...items.map((i) => i.gtin14)].filter((g): g is string => !!g)
    expect(all.length).toBeGreaterThan(100)
    for (const g of all) { expect(isDemoGtin(g), g).toBe(true); expect(checkGtin(g).error, g).toBeUndefined() }
  })

  it('every seeded supplier price is demo, with its source and date', async () => {
    const items = await db.supplierItems.toArray()
    for (const i of items) expect(i, i.id).toMatchObject({ demo: true, priceSource: 'demo', priceSourceId: 'ds-demo' })
    expect(items.every((i) => !!i.priceUpdatedAt)).toBe(true)
  })

  it('existing products keep their id, GTIN and offers, and become the unbranded variant of a generic', async () => {
    const legacy = (await db.products.toArray()).find((p) => p.name === 'Composite compule A2')!
    expect(legacy.genericId).toBe('gen-comp-a2-cpl')
    expect(legacy.id.startsWith('prod-')).toBe(true)
    expect(legacy.id.startsWith('prod-v6-')).toBe(false)
    const offers = await db.supplierItems.where('productId').equals(legacy.id).toArray()
    expect(offers.map((o) => [o.supplierId, o.pricePence, o.packQty])).toEqual([['sup-hs', 4900, 20], ['sup-wr', 4690, 20], ['sup-op', 4590, 20]])
  })

  it('real sources are recorded and waiting for Rohit; none is approved', async () => {
    const real = (await db.dataSources.toArray()).filter((s) => s.real)
    expect(real.length).toBeGreaterThanOrEqual(16)
    expect(real.every((s) => s.status === 'waiting_for_rohit' && !s.approvedBy)).toBe(true)
    for (const want of [/AccessGUDID/, /EUDAMED/, /GS1 UK/, /Henry Schein/, /Osstem/]) expect(real.some((s) => want.test(s.name)), String(want)).toBe(true)
  })
})

describe('substitution and equivalence (C8)', () => {
  const generics = GENERICS as unknown as GenericItem[]
  it('any equivalent stays inside the generic and its clinical values; exact is only the product; implants are always exact', async () => {
    const products = await db.products.toArray()
    const vd = pidV6('vd-a2')
    const any = allowedProducts({ productId: vd, substitution: 'any_equivalent' }, products, generics).map((p) => p.name)
    expect(any[0]).toBe('Venus Diamond A2 compule')
    expect(any).toEqual(expect.arrayContaining(['Gradia Direct A2 compule', 'Venus Pearl A2 compule', 'Composite compule A2']))
    expect(any.some((x) => /A3|OL|syringe|Universal composite A2/.test(x))).toBe(false)
    expect(allowedProducts({ productId: vd, substitution: 'exact' }, products, generics).map((p) => p.id)).toEqual([vd])
    const blx = products.find((p) => p.name === 'BLX implant 4.0 x 10mm')!
    expect(allowedProducts({ productId: blx.id, substitution: 'any_equivalent' }, products, generics).map((p) => p.id)).toEqual([blx.id])
    expect(effectiveSubstitution('any_equivalent', 'medicine')).toBe('exact')
    expect(effectiveSubstitution('any_equivalent', 'biomaterial')).toBe('exact')
  })

  it('a suture is never equivalent across absorbability, size or needle, and an unrecorded needle is never assumed', async () => {
    const products = await db.products.toArray()
    const v40 = products.find((p) => p.id === pidV6('vicryl-40-n1'))!
    const allowed = allowedProducts({ productId: v40.id, substitution: 'any_equivalent' }, products, generics).map((p) => p.name)
    expect(allowed).toEqual(['Vicryl 4-0 3/8 reverse cutting · 19mm', 'Northfield polyglactin 910 suture 4-0 3/8 reverse cutting · 19mm (demo)'])
    const legacy = products.find((p) => p.name === 'Suture pack 4-0 resorbable (single)')!
    expect(clinicallyEquivalent(v40, legacy, schemaById('schema-suture'))).toBe(false)
    const listed = allowedProducts({ productId: v40.id, substitution: 'listed', listedProductIds: [pidV6('prolene-40-n1')] }, products, generics).map((p) => p.id)
    expect(listed).toEqual([v40.id, pidV6('prolene-40-n1')]) // a person may list anything; 'any equivalent' never would
  })

  it('search finds by brand, REF, GTIN, supplier SKU and plain words in any order', async () => {
    const products = await db.products.toArray()
    const items = await db.supplierItems.toArray()
    const v = products.find((p) => p.id === pidV6('vicryl-40-n1'))! as Product
    expect(searchProducts('4-0 vicryl', products)[0].productLine).toBe('Vicryl')
    expect(searchProducts(v.ref!.toLowerCase().replace(/-/g, ' '), products)[0].id).toBe(v.id)
    expect(searchProducts(v.gtins!.find((g) => g.level === 'case')!.gtin14, products)[0].id).toBe(v.id)
    const sku = items.find((i) => i.productId === v.id)!.sku
    expect(searchProducts(sku, products, items)[0].id).toBe(v.id)
    expect(searchProducts('gradia a2', products).map((p) => p.name)).toEqual(['Gradia Direct A2 compule'])
  })
})
