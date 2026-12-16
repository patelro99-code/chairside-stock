// v5 milestone 6: the tray check. An optional photo of the used tray, after the appointment, as a second opinion on
// what was done. Pure: schema, Bayesian update and the decision of what to show. No database, no network.
//
// The booking is the prior: the diary says a molar root canal, so before any photo we are 90% sure it was one (the
// other 10% is shared by the treatments that could have happened instead). The photo is evidence: its scores per
// treatment act as likelihoods. posterior(t) ∝ prior(t) × likelihood(t). With a 0.9 prior, the photo has to be
// strongly and specifically sure of another treatment before the app says anything at all.
//
// Rules: A8 a photo never changes stock by itself (every outcome here is a suggestion a person confirms);
// A9 traceable items seen on a tray become a reminder to scan, never a deduction; A10 tray photos are not kept.
// Presence only: the tray check never counts (counts from a tray of used, opened, bloodied items are not credible).

export const TRAY_PRIOR = 0.9
/** The photo must be at least this sure (after the prior) of a different treatment before the app asks. */
export const DISAGREE_AT = 0.8
/** The photo's own score for the booked treatment before the app shows the confirm prompt ('probably' or better). */
export const AGREE_AT = 0.6
export const TRAY_RETAKE = 'Retake without the patient or screen in view'
export const MAX_TREATMENTS = 3
export const MAX_TRAY_ITEMS = 40
/** Photo weight for a treatment the provider did not list (it was asked to list every one it thinks possible). */
export const UNLISTED = 0.0005

export interface TrayTreatmentScore { treatment: string; confidence: number }
export interface TrayItem { productId: string | null; name: string; present: boolean; confidence: number }
export interface TrayResult {
  treatments: TrayTreatmentScore[]
  items: TrayItem[]
  /** A person, a face, a screen or paperwork may be in view. The photo is dropped and a retake asked for (A10). */
  personalDataSuspected: boolean
  quality: 'ok' | 'blurry' | 'dark' | 'partial'
}
export interface TrayContext { treatments: string[]; booked: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num01 = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
const QUALITIES = ['ok', 'blurry', 'dark', 'partial'] as const
const COUNT_KEYS = ['packs', 'packsVisible', 'count', 'qty', 'quantity', 'units']

/** Validate a provider's tray answer. Unknown treatments or products, counts, or out-of-range numbers are refused. */
export function parseTray(raw: unknown, treatments: ReadonlySet<string>, productIds: ReadonlySet<string>): { ok: true; value: TrayResult } | { ok: false; error: string } {
  if (!isObj(raw)) return { ok: false, error: 'not an object' }
  if (typeof raw.personalDataSuspected !== 'boolean') return { ok: false, error: 'personalDataSuspected must be true or false' }
  if (!QUALITIES.includes(raw.quality as TrayResult['quality'])) return { ok: false, error: 'quality is not one of ok, blurry, dark, partial' }
  if (!Array.isArray(raw.treatments) || raw.treatments.length > MAX_TREATMENTS) return { ok: false, error: 'treatments must be a list of at most 3' }
  const ts: TrayTreatmentScore[] = []
  for (const t of raw.treatments) {
    if (!isObj(t) || typeof t.treatment !== 'string' || !treatments.has(t.treatment)) return { ok: false, error: 'treatment was not offered' }
    if (!num01(t.confidence)) return { ok: false, error: 'confidence must be between 0 and 1' }
    ts.push({ treatment: t.treatment, confidence: t.confidence as number })
  }
  if (!Array.isArray(raw.items) || raw.items.length > MAX_TRAY_ITEMS) return { ok: false, error: 'items must be a list of at most 40' }
  const items: TrayItem[] = []
  for (const it of raw.items) {
    if (!isObj(it)) return { ok: false, error: 'item is not an object' }
    if (COUNT_KEYS.some((k) => k in it)) return { ok: false, error: 'the tray check reports presence only, never counts' }
    const productId = it.productId === null ? null : typeof it.productId === 'string' && productIds.has(it.productId) ? it.productId : undefined
    if (productId === undefined) return { ok: false, error: 'item names a product that was not offered' }
    if (typeof it.name !== 'string' || !it.name.trim() || it.name.length > 120) return { ok: false, error: 'item name missing' }
    if (typeof it.present !== 'boolean') return { ok: false, error: 'present must be true or false' }
    if (!num01(it.confidence)) return { ok: false, error: 'confidence must be between 0 and 1' }
    items.push({ productId, name: it.name.trim(), present: it.present, confidence: it.confidence as number })
  }
  // Treatment scores are shares of one belief: together at most 1 (a little slack for rounding).
  if (ts.reduce((a, t) => a + t.confidence, 0) > 1.02) return { ok: false, error: 'treatment confidences must add up to at most 1' }
  ts.sort((a, b) => b.confidence - a.confidence)
  return { ok: true, value: { treatments: ts, items, personalDataSuspected: raw.personalDataSuspected, quality: raw.quality as TrayResult['quality'] } }
}

/**
 * Bayes: prior 0.9 on the booked treatment, the other 0.1 shared evenly by the other candidates. The photo's scores
 * become a distribution over the candidates (a treatment it did not score shares whatever the scores left over, with a
 * small floor: the photo did not rule it out, it just didn't say). posterior(t) ∝ prior(t) × photo(t).
 * So the app only moves off the booking when the photo is sure of another treatment AND gives the booked one next to
 * nothing.
 */
export function trayPosterior(booked: string, candidates: string[], scores: TrayTreatmentScore[], prior = TRAY_PRIOR): Map<string, number> {
  const all = [...new Set([booked, ...candidates, ...scores.map((s) => s.treatment)])]
  const others = all.length - 1
  const scored = new Map(scores.map((s) => [s.treatment, s.confidence]))
  const photo = new Map(all.map((t) => [t, scored.get(t) ?? UNLISTED]))
  const z1 = [...photo.values()].reduce((a, b) => a + b, 0) || 1
  const raw = new Map(all.map((t) => [t, (t === booked ? prior : others ? (1 - prior) / others : 0) * (photo.get(t)! / z1)]))
  const z = [...raw.values()].reduce((a, b) => a + b, 0) || 1
  return new Map([...raw].map(([t, v]) => [t, v / z]))
}

export type TrayDecision =
  | { kind: 'retake'; message: string }
  /** The photo agrees with the booking: one confirm prompt. */
  | { kind: 'agree'; treatment: string; posterior: number }
  /** The photo is sure (after the prior) of something else: show both as large cards, the person picks. */
  | { kind: 'which'; booked: string; suggested: string; posterior: number }
  /** Not sure either way: show nothing, carry on as booked. */
  | { kind: 'nothing' }

export function trayDecision(booked: string, candidates: string[], r: TrayResult): TrayDecision {
  if (r.personalDataSuspected) return { kind: 'retake', message: TRAY_RETAKE }
  const post = trayPosterior(booked, candidates, r.treatments)
  const [top, p] = [...post].sort((a, b) => b[1] - a[1])[0]
  const photoTop = r.treatments[0]?.treatment
  // agree only when the photo itself is at least 'probably' sure: a weak match is not worth a prompt
  if (photoTop === booked && top === booked && (r.treatments[0]?.confidence ?? 0) >= AGREE_AT) return { kind: 'agree', treatment: booked, posterior: p }
  if (top !== booked && p >= DISAGREE_AT) return { kind: 'which', booked, suggested: top, posterior: p }
  return { kind: 'nothing' }
}

/** Traceable items the photo saw on the tray: a reminder in the end check to scan them, never a deduction (A9). */
export function traceableSeen(r: TrayResult, traceableIds: ReadonlySet<string>): string[] {
  return [...new Set(r.items.filter((i) => i.present && i.productId && traceableIds.has(i.productId) && i.confidence >= 0.6).map((i) => i.productId!))]
}

/** The JSON shape a provider must answer with: presence only, no counts. */
export const TRAY_JSON_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['treatments', 'items', 'personalDataSuspected', 'quality'],
  properties: {
    treatments: { type: 'array', maxItems: MAX_TREATMENTS, items: { type: 'object', additionalProperties: false, required: ['treatment', 'confidence'], properties: { treatment: { type: 'string' }, confidence: { type: 'number' } } } },
    items: { type: 'array', maxItems: MAX_TRAY_ITEMS, items: { type: 'object', additionalProperties: false, required: ['productId', 'name', 'present', 'confidence'], properties: { productId: { type: ['string', 'null'] }, name: { type: 'string' }, present: { type: 'boolean' }, confidence: { type: 'number' } } } },
    personalDataSuspected: { type: 'boolean' },
    quality: { type: 'string', enum: ['ok', 'blurry', 'dark', 'partial'] },
  },
} as const
