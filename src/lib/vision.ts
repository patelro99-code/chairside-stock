// v4 milestone 5: the vision layer.
//
// One door for every photo check: runVision(). It
//  1. checks who is asking (practice staff or an installer with an active grant, never a supplier),
//  2. stops at the practice's monthly cap with a plain message (A7),
//  3. sends only the candidate products for that place, never the whole catalogue,
//  4. validates the answer against visionSchema and retries once, then gives up ("Can't tell from the picture"),
//  5. meters the call per practice and month.
// Nothing here writes stock. Results are drafts for a person to confirm (A1).
//
// Providers: in demo mode (no cloud) the MockVisionAdapter answers, deterministically, at no cost.
// With the cloud on, HttpVisionAdapter calls /api/vision, which is switched off (501) until Rohit picks
// a provider and sets its key on the server (A7). Provider keys never reach this file or the app bundle (A6).

import { db, nowIso, uid } from './db'
import { currentPrincipal, getSettings, PRACTICE_ID, tx, write } from './repo'
import { supabase } from './supabase'
import { descendants, deriveLevels } from './stock'
import {
  forProvider, parseIdentify, parseShelf, MAX_CANDIDATES,
  type IdentifyResult, type Parsed, type ShelfResult, type VisionCandidate,
} from './visionSchema'
import { MockVisionAdapter, type MockTruth, type VisionAdapter, type VisionContext, type VisionImage, type VisionOp } from './visionMock'
import { parseTray, type TrayResult } from './tray'
import demoManifest from './visionDemo.json'
import type { Location, VisionUsage } from './types'

export * from './visionSchema'
export * from './visionMock'

export const monthOf = (d = new Date()) => d.toISOString().slice(0, 7)

/** Photos checked this calendar month for this practice, and which provider answered. Refused and switched-off calls are not counted. */
export async function monthUsage(month = monthOf()) {
  const rows = (await db.visionUsage.where('month').equals(month).toArray()).filter((r) => r.practiceId === PRACTICE_ID && r.outcome !== 'refused_cap' && r.outcome !== 'off')
  return { photos: rows.reduce((s, r) => s + r.photos, 0), costUnits: rows.reduce((s, r) => s + r.costUnits, 0), provider: rows.at(-1)?.provider ?? activeAdapter().name }
}

// ---------- adapters ----------

export class VisionError extends Error {
  readonly kind: 'cap' | 'off' | 'invalid' | 'error' | 'denied'
  constructor(kind: VisionError['kind'], message: string) { super(message); this.kind = kind }
}

export const CAP_MESSAGE = (used: number, cap: number) =>
  `This month's AI photo checks are used up (${used} of ${cap}). Count by hand, or ask a manager to raise the limit in Settings.`
export const CANT_TELL = "Can't tell from the picture. Count by hand or search by name."
export const OFF_MESSAGE = 'AI photo checks are off. Count by hand or search by name.'
export const RETAKE_MESSAGE = 'This photo seems to show a person or paperwork. It has not been kept. Please take it again with only stock in view.'

/** Calls the server function. The server holds any provider key; with none set it answers 501 and checks are off. */
export class HttpVisionAdapter implements VisionAdapter {
  readonly name = 'server'
  async call(op: VisionOp, image: VisionImage, candidates: VisionCandidate[]): Promise<unknown> {
    // v5: the tray check is not offered to any provider until one is chosen and it passes the evaluation gate.
    if (op === 'tray') throw new VisionError('off', OFF_MESSAGE)
    const session = await supabase?.auth.getSession()
    const token = session?.data.session?.access_token
    const res = await fetch('/api/vision', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ op, image: image.base64, candidates: forProvider(candidates) }),
    })
    if (res.status === 501) throw new VisionError('off', OFF_MESSAGE)
    if (res.status === 429) throw new VisionError('cap', (await res.json().catch(() => ({})))?.error ?? CAP_MESSAGE(0, 0))
    if (!res.ok) throw new VisionError('error', CANT_TELL)
    return res.json()
  }
}

let override: VisionAdapter | undefined
/** Tests and the evaluation harness swap the adapter. */
export function setVisionAdapter(a: VisionAdapter | undefined) { override = a }
export function activeAdapter(): VisionAdapter {
  return override ?? (supabase ? new HttpVisionAdapter() : new MockVisionAdapter(DEMO_MANIFEST))
}
type DemoEntry = MockTruth & { file: string; kind: 'shelf' | 'identify' | 'tray'; label: string }
const DEMO_MANIFEST = demoManifest as Record<string, DemoEntry>
/** Sample photos for trying photo checks in the demo without a camera (public/demo, made by scripts/vision-eval/make-demo-photos.mjs). */
export function demoSamples(kind: 'shelf' | 'identify' | 'tray'): { url: string; label: string }[] {
  return Object.values(DEMO_MANIFEST).filter((e) => e.kind === kind).map((e) => ({ url: `/demo/${e.file}`, label: e.label }))
}

/** True when answers come from the demo stand-in. The UI says "AI photo checks are off in this demo" then. */
export const isSimulated = () => activeAdapter().name === 'mock'
export const DEMO_NOTE = 'AI photo checks are off in this demo. These suggestions are made up for practice.'

// ---------- the one door ----------

async function recordUsage(outcome: VisionUsage['outcome'], provider: string, attempts: number, by: string) {
  const row: VisionUsage = {
    id: uid(), practiceId: PRACTICE_ID, month: monthOf(), photos: outcome === 'refused_cap' || outcome === 'off' ? 0 : 1,
    costUnits: outcome === 'refused_cap' || outcome === 'off' || provider === 'mock' ? 0 : attempts, provider, outcome, at: nowIso(), by,
  }
  await tx(() => write('visionUsage', row))
}

export async function runVision(op: 'identify', image: VisionImage, candidates: VisionCandidate[]): Promise<IdentifyResult>
export async function runVision(op: 'shelf', image: VisionImage, candidates: VisionCandidate[]): Promise<ShelfResult>
export async function runVision(op: 'tray', image: VisionImage, candidates: VisionCandidate[], context: VisionContext): Promise<TrayResult>
export async function runVision(op: VisionOp, image: VisionImage, candidates: VisionCandidate[], context?: VisionContext): Promise<IdentifyResult | ShelfResult | TrayResult> {
  const who = await currentPrincipal()
  if (!who || who.kind === 'supplier') throw new VisionError('denied', 'Photo checks are for practice staff and installers.')
  const adapter = activeAdapter()
  const [s, usage] = await Promise.all([getSettings(), monthUsage()])
  if (usage.photos >= s.visionMonthlyCap) {
    await recordUsage('refused_cap', adapter.name, 0, who.user.id)
    throw new VisionError('cap', CAP_MESSAGE(usage.photos, s.visionMonthlyCap))
  }
  const list = candidates.slice(0, MAX_CANDIDATES)
  const ids = new Set(list.map((c) => c.productId))
  const treatments = new Set(context?.treatments ?? [])
  const parse = (raw: unknown): Parsed<IdentifyResult | ShelfResult | TrayResult> => (op === 'identify' ? parseIdentify(raw, ids) : op === 'tray' ? parseTray(raw, treatments, ids) : parseShelf(raw, ids))
  let attempts = 0
  try {
    for (;;) {
      attempts++
      const parsed = parse(await adapter.call(op, image, list, context))
      if (parsed.ok) {
        await recordUsage('ok', adapter.name, attempts, who.user.id)
        return parsed.value
      }
      if (attempts >= 2) {
        await recordUsage('invalid', adapter.name, attempts, who.user.id)
        throw new VisionError('invalid', CANT_TELL)
      }
    }
  } catch (e) {
    if (e instanceof VisionError) {
      if (e.kind === 'off') await recordUsage('off', adapter.name, 0, who.user.id)
      throw e
    }
    await recordUsage('error', adapter.name, attempts, who.user.id)
    throw new VisionError('error', CANT_TELL)
  }
}

// ---------- candidates: what this place may hold ----------

/**
 * Products for one shelf, drawer or cupboard, best guesses first: what is counted or ruled there,
 * then the rest of its room, then the rest of the site. Never the whole catalogue.
 * The demo hint (expected packs) is only used by the stand-in and stripped before any real call.
 */
/** How many candidates a place with no history gets. */
export const PAD_TO = 30

export async function candidatesForLocation(locationId: string, max = MAX_CANDIDATES): Promise<VisionCandidate[]> {
  const locations = await db.locations.toArray()
  const byId = new Map(locations.map((l) => [l.id, l]))
  const up = (id: string, kinds: Location['kind'][]) => { let c = byId.get(id); while (c && !kinds.includes(c.kind)) c = c.parentId ? byId.get(c.parentId) : undefined; return c }
  const room = up(locationId, ['room', 'site'])
  const site = up(locationId, ['site'])
  const rings = [new Set([locationId, ...descendants(locations, locationId)]), room ? descendants(locations, room.id) : new Set<string>(), site ? descendants(locations, site.id) : new Set<string>()]
  const [movements, rules, products] = await Promise.all([db.movements.toArray(), db.rules.toArray(), db.products.toArray()])
  const levels = deriveLevels(movements)
  const score = new Map<string, number>()
  const hint = new Map<string, number>()
  const bump = (pid: string, s: number) => score.set(pid, Math.max(score.get(pid) ?? 0, s))
  for (const [k, q] of levels) {
    const [loc, pid] = k.split('|')
    rings.forEach((ring, i) => { if (ring.has(loc) && q > 0) bump(pid, 3 - i) })
    if (rings[0].has(loc) && q > 0) hint.set(pid, (hint.get(pid) ?? 0) + q)
  }
  for (const r of rules) rings.forEach((ring, i) => { if (ring.has(r.locationId)) bump(r.productId, 3 - i - 0.5) })
  const pById = new Map(products.map((p) => [p.id, p]))
  // Site-wide products only pad the list when the place and its room hold fewer than 12.
  const near = [...score.values()].filter((v) => v >= 1.5).length
  let entries = [...score.entries()].filter(([, v]) => near < 12 || v >= 1.5)
  // A new practice (or a new site) holds nothing yet: pad with what the practice keeps elsewhere, then the catalogue,
  // up to PAD_TO. Real catalogues run to thousands of lines, so this never sends the whole list.
  if (entries.length < 12) {
    const have = new Set(entries.map(([pid]) => pid))
    const elsewhere = new Set([...rules.map((r) => r.productId), ...[...levels.entries()].filter(([, q]) => q > 0).map(([k]) => k.split('|')[1])])
    const pad = products.filter((p) => !p.archived && !have.has(p.id)).sort((a, b) => Number(elsewhere.has(b.id)) - Number(elsewhere.has(a.id)) || a.id.localeCompare(b.id, 'en', { numeric: true }))
    entries = [...entries, ...pad.slice(0, Math.max(0, PAD_TO - entries.length)).map((p) => [p.id, elsewhere.has(p.id) ? 0.5 : 0.1] as [string, number])]
  }
  return entries.sort((a, b) => b[1] - a[1]).map(([pid]) => pById.get(pid)).filter((p) => p && !p.archived).slice(0, max)
    .map((p) => ({ productId: p!.id, name: p!.name, brand: p!.brand, unit: p!.unit, unitsPerPack: 1, category: p!.category, hintPacks: hint.get(p!.id) }))
}

/** Candidates for "identify by photo" at a site: products stocked or ruled anywhere there. */
export async function candidatesForSite(siteId: string, max = MAX_CANDIDATES): Promise<VisionCandidate[]> {
  return candidatesForLocation(siteId, max)
}
