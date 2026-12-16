// Milestone 7a: finance extras. Statement reconciliation, Direct Debit / on account, received-not-invoiced, bills CSV.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { PermissionError, setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { markPaidOffline } from '../lib/finance'
import { billsCsv, goodsReceivedNotInvoiced, loadFinanceExtras, parseStatementCsv, reconcileStatement } from '../lib/financeReports'
import type { CreditNote, Invoice } from '../lib/types'

let n = 0
beforeEach(async () => { useDatabase(`fx-${n++}`); await seedDemo(true) })

const inv = (number: string, totalPence: number, status: Invoice['status'] = 'approved'): Invoice => ({
  id: number, poId: 'po-1', supplierId: 'sup-x', number, netPence: totalPence, vatPence: 0, totalPence, issuedAt: '2026-12-01', dueAt: '2026-12-31',
  status, matchNotes: [], createdBy: 'u', createdAt: '2026-12-01T10:00:00Z', version: 1,
})
const cn = (number: string, totalPence: number): CreditNote => ({
  id: number, supplierId: 'sup-x', poId: 'po-1', number, netPence: totalPence, vatPence: 0, totalPence, status: 'received', createdBy: 'u', createdAt: '2026-12-02T10:00:00Z', version: 1,
})

describe('supplier statement reconciliation', () => {
  it('reads £ amounts, credits in brackets or CR, and quoted references', () => {
    const { rows, errors } = parseStatementCsv('Date,Reference,Description,Amount\n01/12/2026,"INV-1","Gloves, nitrile","£1,200.00"\n02/12/2026,CN-1,Credit,(23.94)\n03/12/2026,CN-2,Credit,10.00CR\nbad,,x,y')
    expect(rows).toEqual([
      { ref: 'INV-1', amountPence: 120000, date: '01/12/2026' }, { ref: 'CN-1', amountPence: -2394, date: '02/12/2026' }, { ref: 'CN-2', amountPence: -1000, date: '03/12/2026' },
    ])
    expect(errors).toHaveLength(1)
  })

  it('sorts lines into matched, amount differs, not in our books and not on the statement; paid invoices are ignored', () => {
    const r = reconcileStatement(
      [{ ref: 'inv-1', amountPence: 1000 }, { ref: 'INV-2', amountPence: 2100 }, { ref: 'INV-9', amountPence: 500 }, { ref: 'CN-1', amountPence: -300 }],
      [inv('INV-1', 1000), inv('INV-2', 2000), inv('INV-3', 700), inv('INV-0', 999, 'paid')], [cn('CN-1', 300)],
    )
    expect(r.matched.map((m) => m.ref)).toEqual(['INV-1', 'CN-1'])
    expect(r.amountDiffers).toEqual([{ ref: 'INV-2', statementPence: 2100, oursPence: 2000 }])
    expect(r.notInOurBooks.map((x) => x.ref)).toEqual(['INV-9'])
    expect(r.notOnStatement).toEqual([{ ref: 'INV-3', amountPence: 700, kind: 'invoice' }])
    expect(r.statementTotalPence).toBe(3300)
    expect(r.oursTotalPence).toBe(1000 + 2000 + 700 - 300)
  })
})

describe('paid by Direct Debit or on account', () => {
  it('closes an approved invoice without the payment adapter; the approver cannot; nothing is paid', async () => {
    await setCurrentUser('u-pm')
    await expect(markPaidOffline('inv-2', 'direct_debit')).rejects.toBeInstanceOf(PermissionError) // can't pay at all, and approved it
    await setCurrentUser('u-fin')
    const out = await markPaidOffline('inv-2', 'direct_debit', 'DD ref 4471')
    expect(out.status).toBe('paid')
    expect(out.settledOffline).toMatchObject({ method: 'direct_debit', ref: 'DD ref 4471', by: 'u-fin' })
    expect(await db.payments.where('invoiceId').equals('inv-2').count()).toBe(0)
    await expect(markPaidOffline('inv-3', 'on_account')).rejects.toThrow(/can't go from matched to paid/)
  })
})

describe('received, not invoiced and the bills CSV', () => {
  it('lists deliveries with no invoice, valued at order prices for the units accepted', async () => {
    const { grni } = await loadFinanceExtras()
    const pos = await db.pos.toArray()
    const invoiced = new Set((await db.invoices.toArray()).map((i) => i.poId))
    const receipts = await db.receipts.toArray()
    for (const g of grni) {
      expect(invoiced.has(g.poId)).toBe(false)
      expect(receipts.some((r) => r.poId === g.poId)).toBe(true)
      expect(g.valuePence).toBeGreaterThan(0)
    }
    // a pure example: 3 of 4 units in a pack of 2 at £10 a pack = £15
    const po = { ...pos[0], id: 'x', lines: [{ productId: 'p', supplierItemId: 'i', supplierId: 's', packs: 2, unitPricePence: 1000 }] }
    const rows = goodsReceivedNotInvoiced([po], [{ id: 'r', poId: 'x', siteId: 'site-n', locationId: 'l', receivedBy: 'u', at: '2026-12-01T09:00:00Z', lines: [{ productId: 'p', units: 3, accepted: 3 }] }], [], new Map([['i', { packQty: 2 } as never]]))
    expect(rows[0].valuePence).toBe(1500)
  })

  it('exports bills and credit notes with the site as cost centre; credits are negative', async () => {
    const po = (await db.pos.get('po-1'))!
    const site = (await db.locations.get(po.siteId))!
    const csv = billsCsv([{ ...inv('INV-1', 1200), poId: 'po-1', netPence: 1000, vatPence: 200 }], [{ ...cn('CN-1', 240), netPence: 200, vatPence: 40 }],
      new Map([['po-1', po]]), new Map([[site.id, site]]), new Map())
    const [head, a, b] = csv.split('\n')
    expect(head).toBe('type,date,supplier,number,po_ref,cost_centre,site,net,vat,total,status')
    expect(a).toBe(`bill,2026-12-01,sup-x,INV-1,${po.ref},${site.code},${site.name},10.00,2.00,12.00,approved`)
    expect(b).toBe(`credit,2026-12-02,sup-x,CN-1,${po.ref},${site.code},${site.name},-2.00,-0.40,-2.40,received`)
  })
})
