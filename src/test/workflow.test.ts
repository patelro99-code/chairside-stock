// End-to-end workflow tests against the seeded demo practice:
// chairside request → room / cupboard → reorder → PO → approval → email → goods in → invoice → payment.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { audit, getSettings, PermissionError, saveSettings, setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { assertTransition, PO_FLOW, REQUEST_FLOW, TransitionError } from '../lib/machine'
import {
  createRequest, fulfilFromCupboard, fulfilFromRoom, markOutOfStock, NeedsConfirmError, PickBlockedError, routeToCupboard, startRoomCheck,
} from '../lib/requests'
import {
  approvePO, ConflictError, evaluateReorder, poContext, positionsForSite, receiveGoods, sendPO, setDraftLine, submitPO,
} from '../lib/purchasing'
import { approveInvoice, payInvoice, recordInvoice } from '../lib/finance'
import { resolveScan } from '../lib/lookup'
import { verifyChain } from '../lib/hash'
import { poPdf } from '../lib/podoc'
import { resolveConflict } from '../lib/sync'
import { deriveLevels, levelAt } from '../lib/stock'

let n = 0
beforeEach(async () => {
  useDatabase(`wf-${n++}`)
  await seedDemo(true)
})

const as = (id: string) => setCurrentUser(id)
const yymmdd = (iso: string) => iso.slice(2, 4) + iso.slice(5, 7) + iso.slice(8, 10)
async function gs1(productId: string, lot: string, expiry: string) {
  const p = (await db.products.get(productId))!
  return `01${p.gtin}17${yymmdd(expiry)}10${lot}`
}
const level = async (loc: string, pid: string) => levelAt(deriveLevels(await db.movements.toArray()), loc, pid)

describe('state machines', () => {
  it('refuse illegal jumps', () => {
    expect(() => assertTransition(PO_FLOW, 'draft', 'sent')).toThrow(TransitionError)
    expect(() => assertTransition(PO_FLOW, 'sent', 'sending')).toThrow(TransitionError) // no second send
    expect(() => assertTransition(REQUEST_FLOW, 'fulfilled_from_room', 'to_cupboard')).toThrow(TransitionError)
    expect(() => assertTransition(PO_FLOW, 'part_received', 'closed')).not.toThrow()
  })
})

describe('chairside request flow', () => {
  it('in the room: deducts one from the room shelf, first-expiry batch, attributed to the nurse', async () => {
    await as('u-nurse')
    const before = await level('site-n-surg1-c1-sh3', 'prod-9')
    const r1 = await startRoomCheck('rq-1')
    const { request } = await fulfilFromRoom('rq-1', {}, r1.version)
    expect(request.status).toBe('fulfilled_from_room')
    expect(request.fulfilledBy).toBe('u-nurse')
    expect(request.batchId).toBe('b-9-a') // the one expiring in 5 days goes first
    expect(await level('site-n-surg1-c1-sh3', 'prod-9')).toBe(before - 1)
    const use = (await db.movements.where('groupId').equals('rq-1').toArray())[0]
    expect(use).toMatchObject({ type: 'use', qty: -1, userId: 'u-nurse', locationId: 'site-n-surg1-c1-sh3' })
  })

  it('two nurses grabbing the same request: the second is told someone already has it', async () => {
    await as('u-nurse')
    const v = (await db.requests.get('rq-2'))!.version
    await startRoomCheck('rq-2', v)
    await as('u-nurse2')
    await expect(startRoomCheck('rq-2', v)).rejects.toBeInstanceOf(ConflictError)
  })

  it('cupboard: refuses expired and recalled stock outright', async () => {
    await as('u-dentist')
    const lido = await createRequest({ roomId: 'site-n-surg2', productId: 'prod-10' })
    const bond = await createRequest({ roomId: 'site-n-surg2', productId: 'prod-8' })
    await as('u-nurse')
    for (const r of [lido, bond]) { await startRoomCheck(r.id); await routeToCupboard(r.id) }
    const expired = await resolveScan(await gs1('prod-10', 'L2591X', '2020-01-01'))
    expect(expired.kind).toBe('product')
    await expect(fulfilFromCupboard(lido.id, { locationId: 'site-n-stock-c1-sh1', productId: 'prod-10', batchId: expired.kind === 'product' ? expired.batch?.id : undefined }))
      .rejects.toSatisfy((e: unknown) => e instanceof PickBlockedError && e.issues.some((i) => i.code === 'expired'))
    await expect(fulfilFromCupboard(bond.id, { locationId: 'site-n-stock-c1-sh2', productId: 'prod-8', batchId: 'b-rec-bond' }))
      .rejects.toSatisfy((e: unknown) => e instanceof PickBlockedError && e.issues.some((i) => i.code === 'recalled'))
    // the wrong product is refused too
    await expect(fulfilFromCupboard(bond.id, { locationId: 'site-n-stock-c1-sh2', productId: 'prod-1' }))
      .rejects.toSatisfy((e: unknown) => e instanceof PickBlockedError && e.issues.some((i) => i.code === 'wrong_item'))
  })

  it('cupboard: warns when a later-expiring batch is taken first, then logs it once confirmed', async () => {
    await as('u-nurse')
    const later = (await db.batches.get('b-14-b'))!
    const scan = await resolveScan(await gs1('prod-14', later.lot, later.expiry!))
    const pick = { locationId: 'site-n-stock-c1-sh2', productId: 'prod-14', batchId: scan.kind === 'product' ? scan.batch?.id : undefined }
    await expect(fulfilFromCupboard('rq-3', pick)).rejects.toSatisfy((e: unknown) => e instanceof NeedsConfirmError && e.issues.some((i) => i.code === 'not_fefo'))
    const before = await level('site-n-stock-c1-sh2', 'prod-14')
    await expect(fulfilFromCupboard('rq-3', { ...pick, confirmed: true })).rejects.toThrow(/reason/)
    const { request } = await fulfilFromCupboard('rq-3', { ...pick, confirmed: true, reason: 'needed now' })
    const trail = (await db.audit.toArray()).filter((a) => a.entityId === 'rq-3')
    expect(trail.some((a) => a.action === 'fulfilled_from_cupboard' && /override not_fefo: needed now/.test(a.detail ?? ''))).toBe(true)
    expect(request.status).toBe('fulfilled_from_cupboard')
    expect(await level('site-n-stock-c1-sh2', 'prod-14')).toBe(before - 1)
  })

  it('a pick that takes stock under the reorder point raises one draft PO, and never a duplicate', async () => {
    await as('u-dentist')
    const a = await createRequest({ roomId: 'site-n-surg1', productId: 'prod-6' }) // cotton rolls: 4 on site, reorder below 5
    await as('u-nurse')
    await startRoomCheck(a.id)
    const r1 = await fulfilFromRoom(a.id)
    expect(r1.reorder.created).toHaveLength(1)
    const po = (await db.pos.get(r1.reorder.created[0]))!
    expect(po).toMatchObject({ status: 'draft', source: 'auto_reorder', supplierId: 'sup-dd' }) // cheapest landed, no delivery charge
    expect(po.lines[0].packs).toBe(7) // 3 left → top up to 10
    await as('u-dentist')
    const b = await createRequest({ roomId: 'site-n-surg1', productId: 'prod-6' })
    await as('u-nurse')
    await startRoomCheck(b.id)
    const r2 = await fulfilFromRoom(b.id)
    expect(r2.reorder.created).toHaveLength(0)
    expect(r2.reorder.merged).toHaveLength(0)
    const pos = (await positionsForSite('site-n')).find((p) => p.productId === 'prod-6')!
    expect(pos.onOrder).toBe(7)
    expect(pos.toOrder).toBe(0)
  })

  it('out of stock everywhere: the dentist sees it and it goes on order', async () => {
    await as('u-nurse')
    await markOutOfStock('rq-3')
    expect((await db.requests.get('rq-3'))!.status).toBe('out_of_stock')
  })

  it('asking twice for the same item bumps the quantity instead of a second card', async () => {
    await as('u-dentist')
    const x = await createRequest({ roomId: 'site-n-surg1', productId: 'prod-9' })
    expect(x.id).toBe('rq-1')
    expect(x.qty).toBe(2)
  })
})

describe('purchase orders', () => {
  it('auto-approves small on-contract orders and emails them with a PDF; a second send is refused', async () => {
    await as('u-nurse')
    const po = await setDraftLine('site-n', 'si-6-1', 6) // DD cotton rolls
    expect(po.approvalRoute).toBe('auto')
    const s = await submitPO(po.id)
    expect(s).toMatchObject({ status: 'approved', approvedBy: 'system' })
    await expect(sendPO(po.id)).rejects.toBeInstanceOf(PermissionError) // nurses can't send POs
    await as('u-pm')
    expect(await sendPO(po.id)).toEqual({ ok: true })
    const sent = (await db.pos.get(po.id))!
    expect(sent.status).toBe('sent')
    expect(await db.emails.where('poId').equals(po.id).first()).toMatchObject({ status: 'sent', to: 'orders-dd@example.com', attachmentName: `PO-${po.ref}.pdf` })
    await expect(sendPO(po.id)).rejects.toThrow(TransitionError)
  })

  it('a failed email is recorded and can be retried', async () => {
    await as('u-pm')
    await saveSettings({ simulateEmailFailure: true })
    const r = await sendPO('po-4').catch((e) => e)
    expect(r).toBeInstanceOf(TransitionError) // pending approval: can't send yet
    await as('u-owner')
    await approvePO('po-4')
    const first = await sendPO('po-4').catch((e: Error) => e)
    // Straumann takes no email orders: the app says so instead of pretending
    expect((first as Error).message).toMatch(/doesn't take orders by email/)
    const po = await setDraftLine('site-n', 'si-1-1', 10) // Kent Express gloves
    await submitPO(po.id)
    expect((await sendPO(po.id)).ok).toBe(false)
    expect((await db.pos.get(po.id))!.status).toBe('send_failed')
    expect((await sendPO(po.id)).ok).toBe(true)
    expect(await db.emails.where('poId').equals(po.id).count()).toBe(2)
  })

  it('bigger orders need a manager, the person who raised it cannot approve it, and over the limit needs the owner', async () => {
    await as('u-pm')
    const po = await setDraftLine('site-n', 'si-18-0', 2) // two implants
    expect(po.approvalRoute).toBe('manager')
    await submitPO(po.id)
    await expect(approvePO(po.id)).rejects.toThrow(/someone else/)
    await as('u-nurse')
    await expect(approvePO(po.id)).rejects.toBeInstanceOf(PermissionError)
    await as('u-owner')
    expect((await approvePO(po.id)).status).toBe('approved')
    await as('u-pm')
    const big = await setDraftLine('site-n', 'si-20-0', 12) // £3,120 of implants
    expect(big.approvalRoute).toBe('owner')
    await submitPO(big.id)
    await as('u-pm')
    await expect(approvePO(big.id)).rejects.toThrow()
  })

  it('reorder puts each supplier on its own PO and adds to an existing draft instead of opening another', async () => {
    await as('u-pm')
    const r = await evaluateReorder('site-n')
    expect(r.created.length).toBeGreaterThan(1)
    const drafts = await db.pos.where('status').equals('draft').toArray()
    expect(new Set(drafts.map((d) => d.supplierId)).size).toBe(drafts.length) // one per supplier
    const again = await evaluateReorder('site-n')
    expect(again.created).toHaveLength(0)
    expect(again.merged).toHaveLength(0)
  })
})

describe('goods in', () => {
  it('books in a part delivery, then the rest; refuses expired stock and items not on the order', async () => {
    await as('u-nurse')
    const r1 = await receiveGoods('po-1', 'site-n-stock-c1-sh1', [
      { productId: 'prod-5', units: 4 },
      { productId: 'prod-11', units: 2, lot: 'AL-1', expiry: '2029-01-31' },
      { productId: 'prod-11', units: 1, lot: 'AL-OLD', expiry: '2021-01-31' },
      { productId: 'prod-1', units: 1 },
    ])
    expect((await db.pos.get('po-1'))!.status).toBe('part_received')
    expect(r1.lines.find((l) => l.lot === 'AL-OLD')).toMatchObject({ accepted: 0, discrepancy: 'expired' })
    expect(r1.lines.find((l) => l.productId === 'prod-1')).toMatchObject({ accepted: 0, discrepancy: 'wrong_item' })
    expect(await level('site-n-stock-c1-sh1', 'prod-5')).toBeGreaterThanOrEqual(4)
    await receiveGoods('po-1', 'site-n-stock-c1-sh1', [{ productId: 'prod-11', units: 3, lot: 'AL-1', expiry: '2029-01-31', damagedUnits: 1 }])
    expect((await db.pos.get('po-1'))!.status).toBe('received')
  })
})

describe('invoices and payments', () => {
  it('matches against what was received, not just what was ordered', async () => {
    await as('u-fin')
    // po-2: gloves 6 packs ordered, 4 in; paper points 3 of 3; Dental Sky delivery £4.95
    const full = await recordInvoice('po-2', { number: 'DS-1', netPence: 6 * 349 + 3 * 799 + 495, vatPence: Math.round((6 * 349 + 3 * 799 + 495) * 0.2), issuedAt: '2026-12-01', dueAt: '2026-12-31' })
    expect(full.status).toBe('mismatch')
    const fair = await recordInvoice('po-2', { number: 'DS-2', netPence: 4 * 349 + 3 * 799 + 495, vatPence: Math.round((4 * 349 + 3 * 799 + 495) * 0.2), issuedAt: '2026-12-01', dueAt: '2026-12-31' })
    expect(fair.status).toBe('matched')
    await expect(recordInvoice('po-2', { number: 'ds-2', netPence: 1, vatPence: 0, issuedAt: '2026-12-01', dueAt: '2026-12-31' })).rejects.toThrow(/already recorded/)
  })

  it('approver and payer must be different people; a failed payment can be retried and never pays twice', async () => {
    await as('u-pm')
    await approveInvoice('inv-3')
    await expect(payInvoice('inv-3', 'bank_transfer')).rejects.toBeInstanceOf(PermissionError) // managers can't pay
    await saveSettings({ simulatePaymentFailure: true })
    await as('u-fin')
    const first = await payInvoice('inv-3', 'bank_transfer')
    expect(first.ok).toBe(false)
    expect((await db.invoices.get('inv-3'))!.status).toBe('payment_failed')
    const second = await payInvoice('inv-3', 'bank_transfer')
    expect(second.ok).toBe(true)
    expect((await db.invoices.get('inv-3'))!.status).toBe('paid')
    expect((await db.pos.get('po-3'))!.status).toBe('closed')
    await expect(payInvoice('inv-3', 'bank_transfer')).rejects.toThrow()
    const pays = await db.payments.where('invoiceId').equals('inv-3').toArray()
    expect(pays.filter((p) => p.status === 'succeeded')).toHaveLength(1)
    expect(new Set(pays.map((p) => p.idempotencyKey)).size).toBe(pays.length)
  })

  it('a mismatched invoice needs a written reason to approve', async () => {
    await as('u-owner')
    await expect(approveInvoice('inv-5')).rejects.toThrow(/reason/)
    const ok = await approveInvoice('inv-5', 'Price rise agreed by phone')
    expect(ok.status).toBe('approved')
    await expect(payInvoice('inv-5', 'card')).rejects.toThrow(/someone else/)
  })
})

describe('audit log', () => {
  it('is hash-chained: any edit to a past entry is detected', async () => {
    await as('u-nurse')
    await startRoomCheck('rq-1')
    await fulfilFromRoom('rq-1')
    const u = (await db.users.get('u-pm'))!
    await audit(u, 'test', 'x', 'y')
    const all = await db.audit.toArray()
    expect(all.length).toBeGreaterThanOrEqual(3)
    expect(verifyChain(all)).toBeNull()
    const victim = all.find((a) => a.seq === 2)!
    const tampered = all.map((a) => (a.id === victim.id ? { ...a, detail: 'changed' } : a))
    expect(verifyChain(tampered)).toBe(2)
  })
})

describe('documents, settings and sync', () => {
  it('builds a valid PO PDF', async () => {
    const pdf = poPdf(await poContext((await db.pos.get('po-1'))!))
    const text = new TextDecoder('latin1').decode(pdf)
    expect(text.startsWith('%PDF-1.4')).toBe(true)
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true)
    const xref = Number(text.match(/startxref\n(\d+)/)![1])
    expect(text.slice(xref, xref + 4)).toBe('xref')
    expect(text).toContain('RDG-N-0001')
  })

  it('settings default to £250 auto-approve and reorder below 5, top up to 10', async () => {
    const s = await getSettings()
    expect(s).toMatchObject({ autoApproveUnderPence: 25000, defaultMin: 5, defaultMax: 10 })
  })

  it('offline clash: two nurses completing the same request keeps the first and flags it', () => {
    const base = { id: 'r', version: 3, status: 'fulfilled_from_room' }
    const local = { ...base, fulfilledBy: 'a', fulfilledAt: '2026-12-14T10:00:05Z' }
    const remote = { ...base, fulfilledBy: 'b', fulfilledAt: '2026-12-14T10:00:01Z' }
    const r = resolveConflict(local, remote, true)
    expect(r.keep.fulfilledBy).toBe('b')
    expect(r.conflict).toMatch(/two units/)
    expect(resolveConflict(local, remote, false)).toEqual({ keep: remote })
  })
})
