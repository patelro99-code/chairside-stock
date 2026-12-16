// All writes go through here: permission check, local write, audit entry, outbox entry.

import { db, nowIso, uid } from './db'
import { can, canSupplier, type Action, type SupplierAction } from './permissions'
import { auditDigest, GENESIS } from './hash'
import { describeOutboxRow, LEDGER_TABLES } from './sync'
import { DEFAULT_SETTINGS } from './pricing'
import { assertTransition, APPOINTMENT_FLOW, apptStatus } from './machine'
import { standardKitTemplates } from './kits'
import type {
  AppNotification, AuditEntry, Batch, ImplantRecord, Location, Movement, PracticeSupplierAccount, Product, PurchaseOrder, Settings,
  StockLevelRule, Supplier, SupplierItem, SupplierUser, User, InstallerUser, InstallScope, InstallGrant,
  Appointment, AppointmentStatus, KitTemplate, KitTemplateLine,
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

// ---------- principals: practice staff or a supplier portal user ----------

export type Principal = { kind: 'practice'; user: User } | { kind: 'supplier'; user: SupplierUser } | { kind: 'installer'; user: InstallerUser }

/** Whoever is selected on this device. A supplier id finds no practice user, so every clinic action refuses it. */
export async function currentPrincipal(): Promise<Principal | undefined> {
  const m = await db.meta.get('currentUserId')
  if (!m) return undefined
  const u = await db.users.get(m.value as string)
  if (u) return { kind: 'practice', user: u }
  const s = await db.supplierUsers.get(m.value as string)
  if (s) return { kind: 'supplier', user: s }
  const i = await db.installerUsers.get(m.value as string)
  return i ? { kind: 'installer', user: i } : undefined
}

// ---------- installers (v4): Chairside Stock staff, reaching a practice only through an install grant ----------

/** True when the grant is live now: started, not expired, not revoked. */
export const grantActive = (g: InstallGrant, now = Date.now()) =>
  !g.revokedAt && Date.parse(g.startsAt) <= now && now < Date.parse(g.expiresAt)

/**
 * The installer-side gate. The person on this device must be an installer named on an active, unrevoked grant for
 * this practice that covers the site and carries the scope. Anything else is the same PermissionError.
 */
export async function requireInstaller(scope: InstallScope, siteId: string, now = Date.now()): Promise<{ user: InstallerUser; grant: InstallGrant }> {
  const p = await currentPrincipal()
  if (!p || p.kind !== 'installer') throw new PermissionError('Only an installer can do this')
  const grants = await db.installGrants.where('practiceId').equals(PRACTICE_ID).toArray()
  const grant = grants.find((g) => g.installerIds.includes(p.user.id) && g.siteIds.includes(siteId) && g.scopes.includes(scope) && grantActive(g, now))
  if (!grant) throw new PermissionError('Your access to this practice has ended or does not cover this. Ask the practice manager.')
  return { user: p.user, grant }
}

export interface SupplierContext { user: SupplierUser; account: PracticeSupplierAccount; po?: PurchaseOrder }

/** The practice's account with the supplier behind a directory Supplier row. */
export async function accountForSupplier(supplierId: string): Promise<PracticeSupplierAccount | undefined> {
  return (await db.supplierAccounts.where('supplierId').equals(supplierId).toArray()).find((a) => a.practiceId === PRACTICE_ID)
}

/**
 * The supplier-side gate. Checks the supplier role can do the action, that the record (an order, an account,
 * a return or a supplier item) belongs to this supplier's org, and that the practice has switched the portal on.
 * Any failure is the same PermissionError, so another org's ids reveal nothing.
 */
export async function requireSupplier(action: SupplierAction, recordId?: string): Promise<SupplierContext> {
  const p = await currentPrincipal()
  if (!p || p.kind !== 'supplier') throw new PermissionError('Only a supplier can do this')
  const user = p.user
  if (!canSupplier(user.role, action)) throw new PermissionError(`${user.role.replace('_', ' ')} cannot ${action.replace(/_/g, ' ')}`)
  const notFound = () => new PermissionError('Not found')
  let account: PracticeSupplierAccount | undefined
  let po: PurchaseOrder | undefined
  if (!recordId) {
    account = (await db.supplierAccounts.where('supplierOrgId').equals(user.supplierOrgId).toArray()).find((a) => a.portal === 'active')
  } else if ((po = await db.pos.get(recordId))) {
    account = await accountForSupplier(po.supplierId)
  } else if ((account = await db.supplierAccounts.get(recordId))) {
    // the account itself
  } else {
    const ret = await db.returns.get(recordId)
    const item = ret ? undefined : await db.supplierItems.get(recordId)
    if (ret) { po = await db.pos.get(ret.poId); account = await accountForSupplier(ret.supplierId) }
    else if (item) account = await accountForSupplier(item.supplierId)
  }
  if (!account || account.supplierOrgId !== user.supplierOrgId) throw notFound()
  if (po && po.supplierOrgId && po.supplierOrgId !== user.supplierOrgId) throw notFound()
  if (account.portal !== 'active') throw new PermissionError('The practice has not switched on the portal for your account')
  return { user, account, po }
}

/** Write one notification row. Call inside tx. */
export async function notify(n: Omit<AppNotification, 'id' | 'at'>) {
  const row: AppNotification = { ...n, id: uid(), at: nowIso() }
  await write('notifications', row)
  return row
}

export async function accountNumberFor(supplierId: string): Promise<string | undefined> {
  return (await accountForSupplier(supplierId))?.accountNumber ?? ((await db.meta.get(`account:${supplierId}`))?.value as string | undefined)
}

export const TABLE_NAMES = {
  locations: 'locations', products: 'products', suppliers: 'suppliers', supplierItems: 'supplier_items',
  rules: 'stock_level_rules', batches: 'batches', movements: 'movements', pos: 'purchase_orders',
  emails: 'email_dispatches', receipts: 'goods_receipts', invoices: 'invoices', payments: 'payments',
  requests: 'chairside_requests', implants: 'implant_records', audit: 'audit_log',
  returns: 'return_requests', creditNotes: 'credit_notes',
  supplierOrgs: 'supplier_orgs', supplierAccounts: 'practice_supplier_accounts', supplierUsers: 'supplier_memberships',
  asns: 'asns', priceProposals: 'price_proposals', notifications: 'notifications', stocktakes: 'stocktake_sessions',
  practiceSetup: 'practice_setup', installerUsers: 'installer_users', installGrants: 'install_grants', installSessions: 'install_sessions',
  capturePhotos: 'capture_photos', detections: 'detections', productReferences: 'product_references', levelSuggestions: 'level_suggestions',
  visionUsage: 'vision_usage',
  appointments: 'appointments', kitTemplates: 'kit_templates', appointmentLogs: 'appointment_logs', shelfChecks: 'shelf_checks', kitSuggestions: 'kit_suggestions',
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
export async function audit(user: User | SupplierUser | { id: string }, action: string, entity: string, entityId: string, detail?: string) {
  return tx(async () => {
    const last = await db.audit.orderBy('seq').last()
    const seq = (last?.seq ?? 0) + 1
    const prevHash = last?.hash ?? GENESIS
    const e: AuditEntry = { id: uid(), practiceId: PRACTICE_ID, userId: user.id, action, entity, entityId, detail, at: nowIso(), seq, prevHash }
    if ('supplierOrgId' in user) e.actorKind = 'supplier'
    else if ((user as { id: string }).id.startsWith('inst-')) e.actorKind = 'installer'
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

async function siteIdOf(locationId: string): Promise<string> {
  const byId = new Map((await db.locations.toArray()).map((l) => [l.id, l]))
  let cur = byId.get(locationId)
  while (cur && cur.kind !== 'site') cur = cur.parentId ? byId.get(cur.parentId) : undefined
  return cur?.id ?? ''
}

export interface CountLine { productId: string; batchId?: string; qty: number }

/**
 * Save a stock-take for one shelf: one 'count' movement per line, grouped.
 * v4: opts.groupId groups the counts of a whole install (the install session id). An installer may save counts only
 * with an active grant that has the opening_counts scope for the location's site.
 */
export async function saveStocktake(locationId: string, lines: CountLine[], photoId?: string, seconds?: number, opts: { groupId?: string } = {}) {
  const who = await currentPrincipal()
  const u: { id: string } = who?.kind === 'installer' ? (await requireInstaller('opening_counts', await siteIdOf(locationId))).user : await requireUser('stocktake')
  const groupId = opts.groupId ?? uid()
  const at = nowIso()
  return tx(async () => {
    for (const l of lines) {
      const m: Movement = {
        id: uid(), practiceId: PRACTICE_ID, locationId, productId: l.productId, batchId: l.batchId,
        type: 'count', qty: l.qty, groupId, photoId, userId: u.id, at,
      }
      await write('movements', m)
    }
    if (seconds !== undefined) await write('stocktakes', { id: uid(), locationId, groupId, lines: lines.length, seconds: Math.max(0, Math.round(seconds)), userId: u.id, at })
    await audit(u, 'stocktake', 'location', locationId, `${lines.length} lines counted${seconds !== undefined ? ` in ${Math.round(seconds)}s` : ''}`)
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
  const batch = r.batchId ? await db.batches.get(r.batchId) : undefined
  // v4 (A3): an implant needs a lot from its barcode or label. A picture alone never records one.
  if (!batch || batch.productId !== r.productId) throw new Error("Scan the implant's barcode so its lot is recorded")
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
  const u = await requireUser('edit_levels')
  // v4: every rule records who set it. A person editing a level makes it the practice's own.
  const row: StockLevelRule = { ...r, source: r.source ?? 'practice', setBy: u.id, setAt: nowIso() }
  await write('rules', row); await audit(u, 'upsert', 'rule', r.id, `min ${r.min} max ${r.max} (${row.source})`)
}

/** Tomorrow's list: someone without ordering rights flags a shortfall for the practice manager. */
export async function reportShortfall(siteId: string, date: string, summary: string) {
  const u = await requireUser()
  return tx(async () => {
    await audit(u, 'shortfall_reported', 'appointment_day', `${siteId}:${date}`, summary)
    await notify({ audience: 'role:manager', kind: 'shortfall', text: summary, action: true })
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

// ---------- v5: kits as practice data, and appointment status ----------


export class ConflictError extends Error {}

/** Settings > Kits: a manager or dentist edits a treatment's kit. It then stays as they left it until they accept a suggestion (A11). */
export async function saveKitTemplate(id: string, lines: KitTemplateLine[], version: number): Promise<KitTemplate> {
  const u = await requireUser('edit_kits')
  return tx(async () => {
    const t = await db.kitTemplates.get(id)
    if (!t) throw new Error('Kit not found')
    if (t.version !== version) throw new ConflictError('Someone else changed this kit. Have another look.')
    const clean = lines.filter((l) => l.match.trim() && l.perCase > 0).map((l) => ({ ...l, match: l.match.trim(), perCase: Math.round(l.perCase * 100) / 100 }))
    const next: KitTemplate = { ...t, lines: clean, editedBy: u.id, editedAt: nowIso(), version: t.version + 1 }
    await write('kitTemplates', next)
    await audit(u, 'kit_edited', 'kit_template', id, `${t.treatment}: ${clean.length} lines`)
    return next
  })
}

/** "Reset to the standard kit": the seeded lines for that treatment, worked out again from today's catalogue. */
export async function resetKitTemplate(id: string): Promise<KitTemplate> {
  const u = await requireUser('edit_kits')
  return tx(async () => {
    const t = await db.kitTemplates.get(id)
    if (!t) throw new Error('Kit not found')
    const std = standardKitTemplates(await db.products.toArray(), PRACTICE_ID).templates.find((x) => x.treatment === t.treatment)
    if (!std) throw new Error('There is no standard kit for this treatment')
    const next: KitTemplate = { ...t, lines: std.lines, editedBy: undefined, editedAt: undefined, version: t.version + 1 }
    await write('kitTemplates', next)
    await audit(u, 'kit_reset', 'kit_template', id, t.treatment)
    return next
  })
}

/** Move an appointment along its flow (in chair, cancelled, no-show). Done and undo-done have their own functions in backflush. */
export async function setAppointmentStatus(id: string, to: Exclude<AppointmentStatus, 'done'>, version?: number): Promise<Appointment> {
  const u = await requireUser('mark_done')
  return tx(async () => {
    const a = await db.appointments.get(id)
    if (!a) throw new Error('Appointment not found')
    if (version !== undefined && (a.version ?? 1) !== version) throw new ConflictError('This appointment changed on another phone. Have another look.')
    if (to === 'booked') throw new PermissionError('Use "Undo done"')
    assertTransition(APPOINTMENT_FLOW, apptStatus(a), to, 'appointment')
    const next: Appointment = { ...a, status: to, version: (a.version ?? 1) + 1 }
    await write('appointments', next)
    await audit(u, `appointment_${to}`, 'appointment', id, a.treatment)
    return next
  })
}
