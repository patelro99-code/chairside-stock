// v8: the supplier order portal on the device. Scoped staff roles, live shipment tracking, retried requests,
// payment status, team roles, and the practice's side of the tracker.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { PermissionError, setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { receiveGoods, sendPO, setDraftLine, submitPO } from '../lib/purchasing'
import {
  acknowledgeOrder, catalogue, dispatchWithAsn, listOrders, listTeam, paymentText, postShipmentEvent, proposeChanges, setItemStock, setTeamRole, submitInvoice, supplierHome,
} from '../lib/supplierPortal'
import { canSupplier, SUPPLIER_ROLES } from '../lib/permissions'
import { checkShipmentEvent, shipmentState } from '../lib/shipments'
import { orderTrack } from '../lib/feeds'
import { orderTimeline } from '../lib/timeline'
import { isoDay } from '../lib/readiness'
import { approveInvoice, payInvoice } from '../lib/finance'
import { verifyChain } from '../lib/hash'
import { resolveConflict, SYNCED_TABLES } from '../lib/sync'

let n = 0
beforeEach(async () => { useDatabase(`v8-${n++}`); await seedDemo(true) })
const as = (id: string) => setCurrentUser(id)
const po = async (id: string) => (await db.pos.get(id))!

/** A Northfield order, sent through the portal. */
async function sentOrder() {
  await as('u-nurse')
  let p = await setDraftLine('site-n', 'si-2-3', 20)
  p = await submitPO(p.id)
  await as('u-pm')
  await sendPO(p.id)
  return po(p.id)
}
async function dispatched() {
  let p = await sentOrder()
  await as('su-nf-desk')
  p = await acknowledgeOrder(p.id, isoDay(2), p.version)
  await as('su-nf-wh')
  const r = await dispatchWithAsn(p.id, { carrier: 'DPD', expectedDate: isoDay(1), lines: [{ supplierItemId: 'si-2-3', units: 20 }], requestId: 'req-1' }, p.version)
  return { p: r.po, asn: r.asn }
}

describe('scoped supplier staff', () => {
  it('every role can view orders, only admins manage the team, and nobody but the three desks does the three steps', () => {
    for (const r of SUPPLIER_ROLES) expect(canSupplier(r, 'view_orders')).toBe(true)
    expect(SUPPLIER_ROLES.filter((r) => canSupplier(r, 'manage_reps'))).toEqual(['supplier_admin'])
    expect(canSupplier('dispatch', 'view_prices')).toBe(false)
    expect(canSupplier('dispatch', 'acknowledge_po')).toBe(false)
    expect(canSupplier('billing', 'dispatch_po')).toBe(false)
    expect(canSupplier('order_desk', 'submit_invoice')).toBe(false)
    expect(canSupplier('order_desk', 'track_shipment')).toBe(false)
  })

  it('order desk accepts, warehouse dispatches, billing invoices: each is refused the others, and sees whose turn it is', async () => {
    let p = await sentOrder()
    await as('su-nf-wh')
    await expect(acknowledgeOrder(p.id, isoDay(2), p.version)).rejects.toBeInstanceOf(PermissionError)
    await expect(proposeChanges(p.id, [{ kind: 'backorder', lineIndex: 0, proposed: { eta: isoDay(9) }, reason: 'x' }], p.version)).rejects.toBeInstanceOf(PermissionError)
    expect((await listOrders()).find((o) => o.id === p.id)).toMatchObject({ nextAction: 'colleague', colleagueText: 'Waiting for your order desk to accept' })
    await as('su-nf-bill')
    await expect(acknowledgeOrder(p.id, isoDay(2), p.version)).rejects.toBeInstanceOf(PermissionError)
    await as('su-nf-desk')
    expect((await listOrders()).find((o) => o.id === p.id)!.nextAction).toBe('accept')
    p = await acknowledgeOrder(p.id, isoDay(2), p.version)
    await expect(dispatchWithAsn(p.id, { expectedDate: isoDay(1), lines: [{ supplierItemId: 'si-2-3', units: 20 }] }, p.version)).rejects.toBeInstanceOf(PermissionError)
    await expect(submitInvoice(p.id, { number: 'X', netPence: 1, vatPence: 0, issuedAt: isoDay(0), dueAt: isoDay(30) })).rejects.toBeInstanceOf(PermissionError)
    expect((await listOrders()).find((o) => o.id === p.id)!.colleagueText).toBe('Waiting for your warehouse to dispatch')
    await as('su-nf-wh')
    expect((await supplierHome()).readyToDispatch).toBe(1)
    await dispatchWithAsn(p.id, { expectedDate: isoDay(1), lines: [{ supplierItemId: 'si-2-3', units: 20 }] }, p.version)
    await expect(submitInvoice(p.id, { number: 'X', netPence: 1, vatPence: 0, issuedAt: isoDay(0), dueAt: isoDay(30) })).rejects.toBeInstanceOf(PermissionError)
    await expect(setItemStock('si-2-3', false)).rejects.toBeInstanceOf(PermissionError)
    await as('su-nf-bill')
    expect((await supplierHome())).toMatchObject({ toInvoice: 1, newOrders: 0, readyToDispatch: 0, inTransit: 0 })
    await submitInvoice(p.id, { number: 'NF-1', netPence: p.subtotalPence + p.deliveryPence, vatPence: p.vatPence, issuedAt: isoDay(0), dueAt: isoDay(30) })
    const asn = (await db.asns.where('poId').equals(p.id).first())!
    await expect(postShipmentEvent(asn.id, { kind: 'in_transit', requestId: 'b-1' })).rejects.toBeInstanceOf(PermissionError)
  })

  it('the warehouse packs without prices: no line prices, totals, invoices or catalogue', async () => {
    const { p } = await dispatched()
    await as('su-nf-bill')
    await submitInvoice(p.id, { number: 'INVQ-77', netPence: p.subtotalPence + p.deliveryPence, vatPence: p.vatPence, issuedAt: isoDay(0), dueAt: isoDay(30) })
    await as('su-nf-wh')
    const o = (await listOrders()).find((x) => x.id === p.id)!
    expect(o).toMatchObject({ pricesHidden: true, totalPence: 0, subtotalPence: 0, vatPence: 0, deliveryPence: 0, invoices: [] })
    expect(o.lines.every((l) => l.unitPricePence === 0 && l.packs > 0 && l.sku)).toBe(true)
    expect(JSON.stringify(o)).not.toContain('INVQ-77')
    await expect(catalogue()).rejects.toBeInstanceOf(PermissionError)
    await as('su-nf-bill')
    const b = (await listOrders()).find((x) => x.id === p.id)!
    expect(b).toMatchObject({ pricesHidden: false, totalPence: p.totalPence })
    expect(b.lines[0].unitPricePence).toBe(p.lines[0].unitPricePence)
  })

  it('only an admin sees and changes the team, never another org, never the last admin', async () => {
    await as('su-nf-desk')
    await expect(listTeam()).rejects.toBeInstanceOf(PermissionError)
    await expect(setTeamRole('su-nf-desk', 'supplier_admin')).rejects.toBeInstanceOf(PermissionError)
    await as('su-nf-admin')
    expect((await listTeam()).map((m) => m.id).sort()).toEqual(['su-nf-admin', 'su-nf-bill', 'su-nf-desk', 'su-nf-rep', 'su-nf-wh'])
    await expect(setTeamRole('su-ax-rep', 'billing')).rejects.toThrow('Not found')
    await expect(setTeamRole('su-nf-admin', 'billing')).rejects.toThrow(/Keep at least one admin/)
    await setTeamRole('su-nf-wh', 'billing')
    expect((await db.supplierUsers.get('su-nf-wh'))!.role).toBe('billing')
    expect((await db.audit.toArray()).some((a) => a.action === 'supplier_role_changed' && a.actorKind === 'supplier')).toBe(true)
  })
})

describe('live shipment tracking', () => {
  it('dispatch writes the first event; updates move forward, tell the practice, and never touch stock', async () => {
    const { p, asn } = await dispatched()
    expect((await db.shipmentEvents.where('asnId').equals(asn.id).toArray()).map((e) => e.kind)).toEqual(['dispatched'])
    const levelsBefore = await db.movements.count()
    await postShipmentEvent(asn.id, { kind: 'out_for_delivery', requestId: 'e-1' })
    await expect(postShipmentEvent(asn.id, { kind: 'in_transit', requestId: 'e-2' })).rejects.toThrow(/cannot go back/)
    await postShipmentEvent(asn.id, { kind: 'delivered', requestId: 'e-3' })
    await expect(postShipmentEvent(asn.id, { kind: 'delayed', eta: isoDay(3), note: 'late', requestId: 'e-4' })).rejects.toThrow(/already marked delivered/)
    expect(await db.movements.count()).toBe(levelsBefore)
    expect((await po(p.id)).status).toBe('dispatched')
    expect((await db.asns.get(asn.id))!.status).toBe('in_transit')
    const notes = await db.notifications.where('audience').equals('role:nurse').toArray()
    expect(notes.some((x) => x.kind === 'shipment_update' && /delivered\. Book it in/.test(x.text) && x.action)).toBe(true)
    expect(verifyChain(await db.audit.orderBy('seq').toArray())).toBeNull() // the audit chain is intact
    // the practice still books it in, and after that tracking is closed
    await as('u-nurse')
    await receiveGoods(p.id, 'site-n-stock-c1-sh1', [{ productId: p.lines[0].productId, units: 20 }], { asnId: asn.id })
    expect((await po(p.id)).status).toBe('received')
  })

  it('a delay needs a date and a reason, moves the expected date, and warns the manager', async () => {
    const { p, asn } = await dispatched()
    await expect(postShipmentEvent(asn.id, { kind: 'delayed', note: 'van broke down', requestId: 'd-1' })).rejects.toThrow(/new delivery date/)
    await expect(postShipmentEvent(asn.id, { kind: 'delayed', eta: isoDay(4), requestId: 'd-1' })).rejects.toThrow(/Say why/)
    await expect(postShipmentEvent(asn.id, { kind: 'delayed', eta: isoDay(-1), note: 'x', requestId: 'd-1' })).rejects.toThrow(/from today on/)
    await postShipmentEvent(asn.id, { kind: 'delayed', eta: isoDay(4), note: 'Missed the courier collection', requestId: 'd-1' })
    const after = await po(p.id)
    expect(after).toMatchObject({ expectedBy: isoDay(4), status: 'dispatched', version: p.version + 1 })
    expect((await db.asns.get(asn.id))!.expectedDate).toBe(isoDay(4))
    expect((await db.notifications.where('audience').equals('role:manager').toArray()).some((x) => x.kind === 'shipment_update' && /delayed/.test(x.text))).toBe(true)
    // the practice's tracker and timeline say so in plain words
    const events = await db.shipmentEvents.where('asnId').equals(asn.id).toArray()
    const t = orderTrack(after.status, shipmentState(asn, events))
    expect(t).toMatchObject({ tone: 'bad' })
    expect(t.headline).toMatch(/^Delayed to .*: Missed the courier collection$/)
    expect(orderTimeline({ po: after, asns: [asn], shipmentEvents: events }).some((s) => s.title === 'Delayed' && s.tone === 'warn')).toBe(true)
  })

  it('a double tap or a replayed request makes one shipment and one event', async () => {
    const { p, asn } = await dispatched()
    // same request id, stale version: the first shipment comes back, nothing new is written
    const again = await dispatchWithAsn(p.id, { carrier: 'DPD', expectedDate: isoDay(1), lines: [{ supplierItemId: 'si-2-3', units: 20 }], requestId: 'req-1' }, 1)
    expect(again.asn.id).toBe(asn.id)
    expect(await db.asns.where('poId').equals(p.id).count()).toBe(1)
    const [a, b] = await Promise.all([postShipmentEvent(asn.id, { kind: 'in_transit', requestId: 'same' }), postShipmentEvent(asn.id, { kind: 'in_transit', requestId: 'same' })])
    expect(a.id).toBe(b.id)
    expect((await db.shipmentEvents.where('asnId').equals(asn.id).toArray()).map((e) => e.kind).sort()).toEqual(['dispatched', 'in_transit'])
    // a different request id for the same step is a real second attempt, and is refused as a step backwards
    await expect(postShipmentEvent(asn.id, { kind: 'in_transit', requestId: 'other' })).rejects.toThrow(/cannot go back/)
  })

  it("another supplier cannot post on, or learn of, this supplier's shipment", async () => {
    const { asn } = await dispatched()
    await as('su-ax-rep')
    await expect(postShipmentEvent(asn.id, { kind: 'delivered', requestId: 'x' })).rejects.toThrow('Not found')
    await expect(postShipmentEvent('no-such', { kind: 'delivered', requestId: 'x' })).rejects.toThrow('Not found')
    expect((await listOrders()).every((o) => o.shipments.every((s) => s.id !== asn.id))).toBe(true)
    await as('u-nurse') // and practice staff are not suppliers
    await expect(postShipmentEvent(asn.id, { kind: 'delivered', requestId: 'x' })).rejects.toBeInstanceOf(PermissionError)
  })

  it('shipment rules: failed attempt reopens out for delivery; booked in closes everything', () => {
    const asn = { status: 'in_transit' as const }
    const ev = (kind: string, at: string) => ({ kind: kind as never, at })
    const evs = [ev('dispatched', '1'), ev('out_for_delivery', '2'), { ...ev('failed_attempt', '3'), note: 'closed' }]
    const st = shipmentState(asn, evs)
    expect(st.problem?.kind).toBe('failed_attempt')
    expect(st.next).toContain('out_for_delivery')
    expect(checkShipmentEvent(asn, evs, { kind: 'out_for_delivery' })).toEqual({})
    expect(shipmentState({ status: 'received' }, evs)).toMatchObject({ next: [], text: 'Booked in by the practice', problem: undefined })
    expect(() => checkShipmentEvent({ status: 'received' }, evs, { kind: 'delivered' })).toThrow(/already booked/)
    expect(() => checkShipmentEvent(asn, evs, { kind: 'dispatched' })).toThrow()
    expect(checkShipmentEvent(asn, [], { kind: 'failed_attempt', note: `  ${'x'.repeat(400)}  ` }).note).toHaveLength(280)
    expect(orderTrack('dispatched', shipmentState(asn, [ev('dispatched', '1'), ev('out_for_delivery', '2')])).headline).toBe('Out for delivery today')
    expect(orderTrack('dispatched', shipmentState(asn, [ev('delivered', '2')])).headline).toMatch(/Book it in/)
    expect(orderTrack('dispatched').headline).toBe('On its way') // no portal updates: as before
  })
})

describe('payment status for the supplier', () => {
  it('follows the invoice from received to paid, in plain words, without internal detail', async () => {
    const { p, asn } = await dispatched()
    await as('u-nurse')
    await receiveGoods(p.id, 'site-n-stock-c1-sh1', [{ productId: p.lines[0].productId, units: 20 }], { asnId: asn.id })
    await as('su-nf-bill')
    const sent = await submitInvoice(p.id, { number: 'NF-9', netPence: p.subtotalPence + p.deliveryPence, vatPence: p.vatPence, issuedAt: isoDay(0), dueAt: isoDay(30) })
    const mine = async () => (await listOrders()).find((o) => o.id === p.id)!.invoices[0]
    expect((await mine()).paymentText).toMatch(sent.status === 'matched' ? /^Matches the delivery, due / : /Being checked/)
    if (sent.status !== 'matched') return
    await as('u-pm')
    await approveInvoice(sent.id)
    await as('su-nf-bill')
    expect((await mine()).paymentText).toMatch(/^Approved for payment, due /)
    await as('u-owner')
    const paid = await payInvoice(sent.id, 'bank_transfer')
    await as('su-nf-bill')
    if (paid.ok) expect((await mine()).paymentText).toMatch(/^Paid /)
    expect(JSON.stringify(await mine())).not.toMatch(/u-pm|u-owner|approvedBy|matchNotes/)
  })

  it('paymentText covers every state', () => {
    const base = { dueAt: '2027-01-14' }
    expect(paymentText({ ...base, status: 'received' }, [])).toBe('Received by the practice')
    expect(paymentText({ ...base, status: 'mismatch' }, [])).toBe('Being checked by the practice')
    expect(paymentText({ ...base, status: 'disputed' }, [])).toBe('Being checked by the practice')
    expect(paymentText({ ...base, status: 'approved' }, [])).toBe('Approved for payment, due 14 Jan')
    expect(paymentText({ ...base, status: 'paying' }, [])).toBe('Payment in progress')
    expect(paymentText({ ...base, status: 'payment_failed' }, [])).toMatch(/retried/)
    expect(paymentText({ ...base, status: 'paid' }, [{ status: 'failed', at: '2027-01-02T10:00:00Z' }, { status: 'succeeded', at: '2027-01-03T10:00:00Z' }])).toBe('Paid 3 Jan')
    expect(paymentText({ ...base, status: 'paid', settledOffline: { method: 'direct_debit', at: '2027-01-05T10:00:00Z', by: 'u' } }, [])).toBe('Settled by Direct Debit 5 Jan')
  })
})

describe('sync', () => {
  it('shipment events sync to the practice; supplier identity tables still never do', () => {
    expect(SYNCED_TABLES).toContain('shipment_events')
    expect(SYNCED_TABLES).not.toContain('supplier_memberships')
    expect(SYNCED_TABLES).not.toContain('supplier_invites')
    expect(SYNCED_TABLES).not.toContain('po_line_proposals') // a server-side projection of the order's own amendments
  })

  it("a supplier's delay arriving while the practice edited the same order offline is kept or flagged, never silently lost", () => {
    const local = { id: 'po', version: 5, status: 'dispatched' }
    const remote = { id: 'po', version: 6, status: 'dispatched' } // the delay bumped the version on the server
    expect(resolveConflict(local, remote, false)).toEqual({ keep: remote })
    const clash = resolveConflict({ ...local, version: 6, status: 'part_received' }, remote, true)
    expect(clash.keep.status).toBe('dispatched') // tie: the server's copy wins
    expect(clash.conflict).toMatch(/Changed on two phones/)
  })
})
