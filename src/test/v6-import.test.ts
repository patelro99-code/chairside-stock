// v6 milestone 2: importers. Pure parsing, the import state machine, C1 (no scraping) and C2 (approved sources only).

import { beforeEach, describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser, PermissionError } from '../lib/repo'
import { gtinCheckDigit } from '../lib/gs1'
import { parseCatalogueCsv } from '../lib/adapters'
import {
  detectDelimiter, eudamedRegistry, gs1UkGtinCheck, guessMapping, NOT_SET_UP, parseCatalogueFile, parseGudid, parseInChunks, parseInvoiceLines, parsePrice, splitDelimited, unitsFromPackText,
} from '../lib/catalogueImport'
import {
  applyImport, applyInvoiceLines, approveDataSource, createDataSource, mappingFits, mappingTemplateFor, matchImport, reviewImport, saveMappingTemplate, stageRows, startImport, WAITING_FOR_SOURCE,
} from '../lib/catalogueRepo'
import { assertTransition, IMPORT_FLOW, TransitionError } from '../lib/machine'
import { proposePriceList } from '../lib/supplierPortal'
import { acceptPriceList } from '../lib/purchasing'
import { isoDay } from '../lib/readiness'

const g13 = (n: number) => { const b = `509900${String(n).padStart(6, '0')}`; return `${b}${gtinCheckDigit(b)}` }

let n = 0
beforeEach(async () => { useDatabase(`v6i-${n++}`); await seedDemo(true) })

describe('parseCatalogueCsv is unchanged', () => {
  it('keeps its signature and behaviour', () => {
    const r = parseCatalogueCsv('Product Code,Description,EAN,Pack Qty,Price\nGL-1,"Gloves, M",5012345678900,1,£3.99\n,,,,\nX,,,1,abc')
    expect(r.rows).toEqual([{ sku: 'GL-1', name: 'Gloves, M', gtin: '5012345678900', packQty: 1, pricePence: 399, productUrl: undefined }])
    expect(r.errors).toHaveLength(1)
  })
})

describe('the richer parser', () => {
  it('detects comma, tab and pipe, with quotes, a BOM and Windows line ends', () => {
    expect(detectDelimiter('a,b,c\n1,2,3')).toBe(',')
    expect(detectDelimiter('a\tb\tc')).toBe('\t')
    expect(detectDelimiter('a|b|c')).toBe('|')
    expect(detectDelimiter('"a,1"|b|c')).toBe('|')
    const text = '﻿Supplier code\tDescription\tPrice ex VAT\r\nAB-1\t"Gloves\tM, ""blue"""\t£1,234.50\r\n\r\nAB-2\tBibs\t3.5\r\n'
    const r = parseCatalogueFile(text)
    expect(r.delimiter).toBe('\t')
    expect(r.headers[0]).toBe('Supplier code')
    expect(r.rows.map((x) => [x.sku, x.description, x.pricePence])).toEqual([['AB-1', 'Gloves\tM, "blue"', 123450], ['AB-2', 'Bibs', 350]])
    expect(splitDelimited('a|"b|c"|d', '|')).toEqual([['a', 'b|c', 'd']])
  })

  it('reads prices as pounds, or as pence when the header says so', () => {
    expect(parsePrice('£1,234.50')).toBe(123450)
    expect(parsePrice('1234.5')).toBe(123450)
    expect(parsePrice('12')).toBe(1200)
    expect(parsePrice('399', true)).toBe(399)
    expect(parsePrice('abc')).toBeUndefined()
    expect(parsePrice('1.2.3')).toBeUndefined()
    const r = parseCatalogueFile('sku,description,price (pence)\nX1,Thing,399')
    expect(r.pricesInPence).toBe(true)
    expect(r.rows[0].pricePence).toBe(399)
  })

  it('checks every GTIN: a wrong check digit is an error, never fixed; good ones become GTIN-14', () => {
    const good = g13(42)
    const bad = good.slice(0, -1) + ((Number(good.slice(-1)) + 1) % 10)
    const r = parseCatalogueFile(`code,description,ean,price\nA,One,${good},1\nB,Two,${bad},1\nC,Three,12345,1`)
    expect(r.rows.map((x) => [x.sku, x.gtin])).toEqual([['A', `0${good}`]])
    expect(r.errors.map((e) => e.rowNo)).toEqual([3, 4])
    expect(r.errors[0].message).toMatch(/check digit/)
  })

  it('maps richer columns: manufacturer, brand, REF, GTIN level, units per pack, list price, VAT', () => {
    const head = 'Supplier Code|Description|Manufacturer|Brand|Manufacturer REF|GTIN|GTIN level|Pack|Units per pack|Price ex VAT|List price|VAT rate|Image URL'
    const r = parseCatalogueFile(`${head}\nNF-1|Vicryl 4-0|Ethicon|Vicryl|DEMO-VIC-1|${g13(7)}|box|Box of 12|12|45.00|60.00|20%|https://example.com/x.png`)
    expect(r.errors).toEqual([])
    expect(r.rows[0]).toMatchObject({ sku: 'NF-1', manufacturer: 'Ethicon', brand: 'Vicryl', ref: 'DEMO-VIC-1', gtinLevel: 'pack', packDescription: 'Box of 12', unitsPerPack: 12, pricePence: 4500, listPricePence: 6000, vatRate: 0.2, imageUrl: 'https://example.com/x.png' })
    expect(unitsFromPackText('Case of 200 (10 x 20)')).toBe(200)
    expect(unitsFromPackText('Pack 50')).toBe(50)
    expect(unitsFromPackText('assorted')).toBeUndefined()
    expect(guessMapping(['Unit Price ex VAT', 'VAT', 'Item Code'])).toMatchObject({ price: 0, vatRate: 1, sku: 2 })
  })

  it('50,000 synthetic rows parse in chunks with progress and stage without freezing (under the set time)', async () => {
    const lines = ['Supplier code,Description,EAN,Units per pack,Price']
    for (let i = 0; i < 50000; i++) lines.push(`S${i},Synthetic item ${i},${g13(300000 + i)},${(i % 5) + 1},${(i % 97) + 1}.25`)
    const text = lines.join('\n')
    const progress: number[] = []
    const t0 = performance.now()
    const r = await parseInChunks(text, { chunk: 5000, onProgress: (d) => progress.push(d) })
    const parseMs = performance.now() - t0
    expect(r.rows).toHaveLength(50000)
    expect(progress.length).toBe(10)
    await setCurrentUser('u-pm')
    const imp = await startImport({ dataSourceId: 'ds-demo-nf', supplierId: 'sup-nf', fileName: 'big.csv', format: 'supplier_file' })
    const outboxBefore = await db.outbox.count()
    await stageRows(imp.id, r.rows, r.errors)
    const matched = await matchImport(imp.id)
    const totalMs = performance.now() - t0
    expect(await db.catalogueEntries.where('importId').equals(imp.id).count()).toBe(50000)
    expect(matched.report!.new).toBe(50000)
    expect(await db.outbox.count() - outboxBefore).toBeLessThan(20) // staged rows never flood the outbox
    expect(parseMs).toBeLessThan(10000)
    expect(totalMs).toBeLessThan(30000) // the set time in the test environment (fake IndexedDB); about 6 s measured, see the write-up
  }, 180000)
})

describe('import flow and C2', () => {
  it('the state machine refuses illegal jumps', () => {
    expect(() => assertTransition(IMPORT_FLOW, 'uploaded', 'applied')).toThrow(TransitionError)
    expect(() => assertTransition(IMPORT_FLOW, 'matched', 'applied')).toThrow(TransitionError)
    expect(() => assertTransition(IMPORT_FLOW, 'reviewed', 'applied')).not.toThrow()
    expect(() => assertTransition(IMPORT_FLOW, 'applied', 'discarded')).toThrow(TransitionError)
  })

  it('an unapproved source can be parsed and previewed but never applied; an owner approves; real sources need Rohit', async () => {
    await setCurrentUser('u-pm')
    const src = await createDataSource({ kind: 'supplier_file', name: 'Northfield file (demo, new)', owner: 'Northfield (demo)', supplierId: 'sup-nf', permission: 'Email 3 Jan (demo)', permittedUses: ['Load into our stock software'] })
    expect(src.status).toBe('waiting_approval')
    const imp = await startImport({ dataSourceId: src.id, supplierId: 'sup-nf', fileName: 'nf.csv', format: 'supplier_file' })
    const p = parseCatalogueFile('code,description,price\nNF-X1,New widget,2.00')
    await stageRows(imp.id, p.rows, p.errors)
    await matchImport(imp.id)
    await reviewImport(imp.id, [`${imp.id}:2`])
    await expect(applyImport(imp.id)).rejects.toThrow(WAITING_FOR_SOURCE)
    await expect(approveDataSource(src.id)).rejects.toBeInstanceOf(PermissionError) // managers cannot approve
    await setCurrentUser('u-owner')
    await expect(approveDataSource('ds-real-hs')).rejects.toThrow(/Rohit/)
    expect((await db.dataSources.get('ds-real-hs'))!.status).toBe('waiting_for_rohit')
    await approveDataSource(src.id)
    await setCurrentUser('u-pm')
    const done = await applyImport(imp.id)
    expect(done).toMatchObject({ offers: 1, created: 1 })
    const si = (await db.supplierItems.where('sku').equals('NF-X1').first())!
    expect(si).toMatchObject({ priceSource: 'supplier_file', priceSourceId: imp.id, pricePence: 200 })
    expect((await db.products.get(si.productId))!.draft).toBe(true)
  })

  it('a saved column mapping is reused for the next file from the same supplier and source', async () => {
    await setCurrentUser('u-pm')
    const headers = ['Art', 'Text', 'Cost']
    expect(guessMapping(headers).sku).toBeUndefined() // the guess cannot know "Art" is the code
    await saveMappingTemplate({ supplierId: 'sup-nf', dataSourceId: 'ds-demo-nf', headers, mapping: { sku: 0, description: 1, price: 2 }, delimiter: ',' })
    const t = (await mappingTemplateFor('sup-nf', 'ds-demo-nf'))!
    expect(mappingFits(t, ['art', ' Text', 'COST'])).toBe(true)
    expect(mappingFits(t, ['Art', 'Text'])).toBe(false)
    const r = parseCatalogueFile('Art,Text,Cost\nQ-1,Thing,4.20', { mapping: t.mapping })
    expect(r.rows[0]).toMatchObject({ sku: 'Q-1', description: 'Thing', pricePence: 420 })
    expect(await mappingTemplateFor('sup-ax', 'ds-demo-nf')).toBeUndefined()
  })

  it('invoice lines set "last price paid" from the practice\'s own invoices', async () => {
    await setCurrentUser('u-pm')
    const sku = (await db.supplierItems.where('supplierId').equals('sup-nf').first())!.sku
    const r = parseInvoiceLines(`Supplier code,Description,Qty,Unit price,Date\n${sku},x,2,3.10,2026-11-01\n${sku},x,1,3.40,15/11/2026\nZZ,,1,1,2026-11-02\nbad,,1,,`)
    expect(r.rows).toHaveLength(3)
    expect(r.errors).toHaveLength(1)
    const out = await applyInvoiceLines('sup-nf', `Supplier code,Description,Qty,Unit price,Date\n${sku},x,2,3.10,2026-11-01\n${sku},x,1,3.40,15/11/2026\nZZ,,1,1,2026-11-02`)
    expect(out).toMatchObject({ updated: 1, unknown: ['ZZ'] })
    expect((await db.supplierItems.where('sku').equals(sku).first())).toMatchObject({ lastPaidPence: 340, lastPaidAt: '2026-11-15' })
  })

  it('portal price lists carry REF, GTIN and pack; accepting one records the portal as the price source', async () => {
    const item = (await db.supplierItems.where('supplierId').equals('sup-nf').toArray()).find((i) => i.id.startsWith('si-v6-'))!
    await setCurrentUser('su-nf-admin')
    const r = await proposePriceList(`sku,name,pack,price,manufacturer_ref,gtin,units_per_pack\n${item.sku},x,${item.packQty},50.00,DEMO-NEW-1,${g13(55)},${item.packQty}`, isoDay(0))
    const prop = (await db.priceProposals.get(r.id))!
    expect(prop.rows[0]).toMatchObject({ sku: item.sku, pricePence: 5000, ref: 'DEMO-NEW-1', gtin14: `0${g13(55)}`, unitsPerPack: item.packQty })
    await expect(proposePriceList(`sku,name,pack,price,gtin\n${item.sku},x,1,1.00,5099000000013`, isoDay(0))).rejects.toThrow(/check digit/)
    await setCurrentUser('u-pm')
    await acceptPriceList(r.id)
    expect(await db.supplierItems.get(item.id)).toMatchObject({ pricePence: 5000, priceSource: 'portal', priceSourceId: r.id, manufacturerRef: 'DEMO-NEW-1' })
  })
})

describe('public device data (AccessGUDID format, hand-written fixtures only)', () => {
  const dev = readFileSync(join(__dirname, 'fixtures/gudid-device.txt'), 'utf8')
  const ids = readFileSync(join(__dirname, 'fixtures/gudid-identifiers.txt'), 'utf8')

  it('maps REF, brand and pack levels, and never keeps D-U-N-S or GMDN fields', () => {
    const r = parseGudid(dev, ids)
    expect(r.dropped).toEqual(['dunsNumber', 'gmdnPTName', 'gmdnPTDefinition'])
    expect(r.errors).toHaveLength(1) // the bad check digit row
    const suture = r.rows.filter((x) => x.ref === 'DEMO-SUT-4019')
    expect(suture.map((x) => [x.gtinLevel, x.unitsPerPack])).toEqual([['each', 1], ['pack', 12], ['case', 36]])
    expect(suture[0]).toMatchObject({ brand: 'DemoSuture', manufacturer: 'Demo Devices Inc. (fictional)', usRecord: true })
    const json = JSON.stringify(r.rows)
    expect(json).not.toMatch(/duns|gmdn|000000000|GMDN/i)
    expect(r.rows.find((x) => x.ref === 'DEMO.FLW-A2')!.description).toBe('Flowable composite A2, syringe 2g')
  })

  it('the GUDID source keeps the NLM attribution and the US-record warning', async () => {
    const s = (await db.dataSources.get('ds-real-gudid'))!
    expect(s.attribution).toMatch(/National Library of Medicine/)
    expect(s.notes).toMatch(/US records/)
    expect(s.status).toBe('waiting_for_rohit')
  })

  it('GS1 UK and EUDAMED adapters refuse until Rohit agrees', async () => {
    await expect(gs1UkGtinCheck.check('05099000000017')).rejects.toThrow(NOT_SET_UP)
    await expect(eudamedRegistry.lookup('x')).rejects.toThrow(NOT_SET_UP)
  })
})

describe('C1: no code path fetches a supplier or manufacturer web page', () => {
  const files: string[] = []
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== 'test') walk(p) } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(f)) files.push(p) } }
  walk(join(__dirname, '..'))
  walk(join(__dirname, '../../api'))
  walk(join(__dirname, '../../scripts'))

  it('no fetch, XHR or import of a supplier or manufacturer domain anywhere in the source', () => {
    const domains = /henryschein|kentexpress|wrightdental|ddgroup|dentalsky|denkauk|straumann|nobelbiocare|dentsplysirona|osstem|optident|trycare|vsdent|kulzer|gc\.dental|gcaustralasia|ethicon|jnj|septodont|accessgudid|fda\.gov|eudamed|gs1uk|gs1\.org/i
    const offenders: string[] = []
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      for (const m of src.matchAll(/(?:fetch|XMLHttpRequest|axios|\.get)\s*\(\s*[`'"]([^`'"]+)/g)) if (domains.test(m[1])) offenders.push(`${f}: ${m[1]}`)
      if (/fetch\s*\([^)]*(?:website|searchUrlTemplate|productUrl)/.test(src)) offenders.push(`${f}: fetch of a supplier URL field`)
    }
    expect(files.length).toBeGreaterThan(50)
    expect(offenders).toEqual([])
  })
})
