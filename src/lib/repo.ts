// All writes go through here: permission check, local write, audit entry, outbox entry.

import { db, nowIso, uid } from './db'
import { can, canSupplier, type Action, type SupplierAction } from './permissions'
import { auditDigest, GENESIS } from './hash'
import { describeOutboxRow, LEDGER_TABLES } from './sync'
import { DEFAULT_SETTINGS } from './pricing'
import { assertTransition, APPOINTMENT_FLOW, apptStatus, TransitionError, UNDO_DONE_HOURS } from './machine'
import { standardKitTemplates, templateFor, lineProducts, lineLabel, usageModeOf } from './kits'
import { deductionPlaces, kitMovementId, planDeduction, returnPlan, takeFrom, usableLots, type DeductionPlan } from './backflush'
import { deriveLevels, pickChecks, siteOf, type PickIssue } from './stock'
import { restockPlan, shelfStatus } from './topup'
import { normaliseProduct } from './catalogue'
import type {
  AppNotification, AuditEntry, Batch, ImplantRecord, Location, Movement, PracticeSupplierAccount, Product, PurchaseOrder, Settings,
  StockLevelRule, Supplier, SupplierItem, SupplierUser, User, InstallerUser, InstallScope, InstallGrant,
  Appointment, AppointmentStatus, KitTemplate, KitTemplateLine, AppointmentLog, ShelfCheck,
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
  // v6: the branded catalogue. catalogueEntries has a server table but no outbox rows: imports are bulk reference data.
  genericItems: 'generic_items', attributeSchemas: 'attribute_schemas', manufacturers: 'manufacturers', dataSources: 'data_sources',
  catalogueImports: 'catalogue_imports', catalogueEntries: 'catalogue_entries', matchSuggestions: 'match_suggestions', imageAssets: 'image_assets', imageLicences: 'image_licences',
  clinicianPreferences: 'clinician_preferences', productAliases: 'product_aliases', mappingTemplates: 'mapping_templates',
  // v8: the supplier order portal.
  shipmentEvents: 'shipment_events',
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
export async function saveStocktake(locationId: string, lines: CountLine[], photoId?: string, seconds?: number, opts: { groupId?: string; source?: Movement['source'] } = {}) {
  const who = await currentPrincipal()
  const u: { id: string } = who?.kind === 'installer' ? (await requireInstaller('opening_counts', await siteIdOf(locationId))).user : await requireUser('stocktake')
  const groupId = opts.groupId ?? uid()
  const at = nowIso()
  return tx(async () => {
    for (const l of lines) {
      const m: Movement = {
        id: uid(), practiceId: PRACTICE_ID, locationId, productId: l.productId, batchId: l.batchId,
        type: 'count', qty: l.qty, groupId, photoId, userId: u.id, at, ...(opts.source ? { source: opts.source } : {}),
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
  return tx(async () => {
    const full: Movement = { ...m, id: uid(), practiceId: PRACTICE_ID, userId: u.id, at: nowIso() }
    // v5: stock never goes below zero. A use the records can't cover (the v4 "-1 level" when starting as you go) is
    // kept as use, the level is brought back to zero with an adjustment, and the gap becomes a recount to-do.
    let before = 0
    if (m.type === 'use' && m.qty < 0) {
      for (const [k, v] of deriveLevels(await db.movements.where('productId').equals(m.productId).toArray())) if (k === `${m.locationId}|${m.productId}|${m.batchId ?? ''}`) before = v
    }
    await write('movements', full)
    if (m.type === 'use' && m.qty < 0 && before + m.qty < 0) {
      const gap = -(before + m.qty)
      await write('movements', { id: uid(), practiceId: PRACTICE_ID, locationId: m.locationId, productId: m.productId, batchId: m.batchId, type: 'adjust', qty: gap, userId: u.id, at: full.at, note: 'Used but not on record: recount' } as Movement)
      const p = await db.products.get(m.productId)
      await notify({ audience: 'role:nurse', kind: 'recount', text: `Recount ${p?.name ?? 'this item'} where it was scanned: ${gap} more used than the records showed.`, action: true })
    }
    await audit(u, m.type, 'product', m.productId, `${m.qty} at ${m.locationId}`)
    return full
  })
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

export async function recordImplant(r: Omit<ImplantRecord, 'id' | 'practiceId' | 'clinicianId' | 'placedAt'>, useFromLocationId?: string, opts: { appointmentId?: string } = {}) {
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
      ...(opts.appointmentId ? { source: 'scan', appointmentId: opts.appointmentId } : {}),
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
  // v6: keep gtinList (the scan index) and refNorm in step with gtins and ref.
  const row = normaliseProduct(p)
  const u = await requireUser('edit_catalogue'); await write('products', row); await audit(u, 'upsert', 'product', p.id, p.name)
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

// ---------- v5: appointment done, kit deducted, end check ----------

export class EndCheckError extends Error {}

/** Caller-side pseudonymised case reference for an appointment's implant records: never a name. */
export const caseRefFor = (appointmentId: string) => `APT-${appointmentId.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`.slice(0, 20)

export interface DoneResult { appointment: Appointment; already: boolean; plan?: DeductionPlan; moves: Movement[] }

async function placeName(locationId: string) {
  const ls = await db.locations.toArray()
  const by = new Map(ls.map((l) => [l.id, l]))
  const parts: string[] = []
  let cur = by.get(locationId)
  while (cur && cur.kind !== 'site' && cur.kind !== 'practice') { parts.unshift(cur.name); cur = cur.parentId ? by.get(cur.parentId) : undefined }
  return parts[0] ?? locationId
}

/**
 * Mark an appointment done: status to done and a 'use' movement (source 'kit') for every deduct line, in one
 * transaction. Idempotent: an appointment already done returns as it is and nothing is deducted again. Kit movement
 * ids are deterministic, so two phones doing it offline write the same rows. A kit item that is short becomes a
 * recount to-do, never a negative level.
 */
export async function markAppointmentDone(appointmentId: string, version?: number, opts: { now?: Date } = {}): Promise<DoneResult> {
  const u = await requireUser('mark_done')
  const now = opts.now ?? new Date()
  return tx(async () => {
    const a = await db.appointments.get(appointmentId)
    if (!a) throw new Error('Appointment not found')
    if (apptStatus(a) === 'done') return { appointment: a, already: true, moves: [] }
    if (version !== undefined && (a.version ?? 1) !== version) throw new ConflictError('This appointment changed on another phone. Have another look.')
    assertTransition(APPOINTMENT_FLOW, apptStatus(a), 'done', 'appointment')
    const [templates, products, batches, movements, locations, preferences] = await Promise.all([
      db.kitTemplates.toArray(), db.products.toArray(), db.batches.toArray(), db.movements.toArray(), db.locations.toArray(), db.clinicianPreferences.toArray(),
    ])
    const kit = templateFor(templates, a.treatment)
    const at = now.toISOString()
    const moves: Movement[] = []
    let plan: DeductionPlan | undefined
    if (kit) {
      plan = planDeduction(a, kit, { movements, batches, products }, locations, now, { preferences, clinicianId: a.clinicianId })
      for (const m of plan.moves) {
        const row: Movement = {
          id: kitMovementId(a.id, m), practiceId: PRACTICE_ID, locationId: m.locationId, productId: m.productId, batchId: m.batchId,
          type: 'use', qty: -m.qty, source: 'kit', appointmentId: a.id, groupId: `kit:${a.id}`, userId: u.id, at, note: `Kit: ${a.treatment}`,
        }
        await write('movements', row)
        moves.push(row)
      }
      for (const s of plan.shortfalls) {
        const where = a.roomId ? await placeName(a.roomId) : 'the store'
        await notify({ audience: 'role:nurse', kind: 'recount', text: `Recount ${s.label} in ${where} and the store: the ${a.treatment.toLowerCase()} kit needed ${s.needed}, the records showed ${s.needed - s.short}.`, action: true })
      }
    }
    const next: Appointment = { ...a, status: 'done', doneAt: at, doneBy: u.id, version: (a.version ?? 1) + 1 }
    await write('appointments', next)
    await audit(u, 'appointment_done', 'appointment', a.id, `${a.treatment}: ${moves.length} kit movements${plan?.shortfalls.length ? `; short ${plan.shortfalls.map((s) => `${s.short} ${s.label}`).join(', ')}` : ''}`)
    return { appointment: next, already: false, plan, moves }
  })
}

export interface EndCheckInput {
  /** Per kit line: + used beyond the kit, - not used. Zero lines are ignored. */
  deltas?: { match: string; productId: string; delta: number }[]
  /** Something not in the kit, found by search. Kit items only: top-up items are counted weekly, traceable ones are scanned. */
  extras?: { productId: string; qty: number }[]
  /** Every scan line of the kit, scanned (with the implant record id) or not used today. */
  traceable?: { match: string; outcome: 'scanned' | 'not_used'; implantId?: string }[]
  seconds?: number
  taps?: number
}

/**
 * Close the end check ("Anything extra or not used?"). "No changes" writes no movement at all, only the log.
 * Extra writes 'use' (source end_check) from the surgery, then the store; not used writes a positive 'adjust' back to
 * where the kit took it from. Only differences are written. An appointment with traceable lines (an implant placement)
 * cannot finish until each is scanned or marked "Not used today".
 */
export async function finishEndCheck(appointmentId: string, input: EndCheckInput = {}, opts: { now?: Date } = {}): Promise<{ log: AppointmentLog; moves: Movement[] }> {
  const u = await requireUser('mark_done')
  const now = opts.now ?? new Date()
  return tx(async () => {
    const a = await db.appointments.get(appointmentId)
    if (!a) throw new Error('Appointment not found')
    if (apptStatus(a) !== 'done') throw new EndCheckError('Mark the appointment done first')
    const logs = await db.appointmentLogs.where('appointmentId').equals(a.id).toArray()
    if (logs.some((l) => l.kind === 'end_check' && !l.undoneAt && a.doneAt && l.at >= a.doneAt)) throw new EndCheckError('This appointment is already logged')
    const [templates, products, batches, movements, locations] = await Promise.all([
      db.kitTemplates.toArray(), db.products.toArray(), db.batches.toArray(), db.movements.toArray(), db.locations.toArray(),
    ])
    const kit = templateFor(templates, a.treatment)
    for (const line of kit?.lines.filter((l) => l.mode === 'scan') ?? []) {
      const t = input.traceable?.find((x) => x.match === line.match)
      if (!t) throw new EndCheckError(`${line.label ?? `Scan the ${line.match}`}, or mark it "Not used today"`)
      if (t.outcome === 'scanned') {
        const rec = t.implantId ? await db.implants.get(t.implantId) : undefined
        if (!rec || rec.caseRef !== caseRefFor(a.id)) throw new EndCheckError(`${line.label ?? line.match}: the scan was not recorded for this appointment`)
      }
    }
    const at = now.toISOString()
    const pById = new Map(products.map((p) => [p.id, p]))
    const kitMoves = movements.filter((m) => m.appointmentId === a.id && m.source === 'kit')
    const ordered = deductionPlaces(a, locations).map((p) => usableLots(movements, batches, p, now))
    const used = new Map<string, number>()
    const moves: Movement[] = []
    const base = { practiceId: PRACTICE_ID, userId: u.id, at, source: 'end_check' as const, appointmentId: a.id, groupId: `end:${a.id}` }
    const takeExtra = async (productId: string, qty: number, note: string) => {
      const p = pById.get(productId)
      if (!p) throw new Error('Unknown item')
      const mode = usageModeOf(p)
      if (mode === 'top_up') throw new EndCheckError(`${p.name} is a top-up item: it is counted at the weekly shelf check, not per patient`)
      if (mode === 'traceable') throw new EndCheckError(`${p.name} is traced by lot: scan it instead`)
      if (mode === 'instrument') throw new EndCheckError(`${p.name} is an instrument: it is never deducted`)
      const got = takeFrom(qty, [productId], ordered, used)
      for (const m of got.moves) { const row: Movement = { ...base, id: uid(), locationId: m.locationId, productId, batchId: m.batchId, type: 'use', qty: -m.qty, note }; await write('movements', row); moves.push(row) }
      if (got.short > 0) await notify({ audience: 'role:nurse', kind: 'recount', text: `Recount ${p.name}: ${qty} used at a ${a.treatment.toLowerCase()}, the records showed ${qty - got.short}.`, action: true })
    }
    const deltas = (input.deltas ?? []).filter((d) => d.delta !== 0)
    for (const d of deltas) {
      if (d.delta > 0) await takeExtra(d.productId, d.delta, `Extra at ${a.treatment}`)
      else {
        const back = returnPlan(kitMoves, d.productId, -d.delta)
        for (const m of back.moves) { const row: Movement = { ...base, id: uid(), locationId: m.locationId, productId: d.productId, batchId: m.batchId, type: 'adjust', qty: m.qty, note: `Not used at ${a.treatment}` }; await write('movements', row); moves.push(row) }
      }
    }
    for (const x of (input.extras ?? []).filter((e) => e.qty > 0)) await takeExtra(x.productId, x.qty, `Extra at ${a.treatment} (not in the kit)`)
    const log: AppointmentLog = {
      id: uid(), appointmentId: a.id, siteId: a.siteId, treatment: a.treatment, discipline: a.discipline ?? kit?.discipline, kind: 'end_check', at, by: u.id,
      seconds: input.seconds !== undefined ? Math.max(0, Math.round(input.seconds)) : undefined, taps: input.taps,
      outcome: moves.length || (input.extras ?? []).some((e) => e.qty > 0) ? 'changes' : 'no_changes',
      deltas: [...deltas, ...(input.extras ?? []).filter((e) => e.qty > 0).map((e) => ({ match: `extra:${e.productId}`, productId: e.productId, delta: e.qty }))],
      traceable: input.traceable,
    }
    await write('appointmentLogs', log)
    await audit(u, 'end_check', 'appointment', a.id, log.outcome === 'no_changes' ? 'No changes' : `${moves.length} corrections`)
    return { log, moves }
  })
}

/**
 * A manager's "undo done", within 24 hours: reverses every kit and end-check movement of the appointment (adjust
 * movements, so the ledger keeps both), puts it back to booked, and is audited. Implant records stand: a lot that
 * reached a patient record is corrected there, not here.
 */
export async function undoAppointmentDone(appointmentId: string, opts: { now?: Date; reason?: string } = {}): Promise<Appointment> {
  const u = await requireUser('undo_done')
  const now = opts.now ?? new Date()
  return tx(async () => {
    const a = await db.appointments.get(appointmentId)
    if (!a) throw new Error('Appointment not found')
    if (apptStatus(a) !== 'done' || !a.doneAt) throw new TransitionError('Only a done appointment can be undone')
    if (now.getTime() - Date.parse(a.doneAt) > UNDO_DONE_HOURS * 3600000) throw new PermissionError(`Done can only be undone within ${UNDO_DONE_HOURS} hours`)
    assertTransition(APPOINTMENT_FLOW, 'done', 'booked', 'appointment')
    const at = now.toISOString()
    const mine = (await db.movements.toArray()).filter((m) => m.appointmentId === a.id && (m.source === 'kit' || m.source === 'end_check'))
    for (const m of mine) {
      await write('movements', { id: uid(), practiceId: PRACTICE_ID, locationId: m.locationId, productId: m.productId, batchId: m.batchId, type: 'adjust', qty: -m.qty, source: 'kit', appointmentId: a.id, groupId: `undo:${a.id}`, userId: u.id, at, note: 'Undo done' } as Movement)
    }
    for (const l of await db.appointmentLogs.where('appointmentId').equals(a.id).toArray()) if (l.kind === 'end_check' && !l.undoneAt) await write('appointmentLogs', { ...l, undoneAt: at })
    const next: Appointment = { ...a, status: 'booked', doneAt: undefined, doneBy: undefined, version: (a.version ?? 1) + 1 }
    await write('appointments', next)
    await audit(u, 'appointment_undo_done', 'appointment', a.id, `${mine.length} movements reversed${opts.reason ? `: ${opts.reason}` : ''}`)
    return next
  })
}

/**
 * Scan a traceable kit line (implant, abutment, membrane) for an appointment. The lot comes from the barcode (A3);
 * blocking problems (wrong item, recalled, quarantined, expired) stop it in plain English; warnings come back for a
 * tap. The unit is taken from the surgery first, then the store, and recorded through recordImplant with the
 * appointment's pseudonymised case reference.
 */
export class ScanLineError extends Error {
  issues: PickIssue[]
  constructor(message: string, issues: PickIssue[] = []) { super(message); this.name = 'ScanLineError'; this.issues = issues }
}

export async function scanForAppointment(appointmentId: string, match: string, productId: string, batchId?: string, opts: { acceptWarnings?: boolean; now?: Date } = {}) {
  await requireUser('record_implant')
  const a = await db.appointments.get(appointmentId)
  if (!a) throw new Error('Appointment not found')
  const [templates, products, batches, movements, locations] = await Promise.all([
    db.kitTemplates.toArray(), db.products.toArray(), db.batches.toArray(), db.movements.toArray(), db.locations.toArray(),
  ])
  const line = templateFor(templates, a.treatment)?.lines.find((l) => l.mode === 'scan' && l.match === match)
  if (!line) throw new Error('That line is not scanned for this treatment')
  const allowed = lineProducts(line, products).map((p) => p.id)
  const batch = batchId ? batches.find((b) => b.id === batchId) : undefined
  const product = products.find((p) => p.id === productId)
  const places = deductionPlaces(a, locations)
  const all = new Set(places.flatMap((p) => [...p]))
  const alternatives = batches.filter((b) => b.productId === productId && usableLots(movements, batches, all, opts.now).some((l) => l.batchId === b.id))
  const issues = pickChecks({
    expectedProductId: allowed.includes(productId) ? productId : allowed[0] ?? '', productId, batch, trackBatch: true, alternatives, today: opts.now,
  })
  if (!allowed.includes(productId)) throw new ScanLineError(`That is ${product?.name ?? 'a different item'}, not ${lineLabel(line).replace(/^Scan the /, 'the ')}`, issues)
  if (!batch) throw new ScanLineError("No lot in that barcode. Scan the code on the box that has the lot number.", issues)
  const block = issues.find((i) => i.level === 'block')
  if (block) throw new ScanLineError(block.message, issues)
  const warns = issues.filter((i) => i.level === 'warn')
  if (warns.length && !opts.acceptWarnings) return { record: undefined, warnings: warns }
  // Where to take it from: the place holding this batch, surgery first.
  let from: string | undefined
  for (const set of places) { from = usableLots(movements, batches, set, opts.now).find((l) => l.batchId === batch.id)?.locationId; if (from) break }
  const record = await recordImplant({ caseRef: caseRefFor(a.id), productId, batchId: batch.id, siteId: a.siteId }, from, { appointmentId: a.id })
  return { record, warnings: warns, from }
}

// ---------- v5: top-up shelves ----------

/**
 * Fill a top-up shelf back to its fill-to levels from the site's store: transfers with source 'restock'. The store
 * side keeps its lot (first-expiry-first); the shelf side is held without a lot, because top-up items are counted by
 * the shelf, never traced. Returns what could not be covered, so the nurse knows to order or borrow.
 */
export async function restockShelf(shelfId: string, opts: { now?: Date } = {}) {
  const u = await requireUser('transfer')
  const now = opts.now ?? new Date()
  return tx(async () => {
    const [locations, rules, movements, batches] = await Promise.all([db.locations.toArray(), db.rules.toArray(), db.movements.toArray(), db.batches.toArray()])
    const shelf = locations.find((l) => l.id === shelfId)
    if (!shelf?.topUp) throw new Error('That is not a top-up shelf')
    const status = shelfStatus(shelf, rules, deriveLevels(movements))
    const plan = restockPlan(shelf, status, locations, movements, batches, now)
    const groupId = `restock:${uid()}`
    const at = now.toISOString()
    const rows: Movement[] = []
    for (const m of plan.moves) {
      const base = { practiceId: PRACTICE_ID, productId: m.productId, groupId, userId: u.id, at, source: 'restock' as const, note: 'Top-up shelf restock' }
      const out: Movement = { ...base, id: uid(), locationId: m.fromId, batchId: m.batchId, type: 'transfer_out', qty: -m.qty }
      const inn: Movement = { ...base, id: uid(), locationId: shelfId, type: 'transfer_in', qty: m.qty }
      await write('movements', out); await write('movements', inn); rows.push(out, inn)
    }
    await audit(u, 'restock', 'location', shelfId, `${plan.moves.length} lines from the store${plan.short.length ? `; store short of ${plan.short.length} items` : ''}`)
    return { moves: rows, short: plan.short }
  })
}

/**
 * The weekly shelf check. The nurse sees what the shelf should hold now; "Looks right" saves that as the count, or
 * they change a number (or a photo suggests numbers, which they confirm: A1, A8). Saved as 'count' movements with
 * source 'shelf_check' through saveStocktake, plus a ShelfCheck row for the week. What the count is short of the
 * previous level plus restocks is the shelf's use: the one place top-up use enters demand.
 */
export async function saveShelfCheck(shelfId: string, lines: { productId: string; qty: number; shown: number }[], opts: { method?: ShelfCheck['method']; seconds?: number; now?: Date } = {}) {
  const u = await requireUser('stocktake')
  const locations = await db.locations.toArray()
  const shelf = locations.find((l) => l.id === shelfId)
  if (!shelf?.topUp) throw new Error('That is not a top-up shelf')
  return tx(async () => {
    const groupId = await saveStocktake(shelfId, lines.map((l) => ({ productId: l.productId, qty: Math.max(0, Math.round(l.qty)) })), undefined, opts.seconds, { source: 'shelf_check' })
    const check: ShelfCheck = {
      id: uid(), locationId: shelfId, siteId: siteOf(locations, shelfId) ?? '', at: (opts.now ?? new Date()).toISOString(), by: u.id,
      method: opts.method ?? 'count', lines: lines.length, changed: lines.filter((l) => l.qty !== l.shown).length,
      seconds: opts.seconds !== undefined ? Math.max(0, Math.round(opts.seconds)) : undefined, groupId,
    }
    await write('shelfChecks', check)
    return check
  })
}

/** Current stock at a place for a product (all batches). */
export async function levelHere(locationId: string, productId: string) {
  let t = 0
  for (const [k, v] of deriveLevels(await db.movements.toArray())) if (k.startsWith(`${locationId}|${productId}|`)) t += v
  return t
}

export { lineProducts }
