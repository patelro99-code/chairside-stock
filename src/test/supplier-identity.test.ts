// Milestone 3: suppliers are a separate kind of user.

import { beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { ChairsideDB, db, useDatabase } from '../lib/db'
import { audit, currentPrincipal, currentUser, PermissionError, requireSupplier, saveStocktake, setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { approvePO, poContext, receiveGoods, setDraftLine } from '../lib/purchasing'
import { payInvoice } from '../lib/finance'
import { canSupplier } from '../lib/permissions'
import { verifyChain } from '../lib/hash'
import type { SupplierAction } from '../lib/permissions'

let n = 0
beforeEach(async () => { useDatabase(`si-${n++}`); await seedDemo(true) })

describe('supplier principals', () => {
  it('a supplier finds no practice user, and every clinic action refuses it', async () => {
    await setCurrentUser('su-nf-rep')
    expect(await currentUser()).toBeUndefined()
    expect(await currentPrincipal()).toMatchObject({ kind: 'supplier', user: { supplierOrgId: 'org-nf' } })
    await expect(approvePO('po-7')).rejects.toBeInstanceOf(PermissionError)
    await expect(receiveGoods('po-7', 'site-n-stock-c1-sh1', [{ productId: 'prod-4', units: 1 }])).rejects.toBeInstanceOf(PermissionError)
    await expect(payInvoice('inv-3', 'bank_transfer')).rejects.toBeInstanceOf(PermissionError)
    await expect(saveStocktake('site-n-surg1-c1-sh1', [{ productId: 'prod-1', qty: 1 }])).rejects.toBeInstanceOf(PermissionError)
    await expect(setDraftLine('site-n', 'si-4-3', 1)).rejects.toBeInstanceOf(PermissionError)
  })

  it('reps can do everything but manage reps; practice staff can call no supplier function', async () => {
    expect(canSupplier('supplier_rep', 'manage_reps')).toBe(false)
    expect(canSupplier('supplier_admin', 'manage_reps')).toBe(true)
    expect(canSupplier('supplier_rep', 'dispatch_po')).toBe(true)
    await setCurrentUser('u-nurse')
    const all: SupplierAction[] = ['view_orders', 'acknowledge_po', 'propose_changes', 'dispatch_po', 'submit_invoice', 'submit_credit_note', 'authorise_return', 'manage_catalogue', 'manage_reps']
    for (const a of all) await expect(requireSupplier(a, 'po-7')).rejects.toBeInstanceOf(PermissionError)
  })

  it('requireSupplier checks the org and that the portal is active', async () => {
    await setCurrentUser('su-nf-rep')
    expect((await requireSupplier('view_orders', 'po-7')).account.id).toBe('acct-nf')
    await expect(requireSupplier('view_orders', 'po-8')).rejects.toThrow(/Not found/) // Apex's order
    await expect(requireSupplier('view_orders', 'po-3')).rejects.toThrow(/Not found/) // a Henry Schein order
    await db.supplierAccounts.update('acct-nf', { portal: 'invited' })
    await expect(requireSupplier('view_orders', 'po-7')).rejects.toThrow(/switched on/)
  })

  it('the account number moved to the practice supplier account, with a fallback to the old meta key', async () => {
    expect((await poContext((await db.pos.get('po-7'))!)).accountNumber).toBe('NF-20418')
    await db.meta.put({ key: 'account:sup-ke', value: 'KE-OLD-1' })
    expect((await poContext((await db.pos.get('po-1'))!)).accountNumber).toBe('KE-OLD-1')
  })

  it('every existing supplier is linked to an unverified org with the portal off; only the two demo suppliers have portal users', async () => {
    const accounts = await db.supplierAccounts.toArray()
    expect(accounts.filter((a) => a.portal === 'active').map((a) => a.supplierId).sort()).toEqual(['sup-ax', 'sup-nf'])
    expect((await db.supplierOrgs.toArray()).every((o) => !o.verified)).toBe(true)
    expect(new Set((await db.supplierUsers.toArray()).map((u) => u.supplierOrgId))).toEqual(new Set(['org-nf', 'org-ax']))
    expect(await db.users.get('su-nf-rep')).toBeUndefined()
  })

  it('the audit chain verifies with supplier entries mixed in, and a supplier entry cannot be relabelled as staff', async () => {
    await audit((await db.users.get('u-pm'))!, 'a', 'x', '1')
    await audit((await db.supplierUsers.get('su-nf-rep'))!, 'b', 'x', '2')
    await audit((await db.users.get('u-nurse'))!, 'c', 'x', '3')
    const all = await db.audit.toArray()
    expect(all.find((e) => e.action === 'b')!.actorKind).toBe('supplier')
    expect(all.find((e) => e.action === 'a')!.actorKind).toBeUndefined()
    expect(verifyChain(all)).toBeNull()
    expect(verifyChain(all.map((e) => (e.action === 'b' ? { ...e, actorKind: undefined } : e)))).not.toBeNull()
  })
})

describe('database upgrade', () => {
  it('a database created at version 2 opens at the new version with its data intact', async () => {
    const name = `upgrade-${Date.now()}`
    const old = new Dexie(name)
    old.version(1).stores({ locations: 'id, parentId, kind, code', products: 'id, gtin, category', suppliers: 'id', supplierItems: 'id, productId, supplierId, sku', rules: 'id, locationId, productId', batches: 'id, productId, lot, expiry', movements: 'id, locationId, productId, batchId, at, groupId', orders: 'id, status, createdAt', implants: 'id, caseRef, batchId, placedAt', users: 'id', audit: 'id, at, entity', appointments: 'id, date, siteId', photos: 'id', outbox: '++seq, table', meta: 'key' })
    old.version(2).stores({ orders: null, pos: 'id, status, supplierId, siteId, createdAt, ref', emails: 'id, poId, status, at', receipts: 'id, poId, at', invoices: 'id, poId, status, dueAt', payments: 'id, invoiceId, status, idempotencyKey, at', requests: 'id, status, siteId, roomId, requestedBy, requestedAt', conflicts: 'id, resolved, at', audit: 'id, at, entity, seq' })
    await old.open()
    await old.table('pos').put({ id: 'po-old', status: 'sent', supplierId: 'sup-hs', siteId: 'site-n', createdAt: '2026-01-01', ref: 'OLD-1', lines: [] })
    await old.table('movements').put({ id: 'mv-old', locationId: 'L', productId: 'P', at: '2026-01-01', qty: 3, type: 'count' })
    await old.table('outbox').add({ table: 'movements', op: 'upsert', row: { id: 'mv-old' }, at: '2026-01-01' })
    expect(old.verno).toBe(2)
    old.close()
    const upgraded = new ChairsideDB(name)
    await upgraded.open()
    expect(upgraded.verno).toBe(8) // v6: Dexie version 8 (forced by the v6 command; see docs/v6-branded-catalogue.md). v5 made it 7.
    expect(await upgraded.pos.get('po-old')).toMatchObject({ ref: 'OLD-1', status: 'sent' })
    expect(await upgraded.movements.get('mv-old')).toMatchObject({ qty: 3 })
    expect(await upgraded.outbox.count()).toBe(1)
    expect(await upgraded.returns.count()).toBe(0)
    expect(await upgraded.supplierAccounts.count()).toBe(0)
    expect(await upgraded.notifications.count()).toBe(0)
    upgraded.close()
  })
})
