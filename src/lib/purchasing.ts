// Reorder → per-supplier draft POs → approval → email dispatch → tracking → goods in.
// Every step: permission check, state-machine check, one transaction, audit entry, outbox row.

import { db, nowIso, uid } from './db'
import { assertTransition, PO_FLOW, PO_OPEN, PO_RECEIVABLE } from './machine'
import { approvalRoute, bestAndFastest, compareOffers, deliveryFor, DEFAULT_VAT, planBasket, vatOf, type Strategy } from './pricing'
import { accountForSupplier, accountNumberFor, audit, notify, findOrCreateBatch, getSettings, PermissionError, PRACTICE_ID, requireUser, tx, write } from './repo'
import { deriveLevels, descendants, sitePositions, supplyRules, daysUntil, stockedAt, type Position } from './stock'
import { emailAdapter } from './integrations'
import { forecastReorderLines } from './learning'
import { poEmail, poFileName, poPdf, type PODocContext } from './podoc'
import { can } from './permissions'
import type {
  Category, DiscrepancyKind, EmailDispatch, POAmendment, PracticeSupplierAccount, PriceProposal, SignOffRole, Role, SupplierItem, GoodsReceipt, Movement, OrderLine, POStatus, PurchaseOrder, ReceiptLine, Supplier, User,
} from './types'

export class ConflictError extends Error {}

export const PRACTICE_NAME = 'Riverside Dental Group (demo)'

// ---------- helpers ----------

export async function tickedSupplierIds(): Promise<string[]> {
  const m = await db.meta.get('tickedSuppliers')
  if (m) return m.value as string[]
  return (await db.suppliers.toArray()).map((s) => s.id)
}

export async function setTickedSuppliers(ids: string[]) {
  await db.meta.put({ key: 'tickedSuppliers', value: ids })
}

export async function preferredSuppliers(): Promise<Record<string, string>> {
  return ((await db.meta.get('preferredSuppliers'))?.value as Record<string, string>) ?? {}
}

export async function getStrategy(): Promise<Strategy> {
  return ((await db.meta.get('strategy'))?.value as Strategy) ?? 'best_value'
}

export async function setStrategy(s: Strategy) {
  await db.meta.put({ key: 'strategy', value: s })
}

/** Units still to arrive on each open PO line, for the on-order part of the reorder maths. */
export function openLinesFor(pos: PurchaseOrder[], siteId: string, packQty: (supplierItemId: string) => number) {
  return pos
    .filter((p) => p.siteId === siteId && PO_OPEN.includes(p.status))
    .flatMap((p) => p.lines.map((l) => ({ productId: l.productId, units: l.packs * packQty(l.supplierItemId), receivedUnits: l.receivedUnits ?? 0 })))
}

export async function positionsForSite(siteId: string): Promise<Position[]> {
  const [locations, movements, rules, batches, pos, items, settings] = await Promise.all([
    db.locations.toArray(), db.movements.toArray(), db.rules.toArray(), db.batches.toArray(), db.pos.toArray(),
    db.supplierItems.toArray(), getSettings(),
  ])
  // v5: stock on a surgery's top-up shelf counts as issued to that surgery (a par level), like a two-bin system:
  // the store's stock drives supplier orders, and restocking the shelf moves stock out of the store.
  const topUp = new Set(locations.filter((l) => l.topUp).map((l) => l.id))
  const siteIds = new Set([...descendants(locations, siteId)].filter((id) => !topUp.has(id)))
  const packQty = new Map(items.map((i) => [i.id, i.packQty]))
  const levels = deriveLevels(movements)
  return sitePositions({
    siteLocationIds: siteIds,
    levels,
    rules: supplyRules(rules, locations),
    batches,
    openLines: openLinesFor(pos, siteId, (id) => packQty.get(id) ?? 1),
    defaults: { min: settings.defaultMin, max: settings.defaultMax },
    // v4: every product with stock or movements here in the last 90 days is considered; unruled ones are learning.
    stockedProductIds: stockedAt(siteIds, levels, movements),
    unruled: 'learning',
  })
}

export { stockedAt } from './stock'

function totals(lines: OrderLine[], supplier: Supplier) {
  const subtotalPence = lines.reduce((s, l) => s + l.packs * l.unitPricePence, 0)
  const deliveryPence = lines.length ? deliveryFor(supplier, subtotalPence) : 0
  const vatPence = lines.reduce((s, l) => s + vatOf(l.packs * l.unitPricePence, l.vatRate ?? DEFAULT_VAT), 0) + vatOf(deliveryPence)
  return { subtotalPence, deliveryPence, vatPence, totalPence: subtotalPence + deliveryPence + vatPence }
}

/** Totals and approval route worked out again for the order's current lines. */
export async function priced(po: PurchaseOrder): Promise<PurchaseOrder> { return recalc(po) }

/** "Northfield" from "Northfield Dental Supply (demo)": how the screens name a portal supplier. */
export const shortName = (name: string) => name.split(' (')[0].split(' ')[0]

async function recalc(po: PurchaseOrder): Promise<PurchaseOrder> {
  const supplier = (await db.suppliers.get(po.supplierId))!
  const t = totals(po.lines, supplier)
  const r = approvalRoute({ ...po, ...t }, supplier, await getSettings())
  return { ...po, ...t, approvalRoute: r.route, approvalReasons: r.reasons }
}

async function nextRef(siteId: string) {
  const site = await db.locations.get(siteId)
  const m = await db.meta.get('poSeq')
  const n = ((m?.value as number) ?? 0) + 1
  await db.meta.put({ key: 'poSeq', value: n })
  return `RDG-${site?.code ?? 'X'}-${String(n).padStart(4, '0')}`
}

function move(po: PurchaseOrder, to: POStatus, user: User | { id: string }, note?: string): PurchaseOrder {
  assertTransition(PO_FLOW, po.status, to, 'order')
  return { ...po, status: to, version: po.version + 1, history: [...po.history, { at: nowIso(), userId: user.id, from: po.status, to, note }] }
}

async function loadPO(id: string, expectedVersion?: number) {
  const po = await db.pos.get(id)
  if (!po) throw new Error('Order not found')
  if (expectedVersion !== undefined && po.version !== expectedVersion) throw new ConflictError('This order was changed by someone else. Refresh and try again.')
  return po
}

// ---------- reorder → draft POs ----------

export interface ReorderResult { positions: Position[]; created: string[]; merged: string[]; unsourced: { productId: string; reason: string }[]; notes: string[] }

/**
 * Check the site's reorder points and put anything below them onto draft POs, one per supplier.
 * Stock already on an open PO counts, so this is safe to call after every pick.
 * Lines are added to an existing draft for that supplier rather than opening a second PO.
 */
export async function evaluateReorder(siteId: string, onlyProductIds?: string[]): Promise<ReorderResult> {
  const u = await requireUser()
  return tx(async () => {
    const positions = await positionsForSite(siteId)
    const due = positions.filter((p) => p.toOrder > 0 && (!onlyProductIds || onlyProductIds.includes(p.productId)))
    const res: ReorderResult = { positions, created: [], merged: [], unsourced: [], notes: [] }
    // v4: learned levels and confident forecasts can also put a line on a draft, with a plain reason. Rules a person
    // set stay the only trigger for their products, so the original reorder behaviour is unchanged.
    const needs = due.map((d) => ({ productId: d.productId, units: d.toOrder }))
    const reasons = new Map<string, string>()
    for (const f of await forecastReorderLines(siteId, positions, onlyProductIds)) {
      const hit = needs.find((n) => n.productId === f.productId)
      if (hit) hit.units = Math.max(hit.units, f.units); else needs.push({ productId: f.productId, units: f.units })
      reasons.set(f.productId, f.reason)
    }
    if (!needs.length) return res
    const [items, suppliers, ticked, preferred, strategy] = await Promise.all([
      db.supplierItems.toArray(), db.suppliers.toArray(), tickedSupplierIds(), preferredSuppliers(), getStrategy(),
    ])
    const plan = planBasket({ needs, items, suppliers, ticked, strategy, preferred })
    for (const sp of plan.bySupplier) sp.lines = sp.lines.map((l) => (reasons.has(l.productId) ? { ...l, reason: reasons.get(l.productId) } : l))
    res.unsourced = plan.unsourced
    res.notes = plan.notes
    for (const sp of plan.bySupplier) {
      const draft = (await db.pos.where('status').equals('draft').toArray()).find((p) => p.siteId === siteId && p.supplierId === sp.supplierId)
      if (draft) {
        const lines = [...draft.lines]
        for (const l of sp.lines) {
          const i = lines.findIndex((x) => x.supplierItemId === l.supplierItemId)
          if (i >= 0) lines[i] = { ...lines[i], packs: lines[i].packs + l.packs, ...(l.reason ? { reason: l.reason } : {}) }
          else lines.push(l)
        }
        const next = await recalc({ ...draft, lines, version: draft.version + 1 })
        await write('pos', next)
        await audit(u, 'po_lines_added', 'purchase_order', draft.id, `${sp.lines.length} line(s) from reorder`)
        res.merged.push(draft.id)
      } else {
        const at = nowIso()
        const po = await recalc({
          id: uid(), ref: await nextRef(siteId), practiceId: PRACTICE_ID, siteId, supplierId: sp.supplierId, status: 'draft',
          lines: sp.lines, subtotalPence: 0, deliveryPence: 0, vatPence: 0, totalPence: 0, approvalRoute: 'manager', approvalReasons: [],
          createdBy: u.id, createdAt: at, source: 'auto_reorder',
          history: [{ at, userId: u.id, from: null, to: 'draft', note: sp.lines.some((l) => l.reason) ? 'Raised from reorder levels and usage' : 'Raised from reorder levels' }], version: 1,
        })
        await write('pos', po)
        await audit(u, 'po_created', 'purchase_order', po.id, `${po.ref}: ${po.lines.length} line(s)`)
        res.created.push(po.id)
      }
    }
    return res
  })
}

/** Add or change a line on a draft PO by hand (e.g. from the price matrix). Creates the draft if needed. */
export async function setDraftLine(siteId: string, supplierItemId: string, packs: number) {
  const u = await requireUser('draft_order')
  return tx(async () => {
    const item = await db.supplierItems.get(supplierItemId)
    if (!item) throw new Error('Supplier item not found')
    let po = (await db.pos.where('status').equals('draft').toArray()).find((p) => p.siteId === siteId && p.supplierId === item.supplierId)
    const at = nowIso()
    if (!po) {
      po = {
        id: uid(), ref: await nextRef(siteId), practiceId: PRACTICE_ID, siteId, supplierId: item.supplierId, status: 'draft', lines: [],
        subtotalPence: 0, deliveryPence: 0, vatPence: 0, totalPence: 0, approvalRoute: 'manager', approvalReasons: [],
        createdBy: u.id, createdAt: at, source: 'manual', history: [{ at, userId: u.id, from: null, to: 'draft' }], version: 0,
      }
    }
    const lines = po.lines.filter((l) => l.supplierItemId !== supplierItemId)
    if (packs > 0) {
      // the same product from another supplier on another draft is a duplicate: remove it there
      for (const other of (await db.pos.where('status').equals('draft').toArray()).filter((p) => p.siteId === siteId && p.id !== po!.id)) {
        if (other.lines.some((l) => l.productId === item.productId)) {
          await write('pos', await recalc({ ...other, lines: other.lines.filter((l) => l.productId !== item.productId), version: other.version + 1 }))
        }
      }
      lines.push({ productId: item.productId, supplierItemId, supplierId: item.supplierId, packs, unitPricePence: item.pricePence, vatRate: item.vatRate ?? DEFAULT_VAT })
    }
    const next = await recalc({ ...po, lines, version: po.version + 1 })
    await write('pos', next)
    await audit(u, 'po_line_set', 'purchase_order', next.id, `${item.sku} x${packs}`)
    return next
  })
}

/**
 * Tomorrow's list: put the fastest in-stock offer for each short item on a draft order and mark that order
 * urgent with the date it is needed by. Lines go through setDraftLine(), so the usual one-draft-per-supplier
 * and no-duplicates rules hold. Nothing is sent: the order still needs approving.
 */
export async function orderFastest(siteId: string, needs: { productIds: string[]; units: number }[], neededBy: string) {
  await requireUser('draft_order')
  return tx(async () => {
    const [items, suppliers, ticked] = await Promise.all([db.supplierItems.toArray(), db.suppliers.toArray(), tickedSupplierIds()])
    const poIds = new Set<string>()
    const unsourced: string[] = []
    for (const n of needs) {
      const offers = n.productIds.flatMap((pid) => compareOffers(pid, n.units, items, suppliers, ticked)).filter((o) => o.inStock)
      const fastest = bestAndFastest(offers).fastest
      if (!fastest) { unsourced.push(n.productIds[0]); continue }
      const existing = (await db.pos.where('status').equals('draft').toArray()).find((p) => p.siteId === siteId && p.supplierId === fastest.supplier.id)
      const have = existing?.lines.find((l) => l.supplierItemId === fastest.item.id)?.packs ?? 0
      const po = await setDraftLine(siteId, fastest.item.id, Math.max(have, fastest.packs))
      poIds.add(po.id)
    }
    const u = await requireUser('draft_order')
    const out = []
    for (const id of poIds) {
      const po = await loadPO(id)
      const next = { ...po, urgent: true, neededBy: po.neededBy && po.neededBy < neededBy ? po.neededBy : neededBy, version: po.version + 1 }
      await write('pos', next)
      await audit(u, 'po_marked_urgent', 'purchase_order', id, `${po.ref}: needed by ${neededBy}`)
      out.push(next)
    }
    return { orders: out, unsourced }
  })
}

// ---------- approval ----------

export async function submitPO(id: string, expectedVersion?: number) {
  const u = await requireUser('draft_order')
  return tx(async () => {
    const po = await recalc(await loadPO(id, expectedVersion))
    if (!po.lines.length) throw new Error('This order has no lines')
    if (po.approvalRoute === 'auto') {
      const next = { ...move(po, 'approved', { id: 'system' }, po.approvalReasons.join('; ')), approvedBy: 'system', approvedAt: nowIso() }
      await write('pos', next)
      await audit(u, 'po_auto_approved', 'purchase_order', id, `${po.ref}: ${po.approvalReasons.join('; ')}`)
      return next
    }
    const next = move(po, 'pending_approval', u, po.approvalReasons.join('; '))
    await write('pos', next)
    await audit(u, 'po_submitted', 'purchase_order', id, `${po.ref} → ${po.approvalRoute} sign-off`)
    return next
  })
}

export async function approvePO(id: string, expectedVersion?: number) {
  const u = await requireUser('approve_order')
  return tx(async () => {
    const po = await loadPO(id, expectedVersion)
    if (po.approvalRoute === 'owner' && !can(u.role, 'approve_order_high')) throw new PermissionError('This order is over the owner sign-off limit')
    if (po.createdBy === u.id && po.source === 'manual') throw new PermissionError('You raised this order, so someone else must approve it')
    const next = { ...move(po, 'approved', u), approvedBy: u.id, approvedAt: nowIso() }
    await write('pos', next)
    await audit(u, 'po_approved', 'purchase_order', id, po.ref)
    return next
  })
}

export async function rejectPO(id: string, reason: string) {
  const u = await requireUser('approve_order')
  if (!reason.trim()) throw new Error('Give a reason')
  return tx(async () => {
    const po = await loadPO(id)
    const next = { ...move(po, 'rejected', u, reason), rejectedReason: reason }
    await write('pos', next)
    await audit(u, 'po_rejected', 'purchase_order', id, `${po.ref}: ${reason}`)
    return next
  })
}

export async function reopenPO(id: string) {
  const u = await requireUser('draft_order')
  return tx(async () => {
    const po = await loadPO(id)
    const next = await recalc({ ...move(po, 'draft', u), rejectedReason: undefined })
    await write('pos', next)
    await audit(u, 'po_reopened', 'purchase_order', id, po.ref)
    return next
  })
}

export async function cancelPO(id: string, reason: string) {
  const u = await requireUser('draft_order')
  return tx(async () => {
    const po = await loadPO(id)
    if (!['draft', 'pending_approval'].includes(po.status) && !can(u.role, 'approve_order')) throw new PermissionError('Only a manager can cancel an approved order')
    const next = move(po, 'cancelled', u, reason)
    await write('pos', next)
    await audit(u, 'po_cancelled', 'purchase_order', id, `${po.ref}: ${reason}`)
    return next
  })
}

// ---------- dispatch ----------

export async function poContext(po: PurchaseOrder): Promise<PODocContext> {
  const [supplier, products, items, site, approver] = await Promise.all([
    db.suppliers.get(po.supplierId), db.products.toArray(), db.supplierItems.toArray(), db.locations.get(po.siteId),
    po.approvedBy && po.approvedBy !== 'system' ? db.users.get(po.approvedBy) : undefined,
  ])
  return {
    po, supplier: supplier!, site, practiceName: PRACTICE_NAME,
    products: new Map(products.map((p) => [p.id, p])), items: new Map(items.map((i) => [i.id, i])),
    deliveryAddress: `${PRACTICE_NAME}, ${site?.name ?? ''} site (demo address)`,
    accountNumber: await accountNumberFor(po.supplierId),
    approvedByName: po.approvedBy === 'system' ? 'auto-approval rules' : approver?.name,
  }
}

/**
 * Email the PO with its PDF. Two transactions around the send so a failure is recorded
 * (send_failed + the error) and can be retried; a PO already sent can't be sent again.
 */
export async function sendPO(id: string): Promise<{ ok: boolean; error?: string; channel?: 'portal' | 'email' }> {
  const u = await requireUser('send_po')
  const po = await loadPO(id)
  const sending = move(po, 'sending', u)
  const supplier = (await db.suppliers.get(po.supplierId))!
  const account = await accountForSupplier(po.supplierId)
  if (account?.portal === 'active') return sendToPortal(u, po, supplier, account)
  if (!supplier.orderEmail) throw new Error(`${supplier.name} doesn't take orders by email. Use the links and checklist, then mark it as placed.`)
  await tx(async () => { await write('pos', sending) })
  const ctx = await poContext(sending)
  const { subject, body } = poEmail(ctx)
  const settings = await getSettings()
  if (settings.simulateEmailFailure) {
    emailAdapter.failNext = true
    await db.meta.put({ key: 'settings', value: { ...settings, simulateEmailFailure: false } })
  }
  const result = await emailAdapter.send({ to: supplier.orderEmail, subject, body, attachment: { name: poFileName(po), bytes: poPdf(ctx), type: 'application/pdf' } })
  return tx(async () => {
    const prior = await db.emails.where('poId').equals(id).count()
    const d: EmailDispatch = {
      id: uid(), poId: id, to: supplier.orderEmail!, subject, body, attachmentName: poFileName(po),
      status: result.ok ? 'sent' : 'failed', attempts: prior + 1, error: result.ok ? undefined : result.error,
      providerRef: result.ok ? result.providerRef : undefined, at: nowIso(), by: u.id,
    }
    await write('emails', d)
    const cur = await loadPO(id)
    const next = result.ok ? { ...move(cur, 'sent', u, `Emailed to ${d.to}`), sentAt: d.at } : move(cur, 'send_failed', u, result.error)
    await write('pos', next)
    await audit(u, result.ok ? 'po_emailed' : 'po_email_failed', 'purchase_order', id, result.ok ? `${po.ref} to ${d.to}` : `${po.ref}: ${result.error}`)
    return result.ok ? { ok: true } : { ok: false, error: result.error }
  })
}

/** The supplier's portal is switched on: the order lands there instead of an email. Nothing is emailed. */
async function sendToPortal(u: User, po: PurchaseOrder, supplier: Supplier, account: PracticeSupplierAccount) {
  return tx(async () => {
    const cur = await loadPO(po.id)
    const note = `Sent to ${shortName(supplier.name)}'s portal`
    const at = nowIso()
    const next: PurchaseOrder = { ...move(move(cur, 'sending', u), 'sent', u, note), sentAt: at, supplierOrgId: account.supplierOrgId, amendments: cur.amendments ?? [] }
    await write('pos', next)
    const prior = await db.emails.where('poId').equals(po.id).count()
    await write('emails', {
      id: uid(), poId: po.id, to: `${supplier.name} portal`, subject: `Order ${po.ref}`, body: '(sent to the supplier portal)', attachmentName: poFileName(po),
      status: 'sent', attempts: prior + 1, channel: 'portal', providerRef: `portal-${po.id}`, at, by: u.id,
    } satisfies EmailDispatch)
    await notify({ audience: `org:${account.supplierOrgId}`, kind: 'new_order', text: `New order ${po.ref} from ${PRACTICE_NAME}${po.urgent ? ` (needed by ${po.neededBy})` : ''}`, poId: po.id, action: true })
    await audit(u, 'po_sent_portal', 'purchase_order', po.id, `${po.ref}: ${note}`)
    return { ok: true, channel: 'portal' as const }
  })
}

/** For suppliers without email ordering: a person places it on the supplier's site or by phone and records that here. */
export async function markPlacedManually(id: string, how: string) {
  const u = await requireUser('send_po')
  return tx(async () => {
    const po = await loadPO(id)
    const next = { ...move(move(po, 'sending', u), 'sent', u, `Placed by ${how}`), sentAt: nowIso() }
    await write('pos', next)
    await audit(u, 'po_placed_manually', 'purchase_order', id, `${po.ref} by ${how}`)
    return next
  })
}

export async function markAcknowledged(id: string, note?: string) {
  const u = await requireUser('send_po')
  return tx(async () => {
    const po = await loadPO(id)
    const next = { ...move(po, 'acknowledged', u, note), acknowledgedAt: nowIso() }
    await write('pos', next)
    await audit(u, 'po_acknowledged', 'purchase_order', id, note)
    return next
  })
}

export async function markDispatched(id: string, expectedBy?: string) {
  const u = await requireUser('receive')
  return tx(async () => {
    const po = await loadPO(id)
    const next = { ...move(po, 'dispatched', u, expectedBy ? `Expected ${expectedBy}` : undefined), dispatchedAt: nowIso(), expectedBy: expectedBy ?? po.expectedBy }
    await write('pos', next)
    await audit(u, 'po_dispatched', 'purchase_order', id, expectedBy)
    return next
  })
}

// ---------- goods in ----------

export interface ReceiveInput {
  productId: string
  /** Shelf to put it on; defaults to the delivery location. */
  locationId?: string
  units: number
  lot?: string
  expiry?: string
  damagedUnits?: number
}

/** Days of shelf life below which a delivery is flagged as short-dated. */
export const SHORT_DATED_DAYS = 90

/**
 * Book a delivery into the store. Each line is checked: items not on the PO, expired or
 * recalled batches are refused; damaged units are not accepted; short and over deliveries
 * and short-dated stock are flagged. Accepted units become 'receive' movements.
 */
export async function receiveGoods(poId: string, locationId: string, input: ReceiveInput[], opts: { asnId?: string } = {}): Promise<GoodsReceipt> {
  const u = await requireUser('receive')
  return tx(async () => {
    const po = await loadPO(poId)
    const asn = opts.asnId ? await db.asns.get(opts.asnId) : undefined
    if (opts.asnId && (!asn || asn.poId !== poId)) throw new Error('That shipment is not for this order')
    if (!PO_RECEIVABLE.includes(po.status)) throw new Error(`Can't book in an order that is ${po.status.replace(/_/g, ' ')}`)
    const items = new Map((await db.supplierItems.toArray()).map((i) => [i.id, i]))
    const lines = po.lines.map((l) => ({ ...l }))
    const out: ReceiptLine[] = []
    const at = nowIso()
    const groupId = uid()
    for (const r of input) {
      if (r.units <= 0) continue
      const product = await db.products.get(r.productId)
      const line = lines.find((l) => l.productId === r.productId)
      let accepted = r.units - (r.damagedUnits ?? 0)
      let discrepancy: DiscrepancyKind | undefined
      let note: string | undefined
      let batchId: string | undefined
      if (!line) { discrepancy = 'wrong_item'; accepted = 0; note = 'Not on this order: return to supplier or book in separately' }
      if (product?.trackBatch && !r.lot && line) note = 'No batch recorded'
      if (r.lot && product) {
        const b = await findOrCreateBatch(product.id, r.lot, r.expiry)
        batchId = b.id
        if (b.recalled) { discrepancy = 'recalled'; accepted = 0; note = `Batch recalled ${b.recallRef ?? ''}`.trim() }
        else if (r.expiry && daysUntil(r.expiry) < 0) { discrepancy = 'expired'; accepted = 0; note = `Expired ${r.expiry}` }
        else if (r.expiry && daysUntil(r.expiry) < SHORT_DATED_DAYS) { discrepancy = 'short_dated'; note = `Only ${daysUntil(r.expiry)} days of shelf life` }
      }
      if (!discrepancy && (r.damagedUnits ?? 0) > 0) { discrepancy = 'damaged'; note = `${r.damagedUnits} damaged, not accepted` }
      // The ASN pre-fills; the scan decides. A lot the supplier didn't list is recorded, and the scanned lot is what is stored.
      if (asn && r.lot && product?.trackBatch) {
        const listed = asn.lines.filter((a) => a.productId === r.productId).map((a) => a.lot)
        if (!listed.includes(r.lot)) {
          const msg = `Lot ${r.lot} was not on the supplier's shipping note (${listed.filter(Boolean).join(', ') || 'no lot listed'})`
          if (!discrepancy) { discrepancy = 'asn_mismatch'; note = msg } else note = `${note ?? ''}; ${msg}`
        }
      }
      if (line && accepted > 0) {
        const ordered = line.packs * (items.get(line.supplierItemId)?.packQty ?? 1)
        const before = line.receivedUnits ?? 0
        line.receivedUnits = before + accepted
        if (!discrepancy && line.receivedUnits > ordered) { discrepancy = 'over'; note = `${line.receivedUnits - ordered} more than ordered` }
        const m: Movement = {
          id: uid(), practiceId: PRACTICE_ID, locationId: r.locationId ?? locationId, productId: r.productId, batchId, type: 'receive', qty: accepted,
          groupId, userId: u.id, at, note: `Goods in ${po.ref}`,
        }
        await write('movements', m)
      }
      out.push({ productId: r.productId, units: r.units, batchId, lot: r.lot, expiry: r.expiry, accepted: Math.max(0, accepted), discrepancy, note })
    }
    // lines with nothing yet: short
    for (const l of lines) {
      const ordered = l.packs * (items.get(l.supplierItemId)?.packQty ?? 1)
      if ((l.receivedUnits ?? 0) < ordered && !out.some((o) => o.productId === l.productId)) {
        out.push({ productId: l.productId, units: 0, accepted: 0, discrepancy: 'short', note: `${ordered - (l.receivedUnits ?? 0)} still to come` })
      } else if ((l.receivedUnits ?? 0) < ordered) {
        const o = out.find((x) => x.productId === l.productId)!
        if (!o.discrepancy) { o.discrepancy = 'short'; o.note = `${ordered - (l.receivedUnits ?? 0)} still to come` }
      }
    }
    const complete = lines.every((l) => (l.receivedUnits ?? 0) >= l.packs * (items.get(l.supplierItemId)?.packQty ?? 1))
    const to: POStatus = complete ? 'received' : 'part_received'
    const next = { ...move({ ...po, lines }, to, u, `${out.filter((o) => o.accepted).length} line(s) booked in`), receivedAt: complete ? at : po.receivedAt }
    await write('pos', next)
    const receipt: GoodsReceipt = { id: uid(), poId, siteId: po.siteId, locationId, lines: out, receivedBy: u.id, at }
    await write('receipts', receipt)
    if (asn) await write('asns', { ...asn, status: 'received' as const })
    if (po.supplierOrgId) await notify({ audience: `org:${po.supplierOrgId}`, kind: 'delivered', text: `${po.ref} ${complete ? 'delivered' : 'part delivered'}`, poId, action: false })
    const issues = out.filter((o) => o.discrepancy)
    await audit(u, 'goods_in', 'purchase_order', poId, `${po.ref}: ${out.reduce((s, o) => s + o.accepted, 0)} units in${issues.length ? `, ${issues.length} discrepanc${issues.length > 1 ? 'ies' : 'y'}` : ''}`)
    return receipt
  })
}

/** Accept a short delivery as final. Whatever didn't come drops off "on order" and is reordered if still needed. */
export async function closeShort(id: string, reason: string) {
  const u = await requireUser('approve_order')
  return tx(async () => {
    const po = await loadPO(id)
    const next = { ...move(po, 'closed', u, reason), closedAt: nowIso() }
    await write('pos', next)
    await audit(u, 'po_closed_short', 'purchase_order', id, `${po.ref}: ${reason}`)
    return next
  })
}

/** Open POs a scanned product could be received against, most recently sent first. */
export async function receivableFor(siteId: string, productId?: string) {
  const pos = (await db.pos.toArray()).filter((p) => p.siteId === siteId && PO_RECEIVABLE.includes(p.status))
  return pos.filter((p) => !productId || p.lines.some((l) => l.productId === productId))
    .sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''))
}

// ---------- supplier changes (clinic side) ----------

/** Which practice roles can give each kind of sign-off on a supplier's proposed change. */
export const SIGN_OFF_BY: Record<SignOffRole, Role[]> = {
  clinician: ['dentist', 'associate', 'owner'],
  manager: ['manager', 'owner'],
  owner: ['owner'],
}

export interface ChangeDecision { amendmentId: string; accept: boolean; reason?: string }

/** Apply accepted amendments to the lines. Rejected ones leave the original line as it was. Pure. */
export function applyAmendments(lines: OrderLine[], amendments: POAmendment[], items: Map<string, SupplierItem>): OrderLine[] {
  const out = lines.map((l) => ({ ...l }))
  const drop = new Set<number>()
  for (const a of amendments.filter((x) => x.status === 'accepted')) {
    const l = out[a.lineIndex]
    if (!l) continue
    if (a.kind === 'substitute' && a.proposed.supplierItemId) {
      const it = items.get(a.proposed.supplierItemId)
      out[a.lineIndex] = { ...l, productId: it?.productId ?? l.productId, supplierItemId: a.proposed.supplierItemId, unitPricePence: a.proposed.unitPricePence ?? it?.pricePence ?? l.unitPricePence, packs: a.proposed.packs ?? l.packs, vatRate: it?.vatRate ?? l.vatRate }
    } else if (a.kind === 'quantity' && a.proposed.packs !== undefined) out[a.lineIndex] = { ...l, packs: a.proposed.packs }
    else if (a.kind === 'price' && a.proposed.unitPricePence !== undefined) out[a.lineIndex] = { ...l, unitPricePence: a.proposed.unitPricePence }
    else if (a.kind === 'backorder') out[a.lineIndex] = { ...l, backorderedUntil: a.proposed.eta }
    else if (a.kind === 'cancel_line') drop.add(a.lineIndex)
  }
  return out.filter((_, i) => !drop.has(i))
}

/**
 * The practice answers the supplier's proposed changes. Each accept adds the sign-offs this person can give;
 * an amendment is accepted once every role it needs has signed. Whoever raised a manual order can't give the
 * money sign-off (as in approvePO). When nothing is pending, accepted changes are applied, totals and the
 * approval route are worked out again, and the order goes back to acknowledged.
 */
export async function respondToChanges(poId: string, decisions: ChangeDecision[], expectedVersion?: number) {
  const u = await requireUser()
  return tx(async () => {
    const po = await loadPO(poId, expectedVersion)
    if (po.status !== 'changes_proposed') throw new Error('There are no changes waiting on this order')
    const at = nowIso()
    const amendments = (po.amendments ?? []).map((a) => ({ ...a, signOffs: [...a.signOffs] }))
    for (const d of decisions) {
      const a = amendments.find((x) => x.id === d.amendmentId)
      if (!a || a.status !== 'pending') throw new Error('That change has already been decided')
      const mine = a.needs.filter((r) => SIGN_OFF_BY[r].includes(u.role) && !a.signOffs.some((s) => s.role === r))
      const money = (r: SignOffRole) => r === 'manager' || r === 'owner'
      const allowed = mine.filter((r) => !(money(r) && po.source === 'manual' && po.createdBy === u.id))
      const general = a.needs.length === 0 && (can(u.role, 'approve_order') || can(u.role, 'draft_order'))
      if (!allowed.length && !general) {
        if (mine.length) throw new PermissionError('You raised this order, so someone else must sign off the extra cost')
        throw new PermissionError(`This change needs ${a.needs.join(' and ')} sign-off`)
      }
      if (!d.accept) { a.status = 'rejected'; a.decidedAt = at; continue }
      for (const r of allowed) a.signOffs.push({ role: r, userId: u.id, at })
      if (a.needs.every((r) => a.signOffs.some((s) => s.role === r))) { a.status = 'accepted'; a.decidedAt = at }
    }
    let next: PurchaseOrder = { ...po, amendments, version: po.version + 1 }
    const pending = amendments.filter((a) => a.status === 'pending')
    if (!pending.length) {
      const items = new Map((await db.supplierItems.toArray()).map((i) => [i.id, i]))
      const accepted = amendments.filter((a) => a.status === 'accepted')
      next = await recalc({ ...next, lines: applyAmendments(po.lines, amendments, items) })
      next = { ...move({ ...next, version: po.version }, 'acknowledged', u, `${accepted.length} change(s) accepted, ${amendments.length - accepted.length} kept as ordered`), acknowledgedAt: po.acknowledgedAt ?? at }
      if (po.supplierOrgId) await notify({ audience: `org:${po.supplierOrgId}`, kind: 'change_decided', text: `${po.ref}: ${accepted.length} change(s) accepted, ${amendments.length - accepted.length} declined. Ready to dispatch.`, poId, action: true })
    }
    await write('pos', next)
    await audit(u, 'po_changes_answered', 'purchase_order', poId, decisions.map((d) => `${d.accept ? 'accept' : 'reject'} ${d.amendmentId}`).join(', '))
    return next
  })
}

/** The practice lets a supplier propose swaps in more categories (e.g. components), or fewer. */
export async function setNoSubstitute(accountId: string, categories: Category[]) {
  const u = await requireUser('edit_catalogue')
  return tx(async () => {
    const a = await db.supplierAccounts.get(accountId)
    if (!a) throw new Error('Account not found')
    await write('supplierAccounts', { ...a, noSubstituteCategories: categories })
    await audit(u, 'no_substitute_set', 'supplier_account', accountId, categories.join(', ') || 'none')
  })
}

/** Accept a supplier's dated price list: the practice's prices change; approved orders keep their frozen prices. */
export async function acceptPriceList(proposalId: string) {
  const u = await requireUser('edit_catalogue')
  return tx(async () => {
    const p = await db.priceProposals.get(proposalId)
    if (!p) throw new Error('Price list not found')
    if (p.status !== 'pending') throw new Error('This price list has already been decided')
    const items = await db.supplierItems.where('supplierId').equals(p.supplierId).toArray()
    let changed = 0
    const skipped: string[] = []
    for (const r of p.rows) {
      const it = items.find((i) => i.id === r.supplierItemId || i.sku === r.sku)
      if (!it) { skipped.push(r.sku); continue }
      await write('supplierItems', {
        ...it, pricePence: r.pricePence, packQty: r.packQty ?? it.packQty, priceUpdatedAt: p.effectiveFrom > nowIso().slice(0, 10) ? p.effectiveFrom : nowIso(),
        // v6 (C3): a portal price says so, and which price list it came from
        priceSource: 'portal', priceSourceId: p.id, demo: it.demo,
        ...(r.ref ? { manufacturerRef: r.ref } : {}), ...(r.gtin14 ? { gtin14: r.gtin14 } : {}), ...(r.unitsPerPack ? { unitsPerPack: r.unitsPerPack } : {}),
        ...(r.packDescription ? { packDescription: r.packDescription } : {}), ...(r.listPricePence !== undefined ? { listPricePence: r.listPricePence } : {}),
      })
      changed++
    }
    const next: PriceProposal = { ...p, status: 'accepted', decidedBy: u.id, decidedAt: nowIso() }
    await write('priceProposals', next)
    await notify({ audience: `org:${p.supplierOrgId}`, kind: 'price_list', text: `Price list from ${p.effectiveFrom} accepted`, action: false })
    await audit(u, 'price_list_accepted', 'price_proposal', proposalId, `${changed} price(s) updated${skipped.length ? `; not in catalogue: ${skipped.join(', ')}` : ''}`)
    return { changed, skipped }
  })
}
