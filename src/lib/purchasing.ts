// Reorder → per-supplier draft POs → approval → email dispatch → tracking → goods in.
// Every step: permission check, state-machine check, one transaction, audit entry, outbox row.

import { db, nowIso, uid } from './db'
import { assertTransition, PO_FLOW, PO_OPEN, PO_RECEIVABLE } from './machine'
import { approvalRoute, bestAndFastest, compareOffers, deliveryFor, DEFAULT_VAT, planBasket, vatOf, type Strategy } from './pricing'
import { audit, findOrCreateBatch, getSettings, PermissionError, PRACTICE_ID, requireUser, tx, write } from './repo'
import { deriveLevels, descendants, sitePositions, daysUntil, type Position } from './stock'
import { emailAdapter } from './integrations'
import { poEmail, poFileName, poPdf, type PODocContext } from './podoc'
import { can } from './permissions'
import type {
  DiscrepancyKind, EmailDispatch, GoodsReceipt, Movement, OrderLine, POStatus, PurchaseOrder, ReceiptLine, Supplier, User,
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
  const siteIds = descendants(locations, siteId)
  const packQty = new Map(items.map((i) => [i.id, i.packQty]))
  return sitePositions({
    siteLocationIds: siteIds,
    levels: deriveLevels(movements),
    rules,
    batches,
    openLines: openLinesFor(pos, siteId, (id) => packQty.get(id) ?? 1),
    defaults: { min: settings.defaultMin, max: settings.defaultMax },
  })
}

function totals(lines: OrderLine[], supplier: Supplier) {
  const subtotalPence = lines.reduce((s, l) => s + l.packs * l.unitPricePence, 0)
  const deliveryPence = lines.length ? deliveryFor(supplier, subtotalPence) : 0
  const vatPence = lines.reduce((s, l) => s + vatOf(l.packs * l.unitPricePence, l.vatRate ?? DEFAULT_VAT), 0) + vatOf(deliveryPence)
  return { subtotalPence, deliveryPence, vatPence, totalPence: subtotalPence + deliveryPence + vatPence }
}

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
    if (!due.length) return res
    const [items, suppliers, ticked, preferred, strategy] = await Promise.all([
      db.supplierItems.toArray(), db.suppliers.toArray(), tickedSupplierIds(), preferredSuppliers(), getStrategy(),
    ])
    const plan = planBasket({ needs: due.map((d) => ({ productId: d.productId, units: d.toOrder })), items, suppliers, ticked, strategy, preferred })
    res.unsourced = plan.unsourced
    res.notes = plan.notes
    for (const sp of plan.bySupplier) {
      const draft = (await db.pos.where('status').equals('draft').toArray()).find((p) => p.siteId === siteId && p.supplierId === sp.supplierId)
      if (draft) {
        const lines = [...draft.lines]
        for (const l of sp.lines) {
          const i = lines.findIndex((x) => x.supplierItemId === l.supplierItemId)
          if (i >= 0) lines[i] = { ...lines[i], packs: lines[i].packs + l.packs }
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
          history: [{ at, userId: u.id, from: null, to: 'draft', note: 'Raised from reorder levels' }], version: 1,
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
    accountNumber: (await db.meta.get(`account:${po.supplierId}`))?.value as string | undefined,
    approvedByName: po.approvedBy === 'system' ? 'auto-approval rules' : approver?.name,
  }
}

/**
 * Email the PO with its PDF. Two transactions around the send so a failure is recorded
 * (send_failed + the error) and can be retried; a PO already sent can't be sent again.
 */
export async function sendPO(id: string): Promise<{ ok: boolean; error?: string }> {
  const u = await requireUser('send_po')
  const po = await loadPO(id)
  const sending = move(po, 'sending', u)
  const supplier = (await db.suppliers.get(po.supplierId))!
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
export async function receiveGoods(poId: string, locationId: string, input: ReceiveInput[]): Promise<GoodsReceipt> {
  const u = await requireUser('receive')
  return tx(async () => {
    const po = await loadPO(poId)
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
