// All writes go through here: permission check, local write, audit entry, outbox entry.

import { db, nowIso, uid } from './db'
import { can, type Action } from './permissions'
import { auditDigest, GENESIS } from './hash'
import { describeOutboxRow, LEDGER_TABLES } from './sync'
import { DEFAULT_SETTINGS } from './pricing'
import type {
  AuditEntry, Batch, ImplantRecord, Location, Movement, Product, Settings, StockLevelRule, Supplier, SupplierItem, User,
} from './types'

export const PRACTICE_ID = 'practice-demo'

export class PermissionError extends Error {}

export async function currentUser(): Promise<User | undefined> {
  const m = await db.meta.get('currentUserId')
  return m ? db.users.get(m.value as string) : undefined
}

export async function setCurrentUser(id: string) {
  await db.meta.put({ key: 'currentUserId', value: id })
}

export async function requireUser(action?: Action): Promise<User> {
  const u = await currentUser()
  if (!u) throw new PermissionError('Not signed in')
  if (action && !can(u.role, action)) throw new PermissionError(`${u.role} cannot ${action.replace('_', ' ')}`)
  return u
}

export const TABLE_NAMES = {
  locations: 'locations', products: 'products', suppliers: 'suppliers', supplierItems: 'supplier_items',
  rules: 'stock_level_rules', batches: 'batches', movements: 'movements', pos: 'purchase_orders',
  emails: 'email_dispatches', receipts: 'goods_receipts', invoices: 'invoices', payments: 'payments',
  requests: 'chairside_requests', implants: 'implant_records', audit: 'audit_log',
  returns: 'return_requests', creditNotes: 'credit_notes',
} as const

/** Local write plus an outbox row for sync. Call inside `tx`. */
export async function write<T extends { id: string }>(table: keyof typeof TABLE_NAMES, row: T) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (db as any)[table].put(row)
  await db.outbox.add({ table: TABLE_NAMES[table], op: 'upsert', row: row as unknown as Record<string, unknown>, at: nowIso() })
}

/** One read-write transaction over every table, so each workflow step commits or fails as a whole. */
export function tx<T>(fn: () => Promise<T>): Promise<T> {
  return db.transaction('rw', db.tables, fn)
}

/**
 * Append to the audit log. Entries are hash-chained (each hash covers the previous one),
 * so editing or deleting any past entry is detectable; the server table is insert-only too.
 */
export async function audit(user: User, action: string, entity: string, entityId: string, detail?: string) {
  return tx(async () => {
    const last = await db.audit.orderBy('seq').last()
    const seq = (last?.seq ?? 0) + 1
    const prevHash = last?.hash ?? GENESIS
    const e: AuditEntry = { id: uid(), practiceId: PRACTICE_ID, userId: user.id, action, entity, entityId, detail, at: nowIso(), seq, prevHash }
    e.hash = auditDigest(prevHash, e)
    await write('audit', e)
    return e
  })
}

export async function getSettings(): Promise<Settings> {
  const m = await db.meta.get('settings')
  return { ...DEFAULT_SETTINGS, ...((m?.value as Partial<Settings>) ?? {}) }
}

export async function saveSettings(patch: Partial<Settings>) {
  const u = await requireUser('edit_settings')
  const next = { ...(await getSettings()), ...patch }
  await tx(async () => {
    await db.meta.put({ key: 'settings', value: next })
    await audit(u, 'update', 'settings', 'settings', Object.keys(patch).join(', '))
  })
  return next
}

// ---------- stock movements ----------

export interface CountLine { productId: string; batchId?: string; qty: number }

/** Save a stock-take for one shelf: one 'count' movement per line, grouped. */
export async function saveStocktake(locationId: string, lines: CountLine[], photoId?: string) {
  const u = await requireUser('stocktake')
  const groupId = uid()
  const at = nowIso()
  return tx(async () => {
    for (const l of lines) {
      const m: Movement = {
        id: uid(), practiceId: PRACTICE_ID, locationId, productId: l.productId, batchId: l.batchId,
        type: 'count', qty: l.qty, groupId, photoId, userId: u.id, at,
      }
      await write('movements', m)
    }
    await audit(u, 'stocktake', 'location', locationId, `${lines.length} lines counted`)
    return groupId
  })
}

export interface TransferLine { productId: string; batchId?: string; qty: number }

/** Move stock from one shelf/room to another. Two linked movements per line. */
export async function saveTransfer(fromId: string, toId: string, lines: TransferLine[], photoId?: string, note?: string) {
  if (fromId === toId) throw new Error('Choose a different destination')
  const u = await requireUser('transfer')
  const groupId = uid()
  const at = nowIso()
  return tx(async () => {
    for (const l of lines) {
      if (l.qty <= 0) continue
      const base = { practiceId: PRACTICE_ID, productId: l.productId, batchId: l.batchId, groupId, photoId, userId: u.id, at, note }
      await write('movements', { ...base, id: uid(), locationId: fromId, type: 'transfer_out', qty: -l.qty } as Movement)
      await write('movements', { ...base, id: uid(), locationId: toId, type: 'transfer_in', qty: l.qty } as Movement)
    }
    await audit(u, 'transfer', 'location', fromId, `to ${toId}: ${lines.length} lines`)
    return groupId
  })
}

export async function recordMovement(m: Omit<Movement, 'id' | 'practiceId' | 'userId' | 'at'>, action: Action = 'use') {
  const u = await requireUser(action)
  const full: Movement = { ...m, id: uid(), practiceId: PRACTICE_ID, userId: u.id, at: nowIso() }
  await write('movements', full)
  await audit(u, m.type, 'product', m.productId, `${m.qty} at ${m.locationId}`)
  return full
}

// ---------- batches ----------

export async function findOrCreateBatch(productId: string, lot: string, expiry?: string, serial?: string): Promise<Batch> {
  const existing = await db.batches.where('lot').equals(lot).filter((b) => b.productId === productId).first()
  if (existing) return existing
  const u = await requireUser()
  const b: Batch = { id: uid(), productId, lot, expiry, serial, quarantined: false }
  await write('batches', b)
  await audit(u, 'create', 'batch', b.id, `lot ${lot}`)
  return b
}

/** Flag a batch as recalled (field safety notice). It is also quarantined so it can never be picked or implanted. */
export async function setRecall(batchId: string, recalled: boolean, ref?: string) {
  const u = await requireUser('recall')
  const b = await db.batches.get(batchId)
  if (!b) throw new Error('Batch not found')
  await tx(async () => {
    await write('batches', { ...b, recalled, recallRef: recalled ? ref : undefined, quarantined: recalled ? true : b.quarantined, quarantineReason: recalled ? `Recall ${ref ?? ''}`.trim() : b.quarantineReason })
    await audit(u, recalled ? 'recall' : 'recall_lifted', 'batch', batchId, ref)
  })
}

export async function setQuarantine(batchId: string, quarantined: boolean, reason?: string) {
  const u = await requireUser('quarantine')
  const b = await db.batches.get(batchId)
  if (!b) throw new Error('Batch not found')
  if (!quarantined && b.recalled) throw new Error('A recalled batch stays quarantined. Lift the recall first.')
  const nb = { ...b, quarantined, quarantineReason: quarantined ? reason : undefined }
  await write('batches', nb)
  await audit(u, quarantined ? 'quarantine' : 'release', 'batch', batchId, reason)
}

// ---------- implants ----------

const CASE_REF_RE = /^[A-Z0-9-]{3,20}$/

export function validCaseRef(ref: string): boolean {
  // Pseudonymised references only: blocks names, emails and 10-digit NHS numbers.
  // Strip separators first so 943 476 5919 or 943-476-5919 are caught too.
  if (ref.replace(/\D/g, '').length === 10) return false
  return CASE_REF_RE.test(ref)
}

export async function recordImplant(r: Omit<ImplantRecord, 'id' | 'practiceId' | 'clinicianId' | 'placedAt'>, useFromLocationId?: string) {
  const u = await requireUser('record_implant')
  if (!validCaseRef(r.caseRef)) throw new Error('Use a pseudonymised case reference (letters, numbers, dashes), not a name or NHS number')
  const batch = await db.batches.get(r.batchId)
  if (batch?.recalled) throw new Error(`This batch is recalled (${batch.recallRef ?? 'safety notice'}) and must not be used`)
  if (batch?.quarantined) throw new Error('This batch is quarantined and must not be used')
  const rec: ImplantRecord = { ...r, id: uid(), practiceId: PRACTICE_ID, clinicianId: u.id, placedAt: nowIso() }
  await write('implants', rec)
  if (useFromLocationId) {
    await write('movements', {
      id: uid(), practiceId: PRACTICE_ID, locationId: useFromLocationId, productId: r.productId, batchId: r.batchId,
      type: 'use', qty: -1, userId: u.id, at: rec.placedAt, note: `Implant case ${r.caseRef}`,
    } as Movement)
  }
  await audit(u, 'record_implant', 'implant', rec.id, `case ${r.caseRef}`)
  return rec
}

/** Weekly emergency drugs and kit sign-off, logged for CQC evidence. */
export async function logEmergencyCheck(siteId: string, itemCount: number) {
  const u = await requireUser('stocktake')
  await audit(u, 'weekly_check', 'emergency_check', siteId, `${itemCount} items checked`)
}

// ---------- catalogue, locations, levels ----------

export async function upsertProduct(p: Product) {
  const u = await requireUser('edit_catalogue'); await write('products', p); await audit(u, 'upsert', 'product', p.id, p.name)
}
export async function upsertSupplierItem(si: SupplierItem) {
  const u = await requireUser('edit_catalogue'); await write('supplierItems', si); await audit(u, 'upsert', 'supplier_item', si.id, si.sku)
}
export async function upsertSupplier(s: Supplier) {
  const u = await requireUser('edit_catalogue'); await write('suppliers', s); await audit(u, 'upsert', 'supplier', s.id, s.name)
}
export async function upsertLocation(l: Location) {
  const u = await requireUser('edit_locations'); await write('locations', l); await audit(u, 'upsert', 'location', l.id, l.name)
}
export async function upsertRule(r: StockLevelRule) {
  const u = await requireUser('edit_levels'); await write('rules', r); await audit(u, 'upsert', 'rule', r.id, `min ${r.min} max ${r.max}`)
}

/** Tomorrow's list: someone without ordering rights flags a shortfall for the practice manager. */
export async function reportShortfall(siteId: string, date: string, summary: string) {
  const u = await requireUser()
  return tx(async () => {
    await audit(u, 'shortfall_reported', 'appointment_day', `${siteId}:${date}`, summary)
  })
}

/**
 * A manager gives up on a stuck change that will never send (e.g. a catalogue edit the server rejects).
 * Never for ledger tables: stock movements, the audit log, payments and orders are retried until they go.
 * Returns recount: true so the screen can ask someone to recount what the lost change touched.
 */
export async function discardOutboxRow(seq: number) {
  const u = await requireUser('discard_sync')
  return tx(async () => {
    const e = await db.outbox.get(seq)
    if (!e) throw new Error('That change has already gone')
    if (LEDGER_TABLES.has(e.table)) throw new PermissionError(`${describeOutboxRow(e)} is part of the practice's records and can't be discarded. Retry it instead.`)
    await db.outbox.delete(seq)
    await audit(u, 'sync_row_discarded', e.table, String(e.row.id ?? seq), `${describeOutboxRow(e)}: ${e.lastError ?? 'stuck'}`)
    return { recount: true, what: describeOutboxRow(e) }
  })
}
