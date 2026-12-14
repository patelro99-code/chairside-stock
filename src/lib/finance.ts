// Invoices and payments. Three-way match (PO, goods received, invoice) before anything can be paid;
// the person who approves an invoice can't also pay it; every payment carries an idempotency key.

import { db, nowIso, uid } from './db'
import { assertTransition, INVOICE_FLOW } from './machine'
import { matchInvoice } from './pricing'
import { audit, getSettings, PermissionError, requireUser, tx, write } from './repo'
import { paymentAdapter } from './integrations'
import { can } from './permissions'
import type { Invoice, InvoiceStatus, Payment, PurchaseOrder } from './types'

function step(inv: Invoice, to: InvoiceStatus): Invoice {
  assertTransition(INVOICE_FLOW, inv.status, to, 'invoice')
  return { ...inv, status: to, version: inv.version + 1 }
}

async function runMatch(inv: Invoice, po: PurchaseOrder) {
  const items = new Map((await db.supplierItems.toArray()).map((i) => [i.id, i]))
  const s = await getSettings()
  return matchInvoice(po, items, inv, s.matchTolerancePence)
}

export async function recordInvoice(poId: string, input: { number: string; netPence: number; vatPence: number; issuedAt: string; dueAt: string }) {
  const u = await requireUser('record_invoice')
  return tx(async () => {
    const po = await db.pos.get(poId)
    if (!po) throw new Error('Purchase order not found')
    if (!input.number.trim()) throw new Error('Enter the invoice number')
    const dup = (await db.invoices.toArray()).find((i) => i.supplierId === po.supplierId && i.number.trim().toLowerCase() === input.number.trim().toLowerCase())
    if (dup) throw new Error(`Invoice ${input.number} from this supplier is already recorded`)
    let inv: Invoice = {
      id: uid(), poId, supplierId: po.supplierId, number: input.number.trim(), netPence: input.netPence, vatPence: input.vatPence,
      totalPence: input.netPence + input.vatPence, issuedAt: input.issuedAt, dueAt: input.dueAt, status: 'received', matchNotes: [],
      createdBy: u.id, createdAt: nowIso(), version: 1,
    }
    const m = await runMatch(inv, po)
    inv = { ...step(inv, m.ok ? 'matched' : 'mismatch'), matchNotes: m.notes }
    await write('invoices', inv)
    await audit(u, 'invoice_recorded', 'invoice', inv.id, `${inv.number} for ${po.ref}: ${inv.status}`)
    return inv
  })
}

/** Run the match again, e.g. after the rest of a part delivery has been booked in. */
export async function rematch(id: string) {
  const u = await requireUser('record_invoice')
  return tx(async () => {
    const inv = await db.invoices.get(id)
    const po = inv && (await db.pos.get(inv.poId))
    if (!inv || !po) throw new Error('Invoice not found')
    if (!['mismatch', 'received'].includes(inv.status)) return inv
    const m = await runMatch(inv, po)
    const next = m.ok ? { ...step(inv, 'matched'), matchNotes: m.notes } : { ...inv, matchNotes: m.notes, version: inv.version + 1 }
    await write('invoices', next)
    await audit(u, 'invoice_rematched', 'invoice', id, next.status)
    return next
  })
}

export async function approveInvoice(id: string, overrideReason?: string) {
  const u = await requireUser('approve_invoice')
  return tx(async () => {
    const inv = await db.invoices.get(id)
    if (!inv) throw new Error('Invoice not found')
    if (inv.status === 'mismatch' && !overrideReason?.trim()) throw new Error('This invoice does not match. Give a reason to approve it anyway.')
    const next = { ...step(inv, 'approved'), approvedBy: u.id, approvedAt: nowIso(), matchNotes: overrideReason ? [...inv.matchNotes, `Override: ${overrideReason}`] : inv.matchNotes }
    await write('invoices', next)
    await audit(u, overrideReason ? 'invoice_approved_override' : 'invoice_approved', 'invoice', id, overrideReason)
    return next
  })
}

export async function disputeInvoice(id: string, reason: string) {
  const u = await requireUser('approve_invoice')
  return tx(async () => {
    const inv = await db.invoices.get(id)
    if (!inv) throw new Error('Invoice not found')
    const next = { ...step(inv, 'disputed'), matchNotes: [...inv.matchNotes, `Disputed: ${reason}`] }
    await write('invoices', next)
    await audit(u, 'invoice_disputed', 'invoice', id, reason)
    return next
  })
}

/**
 * Pay an approved invoice through the payment adapter (a mock in this build: no money moves).
 * Guards: role, owner sign-off above the limit, approver ≠ payer, no second payment while one is
 * in flight or done, and an idempotency key so a retried request can't pay twice.
 */
export async function payInvoice(id: string, method: Payment['method']): Promise<{ ok: boolean; error?: string; payment: Payment }> {
  const u = await requireUser('pay_invoice')
  const settings = await getSettings()
  const { inv, payment } = await tx(async () => {
    const inv = await db.invoices.get(id)
    if (!inv) throw new Error('Invoice not found')
    if (inv.totalPence > settings.ownerPaymentOverPence && !can(u.role, 'pay_invoice_high')) throw new PermissionError('Payments this large need the owner')
    if (inv.approvedBy === u.id) throw new PermissionError('You approved this invoice, so someone else must pay it')
    const prior = await db.payments.where('invoiceId').equals(id).toArray()
    if (prior.some((p) => p.status === 'succeeded')) throw new Error('This invoice is already paid')
    if (prior.some((p) => p.status === 'initiated')) throw new Error('A payment for this invoice is already in progress')
    const next = step(inv, 'paying')
    const payment: Payment = {
      id: uid(), invoiceId: id, amountPence: inv.totalPence, method, status: 'initiated',
      idempotencyKey: `${id}:${prior.length + 1}`, by: u.id, at: nowIso(),
    }
    await write('invoices', next)
    await write('payments', payment)
    await audit(u, 'payment_started', 'invoice', id, `${(inv.totalPence / 100).toFixed(2)} by ${method}`)
    return { inv: next, payment }
  })
  if (settings.simulatePaymentFailure) {
    paymentAdapter.failNext = true
    await db.meta.put({ key: 'settings', value: { ...settings, simulatePaymentFailure: false } })
  }
  const supplier = await db.suppliers.get(inv.supplierId)
  const res = await paymentAdapter.pay({ invoiceId: id, amountPence: payment.amountPence, payee: supplier?.name ?? inv.supplierId, method, idempotencyKey: payment.idempotencyKey })
  return tx(async () => {
    const p: Payment = res.ok ? { ...payment, status: 'succeeded', providerRef: res.providerRef } : { ...payment, status: 'failed', error: res.error }
    await write('payments', p)
    const cur = (await db.invoices.get(id))!
    await write('invoices', step(cur, res.ok ? 'paid' : 'payment_failed'))
    if (res.ok) {
      const po = await db.pos.get(inv.poId)
      if (po && po.status === 'received') {
        await write('pos', { ...po, status: 'closed', closedAt: nowIso(), version: po.version + 1, history: [...po.history, { at: nowIso(), userId: u.id, from: po.status, to: 'closed', note: 'Invoice paid' }] })
      }
    }
    await audit(u, res.ok ? 'payment_succeeded' : 'payment_failed', 'invoice', id, res.ok ? res.providerRef : res.error)
    return { ok: res.ok, error: res.ok ? undefined : res.error, payment: p }
  })
}
