// Invoices and payments. Three-way match (PO, goods received, invoice) before anything can be paid;
// the person who approves an invoice can't also pay it; every payment carries an idempotency key.

import { db, nowIso, uid } from './db'
import { assertTransition, INVOICE_FLOW } from './machine'
import { stepReturn } from './returns'
import { matchInvoice } from './pricing'
import { audit, getSettings, PermissionError, requireUser, tx, write } from './repo'
import { paymentAdapter } from './integrations'
import { can } from './permissions'
import type { CreditNote, Invoice, InvoiceStatus, Payment, PurchaseOrder, User } from './types'

function step(inv: Invoice, to: InvoiceStatus): Invoice {
  assertTransition(INVOICE_FLOW, inv.status, to, 'invoice')
  return { ...inv, status: to, version: inv.version + 1 }
}

// ---------- credit notes ----------

export interface CreditNoteInput { poId: string; returnId?: string; number: string; netPence: number; vatPence: number }

/** Shared by the clinic (recordCreditNote) and the supplier portal (submitCreditNote). Call inside tx. */
export async function addCreditNote(by: { id: string }, input: CreditNoteInput): Promise<CreditNote> {
  const po = await db.pos.get(input.poId)
  if (!po) throw new Error('Order not found')
  if (!input.number.trim()) throw new Error('Enter the credit note number')
  if (input.netPence <= 0) throw new Error('A credit note must be for more than £0')
  const dup = (await db.creditNotes.where('supplierId').equals(po.supplierId).toArray()).find((c) => c.number.trim().toLowerCase() === input.number.trim().toLowerCase())
  if (dup) throw new Error(`Credit note ${input.number} from this supplier is already recorded`)
  if (input.returnId) {
    const r = await db.returns.get(input.returnId)
    if (!r || r.poId !== po.id) throw new Error('That return is not for this order')
    await write('returns', stepReturn(r, 'credited', by.id, `Credit note ${input.number.trim()}`))
  }
  const c: CreditNote = {
    id: uid(), supplierId: po.supplierId, poId: po.id, returnId: input.returnId, number: input.number.trim(), netPence: input.netPence, vatPence: input.vatPence,
    totalPence: input.netPence + input.vatPence, status: 'received', createdBy: by.id, createdAt: nowIso(), version: 1,
  }
  await write('creditNotes', c)
  return c
}

/** Finance or the manager records a credit note. The duplicate-number rule matches recordInvoice(). */
export async function recordCreditNote(input: CreditNoteInput) {
  const u = await requireUser('record_invoice')
  return tx(async () => {
    const c = await addCreditNote(u, input)
    await audit(u, 'credit_note_recorded', 'credit_note', c.id, `${c.number}: ${(c.totalPence / 100).toFixed(2)}`)
    return c
  })
}

/**
 * What is still owed on each unpaid invoice once the supplier's credit notes for the same order are taken off,
 * earliest due first. Pure, so the to-pay list and payInvoice() agree.
 */
export function owedAfterCredits(invoices: Invoice[], credits: CreditNote[]): Map<string, { owedPence: number; creditPence: number }> {
  const out = new Map<string, { owedPence: number; creditPence: number }>()
  const left = new Map<string, number>()
  for (const c of credits) if (c.status === 'received') left.set(c.poId, (left.get(c.poId) ?? 0) + c.totalPence)
  for (const inv of [...invoices].sort((a, b) => a.dueAt.localeCompare(b.dueAt))) {
    if (inv.status === 'paid') { out.set(inv.id, { owedPence: 0, creditPence: 0 }); continue }
    const avail = left.get(inv.poId) ?? 0
    const use = Math.min(avail, inv.totalPence)
    left.set(inv.poId, avail - use)
    out.set(inv.id, { owedPence: inv.totalPence - use, creditPence: use })
  }
  return out
}

export async function amountOwed(invoiceId: string) {
  const inv = await db.invoices.get(invoiceId)
  if (!inv) throw new Error('Invoice not found')
  const [invoices, credits] = await Promise.all([db.invoices.where('poId').equals(inv.poId).toArray(), db.creditNotes.where('poId').equals(inv.poId).toArray()])
  return owedAfterCredits(invoices, credits).get(invoiceId)!
}

async function runMatch(inv: Invoice, po: PurchaseOrder) {
  const items = new Map((await db.supplierItems.toArray()).map((i) => [i.id, i]))
  const s = await getSettings()
  return matchInvoice(po, items, inv, s.matchTolerancePence, inv.lines)
}

export interface InvoiceInput { number: string; netPence: number; vatPence: number; issuedAt: string; dueAt: string; lines?: Invoice['lines'] }

/** Shared by recordInvoice() (clinic) and submitInvoice() (supplier portal): the same rules either way. Call inside tx. */
export async function addInvoice(by: { id: string }, poId: string, input: InvoiceInput): Promise<{ inv: Invoice; po: PurchaseOrder }> {
  const po = await db.pos.get(poId)
  if (!po) throw new Error('Purchase order not found')
  if (!input.number.trim()) throw new Error('Enter the invoice number')
  const dup = (await db.invoices.toArray()).find((i) => i.supplierId === po.supplierId && i.number.trim().toLowerCase() === input.number.trim().toLowerCase())
  if (dup) throw new Error(`Invoice ${input.number} from this supplier is already recorded`)
  let inv: Invoice = {
    id: uid(), poId, supplierId: po.supplierId, number: input.number.trim(), netPence: input.netPence, vatPence: input.vatPence,
    totalPence: input.netPence + input.vatPence, issuedAt: input.issuedAt, dueAt: input.dueAt, status: 'received', matchNotes: [],
    createdBy: by.id, createdAt: nowIso(), version: 1, ...(input.lines?.length ? { lines: input.lines } : {}),
  }
  const m = await runMatch(inv, po)
  inv = { ...step(inv, m.ok ? 'matched' : 'mismatch'), matchNotes: m.notes }
  await write('invoices', inv)
  return { inv, po }
}

export async function recordInvoice(poId: string, input: InvoiceInput) {
  const u = await requireUser('record_invoice')
  return tx(async () => {
    const { inv, po } = await addInvoice(u, poId, input)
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
    const owed = (await amountOwed(id)).owedPence
    const payment: Payment = {
      id: uid(), invoiceId: id, amountPence: owed, method, status: 'initiated',
      idempotencyKey: `${id}:${prior.length + 1}`, by: u.id, at: nowIso(),
    }
    await write('invoices', next)
    await write('payments', payment)
    await audit(u, 'payment_started', 'invoice', id, `${(owed / 100).toFixed(2)} by ${method}${owed !== inv.totalPence ? ' after credits' : ''}`)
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
      await applyCredits(inv.poId)
      const po = await db.pos.get(inv.poId)
      if (po && po.status === 'received') {
        await write('pos', { ...po, status: 'closed', closedAt: nowIso(), version: po.version + 1, history: [...po.history, { at: nowIso(), userId: u.id, from: po.status, to: 'closed', note: 'Invoice paid' }] })
      }
    }
    await audit(u, res.ok ? 'payment_succeeded' : 'payment_failed', 'invoice', id, res.ok ? res.providerRef : res.error)
    return { ok: res.ok, error: res.ok ? undefined : res.error, payment: p }
  })
}

/**
 * "Paid by Direct Debit or on account": closes an approved invoice without the payment adapter (nothing is paid from here).
 * Same people as paying, and the approver still can't be the one who closes it.
 */
export async function markPaidOffline(id: string, method: 'direct_debit' | 'on_account', ref?: string) {
  const u = await requireUser('pay_invoice')
  return tx(async () => {
    const inv = await db.invoices.get(id)
    if (!inv) throw new Error('Invoice not found')
    if (inv.approvedBy === u.id) throw new PermissionError('You approved this invoice, so someone else must close it')
    if ((await db.payments.where('invoiceId').equals(id).toArray()).some((p) => p.status === 'initiated')) throw new Error('A payment for this invoice is already in progress')
    const next = { ...step(inv, 'paid'), settledOffline: { method, ref: ref?.trim() || undefined, at: nowIso(), by: u.id } }
    await write('invoices', next)
    await applyCredits(inv.poId)
    const po = await db.pos.get(inv.poId)
    if (po && po.status === 'received') {
      await write('pos', { ...po, status: 'closed', closedAt: nowIso(), version: po.version + 1, history: [...po.history, { at: nowIso(), userId: u.id, from: po.status, to: 'closed', note: method === 'direct_debit' ? 'Paid by Direct Debit' : 'Paid on account' }] })
    }
    await audit(u, 'invoice_settled_offline', 'invoice', id, `${method === 'direct_debit' ? 'Direct Debit' : 'on account'}${ref ? ` ${ref}` : ''}`)
    return next
  })
}

/** Once an invoice on the order is settled, the credits used against it are marked applied. */
export async function applyCredits(poId: string) {
  const credits = await db.creditNotes.where('poId').equals(poId).toArray()
  const invoices = await db.invoices.where('poId').equals(poId).toArray()
  const used = invoices.filter((i) => i.status === 'paid').reduce((s, i) => s + i.totalPence, 0)
  let budget = used
  for (const c of credits.filter((x) => x.status === 'received').sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (budget <= 0) break
    budget -= c.totalPence
    await write('creditNotes', { ...c, status: 'applied', version: c.version + 1 })
  }
}

export type { User }
