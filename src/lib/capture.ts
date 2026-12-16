// v4 milestone 6: capture, review and opening stock.
//
// Photos are taken per place (cupboard overview, then each shelf or drawer), shrunk and stripped on the device (A6),
// queued (works offline), then checked when online. Each check becomes draft lines (detections). A person reviews one
// place per screen and taps "Confirm shelf": only then are count movements written, through saveStocktake, grouped
// under the install session. Nothing the AI suggests is saved without that tap (A1); "check this" lines need their own tap.
// Lot and expiry for batch-tracked products come from a scan or label text a person confirmed, never the picture alone (A3).
// Expired or recalled lots found on a shelf go into quarantine at once.

import { db, nowIso, uid } from './db'
import { audit, PRACTICE_ID, saveStocktake, tx, write } from './repo'
import { requireInstallActor } from './install'
import { candidatesForLocation, confidenceWord, prefillUnits, runVision, RETAKE_MESSAGE, VisionError, type ShelfResult, type VisionCandidate } from './vision'
import { toBase64 } from './imagePrep'
import { daysUntil } from './stock'
import { SHORT_DATED_DAYS } from './purchasing'
import { PROTECTED } from './priors'
import type { Batch, CapturePhoto, Category, Detection, InstallSession, Location, Movement, PhotoQuality, Product, SupplierItem } from './types'

export const PHOTO_KEEP_DAYS = 90

async function siteOf(locationId: string): Promise<string> {
  const byId = new Map((await db.locations.toArray()).map((l) => [l.id, l]))
  let cur = byId.get(locationId)
  while (cur && cur.kind !== 'site') cur = cur.parentId ? byId.get(cur.parentId) : undefined
  if (!cur) throw new Error('Place not found')
  return cur.id
}

// ---------- photo quality (device, before keeping a photo) ----------

/** Plain-words check of a small greyscale copy: too dark, or too blurred to read labels. Pure. */
export function assessQuality(gray: ArrayLike<number>, width: number, height: number): PhotoQuality {
  let sum = 0
  for (let i = 0; i < gray.length; i++) sum += gray[i]
  const mean = sum / Math.max(1, gray.length)
  if (mean < 45) return 'dark'
  // Variance of a simple Laplacian: low means few sharp edges.
  let acc = 0, acc2 = 0, n = 0
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x
    const l = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width]
    acc += l; acc2 += l * l; n++
  }
  const variance = n ? acc2 / n - (acc / n) ** 2 : 0
  return variance < 20 ? 'blurry' : 'ok'
}
export const QUALITY_TEXT: Record<PhotoQuality, string> = {
  ok: 'Looks good', blurry: 'A bit blurry: hold still and take it again', dark: 'Too dark: turn a light on or use the flash', partial: 'Part of the shelf is cut off',
}

// ---------- taking photos (queue) ----------

export async function addCapturePhoto(args: { locationId: string; sessionId?: string; blob: Blob; kind: CapturePhoto['kind']; quality?: PhotoQuality; width?: number; height?: number }): Promise<CapturePhoto> {
  const siteId = await siteOf(args.locationId)
  const actor = await requireInstallActor('capture', siteId)
  const id = uid()
  const at = nowIso()
  const bytes = await blobBytes(args.blob)
  const photo: CapturePhoto = {
    id, practiceId: PRACTICE_ID, siteId, locationId: args.locationId, sessionId: args.sessionId, blobId: id, kind: args.kind,
    width: args.width, height: args.height, bytes: bytes.byteLength, quality: args.quality ?? 'ok', status: 'queued',
    storagePath: args.sessionId ? `${PRACTICE_ID}/${args.sessionId}/${id}.jpg` : `${PRACTICE_ID}/stocktake/${id}.jpg`,
    takenBy: actor.user.id, takenAt: at, deleteAfter: new Date(Date.now() + PHOTO_KEEP_DAYS * 86400000).toISOString(),
  }
  await tx(async () => {
    // Device only: the picture itself never goes through the outbox. It is uploaded to private storage separately.
    await db.photos.put({ id, blob: args.blob, bytes, takenAt: at })
    await write('capturePhotos', photo)
  })
  return photo
}

export const queuedPhotos = (sessionId?: string) =>
  db.capturePhotos.where('status').equals('queued').filter((p) => !sessionId || p.sessionId === sessionId).toArray()

async function blobBytes(b: Blob): Promise<ArrayBuffer> {
  return typeof b.arrayBuffer === 'function' ? b.arrayBuffer() : new Response(b).arrayBuffer()
}

async function blobBase64(blobId: string): Promise<string> {
  const row = await db.photos.get(blobId)
  if (!row) throw new Error('Photo missing on this device')
  return toBase64(new Uint8Array(row.bytes ?? (await blobBytes(row.blob))))
}

export interface AnalyseOutcome { photoId: string; locationId: string; lines: number; retake?: string; message?: string }

/**
 * Check every queued photo (or the ones given). Offline: nothing happens and photos stay queued.
 * A photo flagged as showing a person or paperwork is thrown away on the device and the person is asked to retake it.
 */
export async function analysePending(opts: { sessionId?: string; photoIds?: string[]; online?: boolean } = {}): Promise<AnalyseOutcome[]> {
  const online = opts.online ?? (typeof navigator === 'undefined' || navigator.onLine !== false)
  if (!online) return []
  const photos = (await queuedPhotos(opts.sessionId)).filter((p) => !opts.photoIds || opts.photoIds.includes(p.id))
  const out: AnalyseOutcome[] = []
  for (const p of photos) {
    await requireInstallActor('capture', p.siteId)
    const candidates = await candidatesForLocation(p.locationId)
    let result: ShelfResult
    try {
      const { photoHash } = await import('./imagePrep')
      const base64 = await blobBase64(p.blobId)
      result = await runVision('shelf', { base64, hash: photoHash(base64) }, candidates)
    } catch (e) {
      // Cap reached, checks off, or "can't tell": keep the photo for manual review and say why in plain words.
      const message = e instanceof VisionError ? e.message : 'Could not check this photo.'
      if (e instanceof VisionError && (e.kind === 'invalid' || e.kind === 'error')) await write('capturePhotos', { ...p, status: 'uploaded' })
      out.push({ photoId: p.id, locationId: p.locationId, lines: 0, message })
      if (e instanceof VisionError && (e.kind === 'cap' || e.kind === 'off')) break
      continue
    }
    if (result.personalData) {
      await tx(async () => {
        await db.photos.delete(p.blobId)
        await write('capturePhotos', { ...p, personalDataSuspected: true, status: 'excluded', storagePath: undefined })
      })
      out.push({ photoId: p.id, locationId: p.locationId, lines: 0, retake: RETAKE_MESSAGE })
      continue
    }
    const byId = new Map(candidates.map((c) => [c.productId, c]))
    const dets: Detection[] = result.items.map((it) => {
      const unitsPerPack = it.productId ? byId.get(it.productId)?.unitsPerPack ?? 1 : 1
      return {
        id: uid(), photoId: p.id, sessionId: p.sessionId, locationId: p.locationId, productId: it.productId, suggestedName: it.name,
        packsVisible: it.packsVisible, unitsEstimate: it.packsVisible * unitsPerPack, unitsAreEstimate: it.hidden, confidence: it.confidence,
        box: it.box ?? undefined, lot: it.labelLot ?? undefined, expiry: it.labelExpiry ?? undefined, status: 'draft',
      }
    })
    await tx(async () => {
      for (const d of dets) await write('detections', d)
      await write('capturePhotos', { ...p, quality: result.quality === 'ok' ? p.quality : result.quality, status: 'analysed' })
    })
    out.push({ photoId: p.id, locationId: p.locationId, lines: dets.length })
  }
  return out
}

// ---------- review one place ----------

export interface ReviewLine {
  key: string
  detectionId?: string
  productId: string | null
  name: string
  category?: Category
  trackBatch: boolean
  /** Pre-filled count in units, or null when the line says "check this" (A1). */
  suggested: number | null
  word: 'sure' | 'probably' | 'check'
  estimate: boolean
  box?: Detection['box']
  photoId?: string
  /** Label text the picture read. Shown for a person to confirm; never saved on its own (A3). */
  labelLot?: string
  labelExpiry?: string
}

export async function reviewLines(locationId: string, sessionId?: string): Promise<ReviewLine[]> {
  const dets = (await db.detections.where('locationId').equals(locationId).toArray()).filter((d) => d.status === 'draft' && (!sessionId || d.sessionId === sessionId))
  const products = new Map((await db.products.toArray()).map((p) => [p.id, p]))
  return dets.sort((a, b) => b.confidence - a.confidence).map((d) => {
    const p = d.productId ? products.get(d.productId) : undefined
    return {
      key: d.id, detectionId: d.id, productId: d.productId, name: p?.name ?? d.suggestedName, category: p?.category, trackBatch: !!p?.trackBatch,
      suggested: d.productId ? prefillUnits({ confidence: d.confidence, packsVisible: d.packsVisible }, 1) : null,
      word: confidenceWord(d.confidence), estimate: d.unitsAreEstimate, box: d.box, photoId: d.photoId, labelLot: d.lot, labelExpiry: d.expiry,
    }
  })
}

/** What the person decided for one line on the review screen. */
export interface ReviewDecision {
  detectionId?: string
  productId: string | null
  qty: number
  /** The person touched this line (+/-, typed, picked a product, or tapped "Looks right"). Required for "check this" lines. */
  tapped: boolean
  rejected?: boolean
  lot?: string
  expiry?: string
  /** Where the lot came from. A picture alone ('label_unconfirmed') never satisfies a batch-tracked product (A3). */
  lotSource?: 'scan' | 'typed' | 'label_confirmed' | 'label_unconfirmed'
}

export class ReviewError extends Error {}

/** Last day of the month for YYYY-MM expiry dates, as printed on most dental packs. */
export function normaliseExpiry(e?: string): string | undefined {
  if (!e) return undefined
  if (/^\d{4}-\d{2}-\d{2}$/.test(e)) return e
  const m = /^(\d{4})-(\d{2})$/.exec(e)
  if (!m) return undefined
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate()
  return `${m[1]}-${m[2]}-${String(last).padStart(2, '0')}`
}

export interface ConfirmResult { groupId: string; lines: number; quarantined: { productId: string; lot: string; reason: string }[] }

/**
 * "Confirm shelf": the only step that turns photo suggestions into stock. Writes one count movement per kept line
 * via saveStocktake (grouped under the install session), and quarantines expired or recalled lots.
 */
export async function confirmShelf(args: { locationId: string; sessionId?: string; decisions: ReviewDecision[]; seconds?: number }): Promise<ConfirmResult> {
  const siteId = await siteOf(args.locationId)
  const actor = await requireInstallActor('opening_counts', siteId)
  const dets = new Map((await db.detections.where('locationId').equals(args.locationId).toArray()).map((d) => [d.id, d]))
  const products = new Map((await db.products.toArray()).map((p) => [p.id, p]))
  const kept = args.decisions.filter((d) => !d.rejected)

  for (const d of args.decisions) {
    const det = d.detectionId ? dets.get(d.detectionId) : undefined
    if (det && !d.rejected && confidenceWord(det.confidence) === 'check' && !d.tapped) throw new ReviewError(`Check "${det.suggestedName}" first: tap the line, change the number, or choose "Not this".`)
  }
  for (const d of kept) {
    if (!d.productId) throw new ReviewError('Choose what each line is, or tap "Not this".')
    if (!Number.isInteger(d.qty) || d.qty < 0) throw new ReviewError('Counts are whole numbers.')
    const p = products.get(d.productId)
    if (!p) throw new ReviewError('Unknown product')
    if (p.trackBatch && d.qty > 0 && (!d.lot || !d.lotSource || d.lotSource === 'label_unconfirmed')) {
      throw new ReviewError(`Scan the barcode or confirm the lot number for ${p.name}. A picture alone is not enough.`)
    }
  }

  const today = new Date()
  const quarantined: ConfirmResult['quarantined'] = []
  const lines: { productId: string; batchId?: string; qty: number }[] = []
  const photoId = args.decisions.map((d) => (d.detectionId ? dets.get(d.detectionId)?.photoId : undefined)).find(Boolean)
  const groupId = await tx(async () => {
    for (const d of kept) {
      const p = products.get(d.productId!)!
      let batchId: string | undefined
      if (d.lot) {
        const expiry = normaliseExpiry(d.expiry)
        let b: Batch | undefined = await db.batches.where('lot').equals(d.lot).filter((x) => x.productId === p.id).first()
        if (!b) {
          b = { id: uid(), productId: p.id, lot: d.lot, expiry, quarantined: false }
          await write('batches', b)
          await audit(actor.user, 'create', 'batch', b.id, `lot ${d.lot} (install)`)
        }
        const exp = b.expiry ?? expiry
        if (b.recalled) quarantined.push({ productId: p.id, lot: b.lot, reason: `Recalled${b.recallRef ? ` (${b.recallRef})` : ''}` })
        else if (exp && daysUntil(exp, today) < 0 && !b.quarantined) {
          b = { ...b, quarantined: true, quarantineReason: 'Expired: found at install' }
          await write('batches', b)
          await audit(actor.user, 'quarantine', 'batch', b.id, 'Expired: found at install')
          quarantined.push({ productId: p.id, lot: b.lot, reason: 'Expired' })
        }
        batchId = b.id
      }
      lines.push({ productId: p.id, batchId, qty: d.qty })
    }
    for (const d of args.decisions) {
      const det = d.detectionId ? dets.get(d.detectionId) : undefined
      if (!det) continue
      await write('detections', d.rejected
        ? { ...det, status: 'rejected', confirmedBy: actor.user.id, confirmedAt: nowIso() }
        : { ...det, status: 'confirmed', confirmedProductId: d.productId ?? undefined, confirmedQty: d.qty, confirmedBy: actor.user.id, confirmedAt: nowIso() })
    }
    return saveStocktake(args.locationId, lines, photoId, args.seconds, { groupId: args.sessionId })
  })
  return { groupId, lines: lines.length, quarantined }
}

/** "New item": a draft product the manager checks later. No prices, no suppliers. */
export async function addDraftProduct(args: { siteId: string; name: string; unit: string; category: Category; brand?: string; trackBatch?: boolean }): Promise<Product> {
  const actor = await requireInstallActor('opening_counts', args.siteId)
  const name = args.name.trim()
  if (name.length < 2) throw new ReviewError('Type the name on the box.')
  const p: Product = {
    id: uid(), practiceId: PRACTICE_ID, name, brand: args.brand?.trim() || undefined, category: args.category, unit: args.unit.trim() || 'each',
    trackBatch: args.trackBatch ?? PROTECTED.has(args.category), draft: true,
  }
  await tx(async () => {
    await write('products', p)
    await audit(actor.user, 'create', 'product', p.id, `draft "${name}" added at install`)
  })
  return p
}

// ---------- install report ----------

export interface InstallReport {
  siteName: string
  places: number
  placesConfirmed: number
  photos: number
  photosRetaken: number
  linesConfirmed: number
  linesFromPhotos: number
  linesChanged: number
  linesAdded: number
  checkThisResolved: number
  units: number
  byRoom: { room: string; places: number; confirmed: number; units: number }[]
  quarantined: { name: string; lot: string; reason: string }[]
  shortDated: { name: string; lot: string; expiry: string; days: number }[]
  newItems: string[]
  /** Pence ex VAT, at the cheapest known supplier price. Only for owners and managers. */
  valuePence?: number
}

/** Pure: everything the install report shows, from the install's own rows. */
export function buildInstallReport(args: {
  session: InstallSession; locations: Location[]; movements: Movement[]; detections: Detection[]; photos: CapturePhoto[]
  products: Product[]; batches: Batch[]; supplierItems?: SupplierItem[]; withValues: boolean; today?: Date
}): InstallReport {
  const { session, locations, movements, detections, photos, products, batches } = args
  const byId = new Map(locations.map((l) => [l.id, l]))
  const pById = new Map(products.map((p) => [p.id, p]))
  const bById = new Map(batches.map((b) => [b.id, b]))
  const counts = movements.filter((m) => m.groupId === session.id && m.type === 'count')
  const places = locations.filter((l) => l.kind === 'shelf' || l.kind === 'drawer' || (l.kind === 'cupboard' && !locations.some((c) => c.parentId === l.id)))
  const confirmedPlaces = new Set(counts.map((m) => m.locationId))
  const roomOf = (id: string) => { let c = byId.get(id); while (c && c.kind !== 'room') c = c.parentId ? byId.get(c.parentId) : undefined; return c }
  const rooms = new Map<string, InstallReport['byRoom'][number]>()
  for (const pl of places) {
    const r = roomOf(pl.id)
    const k = r?.id ?? 'none'
    const row = rooms.get(k) ?? { room: r?.name ?? 'Other', places: 0, confirmed: 0, units: 0 }
    row.places++
    if (confirmedPlaces.has(pl.id)) row.confirmed++
    rooms.set(k, row)
  }
  for (const m of counts) { const r = roomOf(m.locationId); const row = rooms.get(r?.id ?? 'none'); if (row) row.units += m.qty }
  const confirmed = detections.filter((d) => d.sessionId === session.id && d.status === 'confirmed')
  const today = args.today ?? new Date()
  const seenBatch = new Set<string>()
  const quarantined: InstallReport['quarantined'] = [], shortDated: InstallReport['shortDated'] = []
  for (const m of counts) {
    if (!m.batchId || seenBatch.has(m.batchId)) continue
    seenBatch.add(m.batchId)
    const b = bById.get(m.batchId)
    const name = pById.get(m.productId)?.name ?? m.productId
    if (!b) continue
    if (b.quarantined || b.recalled) quarantined.push({ name, lot: b.lot, reason: b.recalled ? 'Recalled' : b.quarantineReason ?? 'Quarantined' })
    else if (b.expiry && daysUntil(b.expiry, today) < SHORT_DATED_DAYS) shortDated.push({ name, lot: b.lot, expiry: b.expiry, days: daysUntil(b.expiry, today) })
  }
  let valuePence: number | undefined
  if (args.withValues) {
    const cheapest = new Map<string, number>()
    for (const si of args.supplierItems ?? []) { const per = si.pricePence / Math.max(1, si.packQty); if (per < (cheapest.get(si.productId) ?? Infinity)) cheapest.set(si.productId, per) }
    valuePence = Math.round(counts.reduce((s, m) => s + m.qty * (cheapest.get(m.productId) ?? 0), 0))
  }
  const countedProducts = new Set(counts.map((m) => m.productId))
  return {
    siteName: byId.get(session.siteId)?.name ?? '',
    places: places.length, placesConfirmed: places.filter((p) => confirmedPlaces.has(p.id)).length,
    photos: photos.filter((p) => p.sessionId === session.id && p.status !== 'excluded').length,
    photosRetaken: photos.filter((p) => p.sessionId === session.id && p.status === 'excluded').length,
    linesConfirmed: counts.length,
    linesFromPhotos: confirmed.length,
    linesChanged: confirmed.filter((d) => d.confirmedProductId !== d.productId || d.confirmedQty !== d.unitsEstimate).length,
    linesAdded: Math.max(0, counts.length - confirmed.length),
    checkThisResolved: detections.filter((d) => d.sessionId === session.id && d.status !== 'draft' && confidenceWord(d.confidence) === 'check').length,
    units: counts.reduce((s, m) => s + m.qty, 0),
    byRoom: [...rooms.values()].sort((a, b) => a.room.localeCompare(b.room)),
    quarantined, shortDated,
    newItems: products.filter((p) => p.draft && countedProducts.has(p.id)).map((p) => p.name),
    valuePence,
  }
}

/** The report as a one-or-two page PDF, built with the app's own PDF writer. */
export async function installReportPdf(r: InstallReport, title = 'Install report'): Promise<Uint8Array> {
  const { buildPdf } = await import('./podoc')
  type T = { x: number; y: number; size: number; text: string; bold?: boolean }
  const pages: { text: T[]; lines: [number, number, number, number][] }[] = [{ text: [], lines: [] }]
  let y = 800
  const put = (text: string, size = 11, bold = false, x = 50) => {
    if (y < 60) { pages.push({ text: [], lines: [] }); y = 800 }
    pages[pages.length - 1].text.push({ x, y, size, text, bold }); y -= size + 7
  }
  put(`${title}: ${r.siteName}`, 18, true)
  put(`Printed ${new Date().toISOString().slice(0, 10)}. Demo data.`, 9)
  y -= 6
  put(`Places counted: ${r.placesConfirmed} of ${r.places}`, 12, true)
  put(`Photos: ${r.photos} kept${r.photosRetaken ? `, ${r.photosRetaken} retaken (person or paperwork in view)` : ''}`)
  put(`Lines confirmed: ${r.linesConfirmed} (${r.linesFromPhotos} from photos, ${r.linesChanged} changed by a person, ${r.linesAdded} added by hand)`)
  put(`"Check this" lines a person checked: ${r.checkThisResolved}`)
  put(`Units counted: ${r.units}`)
  if (r.valuePence !== undefined) put(`Stock value (ex VAT, cheapest known price): £${(r.valuePence / 100).toFixed(2)}`, 11, true)
  y -= 6
  put('By room', 13, true)
  for (const row of r.byRoom) put(`${row.room}: ${row.confirmed} of ${row.places} places, ${row.units} units`)
  y -= 6
  put('Quarantined', 13, true)
  if (!r.quarantined.length) put('None')
  for (const q of r.quarantined) put(`${q.name}, lot ${q.lot}: ${q.reason}`)
  y -= 6
  put(`Short-dated (under ${SHORT_DATED_DAYS} days)`, 13, true)
  if (!r.shortDated.length) put('None')
  for (const s of r.shortDated) put(`${s.name}, lot ${s.lot}: ${s.expiry} (${s.days} days)`)
  y -= 6
  put('New items to check', 13, true)
  if (!r.newItems.length) put('None')
  for (const n of r.newItems) put(n)
  return buildPdf(pages)
}

/** Everything the report screen needs, gated: installers and practice staff on the install; values only for owners and managers. */
export async function installReport(sessionId: string): Promise<InstallReport> {
  const session = await db.installSessions.get(sessionId)
  if (!session) throw new Error('Install not found')
  const actor = await requireInstallActor('capture', session.siteId).catch(() => requireInstallActor('opening_counts', session.siteId))
  const withValues = actor.kind === 'practice' && (actor.user.role === 'owner' || actor.user.role === 'manager')
  const all = await db.locations.toArray()
  const { descendants } = await import('./stock')
  const ids = descendants(all, session.siteId)
  const [movements, detections, photos, products, batches, supplierItems] = await Promise.all([
    db.movements.where('groupId').equals(sessionId).toArray(), db.detections.where('sessionId').equals(sessionId).toArray(),
    db.capturePhotos.where('sessionId').equals(sessionId).toArray(), db.products.toArray(), db.batches.toArray(),
    withValues ? db.supplierItems.toArray() : Promise.resolve([] as SupplierItem[]),
  ])
  return buildInstallReport({ session, locations: all.filter((l) => ids.has(l.id) || l.id === session.siteId), movements, detections, photos, products, batches, supplierItems, withValues })
}

export type { VisionCandidate }

// ---------- browser helpers for the capture and review screens ----------

/** Browser only: plain-words quality of a prepared photo, from a 96px greyscale copy. */
export async function qualityOf(blob: Blob): Promise<PhotoQuality> {
  const bmp = await createImageBitmap(blob)
  const w = 96, h = Math.max(1, Math.round((bmp.height / bmp.width) * 96))
  const c = document.createElement('canvas'); c.width = w; c.height = h
  const g = c.getContext('2d')!
  g.drawImage(bmp, 0, 0, w, h)
  const d = g.getImageData(0, 0, w, h).data
  const gray = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i++) gray[i] = Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2])
  return assessQuality(gray, w, h)
}

/** Object URL for a photo kept on this device, or undefined once it has been deleted. Caller revokes it. */
export async function photoUrl(photoId: string): Promise<string | undefined> {
  const p = await db.capturePhotos.get(photoId)
  const row = p ? await db.photos.get(p.blobId) : undefined
  if (!row) return undefined
  return URL.createObjectURL(row.bytes ? new Blob([row.bytes], { type: 'image/jpeg' }) : row.blob)
}

/** Photos of one place in this install (not the excluded ones), newest first. */
export async function placePhotos(locationId: string, sessionId?: string): Promise<CapturePhoto[]> {
  return (await db.capturePhotos.where('locationId').equals(locationId).toArray())
    .filter((p) => p.status !== 'excluded' && (!sessionId || p.sessionId === sessionId)).sort((a, b) => b.takenAt.localeCompare(a.takenAt))
}
