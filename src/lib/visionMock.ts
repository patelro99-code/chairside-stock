// The demo stand-in for AI photo checks, plus the adapter interface. Pure: no database, no network,
// so the app, the tests and the evaluation harness (scripts/vision-eval) share it.

import type { VisionCandidate } from './visionSchema'

/** mulberry32: tiny seeded generator so the stand-in is repeatable. */
function seededRandom(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

export interface VisionImage { base64: string; hash: string }
export type VisionOp = 'identify' | 'shelf'

export interface VisionAdapter {
  readonly name: string
  /** Returns the provider's raw answer (unknown shape). runVision validates it. */
  call(op: VisionOp, image: VisionImage, candidates: VisionCandidate[]): Promise<unknown>
}


/** What a fixture says is really in a test photo, plus the conditions it was taken in. */
export interface MockTruth {
  items: { productId: string; packs: number; hidden?: boolean; box?: { x: number; y: number; w: number; h: number } }[]
  personalData?: boolean
  /** 0 (perfect) to 1 (bad). Drives the stand-in's mistakes so the evaluation harness has something to measure. */
  difficulty?: number
}

/**
 * Demo stand-in. Deterministic: the same photo (hash) and candidates always give the same answer.
 * A fixture manifest (keyed by photo hash) supplies ground truth for test and evaluation photos;
 * otherwise it answers from the candidates' hints (what the shelf is expected to hold), so the demo looks plausible.
 * It is not a model and its accuracy means nothing about any real provider.
 */
export class MockVisionAdapter implements VisionAdapter {
  readonly name = 'mock'
  private readonly manifest: Record<string, MockTruth>
  constructor(manifest: Record<string, MockTruth> = {}) { this.manifest = manifest }

  async call(op: VisionOp, image: VisionImage, candidates: VisionCandidate[]): Promise<unknown> {
    const rnd = seededRandom(parseInt(image.hash.slice(0, 8), 16) || 1)
    const truth = this.manifest[image.hash] ?? fromHints(candidates, rnd)
    const difficulty = truth.difficulty ?? 0.2
    const byId = new Map(candidates.map((c) => [c.productId, c]))
    const conf = (hidden?: boolean) => Math.max(0.3, Math.min(0.98, 0.97 - difficulty * 0.6 - (hidden ? 0.1 : 0) - rnd() * 0.25))
    if (op === 'identify') {
      const first = truth.items[0]
      const wrong = rnd() < difficulty * 0.5
      const others = candidates.filter((c) => c.productId !== first?.productId)
      const pickOther = () => others[Math.floor(rnd() * Math.max(1, others.length))]
      const top = wrong || !first ? pickOther() : byId.get(first.productId)
      const c1 = conf()
      const matches = [top, pickOther(), pickOther()].filter((c, i, a) => c && a.findIndex((x) => x?.productId === c.productId) === i)
        .map((c, i) => ({ productId: c!.productId, name: c!.name, confidence: Math.round((i === 0 ? c1 : c1 * (0.5 - i * 0.1)) * 100) / 100 }))
      return { matches, personalData: !!truth.personalData, quality: difficulty > 0.7 ? 'blurry' : 'ok', labelLot: null, labelExpiry: null }
    }
    const items = truth.items.map((t, i) => {
      const c = byId.get(t.productId)
      const miss = rnd() < difficulty * 0.4
      const packs = Math.max(0, t.packs + (miss ? (rnd() < 0.5 ? -1 : 1) : 0))
      const n = truth.items.length
      return {
        productId: c ? c.productId : null, name: c?.name ?? 'Unlabelled box', packsVisible: packs, hidden: !!t.hidden,
        confidence: Math.round(conf(t.hidden) * 100) / 100,
        box: t.box ?? { x: Math.round(((i % 3) / 3 + 0.02) * 100) / 100, y: Math.round((Math.floor(i / 3) / Math.ceil(n / 3) + 0.04) * 100) / 100, w: 0.29, h: Math.round((0.9 / Math.ceil(n / 3)) * 100) / 100 },
        labelLot: null, labelExpiry: null,
      }
    })
    return { items, personalData: !!truth.personalData, quality: difficulty > 0.7 ? 'blurry' : 'ok' }
  }
}

function fromHints(candidates: VisionCandidate[], rnd: () => number): MockTruth {
  const hinted = candidates.filter((c) => (c.hintPacks ?? 0) > 0)
  const pool = hinted.length ? hinted : candidates.slice(0, 3)
  return {
    items: pool.slice(0, 6).map((c) => ({ productId: c.productId, packs: c.hintPacks ?? 1 + Math.floor(rnd() * 3), hidden: rnd() < 0.15 })),
    difficulty: 0.15 + rnd() * 0.3,
  }
}

