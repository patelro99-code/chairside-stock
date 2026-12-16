// Milestone 5: booking in from a shipping notice. The ASN pre-fills, but never replaces scanning for batch items.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { receiveGoods } from '../lib/purchasing'
import { acknowledgeOrder, dispatchWithAsn } from '../lib/supplierPortal'
import { isoDay } from '../lib/readiness'
import {
  applyScan, bookUnits, buildAsnPlan, confirmLot, confirmWithoutScan, lotMismatches, matchEverything, modeFor, rowReady, toReceiveInput,
} from '../lib/asnReceive'
import type { AdvanceShipNotice, Product } from '../lib/types'

let n = 0
beforeEach(async () => { useDatabase(`asn-${n++}`); await seedDemo(true) })

const products = async () => new Map<string, Product>((await db.products.toArray()).map((p) => [p.id, p]))

/** Apex (site-s): 2 implants, 2 healing caps, 1 bone graft, all batch tracked. */
async function apexShipment(): Promise<AdvanceShipNotice> {
  await setCurrentUser('su-ax-rep')
  await acknowledgeOrder('po-8', isoDay(2))
  const { asn } = await dispatchWithAsn('po-8', {
    carrier: 'DPD', trackingRef: 'DPD123', trackingUrl: 'https://track.example.com/DPD123', expectedDate: isoDay(2),
    lines: [
      { supplierItemId: 'si-43-0', units: 2, lot: 'IMP-A1', expiry: '2031-06-30' },
      { supplierItemId: 'si-45-0', units: 2, lot: 'CAP-B2', expiry: '2030-01-31' },
      { supplierItemId: 'si-47-0', units: 1, lot: 'BONE-C3', expiry: '2028-03-31' },
    ],
  })
  return asn
}

describe('goods-in from an ASN', () => {
  it('implants, components and biomaterials are scanned unit by unit; other batch items once per lot; the rest is "everything matches"', async () => {
    const p = await products()
    expect(modeFor(p.get('prod-43'))).toBe('each')
    expect(modeFor(p.get('prod-47'))).toBe('each') // biomaterial
    expect(modeFor({ trackBatch: true, category: 'medicine' })).toBe('lot')
    expect(modeFor({ trackBatch: false, category: 'consumable' })).toBe('match')
  })

  it('an implant line cannot be confirmed without one scan per unit', async () => {
    const asn = await apexShipment()
    let rows = buildAsnPlan(asn, await products())
    const implant = rows.find((r) => r.productId === 'prod-43')!
    expect(() => confirmWithoutScan(rows, 'prod-43')).toThrow(/Scan every/)
    rows = matchEverything(rows) // never books batch lines
    expect(rowReady(rows.find((r) => r.productId === 'prod-43')!)).toBe(false)
    expect(bookUnits(rows.find((r) => r.productId === 'prod-43')!)).toBe(0)
    rows = applyScan(rows, { productId: 'prod-43', lot: 'IMP-A1', expiry: '2031-06-30' }).rows
    expect(rowReady(rows.find((r) => r.productId === 'prod-43')!)).toBe(false) // 1 of 2
    rows = applyScan(rows, { productId: 'prod-43', lot: 'IMP-A1', expiry: '2031-06-30' }).rows
    expect(rowReady(rows.find((r) => r.productId === 'prod-43')!)).toBe(true)
    expect(implant.expected).toBe(2)
    expect(applyScan(rows, { productId: 'prod-43' }).outcome).toBe('no_lot')
  })

  it('"Everything matches the box" books the full quantity for a non-batch line', async () => {
    const asn: AdvanceShipNotice = {
      id: 'asn-x', poId: 'po-7', supplierOrgId: 'org-nf', expectedDate: isoDay(1), status: 'in_transit', sentAt: new Date().toISOString(), sentBy: 'su-nf-rep',
      lines: [{ productId: 'prod-4', supplierItemId: 'si-4-3', sku: 'NF-1024', units: 200 }],
    }
    const rows = matchEverything(buildAsnPlan(asn, await products()))
    expect(rows[0].mode).toBe('match')
    expect(rowReady(rows[0])).toBe(true)
    expect(toReceiveInput(rows, () => 'shelf-1')).toEqual([{ productId: 'prod-4', units: 200, locationId: 'shelf-1' }])
  })

  it('a lot not on the ASN is kept as scanned and recorded as asn_mismatch on booking', async () => {
    const asn = await apexShipment()
    let rows = buildAsnPlan(asn, await products())
    rows = applyScan(rows, { productId: 'prod-43', lot: 'IMP-A1', expiry: '2031-06-30' }).rows
    const odd = applyScan(rows, { productId: 'prod-43', lot: 'IMP-ZZ9', expiry: '2031-07-31' })
    expect(odd.outcome).toBe('lot_not_on_asn')
    rows = odd.rows
    rows = applyScan(rows, { productId: 'prod-45', lot: 'CAP-B2', expiry: '2030-01-31' }).rows
    rows = applyScan(rows, { productId: 'prod-45', lot: 'CAP-B2', expiry: '2030-01-31' }).rows
    rows = applyScan(rows, { productId: 'prod-47', lot: 'BONE-C3', expiry: '2028-03-31' }).rows
    expect(lotMismatches(rows)).toEqual([{ productId: 'prod-43', name: expect.stringContaining('Apex'), lot: 'IMP-ZZ9' }])
    expect(rows.every(rowReady)).toBe(true)
    await setCurrentUser('u-pm')
    const store = (await db.locations.filter((l) => !!l.store && l.parentId === 'site-s').first())!
    const receipt = await receiveGoods('po-8', store.id, toReceiveInput(rows, () => store.id), { asnId: asn.id })
    const bad = receipt.lines.find((l) => l.lot === 'IMP-ZZ9')!
    expect(bad.discrepancy).toBe('asn_mismatch')
    expect(receipt.lines.find((l) => l.lot === 'IMP-A1')!.discrepancy).toBeUndefined()
    expect((await db.asns.get(asn.id))!.status).toBe('received')
  })

  it('other batch items: one scan per lot, then confirm the count', () => {
    const asn: AdvanceShipNotice = {
      id: 'asn-y', poId: 'po-1', supplierOrgId: 'org-nf', expectedDate: isoDay(1), status: 'in_transit', sentAt: new Date().toISOString(), sentBy: 'x',
      lines: [{ productId: 'lido', supplierItemId: 'si-l', sku: 'L', units: 50, lot: 'L1', expiry: '2028-01-31' }],
    }
    let rows = buildAsnPlan(asn, new Map([['lido', { id: 'lido', name: 'Lidocaine', trackBatch: true, category: 'medicine' } as Product]]))
    expect(rows[0].mode).toBe('lot')
    const first = applyScan(rows, { productId: 'lido', lot: 'L1' })
    expect(first.outcome).toBe('confirm_count')
    expect(applyScan(first.rows, { productId: 'lido', lot: 'L1' }).outcome).toBe('already_scanned')
    rows = first.rows
    expect(rowReady(rows[0])).toBe(false)
    rows = confirmLot(rows, 'lido', 'L1', 50)
    expect(rowReady(rows[0])).toBe(true)
    expect(toReceiveInput(rows, () => undefined)).toEqual([{ productId: 'lido', units: 50, lot: 'L1', expiry: '2028-01-31', locationId: undefined }])
  })
})
