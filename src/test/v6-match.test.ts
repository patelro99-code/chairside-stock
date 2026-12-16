// v6 milestone 3: matching, de-duplication, conflicts, merge and undo, and the attribute parsers.

import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser, PermissionError } from '../lib/repo'
import { deriveLevels } from '../lib/stock'
import { gtinCheckDigit } from '../lib/gs1'
import { buildIndex, fileConflicts, matchEntry, parseComposite, parseSuture, FUZZY_SUGGEST_MIN, type MatchCatalogue } from '../lib/catalogueMatch'
import { decideSuggestion, matchImport, mergeProducts, resolveAlias, reviewImport, applyImport, stageRows, startImport, undoMerge } from '../lib/catalogueRepo'
import { parseCatalogueFile } from '../lib/catalogueImport'
import { pidV6 } from '../lib/seedCatalogue'
import type { Product } from '../lib/types'

const g14 = (ind: number, n: number) => { const b = `${ind}509900${String(n).padStart(6, '0')}`; return `${b}${gtinCheckDigit(b)}` }

const P = (x: Partial<Product> & { id: string }): Product => ({ practiceId: 'p', name: x.id, category: 'consumable', unit: 'each', trackBatch: false, ...x })

const each = g14(0, 1), box = g14(1, 1), kase = g14(2, 1), other = g14(0, 2)
const cat: MatchCatalogue = {
  products: [
    P({ id: 'A', name: 'Vicryl 4-0 3/8 RC 19mm', brand: 'Ethicon', manufacturerId: 'mf-e', productLine: 'Vicryl', refNorm: 'DEMOV40', gtin: each, gtins: [{ gtin14: each, level: 'each', unitsPerLevel: 1 }, { gtin14: box, level: 'pack', unitsPerLevel: 12 }], attributes: { usp: '4-0', material: 'polyglactin 910', needleShape: '3/8 circle', needleLengthMm: 19 } }),
    P({ id: 'B', name: 'Venus Diamond A2', brand: 'Kulzer', manufacturerId: 'mf-k', productLine: 'Venus Diamond', refNorm: 'DEMOVDA2', gtin: other, attributes: { shade: 'A2', delivery: 'compule' } }),
    P({ id: 'C', name: 'Old gloves', gtin: g14(0, 3) }),
  ],
  manufacturers: [{ id: 'mf-e', name: 'Ethicon' }, { id: 'mf-k', name: 'Kulzer' }],
  items: [{ productId: 'C', supplierId: 'sup-x', sku: 'GL-1', pricePence: 400, packQty: 1 }, { productId: 'A', supplierId: 'sup-y', sku: 'V-1', pricePence: 4800, packQty: 12 }],
}
const idx = buildIndex(cat)
const row = (x: Record<string, unknown>) => ({ description: 'row', supplierId: 'sup-x', ...x }) as Parameters<typeof matchEntry>[0]

describe('matching order', () => {
  it('GTIN beats REF beats SKU history', () => {
    expect(matchEntry(row({ gtin14: each, refNorm: 'DEMOVDA2', manufacturer: 'Kulzer', sku: 'GL-1' }), idx)).toMatchObject({ kind: 'exact', matchedBy: 'gtin', productId: 'A' })
    expect(matchEntry(row({ refNorm: 'DEMOVDA2', manufacturer: 'Kulzer', sku: 'GL-1' }), idx)).toMatchObject({ kind: 'exact', matchedBy: 'ref', productId: 'B' })
    expect(matchEntry(row({ sku: 'GL-1' }), idx)).toMatchObject({ kind: 'sku_history', productId: 'C' })
    expect(matchEntry(row({ sku: 'GL-1', supplierId: 'sup-other' }), idx).kind).toBe('new')
  })

  it('a box GTIN is a pack_of the product; a case GTIN never merges with the each', () => {
    expect(matchEntry(row({ gtin14: box }), idx)).toMatchObject({ kind: 'pack_of', productId: 'A', level: 'pack', units: 12 })
    expect(matchEntry(row({ gtin14: box, gtinLevel: 'pack', unitsPerPack: 12 }), idx)).toMatchObject({ kind: 'exact', level: 'pack' })
    // an unknown case GTIN with the same REF: the level is not stated, so it is only a suggestion
    expect(matchEntry(row({ gtin14: kase, refNorm: 'DEMOV40', manufacturer: 'Ethicon', unitsPerPack: 36 }), idx)).toMatchObject({ kind: 'suggested', productId: 'A' })
    // stated as a case: attached at the case level, never as the each
    const asCase = matchEntry(row({ gtin14: kase, gtinLevel: 'case', refNorm: 'DEMOV40', manufacturer: 'Ethicon', unitsPerPack: 36 }), idx)
    expect(asCase).toMatchObject({ kind: 'exact', matchedBy: 'ref' })
    // the file calls the box an each: conflict, not a merge
    expect(matchEntry(row({ gtin14: box, gtinLevel: 'each' }), idx)).toMatchObject({ kind: 'conflict', conflict: 'level' })
  })

  it('a REF match with a conflicting GTIN at the same level is a conflict; a REF with no maker is not enough', () => {
    expect(matchEntry(row({ refNorm: 'DEMOV40', manufacturer: 'Ethicon', gtin14: g14(0, 9), gtinLevel: 'each' }), idx)).toMatchObject({ kind: 'conflict', conflict: 'ref_two_gtins', productId: 'A' })
    const noMaker = matchEntry(row({ refNorm: 'DEMOV40', description: 'something' }), idx)
    expect(noMaker.kind).toBe('new')
    expect(noMaker.reasons.join(' ')).toMatch(/REF alone is not enough/)
  })

  it('the same GTIN on two products, or a pack whose units disagree, is a conflict', () => {
    const twice = buildIndex({ ...cat, products: [...cat.products, P({ id: 'D', gtin: each })] })
    expect(matchEntry(row({ gtin14: each }), twice)).toMatchObject({ kind: 'conflict', conflict: 'gtin_two_products' })
    expect(matchEntry(row({ gtin14: box, unitsPerPack: 10 }), idx)).toMatchObject({ kind: 'conflict', conflict: 'pack_units' })
  })

  it('a price per unit more than 3 times away from other offers is a likely pack-size error', () => {
    const r = matchEntry(row({ gtin14: box, gtinLevel: 'pack', unitsPerPack: 12, pricePence: 48000 }), idx) // £400 a unit vs £4
    expect(r).toMatchObject({ kind: 'conflict', conflict: 'price' })
    expect(matchEntry(row({ gtin14: box, gtinLevel: 'pack', unitsPerPack: 12, pricePence: 5200 }), idx).kind).toBe('exact')
  })

  it('fuzzy matches are suggestions with a score and reasons, never a link', () => {
    const r = matchEntry(row({ description: 'Venus Diamond A2 compule 0.25g', brand: 'Kulzer' }), idx)
    expect(r.kind).toBe('suggested')
    expect(r.productId).toBe('B')
    expect(r.score!).toBeGreaterThanOrEqual(FUZZY_SUGGEST_MIN)
    expect(r.reasons.join(' ')).toMatch(/Venus Diamond/)
    const wrongShade = matchEntry(row({ description: 'Venus Diamond A3 compule', brand: 'Kulzer' }), idx)
    expect(wrongShade.score ?? 0).toBeLessThan(r.score!)
  })

  it('duplicates inside one file are found', () => {
    const c = fileConflicts([{ id: '1', gtin14: each, sku: 'X' }, { id: '2', gtin14: each, sku: 'Y' }, { id: '3', refNorm: 'R', gtin14: box, gtinLevel: 'pack', sku: 'Z', manufacturer: 'M' }, { id: '4', refNorm: 'R', gtin14: kase, gtinLevel: 'pack', sku: 'W', manufacturer: 'M' }])
    expect([...c.keys()]).toEqual(['2', '4'])
    const rep = fileConflicts([{ id: '1', gtin14: each, sku: 'X' }, { id: '2', gtin14: each, sku: 'X' }])
    expect(rep.get('2')).toBe('Supplier code X appears twice in this file')
  })
})

describe('the queue and the import report', () => {
  let n = 0
  beforeEach(async () => { useDatabase(`v6x-${n++}`); await seedDemo(true); await setCurrentUser('u-pm') })

  it('an import reports matches by GTIN, REF and SKU, suggestions, new rows and conflicts; suggestions wait for a person', async () => {
    const vic = (await db.products.get(pidV6('vicryl-40-n1')))!
    const vd = (await db.products.get(pidV6('vd-a2')))!
    const nfItem = (await db.supplierItems.where('productId').equals(vd.id).toArray()).find((i) => i.supplierId === 'sup-nf')!
    const box = vic.gtins!.find((g) => g.level === 'pack')!.gtin14
    const file = [
      'code,description,manufacturer,ref,gtin,gtin level,units per pack,price',
      `NF-A,Vicryl box,Ethicon,,${box},box,12,44.00`,
      `NF-B,Venus Diamond A2,Kulzer,${vd.ref},,,20,51.00`,
      `${nfItem.sku},Venus Diamond A2 (our code),,,,,20,50.00`,
      'NF-D,Gradia Direct A3 compule 0.3g,GC,,,,20,42.00',
      'NF-E,Brand new thing,,,,,,1.00',
      `NF-F,Vicryl box at a silly price,Ethicon,,${box},box,12,9999.00`,
    ].join('\n')
    const p = parseCatalogueFile(file)
    const imp = await startImport({ dataSourceId: 'ds-demo-nf', supplierId: 'sup-nf', fileName: 'mix.csv', format: 'supplier_file' })
    await stageRows(imp.id, p.rows, p.errors)
    const m = await matchImport(imp.id)
    expect(m.report).toMatchObject({ byGtin: 1, byRef: 1, skuHistory: 1, suggested: 1, new: 1, conflicts: 1 })
    const queue = await db.matchSuggestions.where('status').equals('open').toArray()
    expect(queue.map((q) => q.kind).sort()).toEqual(['conflict_price', 'fuzzy'])
    const fuzzy = queue.find((q) => q.kind === 'fuzzy')!
    expect(fuzzy.text).toMatch(/Gradia Direct A3/)
    // nothing linked until a person says so; then the row is applied with the import
    expect((await db.catalogueEntries.get(fuzzy.entryId!))!.match).toBe('suggested')
    await setCurrentUser('u-nurse')
    await expect(decideSuggestion(fuzzy.id, 'accept')).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('u-pm')
    await decideSuggestion(fuzzy.id, 'accept')
    await reviewImport(imp.id, [])
    const applied = await applyImport(imp.id)
    expect(applied.created).toBe(0) // new rows are stocked only when chosen
    expect(applied.offers).toBe(4) // gtin, ref, sku, confirmed suggestion; the conflict is skipped
    expect((await db.supplierItems.where('sku').equals('NF-F').count())).toBe(0)
  })
})

describe('merge and undo', () => {
  let n = 0
  beforeEach(async () => { useDatabase(`v6g-${n++}`); await seedDemo(true) })

  it('merge moves offers, stock, open requests, kit lines and preferences in one audited step; undo restores; the ledger is only appended to', async () => {
    const keep = pidV6('nf-pg910-40-n1'), drop = pidV6('vicryl-40-n1')
    const before = await db.movements.toArray()
    const level = (pid: string, mv: typeof before) => [...deriveLevels(mv)].filter(([k]) => k.split('|')[1] === pid).reduce((s, [, q]) => s + q, 0)
    const dropStock = level(drop, before), keepStock = level(keep, before)
    const offers = await db.supplierItems.where('productId').equals(drop).count()
    await setCurrentUser('u-nurse')
    await expect(mergeProducts(keep, drop)).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('u-pm')
    const alias = await mergeProducts(keep, drop, 'demo test')
    const after = await db.movements.toArray()
    for (const m of before) expect(after.find((x) => x.id === m.id)).toEqual(m) // nothing rewritten
    expect(level(drop, after)).toBe(0)
    expect(level(keep, after)).toBe(keepStock + dropStock)
    expect(await db.supplierItems.where('productId').equals(keep).count()).toBeGreaterThanOrEqual(offers + 1)
    expect((await db.products.get(drop))).toMatchObject({ archived: true, mergedInto: keep })
    expect((await db.clinicianPreferences.get('pref-shah-sut-40'))!.productId).toBe(keep)
    expect(await resolveAlias(drop)).toBe(keep)
    expect((await db.audit.toArray()).some((a) => a.action === 'products_merged')).toBe(true)
    await setCurrentUser('u-nurse')
    await expect(undoMerge(alias.id)).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('u-pm')
    await undoMerge(alias.id)
    const undone = await db.movements.toArray()
    expect(level(drop, undone)).toBe(dropStock)
    expect(level(keep, undone)).toBe(keepStock)
    expect(await db.supplierItems.where('productId').equals(drop).count()).toBe(offers)
    expect((await db.products.get(drop))!.mergedInto).toBeUndefined()
    expect((await db.clinicianPreferences.get('pref-shah-sut-40'))!.productId).toBe(drop)
    expect(await resolveAlias(drop)).toBe(drop)
  })
})

// ---------- the attribute parsers, on a table of descriptions ----------

type SutureCase = [string, Record<string, unknown>, string[]?]
const SUTURES: SutureCase[] = [
  ['Vicryl 4-0 3/8 circle reverse cutting 19mm 45cm', { usp: '4-0', material: 'polyglactin 910', absorbable: true, needleShape: '3/8 circle', needlePoint: 'reverse cutting', needleLengthMm: 19, threadLengthCm: 45 }],
  ['VICRYL 3/0 1/2 circle taper point 26mm', { usp: '3-0', absorbable: true, needleShape: '1/2 circle', needlePoint: 'taper point', needleLengthMm: 26 }],
  ['Prolene 5-0 3/8 RC 13mm 45cm blue', { usp: '5-0', material: 'polypropylene', absorbable: false, filament: 'mono', needlePoint: 'reverse cutting', needleLengthMm: 13 }],
  ['Monocryl 4-0 3/8 circle reverse cutting 16mm', { material: 'poliglecaprone 25', absorbable: true, filament: 'mono' }],
  ['PDS II 4-0 1/2 circle 17mm', { material: 'polydioxanone', absorbable: true }],
  ['Ethilon 4-0 3/8 reverse cutting 19mm', { material: 'nylon', absorbable: false, needleShape: '3/8 circle' }],
  ['Silk braided 3-0 3/8 circle cutting 24mm', { material: 'silk', filament: 'braided', needlePoint: 'cutting' }],
  ['PTFE monofilament suture 4-0 1/2 circle 13mm', { material: 'PTFE', absorbable: false, filament: 'mono' }],
  ['PGA 5-0 3/8 RC 13mm 70cm violet', { material: 'polyglycolic acid', usp: '5-0', threadLengthCm: 70 }],
  ['Resorbable suture 4-0 with needle', { absorbable: true, usp: '4-0' }, ['material', 'needleShape', 'needlePoint', 'needleLengthMm']],
  ['Non-absorbable suture 3-0', { absorbable: false }, ['material', 'needleShape']],
  ['Vicryl 4-0 FS-2 45cm', { usp: '4-0', threadLengthCm: 45 }, ['needleShape', 'needlePoint', 'needleLengthMm']],
  ['Polyglactin 910 suture 6-0 3/8 circle reverse cutting 11mm', { usp: '6-0', needleLengthMm: 11 }],
  ['Vicryl Rapide 4-0 3/8 RC 19mm', { material: 'polyglactin 910', needlePoint: 'reverse cutting' }],
  ['Prolene 4/0 3/8 circ rev cut 19 mm', { usp: '4-0', needlePoint: 'reverse cutting', needleLengthMm: 19 }],
  ['Polypropylene 6-0 3/8 taper 13mm', { material: 'polypropylene', needlePoint: 'taper point' }],
  ['Suture 3-0 (needle P-3)', { usp: '3-0' }, ['material', 'needleShape', 'needlePoint']],
  ['Nylon 5-0 3/8 circle reverse cutting 16mm 45cm', { material: 'nylon', filament: 'mono', needleLengthMm: 16 }],
  ['Monocryl 5-0 1/2 circle TP 13mm', { needlePoint: 'taper point', needleShape: '1/2 circle' }],
  ['Vicryl 5-0 3/8 RC 13mm undyed 45cm', { usp: '5-0', threadLengthCm: 45 }],
  ['Silk 4-0 3/8 reverse cutting 19mm', { material: 'silk', absorbable: false }],
  ['Cytoplast PTFE 3-0 1/2 circle 19mm', { material: 'PTFE', usp: '3-0' }],
]
type CompositeCase = [string, Record<string, unknown>, string[]?]
const COMPOSITES: CompositeCase[] = [
  ['Venus Diamond A2 compule 0.25g', { shade: 'A2', delivery: 'compule', netWeightG: 0.25 }],
  ['Venus Diamond OL syringe 4g', { shade: 'OL', delivery: 'syringe', netWeightG: 4 }],
  ['Gradia Direct A3 unitip', { shade: 'A3', delivery: 'compule' }],
  ['Universal composite A2 syringe 4g', { shade: 'A2', viscosity: 'universal', delivery: 'syringe' }],
  ['Flowable composite A1 syringe 2g', { shade: 'A1', viscosity: 'flowable', delivery: 'syringe' }],
  ['Packable composite B2 compules x20', { shade: 'B2', viscosity: 'packable', delivery: 'compule' }],
  ['Composite C3 capsule', { shade: 'C3', delivery: 'compule' }],
  ['Venus Pearl A3.5 PLT', { shade: 'A3.5', delivery: 'compule' }],
  ['Composite D3 unit-dose', { shade: 'D3', delivery: 'compule' }],
  ['Composite enamel A2', { shade: 'A2', opacity: 'enamel' }, ['delivery', 'viscosity']],
  ['Opaque dentine composite OA2 syringe', { shade: 'OA2', opacity: 'opaque', delivery: 'syringe' }],
  ['Flow composite BL syringe', { viscosity: 'flowable', delivery: 'syringe' }],
  ['Composite refill', {}, ['shade', 'viscosity', 'delivery']],
  ['Bulk flowable composite universal shade syringe', { viscosity: 'flowable', delivery: 'syringe' }, ['shade']],
  ['Gradia Direct XL compule', { shade: 'XL', delivery: 'compule' }],
  ['Venus Diamond Flow A2 syringe 1.8g', { shade: 'A2', viscosity: 'flowable', netWeightG: 1.8 }],
  ['Composite A4 universal compule 0.2 g', { shade: 'A4', viscosity: 'universal', netWeightG: 0.2 }],
  ['Venus Diamond incisal compule', { delivery: 'compule' }],
  ['Composite B1 tips', { shade: 'B1', delivery: 'compule' }],
  ['Composite shade A2 dentine syringe', { opacity: 'dentine', delivery: 'syringe' }],
]

describe('attribute parsers (42 descriptions)', () => {
  it('has at least 40 examples', () => expect(SUTURES.length + COMPOSITES.length).toBeGreaterThanOrEqual(40))
  it.each(SUTURES)('suture: %s', (desc, want, check = []) => {
    const r = parseSuture(desc)
    expect(r.attributes).toMatchObject(want)
    for (const k of check) expect(r.confidence[k], `${desc}: ${k}`).toBe('check')
  })
  it.each(COMPOSITES)('composite: %s', (desc, want, check = []) => {
    const r = parseComposite(desc)
    expect(r.attributes).toMatchObject(want)
    for (const k of check) expect(r.confidence[k], `${desc}: ${k}`).toBe('check')
  })
  it('a needle code is kept as text and never interpreted; VITA shades are "sure", others only "probably"', () => {
    expect(parseSuture('Vicryl 4-0 FS-2 45cm').keptAsText).toEqual({ needleCode: 'FS-2' })
    expect(parseComposite('Venus Diamond A2').confidence.shade).toBe('sure')
    expect(parseComposite('Venus Diamond OL').confidence.shade).toBe('probably')
  })
})
