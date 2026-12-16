// Product reference library: product-only photos the practice confirmed, used to recognise the same
// product next time without asking any provider. Practice references are checked first, on the device.
//
// A6: a photo flagged as showing a person or paperwork is never kept as a reference.

import { db, nowIso, uid } from './db'
import { audit, currentPrincipal, PermissionError, PRACTICE_ID, requireInstaller, tx, write } from './repo'
import { can } from './permissions'
import { RETAKE_MESSAGE } from './vision'
import type { ProductReference } from './types'

export class ReferenceRefused extends Error {}

/** 8x8 colour-and-shade fingerprint of an RGBA picture, as a unit vector (192 numbers). Pure, for tests and the device. */
export function tinyFingerprint(rgba: Uint8ClampedArray | Uint8Array, width: number, height: number, grid = 8): number[] {
  const v = new Array(grid * grid * 3).fill(0)
  const n = new Array(grid * grid).fill(0)
  for (let y = 0; y < height; y++) {
    const gy = Math.min(grid - 1, Math.floor((y / height) * grid))
    for (let x = 0; x < width; x++) {
      const gx = Math.min(grid - 1, Math.floor((x / width) * grid))
      const cell = gy * grid + gx
      const i = (y * width + x) * 4
      v[cell * 3] += rgba[i]; v[cell * 3 + 1] += rgba[i + 1]; v[cell * 3 + 2] += rgba[i + 2]
      n[cell]++
    }
  }
  for (let c = 0; c < grid * grid; c++) for (let k = 0; k < 3; k++) v[c * 3 + k] = n[c] ? v[c * 3 + k] / n[c] : 0
  const mean = v.reduce((s, x) => s + x, 0) / v.length
  const centred = v.map((x) => x - mean)
  return unit(centred)
}

export function unit(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1
  return v.map((x) => x / norm)
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length || !a.length) return 0
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/** How close a reference must be to count as the same product. Tuned on the synthetic set; see the write-up. */
export const MATCH_AT = 0.92

export interface LocalMatch { productId: string; score: number; referenceId: string }

/** Nearest references on this device. The same photo (hash) is a perfect match. Best first, one per product. */
export async function matchLocally(hash: string, embedding: number[] | undefined, candidateIds?: ReadonlySet<string>, top = 3): Promise<LocalMatch[]> {
  const refs = (await db.productReferences.toArray()).filter((r) => r.practiceId === PRACTICE_ID && (!candidateIds || candidateIds.has(r.productId)))
  const best = new Map<string, LocalMatch>()
  for (const r of refs) {
    const score = r.hash === hash ? 1 : embedding && r.embedding.length === embedding.length ? cosine(embedding, r.embedding) : 0
    if (score < MATCH_AT) continue
    const cur = best.get(r.productId)
    if (!cur || score > cur.score) best.set(r.productId, { productId: r.productId, score, referenceId: r.id })
  }
  return [...best.values()].sort((a, b) => b.score - a.score).slice(0, top)
}

/**
 * Keep a confirmed product photo as a reference. Refused for photos flagged as showing a person or paperwork,
 * whatever the caller says: the flag on the stored photo wins.
 */
export async function addReference(args: { productId: string; hash: string; embedding: number[]; photoId?: string; blobId?: string; personalData?: boolean; siteId?: string }): Promise<ProductReference> {
  const who = await currentPrincipal()
  if (!who || who.kind === 'supplier') throw new PermissionError('Not allowed')
  if (who.kind === 'practice' && !can(who.user.role, 'stocktake')) throw new PermissionError('Not allowed')
  if (who.kind === 'installer') {
    if (!args.siteId) throw new PermissionError('Not allowed')
    await requireInstaller('capture', args.siteId)
  }
  const photo = args.photoId ? await db.capturePhotos.get(args.photoId) : undefined
  if (args.personalData || photo?.personalDataSuspected) throw new ReferenceRefused(RETAKE_MESSAGE)
  const ref: ProductReference = {
    id: uid(), practiceId: PRACTICE_ID, productId: args.productId, blobId: args.blobId, embedding: args.embedding, hash: args.hash,
    sourcePhotoId: args.photoId, createdBy: who.user.id, createdAt: nowIso(),
  }
  return tx(async () => {
    await write('productReferences', ref)
    await audit(who.user, 'reference_added', 'product', args.productId)
    return ref
  })
}

export const referenceCount = async (productId?: string) =>
  productId ? db.productReferences.where('productId').equals(productId).count() : db.productReferences.count()
