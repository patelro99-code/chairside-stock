// Barcode detection engine shared by the live camera, photo fallback and tests.
//
// Chrome on Android ships a native BarcodeDetector. iPhone Safari, Firefox and desktop browsers
// do not, so we fall back to ZXing-C++ compiled to WebAssembly (the `barcode-detector` ponyfill),
// served from our own origin so it works offline and under a strict CSP.

export const FORMATS = ['data_matrix', 'qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] as const
// DataBar appears on some UK consumables; only the WASM reader names it this way.
const ZXING_EXTRA = ['databar', 'databar_expanded'] as const

export interface Detected { rawValue: string; format: string; boundingBox?: { x: number; y: number; width: number; height: number } }
export interface Detector { detect(src: ImageBitmapSource): Promise<Detected[]>; engine: 'native' | 'zxing' }

type NativeCtor = {
  new (o: { formats: string[] }): { detect(src: ImageBitmapSource): Promise<Detected[]> }
  getSupportedFormats(): Promise<string[]>
}

let cached: Promise<Detector> | undefined

/** Native detector when it reads both DataMatrix and EAN-13, otherwise the WASM one. */
export function getDetector(): Promise<Detector> {
  cached ??= (async () => {
    const Native = (globalThis as unknown as { BarcodeDetector?: NativeCtor }).BarcodeDetector
    if (Native) {
      try {
        const supported = await Native.getSupportedFormats()
        if (supported.includes('data_matrix') && supported.includes('ean_13')) {
          const d = new Native({ formats: FORMATS.filter((f) => supported.includes(f)) })
          return { engine: 'native' as const, detect: (s: ImageBitmapSource) => d.detect(s) }
        }
      } catch { /* fall through to WASM */ }
    }
    const [{ BarcodeDetector, prepareZXingModule }, { default: wasmUrl }] = await Promise.all([
      import('barcode-detector/ponyfill'),
      import('zxing-wasm/reader/zxing_reader.wasm?url'),
    ])
    prepareZXingModule({
      overrides: { locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasmUrl : prefix + path) },
      fireImmediately: true,
    })
    const d = new BarcodeDetector({ formats: [...FORMATS, ...ZXING_EXTRA] })
    return { engine: 'zxing' as const, detect: (s: ImageBitmapSource) => d.detect(s as never) as Promise<Detected[]> }
  })()
  return cached
}

/** Of several codes in view, take the one nearest the centre of the region: the one being aimed at. */
export function pickCentral(found: Detected[], width: number, height: number): Detected | undefined {
  if (found.length <= 1) return found[0]
  const cx = width / 2, cy = height / 2
  const dist = (d: Detected) => {
    const b = d.boundingBox
    if (!b) return Number.MAX_VALUE
    return (b.x + b.width / 2 - cx) ** 2 + (b.y + b.height / 2 - cy) ** 2
  }
  return [...found].sort((a, b) => dist(a) - dist(b))[0]
}

/**
 * Decides when a read counts as a new scan. The camera sees the same code many times a second,
 * but a nurse counting ten identical boxes needs ten scans: a repeat counts once the code has
 * left the frame for `gapMs`. Holding a box in view never double-counts unless `holdMs` is set.
 */
export class RepeatGate {
  private code = ''
  private lastSeen = 0
  private lastEmit = 0
  private gapMs: number
  private holdMs: number
  constructor(gapMs = 700, holdMs = Number.POSITIVE_INFINITY) { this.gapMs = gapMs; this.holdMs = holdMs }
  accept(code: string, now: number): boolean {
    const isNew = code !== this.code || now - this.lastSeen > this.gapMs || now - this.lastEmit > this.holdMs
    this.lastSeen = now
    if (code !== this.code) this.code = code
    if (isNew) this.lastEmit = now
    return isNew
  }
  /** Call when a frame shows no code, so the next sighting after a gap counts. */
  clear(now: number) { if (now - this.lastSeen > this.gapMs) this.code = '' }
}

/**
 * 1D barcodes (EAN, UPC, Code 128) have only a check digit, so a blurred frame can very rarely
 * decode as a different valid number. Accept them only when two frames in a row agree.
 * 2D codes (DataMatrix, QR) carry error correction and are accepted on the first read.
 */
export class ReadConfirmer {
  private pending = ''
  private at = 0
  private windowMs: number
  constructor(windowMs = 800) { this.windowMs = windowMs }
  confirm(code: string, format: string, now: number): boolean {
    if (format === 'data_matrix' || format === 'qr_code') return true
    const ok = code === this.pending && now - this.at <= this.windowMs
    this.pending = code
    this.at = now
    return ok
  }
}
