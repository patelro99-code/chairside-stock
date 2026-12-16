// v4 milestone 7: identify by photo, for a box with no readable barcode.
// Order: the practice's own reference photos on this device first (free, offline), then the cloud photo check if it is
// on and the device is online. Offline with no local match: "Can't tell from the picture. Search by name."
// The result is at most three candidates; a person picks one, and the Scan screen carries on exactly as for a barcode,
// except that a batch-tracked item still needs its barcode or label for the lot (A3).

import { db, nowIso, uid } from './db'
import { addReference, matchLocally, tinyFingerprint } from './references'
import { CANT_TELL, candidatesForSite, runVision, VisionError } from './vision'
import { getSettings } from './repo'
import type { Product } from './types'

export interface IdentifyCandidate { product: Product; confidence: number; source: 'practice' | 'cloud' | 'device' }
export interface IdentifyOutcome {
  candidates: IdentifyCandidate[]
  /** Plain message when there is nothing to offer. */
  message?: string
  /** The cloud check thought a person or paperwork was in view: nothing is kept, take it again. */
  retake?: boolean
  /** Label text read from the picture: shown to confirm, never saved on its own. */
  labelLot?: string
  labelExpiry?: string
}

/** Browser only: the fingerprint of a photo, from a 64x48 copy. */
export async function fingerprintOf(blob: Blob): Promise<number[]> {
  const bmp = await createImageBitmap(blob)
  const c = document.createElement('canvas'); c.width = 64; c.height = 48
  const g = c.getContext('2d')!
  g.drawImage(bmp, 0, 0, 64, 48)
  return tinyFingerprint(g.getImageData(0, 0, 64, 48).data, 64, 48)
}

export async function identifyByPhoto(args: { siteId: string; base64: string; hash: string; embedding?: number[]; online?: boolean }): Promise<IdentifyOutcome> {
  const online = args.online ?? (typeof navigator === 'undefined' || navigator.onLine !== false)
  const candidates = await candidatesForSite(args.siteId)
  const ids = new Set(candidates.map((c) => c.productId))
  const products = new Map((await db.products.toArray()).map((p) => [p.id, p]))
  const s = await getSettings()
  // The same photo again always matches. Near matches need the on-device recogniser, which is off: it failed its gate.
  const local = await matchLocally(args.hash, s.onDeviceRecogniser ? args.embedding : undefined, ids)
  if (local.length) return { candidates: local.map((m) => ({ product: products.get(m.productId)!, confidence: m.score, source: 'practice' as const })).filter((c) => c.product) }
  if (!online || !s.cloudPhotoChecks) return { candidates: [], message: CANT_TELL.replace('Count by hand or search', 'Search') }
  try {
    const r = await runVision('identify', { base64: args.base64, hash: args.hash }, candidates)
    if (r.personalData) return { candidates: [], retake: true, message: 'This photo seems to show a person or paperwork. It has not been kept. Take it again with only the box in view.' }
    const out = r.matches.filter((m) => m.productId && products.get(m.productId)).slice(0, 3).map((m) => ({ product: products.get(m.productId!)!, confidence: m.confidence, source: 'cloud' as const }))
    return out.length
      ? { candidates: out, labelLot: r.labelLot ?? undefined, labelExpiry: r.labelExpiry ?? undefined }
      : { candidates: [], message: "Can't tell from the picture. Search by name." }
  } catch (e) {
    return { candidates: [], message: e instanceof VisionError && e.kind === 'cap' ? e.message : "Can't tell from the picture. Search by name." }
  }
}

/**
 * The person picked a product for this photo: keep it as a practice reference so the same product is recognised
 * on this device next time without any cloud call. Refused (silently, by returning false) for flagged photos.
 */
export async function rememberPick(args: { productId: string; hash: string; embedding: number[]; personalData?: boolean; siteId?: string; blob?: Blob }): Promise<boolean> {
  if (args.personalData) return false
  try {
    let blobId: string | undefined
    if (args.blob) {
      blobId = uid()
      const bytes = typeof args.blob.arrayBuffer === 'function' ? await args.blob.arrayBuffer() : undefined
      await db.photos.put({ id: blobId, blob: args.blob, bytes, takenAt: nowIso() })
    }
    await addReference({ productId: args.productId, hash: args.hash, embedding: args.embedding, siteId: args.siteId, blobId })
    return true
  } catch { return false }
}
