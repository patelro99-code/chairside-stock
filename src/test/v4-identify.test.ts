// v4 milestone 7: identify by photo, the practice's reference library, and the lot rule for pictures (A3).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { recordImplant, setCurrentUser } from '../lib/repo'
import { identifyByPhoto, rememberPick } from '../lib/identify'
import { matchLocally, MATCH_AT, tinyFingerprint, unit } from '../lib/references'
import { setVisionAdapter, type VisionAdapter } from '../lib/vision'
import { pickChecks } from '../lib/stock'

const GLOVES = 'prod-1', BLX = 'prod-18'
const PHOTO = { base64: 'QUJD', hash: 'f00d'.padEnd(64, '1') }
const EMB = unit(Array.from({ length: 192 }, (_, i) => Math.sin(i)))

function counting(answer: unknown): VisionAdapter & { calls: number } {
  const a = { name: 'counting', calls: 0, async call() { a.calls++; return answer } }
  return a
}
const answer = (productId: string, confidence = 0.9, personalData = false) => ({ matches: [{ productId, name: 'x', confidence }], personalData, quality: 'ok', labelLot: null, labelExpiry: null })

let n = 0
beforeEach(async () => {
  useDatabase(`v4identify-${n++}`)
  await seedDemo()
  await setCurrentUser('u-nurse')
})
afterEach(() => setVisionAdapter(undefined))

describe('identify by photo', () => {
  it('a confirmed photo becomes a reference; the next identical photo matches on the device without a cloud call', async () => {
    const a = counting(answer(GLOVES))
    setVisionAdapter(a)
    const first = await identifyByPhoto({ siteId: 'site-n', ...PHOTO, embedding: EMB, online: true })
    expect(first.candidates[0]).toMatchObject({ source: 'cloud' })
    expect(first.candidates[0].product.id).toBe(GLOVES)
    expect(await rememberPick({ productId: GLOVES, hash: PHOTO.hash, embedding: EMB })).toBe(true)
    const again = await identifyByPhoto({ siteId: 'site-n', ...PHOTO, embedding: EMB, online: false })
    expect(again.candidates).toHaveLength(1)
    expect(again.candidates[0]).toMatchObject({ source: 'practice', confidence: 1 })
    expect(a.calls).toBe(1)
    // A slightly different photo of the same box still matches; a very different one does not.
    const near = unit(EMB.map((x, i) => x + (i % 7 === 0 ? 0.01 : 0)))
    expect((await matchLocally('other', near))[0]?.productId).toBe(GLOVES)
    expect(await matchLocally('other', unit(EMB.map((x) => -x)))).toEqual([])
    expect(MATCH_AT).toBeGreaterThan(0.9)
  })

  it('a flagged photo adds no reference and asks for a retake', async () => {
    setVisionAdapter(counting(answer(GLOVES, 0.9, true)))
    const r = await identifyByPhoto({ siteId: 'site-n', ...PHOTO, embedding: EMB, online: true })
    expect(r.retake).toBe(true)
    expect(r.candidates).toEqual([])
    expect(await rememberPick({ productId: GLOVES, hash: PHOTO.hash, embedding: EMB, personalData: r.retake })).toBe(false)
    expect(await db.productReferences.count()).toBe(0)
  })

  it('offline with no reference: "Can\'t tell from the picture. Search by name."', async () => {
    const a = counting(answer(GLOVES))
    setVisionAdapter(a)
    const r = await identifyByPhoto({ siteId: 'site-n', ...PHOTO, online: false })
    expect(r).toEqual({ candidates: [], message: "Can't tell from the picture. Search by name." })
    expect(a.calls).toBe(0)
  })

  it('the fingerprint is a unit vector and the same picture gives the same fingerprint', () => {
    const px = new Uint8ClampedArray(16 * 12 * 4).map((_, i) => (i * 37) % 256)
    const f = tinyFingerprint(px, 16, 12)
    expect(f).toHaveLength(192)
    expect(Math.abs(f.reduce((s, x) => s + x * x, 0) - 1)).toBeLessThan(1e-9)
    expect(tinyFingerprint(px, 16, 12)).toEqual(f)
  })
})

describe('a picture never gives the lot (A3)', () => {
  it('an implant identified by picture is blocked from use until its barcode is scanned', () => {
    const issues = pickChecks({ expectedProductId: BLX, productId: BLX, trackBatch: true, alternatives: [], source: 'photo' })
    expect(issues.some((i) => i.level === 'block' && i.code === 'no_batch_photo')).toBe(true)
    // The barcode path is unchanged: missing batch is a warning there, as before.
    expect(pickChecks({ expectedProductId: BLX, productId: BLX, trackBatch: true, alternatives: [] }).map((i) => i.level)).toEqual(['warn'])
  })

  it('an implant cannot be recorded without a real lot for that product', async () => {
    await setCurrentUser('u-dentist')
    await expect(recordImplant({ siteId: 'site-n', caseRef: 'CASE-123', productId: BLX, batchId: '' })).rejects.toThrow(/barcode/)
    const other = (await db.batches.toArray()).find((b) => b.productId !== BLX)!
    await expect(recordImplant({ siteId: 'site-n', caseRef: 'CASE-123', productId: BLX, batchId: other.id })).rejects.toThrow(/barcode/)
  })
})
