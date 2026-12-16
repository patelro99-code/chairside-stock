// Returns to suppliers: "Send back" from a delivery or an order, the supplier's authorisation (RMA),
// the item leaving the building (a 'return_out' movement), and the credit note that closes it.

import { db, nowIso, uid } from './db'
import { assertTransition, RETURN_FLOW } from './machine'
import { audit, PRACTICE_ID, requireUser, tx, write } from './repo'
import type { DiscrepancyKind, GoodsReceipt, Movement, ReturnLine, ReturnReason, ReturnRequest, ReturnStatus } from './types'

export function stepReturn(r: ReturnRequest, to: ReturnStatus, userId: string, note?: string): ReturnRequest {
  assertTransition(RETURN_FLOW, r.status, to, 'return')
  return { ...r, status: to, version: r.version + 1, history: [...r.history, { at: nowIso(), userId, from: r.status, to, note }] }
}

const RETURNABLE: Partial<Record<DiscrepancyKind, ReturnReason>> = {
  damaged: 'damaged', wrong_item: 'wrong_item', short_dated: 'short_dated', expired: 'expired', recalled: 'recalled', over: 'over',
}

/** Turn a delivery's problems into return lines: refused units were never in stock; accepted ones come off their shelf. */
export function returnLinesFromReceipt(receipt: GoodsReceipt): ReturnLine[] {
  const out: ReturnLine[] = []
  for (const l of receipt.lines) {
    const reason = l.discrepancy && RETURNABLE[l.discrepancy]
    if (!reason) continue
    if (reason === 'damaged') { const n = l.units - l.accepted; if (n > 0) out.push({ productId: l.productId, batchId: l.batchId, units: n, reason }) }
    else if (reason === 'over') { const n = Number(/(\d+) more than ordered/.exec(l.note ?? '')?.[1] ?? 0); if (n > 0) out.push({ productId: l.productId, batchId: l.batchId, units: n, reason, fromLocationId: receipt.locationId }) }
    else if (reason === 'short_dated') out.push({ productId: l.productId, batchId: l.batchId, units: l.accepted, reason, fromLocationId: receipt.locationId })
    else out.push({ productId: l.productId, batchId: l.batchId, units: l.units, reason })
  }
  return out
}

export async function loadReturn(id: string, expectedVersion?: number) {
  const r = await db.returns.get(id)
  if (!r) throw new Error('Return not found')
  if (expectedVersion !== undefined && r.version !== expectedVersion) throw new Error('This return was changed by someone else. Refresh and try again.')
  return r
}

/** "Send back": a nurse or manager asks the supplier to take items back. */
export async function createReturn(poId: string, lines: ReturnLine[]) {
  const u = await requireUser('receive')
  const clean = lines.filter((l) => l.units > 0)
  if (!clean.length) throw new Error('Choose at least one item to send back')
  return tx(async () => {
    const po = await db.pos.get(poId)
    if (!po) throw new Error('Order not found')
    for (const l of clean) if (!po.lines.some((x) => x.productId === l.productId) && l.reason !== 'wrong_item') throw new Error('That item is not on this order')
    const at = nowIso()
    const r: ReturnRequest = {
      id: uid(), poId, supplierId: po.supplierId, lines: clean, status: 'requested', requestedBy: u.id, requestedAt: at,
      history: [{ at, userId: u.id, from: null, to: 'requested' }], version: 1,
    }
    await write('returns', r)
    await audit(u, 'return_requested', 'return', r.id, `${po.ref}: ${clean.reduce((s, l) => s + l.units, 0)} unit(s)`)
    return r
  })
}

/** For suppliers not on the portal: the manager records the RMA number the supplier gave by phone or email. */
export async function recordReturnAuthorised(id: string, rmaRef: string) {
  const u = await requireUser('approve_order')
  if (!rmaRef.trim()) throw new Error("Enter the supplier's returns number")
  return tx(async () => {
    const r = await loadReturn(id)
    const next = { ...stepReturn(r, 'authorised', u.id, `RMA ${rmaRef.trim()}`), rmaRef: rmaRef.trim(), authorisedAt: nowIso() }
    await write('returns', next)
    await audit(u, 'return_authorised', 'return', id, rmaRef.trim())
    return next
  })
}

/** The nurse confirms the parcel has left the building. Units that were in stock come off their shelf. */
export async function confirmReturnCollected(id: string) {
  const u = await requireUser('receive')
  return tx(async () => {
    const r = await loadReturn(id)
    const at = nowIso()
    const next = { ...stepReturn(r, 'collected', u.id), collectedAt: at, collectedBy: u.id }
    const po = await db.pos.get(r.poId)
    const store = po && (await db.locations.filter((l) => !!l.store && l.parentId === po.siteId).first())
    for (const l of r.lines) {
      const m: Movement = {
        id: uid(), practiceId: PRACTICE_ID, locationId: l.fromLocationId ?? store?.id ?? po?.siteId ?? 'unknown', productId: l.productId, batchId: l.batchId,
        type: 'return_out', qty: l.fromLocationId ? -l.units : 0, groupId: r.id, userId: u.id, at,
        note: l.fromLocationId ? `Returned to supplier (${l.reason})` : `Returned to supplier (${l.reason}); refused at delivery so never in stock`,
      }
      await write('movements', m)
    }
    await write('returns', next)
    await audit(u, 'return_collected', 'return', id, `${r.lines.length} line(s) left the building`)
    return next
  })
}

export const RETURN_REASON_LABEL: Record<ReturnReason, string> = {
  damaged: 'Damaged', wrong_item: 'Wrong item', short_dated: 'Runs out too soon', expired: 'Expired', recalled: 'Recalled', over: 'Sent too many',
}
export const RETURN_STATUS_LABEL: Record<ReturnStatus, string> = {
  requested: 'Waiting for the supplier to agree', authorised: 'Supplier agreed: ready to go', collected: 'Collected', credited: 'Credited', rejected: 'Supplier refused',
}
