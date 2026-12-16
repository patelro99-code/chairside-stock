// v6: catalogue writes. Every write uses repo.ts's pattern: permission check, write(), audit(), an outbox row, inside tx().
// The one exception is catalogueEntries (staged import rows): a reference store written in bulk with no outbox rows,
// so a 50,000-line price file never floods sync. The import header (catalogueImports) and every decision are synced.

import { db, nowIso, uid } from './db'
import { assertTransition, IMPORT_FLOW } from './machine'
import { audit, PermissionError, PRACTICE_ID, requireUser, tx, write } from './repo'
import { normaliseProduct, normRef } from './catalogue'
import { buildIndex, countMatches, fileConflicts, matchEntry, type MatchResult } from './catalogueMatch'
import { lastPricePaid, parseInvoiceLines, type ColumnMapping, type Delimiter, type RichCatalogueRow, type RowError } from './catalogueImport'
import type {
  CatalogueEntry, CatalogueImport, ClinicianPreference, DataSource, ImportStatus, KitTemplate, MappingTemplate, MatchSuggestion, Product, ProductAlias, Substitution, SupplierItem,
} from './types'

export const WAITING_FOR_SOURCE = 'Waiting for approval of this source'
export const NEEDS_ROHIT = "This is real supplier or public data: it needs Rohit's go-ahead before anyone can approve it"

// ---------- data sources (C2) ----------

/** A manager records a source. It starts waiting: nothing from it leaves staging until an owner approves it. */
export async function createDataSource(input: Pick<DataSource, 'kind' | 'name' | 'owner' | 'permission' | 'permittedUses'> & Partial<DataSource>) {
  const u = await requireUser('edit_catalogue')
  const s: DataSource = { ...input, id: input.id ?? uid(), practiceId: PRACTICE_ID, status: 'waiting_approval', createdBy: u.id, createdAt: nowIso(), approvedBy: undefined, approvedAt: undefined }
  await tx(async () => { await write('dataSources', s); await audit(u, 'source_recorded', 'data_source', s.id, s.name) })
  return s
}

/** Owners only. Real sources refuse: each waits for Rohit's go-ahead, and nothing in this build gives it. */
export async function approveDataSource(id: string) {
  const u = await requireUser('approve_source')
  return tx(async () => {
    const s = await db.dataSources.get(id)
    if (!s) throw new Error('Source not found')
    if (s.real || s.status === 'waiting_for_rohit') throw new PermissionError(NEEDS_ROHIT)
    if (s.status === 'approved') return s
    if (!s.permission.trim() || !s.permittedUses.length) throw new Error('Record how permission was given and what it allows first')
    const next: DataSource = { ...s, status: 'approved', approvedBy: u.id, approvedAt: nowIso() }
    await write('dataSources', next)
    // an image licence offered with this source starts to count now (C5)
    if (s.imageLicenceId) {
      const lic = await db.imageLicences.get(s.imageLicenceId)
      if (lic && lic.status === 'offered') await write('imageLicences', { ...lic, status: 'active' })
    }
    await audit(u, 'source_approved', 'data_source', id, s.name)
    return next
  })
}

/** Withdraw a source (owner): its rows can no longer be applied, and its image licence (if any) is withdrawn too. */
export async function withdrawDataSource(id: string, reason: string) {
  const u = await requireUser('approve_source')
  return tx(async () => {
    const s = await db.dataSources.get(id)
    if (!s) throw new Error('Source not found')
    const next: DataSource = { ...s, status: 'withdrawn', notes: [s.notes, `Withdrawn: ${reason}`].filter(Boolean).join(' · ') }
    await write('dataSources', next)
    if (s.imageLicenceId) {
      const lic = await db.imageLicences.get(s.imageLicenceId)
      if (lic && lic.status === 'active') await write('imageLicences', { ...lic, status: 'withdrawn' })
    }
    await audit(u, 'source_withdrawn', 'data_source', id, reason)
    return next
  })
}

// ---------- imports: uploaded > parsed > matched > reviewed > applied | discarded ----------

async function loadImport(id: string) {
  const i = await db.catalogueImports.get(id)
  if (!i) throw new Error('Import not found')
  return i
}

async function step(imp: CatalogueImport, to: ImportStatus, userId: string, patch: Partial<CatalogueImport> = {}) {
  assertTransition(IMPORT_FLOW, imp.status, to, 'catalogue import')
  const next: CatalogueImport = { ...imp, ...patch, status: to, version: imp.version + 1, history: [...imp.history, { at: nowIso(), userId, from: imp.status, to }] }
  await write('catalogueImports', next)
  return next
}

export async function startImport(input: { dataSourceId: string; supplierId?: string; fileName: string; format: CatalogueImport['format'] }) {
  const u = await requireUser('edit_catalogue')
  const source = await db.dataSources.get(input.dataSourceId)
  if (!source) throw new Error('Choose where this file came from')
  const imp: CatalogueImport = {
    id: uid(), practiceId: PRACTICE_ID, ...input, status: 'uploaded', rows: 0, errors: [], at: nowIso(), by: u.id, history: [{ at: nowIso(), userId: u.id, from: null, to: 'uploaded' }], version: 1,
  }
  await tx(async () => { await write('catalogueImports', imp); await audit(u, 'import_started', 'catalogue_import', imp.id, `${input.fileName} (${source.name})`) })
  return imp
}

const STAGE_CHUNK = 5000

/** Stage parsed rows. Rows go to catalogueEntries only, never straight to products (a reference store, no outbox). */
export async function stageRows(importId: string, rows: (RichCatalogueRow & { usRecord?: boolean })[], errors: RowError[], mappingId?: string) {
  const u = await requireUser('edit_catalogue')
  const imp = await loadImport(importId)
  const entries: CatalogueEntry[] = rows.map((r) => ({
    id: `${importId}:${r.rowNo}`, importId, supplierId: imp.supplierId, dataSourceId: imp.dataSourceId, rowNo: r.rowNo, sku: r.sku, description: r.description,
    manufacturer: r.manufacturer, brand: r.brand, ref: r.ref, refNorm: r.ref ? normRef(r.ref) : undefined, gtin14: r.gtin, gtinLevel: r.gtinLevel,
    packDescription: r.packDescription, unitsPerPack: r.unitsPerPack, unit: r.unit, pricePence: r.pricePence, listPricePence: r.listPricePence, vatRate: r.vatRate,
    imageUrl: r.imageUrl, categoryHint: r.categoryHint, ...(r.usRecord ? { usRecord: true } : {}),
  }))
  for (let i = 0; i < entries.length; i += STAGE_CHUNK) await db.catalogueEntries.bulkPut(entries.slice(i, i + STAGE_CHUNK))
  return tx(async () => {
    const next = await step(await loadImport(importId), 'parsed', u.id, { rows: entries.length, errors: errors.slice(0, 200).map((e) => `Row ${e.rowNo}: ${e.message}`), mappingId })
    await audit(u, 'import_parsed', 'catalogue_import', importId, `${entries.length} rows, ${errors.length} errors`)
    return next
  })
}

/** Match every staged row (pure matching in catalogueMatch.ts), store the result, queue suggestions and conflicts. */
export async function matchImport(importId: string) {
  const u = await requireUser('edit_catalogue')
  const imp = await loadImport(importId)
  const [entries, products, manufacturers, items] = await Promise.all([
    db.catalogueEntries.where('importId').equals(importId).toArray(), db.products.toArray(), db.manufacturers.toArray(), db.supplierItems.toArray(),
  ])
  // File order, not key order: ids are "<import>:<row>", which sort as text (row 100 before row 11).
  entries.sort((a, b) => a.rowNo - b.rowNo)
  const idx = buildIndex({ products, manufacturers, items })
  const inFile = fileConflicts(entries)
  const results: MatchResult[] = []
  const suggestions: MatchSuggestion[] = []
  const at = nowIso()
  for (const e of entries) {
    let r = matchEntry(e, idx)
    const dup = inFile.get(e.id)
    if (dup && r.kind !== 'conflict') r = { ...r, kind: 'conflict', conflict: 'gtin_two_products', reasons: [dup, ...r.reasons] }
    results.push(r)
    e.match = r.kind; e.matchedBy = r.matchedBy; e.productId = r.productId; e.score = r.score; e.reasons = r.reasons
    if (r.parsed && Object.keys(r.parsed.attributes).length) e.attributes = r.parsed.attributes
    if (r.kind === 'suggested' || r.kind === 'conflict') {
      const kind = r.kind === 'suggested' ? 'fuzzy' : r.conflict === 'price' ? 'conflict_price' : r.conflict === 'pack_units' || r.conflict === 'level' ? 'conflict_pack' : r.conflict?.startsWith('ref') ? 'conflict_ref' : 'conflict_gtin'
      const name = r.productId ? products.find((p) => p.id === r.productId)?.name : undefined
      suggestions.push({
        id: `ms-${e.id}`, kind, status: 'open', importId, entryId: e.id, productId: r.productId, score: r.score, reasons: r.reasons, createdAt: at,
        text: r.kind === 'suggested' ? `Is "${e.description}" the same as ${name}?` : `${e.description}: ${r.reasons[0]}`,
      })
    }
  }
  for (let i = 0; i < entries.length; i += STAGE_CHUNK) await db.catalogueEntries.bulkPut(entries.slice(i, i + STAGE_CHUNK))
  const report = countMatches(results, imp.errors.length)
  return tx(async () => {
    // a re-match replaces this import's open queue items
    for (const old of await db.matchSuggestions.where('status').equals('open').toArray()) if (old.importId === importId) await db.matchSuggestions.delete(old.id)
    for (const s of suggestions) await write('matchSuggestions', s)
    const next = await step(await loadImport(importId), 'matched', u.id, { report })
    await audit(u, 'import_matched', 'catalogue_import', importId, JSON.stringify(report))
    return next
  })
}

/** A person has looked at the match report and chosen which new rows to stock. */
export async function reviewImport(importId: string, chosen: string[] = []) {
  const u = await requireUser('edit_catalogue')
  return tx(async () => {
    const next = await step(await loadImport(importId), 'reviewed', u.id, { chosen })
    await audit(u, 'import_reviewed', 'catalogue_import', importId, `${chosen.length} new row(s) chosen to stock`)
    return next
  })
}

/**
 * Apply a reviewed import (C2: only when its source is approved). Rows matching a product already in the catalogue update
 * that supplier's offer for it, with provenance (C3). Products are created only for rows a person chose to stock.
 * Suggestions and conflicts are never applied here: they wait in "Catalogue changes to check".
 */
export async function applyImport(importId: string) {
  const u = await requireUser('edit_catalogue')
  const imp = await loadImport(importId)
  const source = await db.dataSources.get(imp.dataSourceId)
  if (!source || source.status !== 'approved') throw new PermissionError(WAITING_FOR_SOURCE)
  if (imp.status !== 'reviewed') throw new Error('Check the match report first')
  const entries = await db.catalogueEntries.where('importId').equals(importId).toArray()
  const chosen = new Set(imp.chosen ?? [])
  const at = nowIso()
  return tx(async () => {
    let offers = 0, created = 0
    const existing = imp.supplierId ? await db.supplierItems.where('supplierId').equals(imp.supplierId).toArray() : []
    for (const e of entries) {
      let productId = e.match === 'exact' || e.match === 'pack_of' || e.match === 'sku_history' ? e.productId : undefined
      if (!productId && e.match === 'new' && chosen.has(e.id)) {
        productId = `prod-imp-${uid()}`
        const p: Product = normaliseProduct({
          id: productId, practiceId: PRACTICE_ID, name: e.description, brand: e.brand ?? e.manufacturer, category: 'consumable', unit: e.unit ?? 'each', trackBatch: false, draft: true,
          ref: e.ref, attributes: e.attributes, gtins: e.gtin14 ? [{ gtin14: e.gtin14, level: e.gtinLevel ?? 'each', unitsPerLevel: e.unitsPerPack ?? 1 }] : undefined,
          gtin: e.gtin14 && (e.gtinLevel ?? 'each') === 'each' ? e.gtin14 : undefined,
          provenance: Object.fromEntries(['name', 'ref', 'gtins', 'attributes'].map((k) => [k, imp.dataSourceId])), ...(source.demo ? { demo: true } : {}),
        })
        await write('products', p)
        created++
      }
      if (!productId) continue
      if (e.productId !== productId) await db.catalogueEntries.update(e.id, { productId })
      if (!imp.supplierId || e.pricePence === undefined || !e.sku) continue
      const prev = existing.find((i) => i.sku === e.sku)
      const units = e.unitsPerPack ?? prev?.unitsPerPack ?? prev?.packQty ?? 1
      const si: SupplierItem = {
        ...(prev ?? { id: uid(), supplierId: imp.supplierId, inStock: true }), productId, sku: e.sku, pricePence: e.pricePence, packQty: units, unitsPerPack: units,
        priceUpdatedAt: at, priceSource: source.kind === 'portal' ? 'portal' : source.demo ? 'demo' : 'supplier_file', priceSourceId: importId,
        ...(e.gtin14 ? { gtin14: e.gtin14 } : {}), ...(e.ref ? { manufacturerRef: e.ref } : {}), ...(e.packDescription ? { packDescription: e.packDescription } : {}),
        ...(e.listPricePence !== undefined ? { listPricePence: e.listPricePence } : {}), ...(e.vatRate !== undefined ? { vatRate: e.vatRate } : {}),
        ...(source.demo ? { demo: true } : { demo: undefined }),
      } as SupplierItem
      await write('supplierItems', si)
      offers++
    }
    const next = await step(await loadImport(importId), 'applied', u.id)
    await audit(u, 'import_applied', 'catalogue_import', importId, `${offers} offer(s) updated, ${created} product(s) created`)
    return { import: next, offers, created }
  })
}

export async function discardImport(importId: string, reason = 'Discarded') {
  const u = await requireUser('edit_catalogue')
  await db.catalogueEntries.where('importId').equals(importId).delete()
  return tx(async () => {
    const next = await step(await loadImport(importId), 'discarded', u.id)
    await audit(u, 'import_discarded', 'catalogue_import', importId, reason)
    return next
  })
}

// ---------- column mapping templates: the next file from the same supplier and source maps itself ----------

export async function saveMappingTemplate(input: { supplierId?: string; dataSourceId: string; headers: string[]; mapping: ColumnMapping; delimiter: Delimiter; pricesInPence?: boolean }) {
  const u = await requireUser('edit_catalogue')
  const prev = await mappingTemplateFor(input.supplierId, input.dataSourceId)
  const t: MappingTemplate = { id: prev?.id ?? uid(), ...input, mapping: input.mapping as Record<string, number>, savedBy: u.id, savedAt: nowIso() }
  await tx(async () => { await write('mappingTemplates', t); await audit(u, 'mapping_saved', 'mapping_template', t.id, Object.keys(input.mapping).join(', ')) })
  return t
}

export async function mappingTemplateFor(supplierId: string | undefined, dataSourceId: string): Promise<MappingTemplate | undefined> {
  return (await db.mappingTemplates.where('dataSourceId').equals(dataSourceId).toArray()).find((t) => t.supplierId === supplierId)
}

/** A saved mapping applies when the new file's header row is the same (case and spacing ignored). */
export const mappingFits = (t: Pick<MappingTemplate, 'headers'>, headers: string[]) =>
  t.headers.length === headers.length && t.headers.every((h, i) => h.trim().toLowerCase() === (headers[i] ?? '').trim().toLowerCase())

// ---------- "Catalogue changes to check": one decision per screen, never automatic ----------

/**
 * A person decides one queued item. For a fuzzy suggestion, 'accept' links the staged row to the product (it is then
 * applied with the import). For a conflict, 'accept' means "the catalogue is right, skip this row"; 'reject' means
 * "keep the row separate and look into it". Either way the decision is audited and the row is never merged silently.
 */
export async function decideSuggestion(id: string, decision: 'accept' | 'reject') {
  const u = await requireUser('edit_catalogue')
  return tx(async () => {
    const s = await db.matchSuggestions.get(id)
    if (!s) throw new Error('Not found')
    if (s.status !== 'open') throw new Error('Already decided')
    const next: MatchSuggestion = { ...s, status: decision === 'accept' ? 'accepted' : 'rejected', decidedBy: u.id, decidedAt: nowIso() }
    await write('matchSuggestions', next)
    if (s.entryId) {
      if (s.kind === 'fuzzy' && decision === 'accept') await db.catalogueEntries.update(s.entryId, { match: 'exact', reasons: [...s.reasons, `Confirmed by ${u.name}`] })
      else if (s.kind === 'fuzzy') await db.catalogueEntries.update(s.entryId, { match: 'new', productId: undefined })
      else if (decision === 'accept') await db.catalogueEntries.update(s.entryId, { match: 'conflict', reasons: [...s.reasons, 'Skipped: the catalogue is right'] })
    }
    await audit(u, `suggestion_${next.status}`, 'match_suggestion', id, s.text)
    return next
  })
}

// ---------- merging two products (C7: audited, undoable, the ledger never rewritten) ----------

/**
 * Merge `dropId` into `keepId` in one transaction. Supplier offers, open requests, kit lines and preferences point at
 * the kept product. Stock moves by appending transfer movements (new rows, under new batches copied lot for lot):
 * no past movement is edited. The dropped product stays as an archived row with mergedInto, and a ProductAlias keeps
 * its id readable for history. A manager can undo it.
 */
export async function mergeProducts(keepId: string, dropId: string, reason = 'Same product') {
  const u = await requireUser('edit_catalogue')
  if (keepId === dropId) throw new Error('Choose two different products')
  return tx(async () => {
    const [keep, drop] = await Promise.all([db.products.get(keepId), db.products.get(dropId)])
    if (!keep || !drop) throw new Error('Product not found')
    if (drop.mergedInto || keep.mergedInto) throw new Error('One of these was already merged')
    const moved: ProductAlias['moved'] = { supplierItems: [], requests: [], kitTemplates: [], preferences: [], movements: [], batches: [] }
    for (const si of await db.supplierItems.where('productId').equals(dropId).toArray()) { await write('supplierItems', { ...si, productId: keepId }); moved.supplierItems.push(si.id) }
    for (const r of await db.requests.toArray()) {
      if (r.productId !== dropId || ['fulfilled_from_room', 'fulfilled_from_cupboard', 'cancelled'].includes(r.status)) continue
      await write('requests', { ...r, productId: keepId, version: r.version + 1 }); moved.requests.push(r.id)
    }
    for (const t of await db.kitTemplates.toArray()) {
      if (!t.lines.some((l) => l.productId === dropId || l.listedProductIds?.includes(dropId))) continue
      const lines = t.lines.map((l) => ({ ...l, ...(l.productId === dropId ? { productId: keepId } : {}), ...(l.listedProductIds ? { listedProductIds: [...new Set(l.listedProductIds.map((x) => (x === dropId ? keepId : x)))] } : {}) }))
      await write('kitTemplates', { ...t, lines, version: t.version + 1 } satisfies KitTemplate); moved.kitTemplates.push(t.id)
    }
    for (const p of await db.clinicianPreferences.toArray()) {
      if (p.productId !== dropId && !p.listedProductIds?.includes(dropId)) continue
      await write('clinicianPreferences', { ...p, productId: p.productId === dropId ? keepId : p.productId, listedProductIds: p.listedProductIds?.map((x) => (x === dropId ? keepId : x)), updatedAt: nowIso() }); moved.preferences.push(p.id)
    }
    // stock: append, never rewrite
    const mergeId = uid()
    const { deriveLevels } = await import('./stock')
    const levels = deriveLevels(await db.movements.where('productId').equals(dropId).toArray())
    const batchMap = new Map<string, string>()
    for (const b of await db.batches.where('productId').equals(dropId).toArray()) {
      const nb = { ...b, id: uid(), productId: keepId }
      await write('batches', nb); moved.batches.push(nb.id); batchMap.set(b.id, nb.id)
    }
    for (const [k, qty] of levels) {
      if (qty === 0) continue
      const [locationId, , batchId] = k.split('|')
      const base = { practiceId: PRACTICE_ID, locationId, userId: u.id, at: nowIso(), groupId: mergeId, note: `Merged ${drop.name} into ${keep.name}` }
      const out = { ...base, id: uid(), productId: dropId, batchId: batchId || undefined, type: 'transfer_out' as const, qty: -qty }
      const inn = { ...base, id: uid(), productId: keepId, batchId: batchId ? batchMap.get(batchId) : undefined, type: 'transfer_in' as const, qty }
      await write('movements', out); await write('movements', inn); moved.movements.push(out.id, inn.id)
    }
    await write('products', { ...drop, archived: true, mergedInto: keepId })
    const extraGtins = (drop.gtins ?? []).filter((g) => !(keep.gtins ?? []).some((k2) => k2.gtin14 === g.gtin14))
    if (extraGtins.length) await write('products', normaliseProduct({ ...keep, gtins: [...(keep.gtins ?? []), ...extraGtins] }))
    const alias: ProductAlias = { id: uid(), dropId, keepId, mergeId, at: nowIso(), by: u.id, moved }
    await write('productAliases', alias)
    await audit(u, 'products_merged', 'product', keepId, `${drop.name} → ${keep.name}: ${reason}`)
    return alias
  })
}

/** Undo a merge (managers). Everything moved goes back; stock moves back by more appended movements. */
export async function undoMerge(aliasId: string) {
  const u = await requireUser('undo_merge')
  return tx(async () => {
    const a = await db.productAliases.get(aliasId)
    if (!a || a.undoneAt) throw new Error('Nothing to undo')
    for (const id of a.moved.supplierItems ?? []) { const si = await db.supplierItems.get(id); if (si) await write('supplierItems', { ...si, productId: a.dropId }) }
    for (const id of a.moved.requests ?? []) { const r = await db.requests.get(id); if (r && r.productId === a.keepId) await write('requests', { ...r, productId: a.dropId, version: r.version + 1 }) }
    for (const id of a.moved.kitTemplates ?? []) {
      const t = await db.kitTemplates.get(id)
      if (t) await write('kitTemplates', { ...t, lines: t.lines.map((l) => ({ ...l, ...(l.productId === a.keepId ? { productId: a.dropId } : {}) })), version: t.version + 1 })
    }
    for (const id of a.moved.preferences ?? []) { const p = await db.clinicianPreferences.get(id); if (p && p.productId === a.keepId) await write('clinicianPreferences', { ...p, productId: a.dropId, updatedAt: nowIso() }) }
    const mvs = await db.movements.where('id').anyOf(a.moved.movements ?? []).toArray()
    for (const m of mvs) {
      const back = { ...m, id: uid(), qty: -m.qty, type: m.type === 'transfer_out' ? 'transfer_in' as const : 'transfer_out' as const, at: nowIso(), userId: u.id, note: 'Merge undone' }
      await write('movements', back)
    }
    const drop = await db.products.get(a.dropId)
    if (drop) { const { mergedInto: _m, ...rest } = drop; void _m; await write('products', { ...rest, archived: false }) }
    const next = { ...a, undoneAt: nowIso(), undoneBy: u.id }
    await write('productAliases', next)
    await audit(u, 'merge_undone', 'product', a.keepId, `${a.dropId} restored`)
    return next
  })
}

/** Old ids still read: follow aliases to the product that holds the history now. */
export async function resolveAlias(productId: string): Promise<string> {
  let id = productId
  for (let i = 0; i < 5; i++) {
    const a = (await db.productAliases.where('dropId').equals(id).toArray()).find((x) => !x.undoneAt)
    if (!a) return id
    id = a.keepId
  }
  return id
}

// ---------- my usual products (dentists) ----------

export async function setPreference(input: { genericId: string; productId: string; substitution: Substitution; listedProductIds?: string[] }) {
  const u = await requireUser('set_preferences')
  return tx(async () => {
    const prev = (await db.clinicianPreferences.where('userId').equals(u.id).toArray()).find((p) => p.genericId === input.genericId)
    const p: ClinicianPreference = { id: prev?.id ?? uid(), userId: u.id, ...input, updatedAt: nowIso() }
    await write('clinicianPreferences', p)
    await audit(u, 'usual_product_set', 'clinician_preference', p.id, `${input.productId} (${input.substitution})`)
    return p
  })
}

// ---------- invoices: the practice's own "last price paid" ----------

/** Read a CSV of past invoice lines from one supplier and record the last price paid per supplier code (source 'invoice'). */
export async function applyInvoiceLines(supplierId: string, text: string) {
  const u = await requireUser('edit_catalogue')
  const { rows, errors } = parseInvoiceLines(text)
  const last = lastPricePaid(rows)
  return tx(async () => {
    const items = await db.supplierItems.where('supplierId').equals(supplierId).toArray()
    let updated = 0
    const unknown: string[] = []
    for (const [sku, v] of last) {
      const it = items.find((i) => i.sku.toLowerCase() === sku.toLowerCase())
      if (!it) { unknown.push(sku); continue }
      await write('supplierItems', { ...it, lastPaidPence: v.pence, lastPaidAt: v.date })
      updated++
    }
    await audit(u, 'invoice_prices', 'supplier', supplierId, `${updated} last-paid price(s) from invoices; ${unknown.length} unknown code(s); ${errors.length} bad row(s)`)
    return { updated, unknown, errors }
  })
}
