// A6: photos are shrunk on the device (about 1600px on the longest side, JPEG) and stripped of
// location and camera metadata before they are stored, uploaded or sent for a check.
// The byte-level JPEG cleaner is pure so it can be tested without a browser.

import { sha256Hex } from './hash'

export const MAX_SIDE = 1600
export const JPEG_QUALITY = 0.82

/** Size that fits inside max x max, keeping the aspect ratio, never upscaling. */
export function fitWithin(width: number, height: number, max = MAX_SIDE): { width: number; height: number } {
  const longest = Math.max(width, height)
  if (longest <= max) return { width: Math.round(width), height: Math.round(height) }
  const k = max / longest
  return { width: Math.round(width * k), height: Math.round(height * k) }
}

/**
 * Remove every JPEG metadata segment that can carry location, device or personal text:
 * APP1 (EXIF incl. GPS, XMP), APP2-APP13, APP15 and comments. Keeps APP0 (JFIF) and APP14 (Adobe colour),
 * which only describe how to decode the picture. Returns the input untouched if it is not a JPEG.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes
  const out: number[] = [0xff, 0xd8]
  let i = 2
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) break
    const marker = bytes[i + 1]
    if (marker === 0xda) break // start of scan: the rest is picture data
    const len = (bytes[i + 2] << 8) | bytes[i + 3]
    const end = i + 2 + len
    if (end > bytes.length) break
    const isApp = marker >= 0xe0 && marker <= 0xef
    const drop = marker === 0xfe || (isApp && marker !== 0xe0 && marker !== 0xee)
    if (!drop) for (let k = i; k < end; k++) out.push(bytes[k])
    i = end
  }
  const rest = bytes.subarray(i)
  const result = new Uint8Array(out.length + rest.length)
  result.set(out)
  result.set(rest, out.length)
  return result
}

/** True if a JPEG still carries an EXIF block (which is where GPS lives). */
export function hasExif(bytes: Uint8Array): boolean {
  let i = 2
  while (i + 10 <= bytes.length && bytes[i] === 0xff && bytes[i + 1] !== 0xda) {
    const len = (bytes[i + 2] << 8) | bytes[i + 3]
    if (bytes[i + 1] === 0xe1 && String.fromCharCode(...bytes.subarray(i + 4, i + 8)) === 'Exif') return true
    i += 2 + len
  }
  return false
}

export function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

/** Fingerprint of the prepared photo. Used to key fixtures and spot the same photo twice. */
export const photoHash = (base64: string) => sha256Hex(base64)

export interface PreparedPhoto { blob: Blob; base64: string; hash: string; width: number; height: number; bytes: number }

/** Browser only: decode, shrink, re-encode as JPEG and strip metadata. */
export async function preparePhoto(input: Blob): Promise<PreparedPhoto> {
  const bmp = await createImageBitmap(input)
  const size = fitWithin(bmp.width, bmp.height)
  const canvas = document.createElement('canvas')
  canvas.width = size.width
  canvas.height = size.height
  canvas.getContext('2d')!.drawImage(bmp, 0, 0, size.width, size.height)
  bmp.close?.()
  const encoded = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not save the photo'))), 'image/jpeg', JPEG_QUALITY))
  const clean = stripJpegMetadata(new Uint8Array(await encoded.arrayBuffer()))
  const base64 = toBase64(clean)
  return { blob: new Blob([clean.slice().buffer], { type: 'image/jpeg' }), base64, hash: photoHash(base64), width: size.width, height: size.height, bytes: clean.length }
}
