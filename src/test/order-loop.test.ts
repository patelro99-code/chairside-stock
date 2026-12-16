// Milestone 4: the two-sided order loop between the practice and a portal supplier.

import { beforeEach, describe, expect, it } from 'vitest'
import type { PurchaseOrder } from '../lib/types'
import { db, useDatabase } from '../lib/db'
import { getSettings, PermissionError, setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { acceptPriceList, ConflictError, receiveGoods, respondToChanges, sendPO, setDraftLine, setNoSubstitute, submitPO } from '../lib/purchasing'
import {
  acknowledgeOrder, authoriseReturn, catalogue, dispatchWithAsn, listOrders, proposeChanges, proposePriceList, setItemStock, submitInvoice,
} from '../lib/supplierPortal'
import { planBasket } from '../lib/pricing'
import { stockConfirmed, STOCK_FRESH_MS } from '../lib/freshness'
import { isoDay } from '../lib/readiness'
import { createReturn } from '../lib/returns'
import { tickedSupplierIds } from '../lib/purchasing'

let n = 0
beforeEach(async () => { useDatabase(`ol-${n++}`); await seedDemo(true) })
const as = (id: string) => setCurrentUser(id)
const po = async (id: string) => (await db.pos.get(id))!

describe('two-sided order loop', () => {
  it('full loop: send, accept, swap over the limit, manager accepts, split shipment, book in both, invoice with lines matches', async () => {
    await as('u-nurse')
    let p = await setDraftLine('site-n', 'si-2-3', 56) // Northfield gloves S, £3.65 x 56
    expect(p.approvalRoute).toBe('auto')
    p = await submitPO(p.id)
    expect(p.status).toBe('approved')
    await as('u-pm')
    expect(await sendPO(p.id)).toMatchObject({ ok: true, channel: 'portal' })
    p = await po(p.id)
    expect(p).toMatchObject({ status: 'sent', supplierOrgId: 'org-nf' })
    expect(p.history.at(-1)!.note).toBe("Sent to Northfield's portal")
    expect((await db.emails.where('poId').equals(p.id).first())!.channel).toBe('portal')
    expect((await db.notifications.where('audience').equals('org:org-nf').toArray()).some((x) => x.poId === p.id && x.kind === 'new_order')).toBe(true)

    await as('su-nf-rep')
    expect((await listOrders()).find((o) => o.id === p.id)!.nextAction).toBe('accept')
    await expect(acknowledgeOrder(p.id, isoDay(2), p.version - 1)).rejects.toBeInstanceOf(ConflictError)
    p = await acknowledgeOrder(p.id, isoDay(2), p.version)
    expect(p).toMatchObject({ status: 'acknowledged', expectedBy: isoDay(2) })
    p = await proposeChanges(p.id, [{ kind: 'substitute', lineIndex: 0, proposed: { supplierItemId: 'si-1-7' }, reason: 'Size S out until January' }], p.version)
    expect(p.status).toBe('changes_proposed')
    const am = p.amendments![0]
    expect(am).toMatchObject({ status: 'pending', needs: ['manager'], proposed: { sku: 'NF-1007', unitPricePence: 399 } })

    await as('u-nurse')
    await expect(respondToChanges(p.id, [{ amendmentId: am.id, accept: true }], p.version)).rejects.toBeInstanceOf(PermissionError)
    await as('u-pm')
    p = await respondToChanges(p.id, [{ amendmentId: am.id, accept: true }], p.version)
    expect(p.status).toBe('acknowledged')
    expect(p.lines[0]).toMatchObject({ supplierItemId: 'si-1-7', productId: 'prod-1', unitPricePence: 399, packs: 56 })
    expect(p.subtotalPence).toBe(399 * 56)
    expect(p.approvalRoute).toBe('manager')
    expect(p.totalPence).toBeGreaterThan((await getSettings()).autoApproveUnderPence)

    await as('su-nf-rep')
    await dispatchWithAsn(p.id, { carrier: 'DPD', trackingRef: 'DPD1', trackingUrl: 'https://track.example.com/DPD1', expectedDate: isoDay(1), lines: [{ supplierItemId: 'si-1-7', units: 30 }] }, p.version)
    p = await po(p.id)
    expect(p.status).toBe('dispatched')
    await expect(dispatchWithAsn(p.id, { expectedDate: isoDay(2), lines: [{ supplierItemId: 'si-1-7', units: 27 }] })).rejects.toThrow(/more than is still outstanding/)
    await dispatchWithAsn(p.id, { expectedDate: isoDay(2), lines: [{ supplierItemId: 'si-1-7', units: 26 }] })
    expect((await po(p.id)).status).toBe('dispatched') // a further shipment leaves the status alone
    const asns = (await db.asns.where('poId').equals(p.id).toArray()).sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.lines[0].units - b.lines[0].units).reverse()

    await as('u-nurse')
    await receiveGoods(p.id, 'site-n-stock-c1-sh1', [{ productId: 'prod-1', units: asns[0].lines[0].units }], { asnId: asns[0].id })
    expect((await po(p.id)).status).toBe('part_received')
    await receiveGoods(p.id, 'site-n-stock-c1-sh1', [{ productId: 'prod-1', units: asns[1].lines[0].units }], { asnId: asns[1].id })
    expect((await po(p.id)).status).toBe('received')
    expect((await db.asns.where('poId').equals(p.id).toArray()).every((a) => a.status === 'received')).toBe(true)

    await as('su-nf-rep')
    const net = 399 * 56
    const inv = await submitInvoice(p.id, { number: 'NF-INV-1', lines: [{ supplierItemId: 'si-1-7', sku: 'NF-1007', packs: 56, unitPricePence: 399 }], netPence: net, vatPence: Math.round(net * 0.2), issuedAt: isoDay(0), dueAt: isoDay(30) })
    expect(inv.status).toBe('matched')
    expect((await db.invoices.get(inv.id))!.createdBy).toBe('su-nf-rep')
    // a line billed at a different price is caught line by line, even when the total is fudged to match
    const bad = await submitInvoice(p.id, { number: 'NF-INV-2', lines: [{ supplierItemId: 'si-1-7', sku: 'NF-1007', packs: 56, unitPricePence: 450 }], netPence: net, vatPence: Math.round(net * 0.2), issuedAt: isoDay(0), dueAt: isoDay(30) })
    expect(bad.status).toBe('mismatch')
  })

  it('a swap on an implant is refused by default; a component swap, once allowed, needs clinician and manager sign-off', async () => {
    await as('su-ax-rep')
    let p = await po('po-8')
    await expect(proposeChanges('po-8', [{ kind: 'substitute', lineIndex: 0, proposed: { supplierItemId: 'si-44-0' }, reason: 'Out of 10mm' }], p.version)).rejects.toThrow(/doesn't accept swaps for implants/)
    await expect(proposeChanges('po-8', [{ kind: 'substitute', lineIndex: 1, proposed: { supplierItemId: 'si-46-0' }, reason: 'Out of 4mm' }], p.version)).rejects.toThrow(/components/)
    await as('u-pm')
    await setNoSubstitute('acct-ax', ['implant', 'biomaterial'])
    await as('su-ax-rep')
    p = await proposeChanges('po-8', [{ kind: 'substitute', lineIndex: 1, proposed: { supplierItemId: 'si-46-0' }, reason: 'Out of 4mm' }], p.version)
    const am = p.amendments![0]
    expect(am.needs).toEqual(['clinician', 'manager'])
    await as('u-dentist')
    p = await respondToChanges('po-8', [{ amendmentId: am.id, accept: true }], p.version)
    expect(p.status).toBe('changes_proposed') // clinician signed, manager still to sign
    expect(p.amendments![0].signOffs.map((s) => s.role)).toEqual(['clinician'])
    await as('u-pm')
    p = await respondToChanges('po-8', [{ amendmentId: am.id, accept: true }], p.version)
    expect(p.status).toBe('acknowledged')
    expect(p.lines[1].supplierItemId).toBe('si-46-0')
  })

  it('a rejected swap keeps the original line', async () => {
    await as('su-nf-rep')
    let p = await proposeChanges('po-7', [{ kind: 'substitute', lineIndex: 1, proposed: { supplierItemId: 'si-12-4' }, reason: 'Gowns delayed' }], (await po('po-7')).version)
    await as('u-pm')
    p = await respondToChanges('po-7', [{ amendmentId: p.amendments![0].id, accept: false }], p.version)
    expect(p.status).toBe('acknowledged')
    expect(p.lines[1].supplierItemId).toBe((await po('po-7')).lines[1].supplierItemId)
    expect(p.lines[1].productId).toBe('prod-42')
  })

  it('a supplier from the other org can neither see nor act on the order', async () => {
    await as('su-ax-rep')
    expect((await listOrders()).map((o) => o.id)).toEqual(['po-8'])
    await expect(acknowledgeOrder('po-7', isoDay(2))).rejects.toBeInstanceOf(PermissionError)
    await expect(dispatchWithAsn('po-7', { expectedDate: isoDay(2), lines: [{ supplierItemId: 'si-4-3', units: 1 }] })).rejects.toBeInstanceOf(PermissionError)
    await expect(submitInvoice('po-7', { number: 'X', netPence: 1, vatPence: 0, issuedAt: isoDay(0), dueAt: isoDay(1) })).rejects.toBeInstanceOf(PermissionError)
    await expect(setItemStock('si-4-3', false)).rejects.toBeInstanceOf(PermissionError) // Northfield's item
    await as('u-nurse')
    const r = await createReturn('po-3', [{ productId: 'prod-9', units: 1, reason: 'damaged' }])
    await as('su-ax-rep')
    await expect(authoriseReturn(r.id, 'RMA')).rejects.toBeInstanceOf(PermissionError) // a Henry Schein return
    const views = await catalogue()
    expect(views.flatMap((v) => v.items).every((i) => i.sku.startsWith('AX-'))).toBe(true) // never another supplier's prices
    const view = (await listOrders())[0] as unknown as Record<string, unknown>
    for (const k of ['createdBy', 'approvalReasons', 'history', 'approvedBy']) expect(view[k]).toBeUndefined()
    expect(JSON.stringify(view)).not.toMatch(/u-(nurse|pm|owner|dentist)/)
  })

  it('dispatch is refused while changes are pending', async () => {
    await as('su-nf-rep')
    let p: PurchaseOrder = await acknowledgeOrder('po-7', isoDay(2))
    p = await proposeChanges('po-7', [{ kind: 'backorder', lineIndex: 0, proposed: { eta: isoDay(10) }, reason: 'Bibs back in stock next week' }], p.version)
    await expect(dispatchWithAsn('po-7', { expectedDate: isoDay(2), lines: [{ supplierItemId: p.lines[1].supplierItemId, units: 3 }] })).rejects.toThrow(/still deciding/)
  })

  it('an ASN without a lot (or with a past expiry, or an http link) for a batch-tracked product is refused', async () => {
    await as('su-ax-rep')
    const p = await acknowledgeOrder('po-8', isoDay(3))
    const implant = p.lines[0].supplierItemId
    await expect(dispatchWithAsn('po-8', { expectedDate: isoDay(3), lines: [{ supplierItemId: implant, units: 2 }] })).rejects.toThrow(/lot/)
    await expect(dispatchWithAsn('po-8', { expectedDate: isoDay(3), lines: [{ supplierItemId: implant, units: 2, lot: 'AX1', expiry: '2020-01-01' }] })).rejects.toThrow(/expired/)
    await expect(dispatchWithAsn('po-8', { trackingUrl: 'http://x.example.com', expectedDate: isoDay(3), lines: [{ supplierItemId: implant, units: 2, lot: 'AX1', expiry: '2030-01-01' }] })).rejects.toThrow(/https/)
    await expect(dispatchWithAsn('po-8', { expectedDate: isoDay(3), lines: [{ supplierItemId: implant, units: 2, lot: 'AX1', expiry: '2030-01-01', gtin: '05099000000017' }] })).rejects.toThrow(/check digit/)
    const ok = await dispatchWithAsn('po-8', { expectedDate: isoDay(3), lines: [{ supplierItemId: implant, units: 2, lot: 'AX1', expiry: '2030-01-01' }] })
    expect(ok.po.status).toBe('dispatched')
  })

  it('out of stock at the supplier changes the next planBasket() choice; stock older than 48 hours is not confirmed', async () => {
    const plan = async () => planBasket({ needs: [{ productId: 'prod-4', units: 2 }], items: await db.supplierItems.toArray(), suppliers: await db.suppliers.toArray(), ticked: await tickedSupplierIds(), strategy: 'best_value' })
    expect((await plan()).bySupplier[0].supplierId).toBe('sup-nf') // Northfield bibs are cheapest
    await as('su-nf-rep')
    await setItemStock('si-4-3', false, 5)
    expect((await plan()).bySupplier[0].supplierId).not.toBe('sup-nf')
    const it = (await db.supplierItems.get('si-4-3'))!
    const acct = (await db.supplierAccounts.get('acct-nf'))!
    expect(stockConfirmed(it, acct)).toBe(true)
    expect(stockConfirmed(it, acct, Date.parse(it.stockUpdatedAt!) + STOCK_FRESH_MS + 1)).toBe(false)
    expect(stockConfirmed({}, (await db.supplierAccounts.get('acct-hs'))!)).toBe(true) // not a portal supplier
  })

  it('a price list changes nothing until the practice accepts it; approved orders keep their prices', async () => {
    await as('su-nf-rep')
    const before = (await po('po-7')).lines[0].unitPricePence
    const bibsSku = (await db.supplierItems.get('si-4-3'))!.sku
    const r = await proposePriceList(`sku,name,pack,price\n${bibsSku},Patient bibs,1,12.50\nNF-9999,New thing,1,1.00`, isoDay(0))
    expect((await db.supplierItems.get('si-4-3'))!.pricePence).toBe(1150)
    await as('u-nurse')
    await expect(acceptPriceList(r.id)).rejects.toBeInstanceOf(PermissionError)
    await as('u-pm')
    const res = await acceptPriceList(r.id)
    expect(res).toEqual({ changed: 1, skipped: ['NF-9999'] })
    expect((await db.supplierItems.get('si-4-3'))!.pricePence).toBe(1250)
    expect((await po('po-7')).lines[0].unitPricePence).toBe(before)
  })
})
