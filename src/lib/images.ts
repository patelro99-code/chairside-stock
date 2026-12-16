// v6 milestone 7: product pictures and the right to show them (C5, C6).
//
// Which picture a product shows, best first:
//   1. a licensed image: a supplier or manufacturer gave written permission (an ImageLicence that is active,
//      not expired and covers the product's brand or the product itself);
//   2. a practice photo: the practice photographed its own stock (cropped, resized, location data stripped,
//      refused if a person or paperwork is in view, as in v4);
//   3. a generated illustration: an original drawing of a neutral box with the product line and variant written
//      on it, coloured by discipline and labelled "Illustration". It never imitates real packaging (C6);
//   4. a monogram tile.
// Nothing is ever fetched from a supplier or manufacturer site (C1). A licensed image arrives as a file a person
// uploads, or a one-time download a person starts from an approved data source's file.

import { db, nowIso, uid } from './db'
import { audit, requireUser, write } from './repo'
import { fitWithin, JPEG_QUALITY, photoHash, stripJpegMetadata, toBase64 } from './imagePrep'
import { sha256Hex } from './hash'
import type { DataSource, Discipline, ImageAsset, ImageLicence, ImageOrigin, Product } from './types'

export const PHOTO_SIDE = 512
export const THUMB_SIDE = 128
export const ILLUSTRATION_LABEL = 'Illustration'

// ---------- licences ----------

const day = (iso: string) => iso.slice(0, 10)

/** A licence may be used today: active, and not past its end date. */
export function licenceUsable(l: Pick<ImageLicence, 'status' | 'expiresAt'>, now: string): boolean {
  return l.status === 'active' && (!l.expiresAt || day(l.expiresAt) >= day(now))
}

/** The licence names this product, or its brand. */
export function licenceCovers(l: Pick<ImageLicence, 'scope'>, p: Pick<Product, 'id' | 'brand'>): boolean {
  if (l.scope.productIds?.includes(p.id)) return true
  return !!p.brand && !!l.scope.brands?.some((b) => b.toLowerCase() === p.brand!.toLowerCase())
}

// ---------- which picture ----------

export interface Picture {
  origin: ImageOrigin
  /** A URL to show (path or data: URL). For practice photos, the caller turns blobId into an object URL. */
  src?: string
  blobId?: string
  /** C5: shown under the picture on the product page, e.g. "Image: Northfield (demo)". */
  credit?: string
  /** "Illustration" on generated drawings. */
  label?: string
  assetId?: string
}

export interface PictureContext {
  assets: ImageAsset[]
  licences: ImageLicence[]
  now: string
  discipline?: Discipline | 'other'
}

type PicProduct = Pick<Product, 'id' | 'name'> & Partial<Pick<Product, 'brand' | 'productLine' | 'variantLabel' | 'image' | 'imageId'>>

/** The best picture this practice has the right to show, in the order above. */
export function pictureFor(p: PicProduct, ctx: PictureContext): Picture {
  const mine = ctx.assets.filter((a) => a.productId === p.id && !a.hiddenAt)
  const lic = new Map(ctx.licences.map((l) => [l.id, l]))
  const licensed = mine.find((a) => {
    if (a.origin !== 'licensed' || !a.licenceId) return false
    const l = lic.get(a.licenceId)
    return !!l && licenceUsable(l, ctx.now) && licenceCovers(l, p)
  })
  if (licensed) return { origin: 'licensed', src: licensed.path, blobId: licensed.path ? undefined : licensed.blobId, credit: licensed.attribution ?? lic.get(licensed.licenceId!)?.attributionText, assetId: licensed.id }
  const photo = mine.filter((a) => a.origin === 'practice_photo').sort((a, b) => b.addedAt.localeCompare(a.addedAt))[0]
  if (photo) return { origin: 'practice_photo', blobId: photo.thumbBlobId ?? photo.blobId, credit: 'Photo: taken at this practice', assetId: photo.id }
  // v5's own drawings of demo packs are original art made for this app, so they count as generated.
  if (p.image) return { origin: 'generated', src: p.image, label: ILLUSTRATION_LABEL }
  if (p.productLine) return { origin: 'generated', src: illustrationDataUrl({ line: p.productLine, variant: p.variantLabel, discipline: ctx.discipline }), label: ILLUSTRATION_LABEL }
  return { origin: 'monogram' }
}

// ---------- generated illustrations (C6) ----------

/** Discipline colours, from the v5 palette's discipline tiles (src/index.css). */
export const DISCIPLINE_FILL: Record<Discipline | 'other', string> = {
  restorative: '#4F2FE0', endodontic: '#B5179E', prosthodontic: '#0F7B6C', periodontal: '#C8102E', oral_surgery: '#14151A', other: '#5A5D66',
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

function wrap(text: string, max: number, lines: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if ((cur + ' ' + w).trim().length > max && cur) { out.push(cur); cur = w } else cur = (cur + ' ' + w).trim()
    if (out.length === lines) break
  }
  if (cur && out.length < lines) out.push(cur)
  return out.map((l) => (l.length > max ? `${l.slice(0, max - 1)}…` : l))
}

/**
 * An original drawing: a plain grey box in perspective, one band in the discipline colour, the product line and
 * variant in the app's own type, and the word "Illustration". No logos, no brand colours, no packaging layout,
 * no external references (fonts fall back to the page's own).
 */
export function illustrationSvg(args: { line: string; variant?: string; discipline?: Discipline | 'other' }): string {
  const fill = DISCIPLINE_FILL[args.discipline ?? 'other']
  const line = wrap(args.line, 14, 2)
  const variant = args.variant ? wrap(args.variant.replace(/\s*·\s*/g, ' · '), 18, 2) : []
  const text = [
    ...line.map((t, i) => `<text x="22" y="${70 + i * 20}" font-size="17" font-weight="800" fill="#14151A">${esc(t)}</text>`),
    ...variant.map((t, i) => `<text x="22" y="${70 + line.length * 20 + 6 + i * 16}" font-size="13" font-weight="600" fill="#3D3F47">${esc(t)}</text>`),
  ].join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" role="img" aria-label="${esc(`Illustration of ${args.line}${args.variant ? ` ${args.variant}` : ''}`)}">`
    + `<rect width="160" height="160" rx="18" fill="#F6F5F1"/>`
    + `<path d="M14 34 L126 34 L146 20 L34 20 Z" fill="#E4E2DA"/><path d="M126 34 L146 20 L146 132 L126 146 Z" fill="#D6D3C9"/>`
    + `<rect x="14" y="34" width="112" height="112" fill="#FFFFFF" stroke="#D6D3C9"/>`
    + `<rect x="14" y="34" width="112" height="14" fill="${fill}"/>`
    + `<g font-family="Manrope, system-ui, sans-serif">${text}`
    + `<text x="22" y="138" font-size="10" font-weight="700" fill="#5A5D66" letter-spacing="0.6">${ILLUSTRATION_LABEL.toUpperCase()}</text></g></svg>`
}

export const illustrationDataUrl = (args: Parameters<typeof illustrationSvg>[0]) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(illustrationSvg(args))}`

// ---------- practice photos ----------

export interface Crop { x: number; y: number; w: number; h: number }

/** A centred square crop when none is given; a given crop is kept inside the picture. */
export function squareCrop(width: number, height: number, crop?: Crop): Crop {
  if (crop) {
    const x = Math.max(0, Math.min(width - 1, Math.round(crop.x))), y = Math.max(0, Math.min(height - 1, Math.round(crop.y)))
    return { x, y, w: Math.max(1, Math.min(width - x, Math.round(crop.w))), h: Math.max(1, Math.min(height - y, Math.round(crop.h))) }
  }
  const s = Math.min(width, height)
  return { x: Math.floor((width - s) / 2), y: Math.floor((height - s) / 2), w: s, h: s }
}

/** v4's rule carried over: a photo with a person or paperwork in view is not kept. */
export const PEOPLE_REFUSAL = 'This photo seems to show a person or paperwork. It has not been kept. Please take it again with only the product in view.'
export function photoRefusal(check: { personalData?: boolean } | undefined, confirmedOnlyStock: boolean): string | undefined {
  if (check?.personalData) return PEOPLE_REFUSAL
  if (!check && !confirmedOnlyStock) return 'Please confirm only the product is in the photo.'
  return undefined
}

async function encodeSquare(bmp: ImageBitmap, c: Crop, side: number): Promise<{ blob: Blob; base64: string; width: number; height: number }> {
  const size = fitWithin(c.w, c.h, side)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  canvas.getContext('2d')!.drawImage(bmp, c.x, c.y, c.w, c.h, 0, 0, size.width, size.height)
  const encoded = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not save the photo'))), 'image/jpeg', JPEG_QUALITY))
  // Re-encoding drops EXIF already; stripping again makes sure no location data survives (C5).
  const clean = stripJpegMetadata(new Uint8Array(await encoded.arrayBuffer()))
  return { blob: new Blob([clean.slice().buffer], { type: 'image/jpeg' }), base64: toBase64(clean), ...size }
}

/**
 * Browser only. Crop, make 512px and 128px JPEGs with no metadata, refuse people and paperwork, keep it on this
 * device (photos store) and record an ImageAsset. `check` is the v4 photo check result when photo checks are on;
 * when they are off, the person confirms only the product is in view.
 */
export async function addPracticePhoto(productId: string, input: Blob, opts: { crop?: Crop; check?: { personalData?: boolean }; confirmedOnlyStock?: boolean } = {}): Promise<ImageAsset> {
  const u = await requireUser('edit_catalogue')
  const refusal = photoRefusal(opts.check, !!opts.confirmedOnlyStock)
  if (refusal) { await audit(u, 'product_photo_refused', 'product', productId, refusal); throw new Error(refusal) }
  const bmp = await createImageBitmap(input)
  const c = squareCrop(bmp.width, bmp.height, opts.crop)
  const big = await encodeSquare(bmp, c, PHOTO_SIDE)
  const small = await encodeSquare(bmp, c, THUMB_SIDE)
  bmp.close?.()
  const at = nowIso()
  const blobId = uid(), thumbBlobId = uid()
  await db.photos.put({ id: blobId, blob: big.blob, takenAt: at })
  await db.photos.put({ id: thumbBlobId, blob: small.blob, takenAt: at })
  const asset: ImageAsset = { id: uid(), productId, origin: 'practice_photo', hash: photoHash(big.base64), width: big.width, height: big.height, blobId, thumbBlobId, addedBy: u.id, addedAt: at }
  await write('imageAssets', asset)
  await audit(u, 'product_photo', 'product', productId, `${big.width}x${big.height}`)
  return asset
}

// ---------- licensed images ----------

/**
 * A licensed image arrives as a file a person picked (an upload) and needs an active licence that covers the
 * product. The licence's data source must be approved too (C2): a real source waiting for Rohit refuses.
 */
export async function addLicensedImage(productId: string, file: Blob, licenceId: string, opts: { sourceId?: string; now?: string } = {}): Promise<ImageAsset> {
  const u = await requireUser('edit_catalogue')
  const now = opts.now ?? nowIso()
  const [lic, product, source] = await Promise.all([db.imageLicences.get(licenceId), db.products.get(productId), opts.sourceId ? db.dataSources.get(opts.sourceId) : undefined])
  if (!lic || !product) throw new Error('Licence or product not found')
  if (!licenceUsable(lic, now)) throw new Error('This image licence is not active. The picture was not added.')
  if (!licenceCovers(lic, product)) throw new Error(`This licence does not cover ${product.name}.`)
  if (source && !sourceAllowsImages(source)) throw new Error('The data source for this image is not approved yet. Waiting for approval of this source.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const blobId = uid()
  await db.photos.put({ id: blobId, blob: file, takenAt: now })
  const asset: ImageAsset = {
    id: uid(), productId, origin: 'licensed', licenceId, attribution: lic.attributionText, hash: sha256Hex(toBase64(bytes)),
    width: 0, height: 0, blobId, addedBy: u.id, addedAt: now,
  }
  await write('imageAssets', asset)
  await write('products', { ...product, imageId: asset.id })
  await audit(u, 'licensed_image', 'product', productId, `${lic.grantor} · ${lic.attributionText}`)
  return asset
}

export const sourceAllowsImages = (s: Pick<DataSource, 'status' | 'imageLicenceId'>) => s.status === 'approved' && !!s.imageLicenceId

// ---------- the daily licence check ----------

/**
 * Daily: a licence past its end date becomes 'expired' and every image under it is hidden (not deleted: the
 * record of what was shown stays). Withdrawn licences hide their images the same way. Returns how many were hidden.
 */
export async function expireImageLicences(now = nowIso()): Promise<{ expired: string[]; hidden: number }> {
  const licences = await db.imageLicences.toArray()
  const expired: string[] = []
  const dead = new Set<string>()
  for (const l of licences) {
    if (l.status === 'active' && l.expiresAt && day(l.expiresAt) < day(now)) {
      await write('imageLicences', { ...l, status: 'expired' })
      expired.push(l.id)
      dead.add(l.id)
    } else if (l.status === 'withdrawn' || l.status === 'expired') dead.add(l.id)
  }
  let hidden = 0
  for (const a of await db.imageAssets.toArray()) {
    if (a.origin !== 'licensed' || a.hiddenAt || !a.licenceId || !dead.has(a.licenceId)) continue
    await write('imageAssets', { ...a, hiddenAt: now, hiddenReason: 'Image licence ended' })
    hidden++
  }
  return { expired, hidden }
}

const LAST_CHECK_KEY = 'cs.imageLicenceCheck'
/** Run the licence check at most once a day on this device. */
export async function dailyImageCheck(now = nowIso()): Promise<void> {
  try {
    if (typeof localStorage !== 'undefined' && localStorage.getItem(LAST_CHECK_KEY) === day(now)) return
    await expireImageLicences(now)
    if (typeof localStorage !== 'undefined') localStorage.setItem(LAST_CHECK_KEY, day(now))
  } catch { /* the check never blocks the app; it runs again tomorrow */ }
}

export const PICTURE_ORIGIN_LABEL: Record<ImageOrigin, string> = {
  licensed: 'Licensed image', practice_photo: 'Photo taken at this practice', generated: 'Illustration', monogram: 'No picture yet',
}
