// Chairside request flow:
// dentist asks → nurse checks the room → (in room) use it, done
//                                      → (not in room) go to the store cupboard → scan, checks → use it, done
// Every unit taken is a 'use' movement against the exact shelf and batch, attributed to the nurse,
// followed by a reorder check that counts stock already on order.

import { db, nowIso, uid } from './db'
import { assertTransition, REQUEST_FLOW } from './machine'
import { audit, PRACTICE_ID, requireUser, tx, write } from './repo'
import { deriveLevels, descendants, fefo, pickChecks, siteOf, type PickIssue } from './stock'
import { evaluateReorder, ConflictError, type ReorderResult } from './purchasing'
import type { Batch, ChairsideRequest, Location, Movement, RequestStatus, Substitution, User } from './types'
import { allowedProducts, effectiveSubstitution } from './catalogue'

export class PickBlockedError extends Error {
  issues: PickIssue[]
  constructor(issues: PickIssue[]) { super(issues.map((i) => i.message).join(' · ')); this.issues = issues }
}
export class NeedsConfirmError extends Error {
  issues: PickIssue[]
  constructor(issues: PickIssue[]) { super(issues.map((i) => i.message).join(' · ')); this.issues = issues }
}

export interface Availability {
  /** Usable units per location (shelf), with the batch to take first. */
  spots: { locationId: string; qty: number; batch?: Batch }[]
  total: number
}

/** Where the product can be taken from under a root location (a surgery, or the whole site). */
export async function availability(rootId: string, productId: string, exclude?: Set<string>): Promise<Availability> {
  const [locations, movements, batches] = await Promise.all([db.locations.toArray(), db.movements.where('productId').equals(productId).toArray(), db.batches.where('productId').equals(productId).toArray()])
  const ids = descendants(locations, rootId)
  const levels = deriveLevels(movements)
  const byId = new Map(batches.map((b) => [b.id, b]))
  const today = new Date().toISOString().slice(0, 10)
  const usable = (b?: Batch) => !b || (!b.quarantined && !b.recalled && (!b.expiry || b.expiry >= today))
  const per = new Map<string, { qty: number; batches: Batch[] }>()
  for (const [k, v] of levels) {
    const [loc, , bid] = k.split('|')
    if (!ids.has(loc) || exclude?.has(loc) || v <= 0) continue
    const b = bid ? byId.get(bid) : undefined
    if (!usable(b)) continue
    const cur = per.get(loc) ?? { qty: 0, batches: [] }
    cur.qty += v
    if (b) cur.batches.push(b)
    per.set(loc, cur)
  }
  const spots = [...per].map(([locationId, x]) => ({ locationId, qty: x.qty, batch: fefo(x.batches)[0] }))
    .sort((a, b) => (a.batch?.expiry ?? '9999').localeCompare(b.batch?.expiry ?? '9999') || b.qty - a.qty)
  return { spots, total: spots.reduce((s, x) => s + x.qty, 0) }
}

/** The site's store cupboards first, then any other room that has it. */
export async function cupboardOptions(req: ChairsideRequest): Promise<Availability & { storeIds: Set<string> }> {
  const locations = await db.locations.toArray()
  const room = new Set(descendants(locations, req.roomId))
  const storeIds = new Set<string>()
  for (const l of locations.filter((x) => x.store && siteOf(locations, x.id) === req.siteId)) for (const id of descendants(locations, l.id)) storeIds.add(id)
  const all = await availability(req.siteId, req.productId, room)
  all.spots.sort((a, b) => Number(storeIds.has(b.locationId)) - Number(storeIds.has(a.locationId)))
  return { ...all, storeIds }
}

/** v6: the products that may fill this request, the asked one first (C8). A v5 request (no policy) allows only itself. */
export async function allowedFor(req: Pick<ChairsideRequest, 'productId' | 'genericId' | 'substitution' | 'listedProductIds'>): Promise<string[]> {
  if (!req.substitution || req.substitution === 'exact') return [req.productId]
  const [products, generics] = await Promise.all([db.products.toArray(), db.genericItems.toArray()])
  return allowedProducts(req, products, generics).map((p) => p.id)
}

export interface EquivalentOption { productId: string; room: Availability; cupboard: Availability & { storeIds: Set<string> } }

/** v6: for the nurse, every allowed product with where it is, the asked one first. */
export async function equivalentOptions(req: ChairsideRequest): Promise<EquivalentOption[]> {
  const ids = await allowedFor(req)
  return Promise.all(ids.map(async (productId) => ({
    productId, room: await availability(req.roomId, productId), cupboard: await cupboardOptions({ ...req, productId }),
  })))
}

async function load(id: string, expectedVersion?: number) {
  const r = await db.requests.get(id)
  if (!r) throw new Error('Request not found')
  if (expectedVersion !== undefined && r.version !== expectedVersion) {
    const who = r.assignedTo ? (await db.users.get(r.assignedTo))?.name.split(' ')[0] : undefined
    throw new ConflictError(who ? `${who} has already picked this up` : 'This request was updated on another phone')
  }
  return r
}

function step(r: ChairsideRequest, to: RequestStatus): ChairsideRequest {
  assertTransition(REQUEST_FLOW, r.status, to, 'request')
  return { ...r, status: to, version: r.version + 1 }
}

export async function createRequest(input: {
  roomId: string; productId: string; qty?: number; urgent?: boolean; note?: string
  /** v6: the need and how strictly the dentist wants this product (C8). Medicines and implants are always exact. */
  genericId?: string; substitution?: Substitution; listedProductIds?: string[]
}) {
  const u = await requireUser('request_item')
  const locations = await db.locations.toArray()
  const room = locations.find((l) => l.id === input.roomId)
  if (!room || room.kind !== 'room') throw new Error('Choose a surgery')
  const siteId = siteOf(locations, room.id)!
  return tx(async () => {
    // Same item already asked for in this room and not done yet: bump it instead of a duplicate card.
    const open = (await db.requests.where('roomId').equals(input.roomId).toArray())
      .find((r) => r.productId === input.productId && ['requested', 'checking_room', 'to_cupboard'].includes(r.status))
    if (open) {
      const next = { ...open, qty: open.qty + (input.qty ?? 1), urgent: open.urgent || !!input.urgent, version: open.version + 1 }
      await write('requests', next)
      await audit(u, 'request_bumped', 'request', open.id, `now x${next.qty}`)
      return next
    }
    const r: ChairsideRequest = {
      id: uid(), siteId, roomId: input.roomId, productId: input.productId, qty: Math.max(1, input.qty ?? 1), urgent: !!input.urgent,
      status: 'requested', requestedBy: u.id, requestedAt: nowIso(), note: input.note, version: 1,
    }
    if (input.substitution || input.genericId) {
      const product = await db.products.get(input.productId)
      const sub = effectiveSubstitution(input.substitution, product?.category)
      r.genericId = input.genericId ?? product?.genericId
      r.substitution = sub
      if (sub === 'listed' && input.listedProductIds?.length) r.listedProductIds = input.listedProductIds
    }
    await write('requests', r)
    await audit(u, 'request', 'request', r.id, `${input.productId} x${r.qty} to ${room.name}`)
    return r
  })
}

/** Nurse takes the request and checks the room. Fails if another nurse already took it. */
export async function startRoomCheck(id: string, expectedVersion?: number) {
  const u = await requireUser('fulfil_request')
  return tx(async () => {
    const r = await load(id, expectedVersion)
    const next = { ...step(r, 'checking_room'), assignedTo: u.id }
    await write('requests', next)
    await audit(u, 'room_check', 'request', id)
    return next
  })
}

async function take(u: User, r: ChairsideRequest, locationId: string, batchId: string | undefined, how: string) {
  const m: Movement = {
    id: uid(), practiceId: PRACTICE_ID, locationId, productId: r.fulfilledProductId ?? r.productId, batchId, type: 'use', qty: -r.qty,
    groupId: r.id, userId: u.id, at: nowIso(), note: `Chairside request (${how})`,
  }
  await write('movements', m)
}

export interface FulfilResult { request: ChairsideRequest; reorder: ReorderResult }

/** It was in the room: deduct from the room's own shelf (first-expiry batch) and close the request. */
export async function fulfilFromRoom(id: string, opts: { locationId?: string; batchId?: string; productId?: string } = {}, expectedVersion?: number): Promise<FulfilResult> {
  const u = await requireUser('fulfil_request')
  const r0 = await load(id, expectedVersion)
  const productId = opts.productId ?? r0.productId
  if (productId !== r0.productId && !(await allowedFor(r0)).includes(productId)) throw new PickBlockedError([{ level: 'block', code: 'wrong_item', message: 'The dentist asked for this one only' }])
  const avail = await availability(r0.roomId, productId)
  const spot = opts.locationId ? avail.spots.find((s) => s.locationId === opts.locationId) : avail.spots[0]
  if (!spot) throw new Error('The system shows none left in this room. Go to the cupboard, or count the room shelf.')
  const request = await tx(async () => {
    const r = await load(id, r0.version)
    const next: ChairsideRequest = { ...step(r, 'fulfilled_from_room'), roomCheckedAt: nowIso(), fulfilledBy: u.id, fulfilledAt: nowIso(), fromLocationId: spot.locationId, batchId: opts.batchId ?? spot.batch?.id }
    if (productId !== r.productId) next.fulfilledProductId = productId
    await take(u, next, spot.locationId, next.batchId, 'from room')
    await write('requests', next)
    await audit(u, 'fulfilled_from_room', 'request', id, `${r.qty} from ${spot.locationId}${productId !== r.productId ? ` (allowed equivalent ${productId})` : ''}`)
    return next
  })
  return { request, reorder: await evaluateReorder(request.siteId, [productId]) }
}

/** Not in the room: route the request to the store cupboard. */
export async function routeToCupboard(id: string, expectedVersion?: number) {
  const u = await requireUser('fulfil_request')
  return tx(async () => {
    const r = await load(id, expectedVersion)
    const next = { ...step(r, 'to_cupboard'), roomCheckedAt: nowIso(), assignedTo: r.assignedTo ?? u.id }
    await write('requests', next)
    await audit(u, 'routed_to_cupboard', 'request', id)
    return next
  })
}

/**
 * Take the unit from the cupboard after scanning it. Expired, recalled, quarantined or wrong
 * items are refused (PickBlockedError). Short-dated, not-first-expiry or missing batch need
 * the nurse to confirm (NeedsConfirmError, then call again with confirmed: true).
 */
export async function fulfilFromCupboard(id: string, pick: { locationId: string; productId: string; batchId?: string; confirmed?: boolean; reason?: string }, expectedVersion?: number): Promise<FulfilResult> {
  const u = await requireUser('fulfil_request')
  const r0 = await load(id, expectedVersion)
  const allowed = pick.productId === r0.productId ? [r0.productId] : await allowedFor(r0)
  const swap = pick.productId !== r0.productId && allowed.includes(pick.productId)
  const [product, batch, opts] = await Promise.all([
    db.products.get(pick.productId), pick.batchId ? db.batches.get(pick.batchId) : undefined, cupboardOptions(swap ? { ...r0, productId: pick.productId } : r0),
  ])
  const issues = pickChecks({
    // v6: an equivalent the dentist allowed is the requested item (C8); anything else is still blocked.
    expectedProductId: swap ? pick.productId : r0.productId, productId: pick.productId, batch, trackBatch: !!product?.trackBatch,
    alternatives: opts.spots.map((s) => s.batch).filter((b): b is Batch => !!b),
  })
  const blocks = issues.filter((i) => i.level === 'block')
  if (blocks.length) {
    await audit(u, 'pick_blocked', 'request', id, blocks.map((b) => b.code).join(','))
    throw new PickBlockedError(blocks)
  }
  const warns = issues.filter((i) => i.level === 'warn')
  if (warns.length && !pick.confirmed) throw new NeedsConfirmError(warns)
  if (warns.length && !pick.reason?.trim()) throw new Error('Pick a reason for using this one')
  const request = await tx(async () => {
    const r = await load(id, r0.version)
    const next: ChairsideRequest = { ...step(r, 'fulfilled_from_cupboard'), fulfilledBy: u.id, fulfilledAt: nowIso(), fromLocationId: pick.locationId, batchId: pick.batchId }
    if (swap) next.fulfilledProductId = pick.productId
    await take(u, next, pick.locationId, pick.batchId, 'from cupboard')
    await write('requests', next)
    await audit(u, 'fulfilled_from_cupboard', 'request', id, `${r.qty} from ${pick.locationId}${swap ? ` (allowed equivalent ${pick.productId})` : ''}${warns.length ? ` (override ${warns.map((w) => w.code).join(',')}: ${pick.reason})` : ''}`)
    return next
  })
  return { request, reorder: await evaluateReorder(request.siteId, [pick.productId]) }
}

/** None anywhere: tell the dentist, and make sure it's on order. */
export async function markOutOfStock(id: string, expectedVersion?: number): Promise<FulfilResult> {
  const u = await requireUser('fulfil_request')
  const request = await tx(async () => {
    const r = await load(id, expectedVersion)
    const next = step(r, 'out_of_stock')
    await write('requests', next)
    await audit(u, 'out_of_stock', 'request', id)
    return next
  })
  return { request, reorder: await evaluateReorder(request.siteId, [request.productId]) }
}

export async function retryFromCupboard(id: string) {
  const u = await requireUser('fulfil_request')
  return tx(async () => {
    const next = step(await load(id), 'to_cupboard')
    await write('requests', next)
    await audit(u, 'retry', 'request', id)
    return next
  })
}

export async function cancelRequest(id: string, reason?: string) {
  const u = await requireUser()
  return tx(async () => {
    const r = await load(id)
    const next = { ...step(r, 'cancelled'), note: reason ?? r.note }
    await write('requests', next)
    await audit(u, 'request_cancelled', 'request', id, reason)
    return next
  })
}

/** Items this dentist has asked for most in this room lately, for one-tap repeat requests. */
export async function recentForRoom(roomId: string, userId: string, limit = 8): Promise<string[]> {
  const rs = await db.requests.where('roomId').equals(roomId).toArray()
  const score = new Map<string, number>()
  for (const r of rs) score.set(r.productId, (score.get(r.productId) ?? 0) + (r.requestedBy === userId ? 2 : 1))
  return [...score].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([p]) => p)
}

export const roomName = (locations: Location[], id: string) => locations.find((l) => l.id === id)?.name ?? id
