// v4 milestone 6: capture, review, opening stock and the install report (end to end with the demo stand-in).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { seedEmptyPractice } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { choosePracticeSetup } from '../lib/setup'
import { addPlace, startInstall } from '../lib/install'
import { addCapturePhoto, addDraftProduct, analysePending, assessQuality, confirmShelf, installReport, installReportPdf, normaliseExpiry, ReviewError, reviewLines } from '../lib/capture'
import { MockVisionAdapter, setVisionAdapter, type VisionAdapter } from '../lib/vision'
import { photoHash, toBase64 } from '../lib/imagePrep'
import { deriveLevels } from '../lib/stock'

const bytes = (seed: number) => new Uint8Array([0xff, 0xd8, seed, seed + 1, seed + 2, 0xff, 0xd9])
const hashOf = (b: Uint8Array) => photoHash(toBase64(b))
const GLOVES = 'prod-1', MASKS = 'prod-3', ARTICAINE = 'prod-9'

let n = 0
let sessionId = ''
let shelfA = '', shelfB = ''
beforeEach(async () => {
  useDatabase(`v4capture-${n++}`)
  await seedEmptyPractice()
  await setCurrentUser('u-pm')
  await choosePracticeSetup({ mode: 'install_assisted', levelsAtStart: 'installers' })
  sessionId = (await startInstall('assisted', 'site-n')).id
  await setCurrentUser('inst-robin')
  const room = await addPlace(sessionId, 'site-n', 'room', 'Store room')
  const cup = await addPlace(sessionId, room.id, 'cupboard')
  shelfA = (await addPlace(sessionId, cup.id, 'shelf')).id
  shelfB = (await addPlace(sessionId, cup.id, 'shelf')).id
})
afterEach(() => setVisionAdapter(undefined))

/** Answers like a provider would, with exact confidences, so the test controls "sure" and "check this". */
function scripted(answer: unknown): VisionAdapter { return { name: 'mock', call: async () => answer } }
const item = (productId: string | null, name: string, packs: number, confidence: number, extra = {}) => ({ productId, name, packsVisible: packs, hidden: false, confidence, box: { x: 0.1, y: 0.1, w: 0.3, h: 0.3 }, labelLot: null, labelExpiry: null, ...extra })

describe('install end to end with the demo stand-in', () => {
  it('photos -> draft lines -> review -> Confirm shelf -> counts grouped under the install -> report', async () => {
    // Shelf A: the demo stand-in, keyed by the photo hash (fixture manifest).
    const a = bytes(1)
    setVisionAdapter(new MockVisionAdapter({ [hashOf(a)]: { items: [{ productId: GLOVES, packs: 4 }, { productId: MASKS, packs: 2 }], difficulty: 0 } }))
    // Candidates come from what the place holds; an empty shelf on an empty practice offers the site's catalogue rules, so give the stand-in a fixture.
    const pa = await addCapturePhoto({ locationId: shelfA, sessionId, blob: new Blob([a], { type: 'image/jpeg' }), kind: 'shelf' })
    expect(pa.status).toBe('queued')
    expect(pa.storagePath).toBe(`practice-demo/${sessionId}/${pa.id}.jpg`)
    expect(await analysePending({ sessionId, online: false })).toEqual([]) // offline: stays queued
    expect((await db.capturePhotos.get(pa.id))!.status).toBe('queued')

    // Offer the two products as candidates by giving the place a level rule first (installer sets start levels).
    await db.rules.bulkPut([{ id: 'ra', locationId: shelfA, productId: GLOVES, min: 2, max: 6 }, { id: 'rb', locationId: shelfA, productId: MASKS, min: 1, max: 4 }])
    const out = await analysePending({ sessionId, online: true })
    expect(out).toEqual([{ photoId: pa.id, locationId: shelfA, lines: 2 }])
    const lines = await reviewLines(shelfA, sessionId)
    expect(lines.map((l) => l.productId).sort()).toEqual([GLOVES, MASKS].sort())
    const gl = lines.find((l) => l.productId === GLOVES)!
    expect(gl.suggested).toBe(4)

    // Nothing is stock until Confirm shelf.
    expect(await db.movements.where('groupId').equals(sessionId).count()).toBe(0)
    const r = await confirmShelf({ locationId: shelfA, sessionId, decisions: lines.map((l) => ({ detectionId: l.detectionId, productId: l.productId, qty: l.productId === MASKS ? 3 : l.suggested!, tapped: l.productId === MASKS })) })
    expect(r.lines).toBe(2)
    const mv = await db.movements.where('groupId').equals(sessionId).toArray()
    expect(mv.every((m) => m.type === 'count' && m.userId === 'inst-robin' && m.photoId === pa.id)).toBe(true)
    const levels = deriveLevels(mv)
    expect(levels.get(`${shelfA}|${MASKS}|`) ?? levels.get(`${shelfA}|${MASKS}`)).toBe(3)

    // Shelf B: a "check this" line, a medicine that needs its lot, and an expired lot.
    setVisionAdapter(scripted({ items: [item(GLOVES, 'Gloves', 1, 0.4), item(ARTICAINE, 'Articaine', 2, 0.92, { labelLot: 'ART-77', labelExpiry: '2025-01' })], personalData: false, quality: 'ok' }))
    await db.rules.bulkPut([{ id: 'rc', locationId: shelfB, productId: GLOVES, min: 1, max: 2 }, { id: 'rd', locationId: shelfB, productId: ARTICAINE, min: 1, max: 4 }])
    await addCapturePhoto({ locationId: shelfB, sessionId, blob: new Blob([bytes(9)], { type: 'image/jpeg' }), kind: 'shelf' })
    await analysePending({ sessionId, online: true })
    const lb = await reviewLines(shelfB, sessionId)
    const check = lb.find((l) => l.productId === GLOVES)!
    const med = lb.find((l) => l.productId === ARTICAINE)!
    expect(check.word).toBe('check')
    expect(check.suggested).toBeNull() // "check this" never pre-fills
    expect(med.labelLot).toBe('ART-77')

    const base = (overrides: Record<string, object> = {}) => [
      { detectionId: check.detectionId, productId: GLOVES, qty: 1, tapped: false, ...overrides.check },
      { detectionId: med.detectionId, productId: ARTICAINE, qty: 2, tapped: true, lot: 'ART-77', expiry: '2025-01', lotSource: 'label_confirmed' as const, ...overrides.med },
    ]
    // A "check this" line cannot be confirmed without a tap.
    await expect(confirmShelf({ locationId: shelfB, sessionId, decisions: base() })).rejects.toBeInstanceOf(ReviewError)
    // A picture alone never satisfies the lot (A3).
    await expect(confirmShelf({ locationId: shelfB, sessionId, decisions: base({ check: { tapped: true }, med: { lotSource: 'label_unconfirmed' } }) })).rejects.toThrow(/picture alone/)
    await expect(confirmShelf({ locationId: shelfB, sessionId, decisions: base({ check: { tapped: true }, med: { lot: undefined, lotSource: undefined } }) })).rejects.toThrow(/lot/)
    const rb = await confirmShelf({ locationId: shelfB, sessionId, decisions: base({ check: { tapped: true } }) })
    expect(rb.quarantined).toEqual([{ productId: ARTICAINE, lot: 'ART-77', reason: 'Expired' }])
    const batch = await db.batches.where('lot').equals('ART-77').first()
    expect(batch!.quarantined).toBe(true)
    expect(batch!.expiry).toBe('2025-01-31')

    // A new item the catalogue lacks.
    const np = await addDraftProduct({ siteId: 'site-n', name: 'Blue mixing tips', unit: 'bag of 50', category: 'consumable' })
    expect(np.draft).toBe(true)
    await confirmShelf({ locationId: shelfB, sessionId, decisions: [{ productId: np.id, qty: 2, tapped: true }] })

    // Report: installer sees no values; manager does.
    const rep = await installReport(sessionId)
    expect(rep.valuePence).toBeUndefined()
    expect(rep.placesConfirmed).toBe(2)
    expect(rep.places).toBe(2)
    expect(rep.quarantined).toEqual([{ name: 'Articaine 4% 1:100k cartridges', lot: 'ART-77', reason: 'Expired: found at install' }])
    expect(rep.newItems).toEqual(['Blue mixing tips'])
    expect(rep.checkThisResolved).toBe(1)
    expect(rep.linesFromPhotos).toBe(4)
    expect(rep.linesChanged).toBe(1)
    await setCurrentUser('u-pm')
    const repM = await installReport(sessionId)
    expect(repM.valuePence).toBeGreaterThan(0)
    const pdf = await installReportPdf(repM)
    expect(new TextDecoder('latin1').decode(pdf.slice(0, 8))).toBe('%PDF-1.4')
    expect(new TextDecoder('latin1').decode(pdf)).toContain('Places counted: 2 of 2')
  })

  it('a photo showing a person or paperwork is deleted from the device and a retake is asked for', async () => {
    setVisionAdapter(scripted({ items: [item(GLOVES, 'Gloves', 1, 0.9)], personalData: true, quality: 'ok' }))
    await db.rules.put({ id: 'ra', locationId: shelfA, productId: GLOVES, min: 1, max: 2 })
    const p = await addCapturePhoto({ locationId: shelfA, sessionId, blob: new Blob([bytes(3)]), kind: 'shelf' })
    const out = await analysePending({ sessionId, online: true })
    expect(out[0].retake).toMatch(/take it again/)
    expect(await db.photos.get(p.blobId)).toBeUndefined()
    const row = await db.capturePhotos.get(p.id)
    expect(row).toMatchObject({ status: 'excluded', personalDataSuspected: true })
    expect(await db.detections.count()).toBe(0)
  })

  it('an expired or revoked grant blocks capture and confirm', async () => {
    await setCurrentUser('u-pm')
    const g = (await db.installGrants.toArray())[0]
    await db.installGrants.put({ ...g, expiresAt: '2020-01-01T00:00:00Z' })
    await setCurrentUser('inst-robin')
    await expect(addCapturePhoto({ locationId: shelfA, sessionId, blob: new Blob([bytes(5)]), kind: 'shelf' })).rejects.toThrow()
    await expect(confirmShelf({ locationId: shelfA, sessionId, decisions: [{ productId: GLOVES, qty: 1, tapped: true }] })).rejects.toThrow()
  })
})

describe('small pure pieces', () => {
  it('dark and blurry photos are caught in plain words; month-only expiry dates become month end', () => {
    expect(assessQuality(new Array(100).fill(10), 10, 10)).toBe('dark')
    expect(assessQuality(new Array(100).fill(150), 10, 10)).toBe('blurry')
    const sharp = Array.from({ length: 100 }, (_, i) => ((i + Math.floor(i / 10)) % 2 ? 250 : 20))
    expect(assessQuality(sharp, 10, 10)).toBe('ok')
    expect(normaliseExpiry('2027-02')).toBe('2027-02-28')
    expect(normaliseExpiry('2027-02-11')).toBe('2027-02-11')
  })
})
