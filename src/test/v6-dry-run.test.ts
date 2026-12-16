// v6 milestone 9: dry run on a synthetic 5,000-line distributor file, through the same path the import wizard uses
// (record > stage > match), against the seeded demo catalogue. Reports match numbers and time.
// Set DRY_RUN_OUT=<folder> to also write the file and the report there (used for the write-up and the screenshot).

import { describe, expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { parseInChunks } from '../lib/catalogueImport'
import { matchImport, stageRows, startImport } from '../lib/catalogueRepo'
import { makeDistributorFile } from '../lib/syntheticFile'

describe('dry run: 5,000-line synthetic distributor file', () => {
  it('parses, stages and matches it, finds every planted fault, and merges nothing', async () => {
    useDatabase('v6-dry-run')
    await seedDemo(true)
    await setCurrentUser('u-pm')
    const [products, items, manufacturers] = await Promise.all([db.products.toArray(), db.supplierItems.toArray(), db.manufacturers.toArray()])
    const { text, plan } = makeDistributorFile({ products, items, manufacturers }, 'sup-nf', 5000)
    const productsBefore = products.length

    const t0 = performance.now()
    const imp = await startImport({ dataSourceId: 'ds-demo-nf', supplierId: 'sup-nf', fileName: 'synthetic-distributor-5000.csv', format: 'supplier_file' })
    const parsed = await parseInChunks(text)
    const t1 = performance.now()
    await stageRows(imp.id, parsed.rows, parsed.errors)
    const t2 = performance.now()
    const matched = await matchImport(imp.id)
    const t3 = performance.now()

    const report = matched.report!
    const seconds = { parse: (t1 - t0) / 1000, stage: (t2 - t1) / 1000, match: (t3 - t2) / 1000, total: (t3 - t0) / 1000 }
    const suggestions = await db.matchSuggestions.where('status').equals('open').toArray()
    const byKind = suggestions.filter((s) => s.importId === imp.id).reduce<Record<string, number>>((a, s) => ({ ...a, [s.kind]: (a[s.kind] ?? 0) + 1 }), {})
    const out = { plan, report, seconds, suggestionsByKind: byKind, parseErrors: parsed.errors.slice(0, 5) }
    console.log(JSON.stringify(out, null, 2))
    if (process.env.DRY_RUN_OUT) {
      mkdirSync(process.env.DRY_RUN_OUT, { recursive: true })
      writeFileSync(join(process.env.DRY_RUN_OUT, 'synthetic-distributor-5000.csv'), text)
      writeFileSync(join(process.env.DRY_RUN_OUT, 'dry-run-report.json'), JSON.stringify(out, null, 2))
    }

    // every line accounted for
    expect(parsed.rows.length + parsed.errors.length).toBe(5000)
    const sum = report.exact + report.packOf + report.skuHistory + report.suggested + report.new + report.conflicts
    expect(sum).toBe(parsed.rows.length)
    // every planted fault is caught, none silently fixed
    expect(report.errors).toBe(plan.faults.badCheckDigit)
    expect(parsed.errors.every((e) => /check digit/i.test(e.message))).toBe(true)
    expect(byKind.conflict_pack ?? 0).toBeGreaterThanOrEqual(plan.faults.wrongPackSize)
    expect(byKind.conflict_price ?? 0).toBeGreaterThanOrEqual(plan.faults.wrongPrice)
    expect(byKind.conflict_gtin ?? 0).toBeGreaterThanOrEqual(plan.faults.duplicateGtinTwoCodes + plan.faults.duplicateSameCode)
    // case-level GTINs with no level stated go to pack_of (known GTIN) and are never attached at the wrong level
    expect(report.packOf).toBeGreaterThanOrEqual(plan.known.caseNoLevel)
    // C7: matching suggests, it never merges or creates products
    expect(await db.products.count()).toBe(productsBefore)
    // fast enough for a phone: well under a minute for 5,000 lines in a test runner
    expect(seconds.total).toBeLessThan(60)
  }, 120_000)
})
