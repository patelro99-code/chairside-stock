// v5 milestone 7: kits learn, a person decides (A11).
//
// 1. Per-case usage. Every end check says, per kit line, what was used beyond the kit (+) or not used (-). So each
//    appointment gives one observation of the real per-case usage: template + delta. A small sample should not move a
//    kit, so the estimate is shrunk toward the current kit:  estimate = (n × mean + k × template) / (n + k), k = 10.
//    A suggestion appears when n >= 8 and |estimate - template| >= 0.5. With 12 molar root canals each using 3 cells of
//    paper points against a kit of 2: (12 × 3 + 10 × 2) / 22 = 2.55, a difference of 0.55, so the card asks.
// 2. Reconciliation. The end check only knows what the nurse remembered. Counts are ground truth: if the stock-take keeps
//    finding the same item short (or over) by the same sign at least three times running, the kits or the end checks
//    are missing something. That becomes a neutral to-do: no blame, no automatic change.
// 3. Rubber-stamping. When more than 95% of end checks at a site say "No changes" but counts disagree with the ledger by
//    more than 20% of what kits deducted, "No changes" is probably being tapped without looking (automation bias).
//    The manager gets one card naming the three items that drift most.
// Nothing here edits a kit. Accept, Change or Not now is always a person's tap, and a kit a person edited is left as
// they left it: only end checks after their edit count toward a new suggestion.

import { db } from './db'
import { audit, requireUser, saveKitTemplate, tx, write } from './repo'
import { descendants } from './stock'
import { lineLabel, lineProducts, usageModeOf } from './kits'
import type { AppointmentLog, KitSuggestion, KitTemplate, KitTemplateLine, Location, Movement } from './types'

export const SHRINK_K = 10
export const MIN_CASES = 8
export const MIN_DIFF = 0.5
export const RESIDUAL_RUN = 3
export const RUBBER_STAMP_NO_CHANGE = 0.95
export const RUBBER_STAMP_RESIDUAL = 0.2
export const RUBBER_STAMP_MIN_LOGS = 20
export const NOT_NOW_DAYS = 30
const DAY = 86400000

export const shrink = (n: number, mean: number, template: number, k = SHRINK_K) => (n * mean + k * template) / (n + k)

/** Observed per-case usage of one kit line: one number per end check of that treatment, after the kit's last edit. */
export function perCaseUsage(template: KitTemplate, line: KitTemplateLine, logs: AppointmentLog[], siteId?: string): number[] {
  const since = template.editedAt ?? ''
  return logs
    .filter((l) => l.kind === 'end_check' && !l.undoneAt && l.treatment === template.treatment && l.at >= since && (!siteId || l.siteId === siteId))
    .map((l) => Math.max(0, line.perCase + (l.deltas ?? []).filter((d) => d.match === line.match).reduce((s, d) => s + d.delta, 0)))
}

export interface PerCaseFinding { template: KitTemplate; line: KitTemplateLine; n: number; mean: number; estimate: number; suggested: number }

export function perCaseFindings(templates: KitTemplate[], logs: AppointmentLog[], siteId?: string): PerCaseFinding[] {
  const out: PerCaseFinding[] = []
  for (const t of templates) for (const line of t.lines.filter((l) => l.mode === 'deduct')) {
    const xs = perCaseUsage(t, line, logs, siteId)
    if (xs.length < MIN_CASES) continue
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length
    const estimate = shrink(xs.length, mean, line.perCase)
    if (Math.abs(estimate - line.perCase) < MIN_DIFF) continue
    const suggested = Math.max(0, estimate > line.perCase ? Math.ceil(estimate) : Math.floor(estimate))
    if (suggested === line.perCase) continue
    out.push({ template: t, line, n: xs.length, mean, estimate, suggested })
  }
  return out
}

const pluralise = (s: string) => (/(s|x|ch|sh)$/.test(s) ? `${s}es` : /[^aeiou]y$/.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`)
const itemWords = (line: KitTemplateLine, n: number) => { const w = lineLabel(line).toLowerCase().replace(/^scan the /, ''); return n === 1 ? w : pluralise(w) }

/** "Molar root canals use about 3 paper point cells, not 2 (12 cases). Update the kit?" */
export function perCaseSentence(f: Pick<PerCaseFinding, 'template' | 'line' | 'n' | 'suggested'>) {
  return `${pluralise(f.template.treatment)} use about ${f.suggested} ${itemWords(f.line, f.suggested)}, not ${f.line.perCase} (${f.n} cases). Update the kit?`
}

// ---------- reconciliation: counts against the ledger ----------

export interface Residual { siteId: string; productId: string; gaps: { at: string; gap: number }[] }

/** At every count, how far the ledger was off: + means the shelf held less than the records said (unrecorded use). */
export function countResiduals(movements: Movement[], locations: Location[]): Residual[] {
  const topUp = new Set(locations.filter((l) => l.topUp).map((l) => l.id))
  const siteOf = new Map<string, string>()
  for (const s of locations.filter((l) => l.kind === 'site')) for (const id of descendants(locations, s.id)) siteOf.set(id, s.id)
  const level = new Map<string, number>()
  const seen = new Set<string>()
  const by = new Map<string, Residual>()
  for (const m of [...movements].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))) {
    const k = `${m.locationId}|${m.productId}|${m.batchId ?? ''}`
    if (m.type === 'count') {
      const site = siteOf.get(m.locationId)
      if (seen.has(k) && site && !topUp.has(m.locationId) && m.source !== 'shelf_check') {
        const gap = (level.get(k) ?? 0) - m.qty
        const key = `${site}|${m.productId}`
        const r = by.get(key) ?? { siteId: site, productId: m.productId, gaps: [] }
        const same = r.gaps.find((g) => g.at === m.at)
        if (same) same.gap += gap
        else r.gaps.push({ at: m.at, gap })
        by.set(key, r)
      }
      level.set(k, m.qty); seen.add(k)
      continue
    }
    level.set(k, (level.get(k) ?? 0) + m.qty); seen.add(k)
  }
  return [...by.values()]
}

/** The last `run` counts all off in the same direction (and not zero). */
export function oneSided(r: Residual, run = RESIDUAL_RUN): 1 | -1 | 0 {
  const last = r.gaps.slice(-run)
  if (last.length < run) return 0
  if (last.every((g) => g.gap > 0)) return 1
  if (last.every((g) => g.gap < 0)) return -1
  return 0
}

export function residualSentence(name: string, r: Residual, siteName: string, run = RESIDUAL_RUN) {
  const last = r.gaps.slice(-run)
  const avg = Math.round((last.reduce((s, g) => s + Math.abs(g.gap), 0) / last.length) * 10) / 10
  const dir = last[0].gap > 0 ? 'short' : 'over'
  return `${name} has counted about ${avg} ${dir} at ${siteName} ${run} times running. Worth a look at the kits that use it.`
}

// ---------- rubber-stamping ----------

export interface StampCheck { logs: number; noChangeShare: number; residualShare: number; flagged: boolean; drift: { productId: string; units: number }[] }

/** Over the last 30 days at one site: share of "No changes", and count gaps as a share of what kits deducted. */
export function rubberStamp(siteId: string, logs: AppointmentLog[], movements: Movement[], locations: Location[], now = Date.now()): StampCheck {
  const since = new Date(now - 30 * DAY).toISOString()
  const ends = logs.filter((l) => l.kind === 'end_check' && !l.undoneAt && l.siteId === siteId && l.at >= since)
  const noChangeShare = ends.length ? ends.filter((l) => l.outcome === 'no_changes').length / ends.length : 0
  const site = descendants(locations, siteId)
  const kitUnits = movements.filter((m) => m.source === 'kit' && m.type === 'use' && site.has(m.locationId) && m.at >= since).reduce((s, m) => s - m.qty, 0)
  const drift = new Map<string, number>()
  for (const r of countResiduals(movements, locations).filter((x) => x.siteId === siteId)) for (const g of r.gaps.filter((x) => x.at >= since)) drift.set(r.productId, (drift.get(r.productId) ?? 0) + Math.abs(g.gap))
  const residual = [...drift.values()].reduce((a, b) => a + b, 0)
  const residualShare = kitUnits ? residual / kitUnits : 0
  return {
    logs: ends.length, noChangeShare, residualShare,
    flagged: ends.length >= RUBBER_STAMP_MIN_LOGS && noChangeShare > RUBBER_STAMP_NO_CHANGE && residualShare > RUBBER_STAMP_RESIDUAL,
    drift: [...drift].map(([productId, units]) => ({ productId, units })).sort((a, b) => b.units - a.units).slice(0, 3),
  }
}

export const stampSentence = (siteName: string, n: number) => `Kits may be out of date at ${siteName}. Review the ${n} item${n === 1 ? '' : 's'} that drift most.`

// ---------- storage and the person's decision ----------

const ksId = (kind: KitSuggestion['kind'], a: string, b: string, site?: string) => `ks:${kind}:${a}:${b}:${site ?? 'all'}`

/**
 * Work out the suggestions for some sites and keep them as rows, so a "Not now" is remembered for 30 days and an
 * accepted one is not asked again. Never edits a kit.
 */
export async function recomputeKitSuggestions(siteIds: string[], now = new Date()): Promise<KitSuggestion[]> {
  const [templates, logs, movements, locations, products, existing] = await Promise.all([
    db.kitTemplates.toArray(), db.appointmentLogs.toArray(), db.movements.toArray(), db.locations.toArray(), db.products.toArray(), db.kitSuggestions.toArray(),
  ])
  const name = new Map(locations.map((l) => [l.id, l.name]))
  const pname = new Map(products.map((p) => [p.id, p.name]))
  const fresh: KitSuggestion[] = []
  const at = now.toISOString()
  for (const siteId of siteIds) {
    for (const f of perCaseFindings(templates, logs, siteId)) {
      fresh.push({ id: ksId('per_case', f.template.id, f.line.match, siteId), kitTemplateId: f.template.id, treatment: f.template.treatment, kind: 'per_case', match: f.line.match, current: f.line.perCase, suggested: f.suggested, cases: f.n, reason: perCaseSentence(f), status: 'open', siteId, createdAt: at })
    }
    for (const r of countResiduals(movements, locations).filter((x) => x.siteId === siteId)) {
      if (!oneSided(r)) continue
      const p = products.find((x) => x.id === r.productId)
      if (!p || usageModeOf(p) !== 'kit') continue
      const t = templates.find((x) => x.lines.some((l) => l.mode === 'deduct' && lineProducts(l, [p]).length))
      if (!t) continue
      fresh.push({ id: ksId('drift', t.id, r.productId, siteId), kitTemplateId: t.id, treatment: t.treatment, kind: 'drift', match: t.lines.find((l) => lineProducts(l, [p]).length)!.match, productId: r.productId, current: 0, reason: residualSentence(p.name, r, name.get(siteId) ?? siteId), status: 'open', siteId, createdAt: at })
    }
    const stamp = rubberStamp(siteId, logs, movements, locations, now.getTime())
    if (stamp.flagged) {
      fresh.push({ id: ksId('review', 'site', siteId), kitTemplateId: '', treatment: '', kind: 'review', match: stamp.drift.map((d) => pname.get(d.productId) ?? d.productId).join(', '), current: Math.round(stamp.noChangeShare * 100), reason: stampSentence(name.get(siteId) ?? siteId, stamp.drift.length), status: 'open', siteId, createdAt: at })
    }
  }
  const out: KitSuggestion[] = []
  await tx(async () => {
    for (const s of fresh) {
      const old = existing.find((e) => e.id === s.id)
      if (old && (old.status === 'accepted' || old.status === 'changed') && old.suggested === s.suggested) { out.push(old); continue }
      if (old?.status === 'dismissed' && old.decidedAt && now.getTime() - Date.parse(old.decidedAt) < NOT_NOW_DAYS * DAY) { out.push(old); continue }
      const row = old?.status === 'open' ? { ...old, reason: s.reason, suggested: s.suggested, cases: s.cases, match: s.match, current: s.current } : s
      await db.kitSuggestions.put(row)
      out.push(row)
    }
    // findings that have gone away close quietly
    for (const e of existing.filter((x) => x.status === 'open' && siteIds.includes(x.siteId ?? '') && !fresh.some((f) => f.id === x.id))) await db.kitSuggestions.put({ ...e, status: 'dismissed', decidedAt: at, decidedBy: 'system' })
  })
  return out
}

export async function openKitSuggestions(siteIds: string[]) {
  return (await db.kitSuggestions.where('status').equals('open').toArray()).filter((s) => !s.siteId || siteIds.includes(s.siteId))
    .sort((a, b) => ({ review: 0, per_case: 1, drift: 2 }[a.kind] - { review: 0, per_case: 1, drift: 2 }[b.kind]) || a.id.localeCompare(b.id))
}

/** Accept: the kit line takes the suggested number. The kit then records who changed it, and when. */
export async function acceptKitSuggestion(id: string) {
  const u = await requireUser('edit_kits')
  const s = await db.kitSuggestions.get(id)
  if (!s || s.status !== 'open' || s.kind !== 'per_case' || s.suggested === undefined) throw new Error('Nothing to accept')
  const t = await db.kitTemplates.get(s.kitTemplateId)
  if (!t) throw new Error('Kit not found')
  await saveKitTemplate(t.id, t.lines.map((l) => (l.match === s.match ? { ...l, perCase: s.suggested! } : l)), t.version)
  await tx(async () => {
    await write('kitSuggestions', { ...s, status: 'accepted', decidedBy: u.id, decidedAt: new Date().toISOString() })
    await audit(u, 'kit_suggestion_accepted', 'kit_template', t.id, s.reason)
  })
}

/** Not now: asked again in 30 days if the evidence still says so. */
export async function dismissKitSuggestion(id: string) {
  const u = await requireUser('edit_kits')
  const s = await db.kitSuggestions.get(id)
  if (!s) return
  await tx(async () => {
    await write('kitSuggestions', { ...s, status: 'dismissed', decidedBy: u.id, decidedAt: new Date().toISOString() })
    await audit(u, 'kit_suggestion_not_now', 'kit_template', s.kitTemplateId || s.siteId || '', s.reason)
  })
}

/** Change: the person edits the kit themselves (Settings > Kits); the suggestion is closed as theirs. */
export async function markKitSuggestionChanged(id: string) {
  const u = await requireUser('edit_kits')
  const s = await db.kitSuggestions.get(id)
  if (!s) return
  await tx(() => write('kitSuggestions', { ...s, status: 'changed', decidedBy: u.id, decidedAt: new Date().toISOString() }))
}

