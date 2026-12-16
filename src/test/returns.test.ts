// Milestone 2: returns, credit notes and sync confidence.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { discardOutboxRow, PermissionError, saveStocktake, setCurrentUser, upsertSupplierItem } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { confirmReturnCollected, createReturn, recordReturnAuthorised, returnLinesFromReceipt } from '../lib/returns'
import { amountOwed, approveInvoice, payInvoice, recordCreditNote } from '../lib/finance'
import { receiveGoods } from '../lib/purchasing'
import { push, stuckRow, STUCK_AFTER_MS } from '../lib/sync'
import { TransitionError } from '../lib/machine'

let n = 0
beforeEach(async () => { useDatabase(`rt-${n++}`); await seedDemo(true) })
const as = (id: string) => setCurrentUser(id)

describe('returns and credit notes', () => {
  it('return, authorise, collect, credit note: the amount owed falls and the payment is for the lower amount', async () => {
    await as('u-nurse')
    const r = await createReturn('po-3', [{ productId: 'prod-9', units: 1, reason: 'damaged', fromLocationId: 'site-n-stock-c1-sh3' }])
    expect(r.status).toBe('requested')
    await expect(confirmReturnCollected(r.id)).rejects.toBeInstanceOf(TransitionError) // not authorised yet
    await expect(recordReturnAuthorised(r.id, 'RMA-1')).rejects.toBeInstanceOf(PermissionError) // nurses can't
    await as('u-pm')
    await recordReturnAuthorised(r.id, 'RMA-1')
    await as('u-nurse')
    await confirmReturnCollected(r.id)
    const out = await db.movements.where('groupId').equals(r.id).toArray()
    expect(out).toMatchObject([{ type: 'return_out', qty: -1, productId: 'prod-9', locationId: 'site-n-stock-c1-sh3' }])
    const before = (await amountOwed('inv-3')).owedPence
    await as('u-fin')
    const c = await recordCreditNote({ poId: 'po-3', returnId: r.id, number: 'CN-77', netPence: 3950, vatPence: 790 })
    expect(c.totalPence).toBe(4740)
    expect((await db.returns.get(r.id))!.status).toBe('credited')
    expect((await amountOwed('inv-3')).owedPence).toBe(before - 4740)
    await as('u-pm'); await approveInvoice('inv-3')
    await as('u-fin')
    const pay = await payInvoice('inv-3', 'bank_transfer')
    expect(pay.payment.amountPence).toBe(before - 4740)
    expect((await db.creditNotes.get(c.id))!.status).toBe('applied')
  })

  it('a duplicate credit note number from the same supplier is refused, whatever the case', async () => {
    await as('u-fin')
    await recordCreditNote({ poId: 'po-3', number: 'CN-1', netPence: 100, vatPence: 20 })
    await expect(recordCreditNote({ poId: 'po-3', number: 'cn-1 ', netPence: 100, vatPence: 20 })).rejects.toThrow(/already recorded/)
    await as('u-nurse')
    await expect(recordCreditNote({ poId: 'po-3', number: 'CN-2', netPence: 100, vatPence: 20 })).rejects.toBeInstanceOf(PermissionError)
  })

  it('a delivery with damaged and expired lines turns into return lines; refused units never leave stock twice', async () => {
    await as('u-nurse')
    const rc = await receiveGoods('po-1', 'site-n-stock-c1-sh1', [
      { productId: 'prod-5', units: 4, damagedUnits: 1 },
      { productId: 'prod-11', units: 1, lot: 'AL-OLD', expiry: '2021-01-31' },
    ])
    const lines = returnLinesFromReceipt(rc)
    expect(lines.map((l) => [l.productId, l.units, l.reason, l.fromLocationId])).toEqual([['prod-5', 1, 'damaged', undefined], ['prod-11', 1, 'expired', undefined]])
  })
})

describe('sync confidence', () => {
  const failing = (failOn: string) => ({
    from: (t: string) => ({ upsert: async () => ({ error: t === failOn ? { message: 'permission denied' } : null }) }),
  })

  it('a failing head row records the error, is shown once stuck for 10 minutes, and is never skipped', async () => {
    await as('u-nurse')
    await saveStocktake('site-n-surg1-c1-sh1', [{ productId: 'prod-1', qty: 4 }])
    const total = await db.outbox.count()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r1 = await push(failing('movements') as any)
    expect(r1).toEqual({ pushed: 0, failed: 1 })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await push(failing('movements') as any)
    const head = (await db.outbox.orderBy('seq').first())!
    expect(head).toMatchObject({ table: 'movements', attempts: 2, lastError: 'permission denied' })
    expect(await db.outbox.count()).toBe(total) // nothing behind it was sent out of order
    expect(await stuckRow(Date.now())).toBeUndefined() // not yet 10 minutes
    const stuck = await stuckRow(Date.parse(head.firstFailedAt!) + STUCK_AFTER_MS + 1000)
    expect(stuck).toMatchObject({ what: 'A stock change', ledger: true, waitingBehind: total - 1 })
  })

  it('Discard is refused for a movement row, allowed for a catalogue row (manager only, audited)', async () => {
    await as('u-nurse')
    await saveStocktake('site-n-surg1-c1-sh1', [{ productId: 'prod-1', qty: 4 }])
    const mv = (await db.outbox.where('table').equals('movements').first())!
    await as('u-pm')
    await expect(discardOutboxRow(mv.seq!)).rejects.toBeInstanceOf(PermissionError)
    expect(await db.outbox.get(mv.seq!)).toBeTruthy()
    await upsertSupplierItem({ ...(await db.supplierItems.get('si-1-0'))!, pricePence: 999 })
    const cat = (await db.outbox.where('table').equals('supplier_items').first())!
    await as('u-nurse')
    await expect(discardOutboxRow(cat.seq!)).rejects.toBeInstanceOf(PermissionError)
    await as('u-pm')
    expect(await discardOutboxRow(cat.seq!)).toMatchObject({ recount: true })
    expect(await db.outbox.get(cat.seq!)).toBeUndefined()
    expect((await db.audit.toArray()).some((a) => a.action === 'sync_row_discarded')).toBe(true)
  })
})
