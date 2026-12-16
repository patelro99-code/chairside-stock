// The demo stand-in for AI photo checks, plus the adapter interface. Pure: no database, no network,
// so the app, the tests and the evaluation harness (scripts/vision-eval) share it.

import type { VisionCandidate } from './visionSchema'

/** mulberry32: tiny seeded generator so the stand-in is repeatable. */
function seededRandom(seed: number) {
  let a = seed >>> 0
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

export interface VisionImage { base64: string; hash: string }
export type VisionOp = 'identify' | 'shelf' | 'tray'

/** v5 tray check: the treatments the photo may be scored against and the booked one (the booked one is a demo hint only). */
export interface VisionContext { treatments: string[]; booked: string }

export interface VisionAdapter {
  readonly name: string
  /** Returns the provider's raw answer (unknown shape). runVision validates it. */
  call(op: VisionOp, image: VisionImage, candidates: VisionCandidate[], context?: VisionContext): Promise<unknown>
}


/** What a fixture says is really in a test photo, plus the conditions it was taken in. */
export interface MockTruth {
  items: { productId: string; packs: number; hidden?: boolean; box?: { x: number; y: number; w: number; h: number } }[]
  personalData?: boolean
  /** 0 (perfect) to 1 (bad). Drives the stand-in's mistakes so the evaluation harness has something to measure. */
  difficulty?: number
  /** v5 tray fixtures: the treatment the tray really comes from. */
  treatment?: string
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

  async call(op: VisionOp, image: VisionImage, candidates: VisionCandidate[], context?: VisionContext): Promise<unknown> {
    const rnd = seededRandom(parseInt(image.hash.slice(0, 8), 16) || 1)
    if (op === 'tray') return mockTray(this.manifest[image.hash], candidates, context, rnd)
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


/**
 * The stand-in's tray answer. With a fixture it knows the real treatment; without one (a demo photo) it assumes the
 * booking was right. Difficulty makes it sometimes score a wrong treatment top, and miss or invent items. Presence only.
 */
function mockTray(truth: MockTruth | undefined, candidates: VisionCandidate[], context: VisionContext | undefined, rnd: () => number) {
  const treatments = context?.treatments ?? []
  const real = truth?.treatment ?? context?.booked ?? treatments[0] ?? 'Unknown'
  const d = truth?.difficulty ?? 0.2
  const others = treatments.filter((t) => t !== real)
  const wrong = others.length > 0 && rnd() < d * 0.3
  const top = wrong ? others[Math.floor(rnd() * others.length)] : real
  const c1 = Math.max(0.35, Math.min(0.97, 0.97 - d * 0.5 - rnd() * (0.05 + 0.3 * d)))
  // A runner-up is usually a look-alike (simple vs surgical extraction, molar vs anterior root canal): the treatment
  // sharing most words with the top one, else any other.
  const words = (t: string) => new Set(t.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3))
  const near = (t: string) => treatments.filter((u) => u !== t).map((u) => ({ u, n: [...words(u)].filter((w) => words(t).has(w)).length })).sort((x, y) => y.n - x.n)
  const lookAlike = near(top).filter((x) => x.n > 0).map((x) => x.u)
  const second = top === real ? (lookAlike[0] ?? others[Math.floor(rnd() * Math.max(1, others.length))]) : real
  const scores = [{ treatment: top, confidence: Math.round(c1 * 100) / 100 }]
  if (second && second !== top) scores.push({ treatment: second, confidence: Math.round((1 - c1) * (0.3 + rnd() * 0.4) * 100) / 100 })
  const onTray = new Set(truth ? truth.items.map((i) => i.productId) : candidates.filter((c) => (c.hintPacks ?? 0) > 0).map((c) => c.productId))
  const items = candidates.filter((c) => onTray.has(c.productId) || rnd() < d * 0.08).slice(0, 40).map((c) => {
    const there = onTray.has(c.productId)
    const miss = there && rnd() < d * 0.35
    return { productId: c.productId, name: c.name, present: there && !miss, confidence: Math.round(Math.max(0.3, Math.min(0.96, 0.92 - d * 0.5 - rnd() * 0.2)) * 100) / 100 }
  })
  return { treatments: scores, items, personalDataSuspected: !!truth?.personalData, quality: d > 0.7 ? 'blurry' : 'ok' }
}
