// v4 milestone 3: acting on the forecast. Suggestions a person accepts (A1), forecast-driven draft order lines with a
// plain reason (A2), the practice's own opt-in to "change small amounts automatically" (never for clinical categories),
// and a neutral recount to-do when stock drops much faster than usual.

import { db, nowIso, uid } from './db'
import { audit, getSettings, notify, PRACTICE_ID, requireUser, tx, write } from './repo'
import { demandSeries, forecast, forecastOrder, isUnusualGap, suggestLevels, unusualDropText, worthSuggesting, type Forecast, type SuggestedLevels } from './forecast'
import { CATEGORY_PRIORS, PROTECTED } from './priors'
import { leadTimeFor } from './levels'
import { daysUntil, deriveLevels, descendants, levelAt, stockedAt, supplyRules, type Position } from './stock'
import { resolveKits, KIT_BY_TREATMENT } from './kits'
import type { Appointment, Batch, LevelSuggestion, Location, Movement, Product, Settings, StockLevelRule } from './types'

const DAY = 86400000
export const NOT_NOW_DAYS = 14

/** Kit units for this product booked at the site from today for `days` days (surgical appointments x kit per case). */
export function bookedKitUnits(productId: string, products: Product[], appointments: Appointment[], siteId: string, days: number, now = Date.now()): number {
  const resolved = resolveKits(products)
  const from = new Date(now).toISOString().slice(0, 10), to = new Date(now + days * DAY).toISOString().slice(0, 10)
  let units = 0
  for (const a of appointments) {
    if (a.siteId !== siteId || a.date < from || a.date >= to) continue
    for (const l of KIT_BY_TREATMENT[a.treatment] ?? []) if (resolved.products.get(l.match.toLowerCase())?.includes(productId)) units += l.perCase
  }
  return units
}

/** Median days of shelf life left on the product's batches that are in date. */
export function medianShelfLife(batches: Batch[], productId: string, today = new Date()): number | undefined {
  const left = batches.filter((b) => b.productId === productId && b.expiry && !b.recalled && !b.quarantined).map((b) => daysUntil(b.expiry!, today)).filter((d) => d > 0).sort((a, b) => a - b)
  if (!left.length) return undefined
  const m = Math.floor(left.length / 2)
  return left.length % 2 ? left[m] : Math.round((left[m - 1] + left[m]) / 2)
}

interface SiteData { locations: Location[]; movements: Movement[]; rules: StockLevelRule[]; products: Product[]; batches: Batch[]; appointments: Appointment[]; settings: Settings; site: Set<string> }

async function loadSite(siteId: string): Promise<SiteData> {
  const [locations, movements, rules, products, batches, appointments, settings] = await Promise.all([
    db.locations.toArray(), db.movements.toArray(), db.rules.toArray(), db.products.toArray(), db.batches.toArray(), db.appointments.toArray(), getSettings(),
  ])
  return { locations, movements, rules: supplyRules(rules, locations), products, batches, appointments, settings, site: descendants(locations, siteId) }
}

export interface ProductOutlook { product: Product; forecast: Forecast; levels: SuggestedLevels; leadDays: number; current?: { min: number; max: number }; rules: StockLevelRule[]; movements: Movement[] }

/** Forecast and suggested levels for one product at one site. */
async function outlook(d: SiteData, siteId: string, product: Product, now: number): Promise<ProductOutlook> {
  const movements = d.movements.filter((m) => m.productId === product.id && d.site.has(m.locationId))
  const f = forecast(demandSeries(movements, now), CATEGORY_PRIORS[product.category])
  const rules = d.rules.filter((r) => r.productId === product.id && d.site.has(r.locationId))
  const current = rules.length ? { min: rules.reduce((s, r) => s + r.min, 0), max: rules.reduce((s, r) => s + r.max, 0) } : undefined
  const leadDays = await leadTimeFor(product.id)
  const levels = suggestLevels({
    forecast: f, category: product.category, leadDays, reviewDays: d.settings.reviewPeriodDays, serviceLevels: d.settings.serviceLevel,
    bookedUnits: bookedKitUnits(product.id, d.products, d.appointments, siteId, leadDays + d.settings.reviewPeriodDays, now),
    booked14: bookedKitUnits(product.id, d.products, d.appointments, siteId, 14, now),
    shelfLifeDays: medianShelfLife(d.batches, product.id, new Date(now)), current,
  })
  return { product, forecast: f, levels, leadDays, current, rules, movements }
}

export interface RecomputeResult { suggested: string[]; autoApplied: string[]; unusual: string[]; skipped: boolean }

/**
 * Recompute when the app opens (at most once a day) and after each count. One open suggestion per product and site.
 * Nothing here changes a level by itself, except the practice's own 'auto_small' policy, within its bounds, never for
 * the protected categories, and every such change is listed with Undo.
 */
const inFlight = new Map<string, Promise<RecomputeResult>>()

export async function recomputeSuggestions(siteId: string, opts: { force?: boolean; now?: number; productIds?: string[] } = {}): Promise<RecomputeResult> {
  // One run per site at a time on this device (Home and Levels can both ask on open).
  const running = inFlight.get(siteId)
  if (running) await running.catch(() => undefined)
  const p = recomputeOnce(siteId, opts)
  inFlight.set(siteId, p)
  try { return await p } finally { if (inFlight.get(siteId) === p) inFlight.delete(siteId) }
}

async function recomputeOnce(siteId: string, opts: { force?: boolean; now?: number; productIds?: string[] }): Promise<RecomputeResult> {
  const now = opts.now ?? Date.now()
  const today = new Date(now).toISOString().slice(0, 10)
  const res: RecomputeResult = { suggested: [], autoApplied: [], unusual: [], skipped: false }
  const lastKey = `lastForecast:${siteId}`
  if (!opts.force && (await db.meta.get(lastKey))?.value === today) return { ...res, skipped: true }
  const d = await loadSite(siteId)
  const siteName = d.locations.find((l) => l.id === siteId)?.name ?? siteId
  const levels = deriveLevels(d.movements)
  const ids = new Set([...stockedAt(d.site, levels, d.movements, now), ...d.rules.filter((r) => d.site.has(r.locationId)).map((r) => r.productId)])
  const existing = await db.levelSuggestions.toArray()
  for (const pid of opts.productIds ?? [...ids]) {
    const product = d.products.find((p) => p.id === pid)
    if (!product) continue
    const o = await outlook(d, siteId, product, now)
    await db.demandEstimates.put({ key: `${siteId}|${pid}`, siteId, productId: pid, perDay: o.forecast.perDay, sdPerDay: o.forecast.sdPerDay, method: o.forecast.method, days: o.forecast.days, observations: o.forecast.observations, computedAt: new Date(now).toISOString() })
    // unusual drops: the latest count gap in the last week, judged against usage without it
    const series = demandSeries(o.movements, now)
    const last = series.gaps.at(-1)
    if (last && now - Date.parse(last.at) < 7 * DAY && !(await db.meta.get(`drop:${last.movementId}`))) {
      const before = forecast(demandSeries(o.movements.filter((m) => m.at < last.at), Date.parse(last.at)), CATEGORY_PRIORS[product.category])
      if (before.observations >= 3 && isUnusualGap(last, before)) {
        await tx(async () => {
          await db.meta.put({ key: `drop:${last.movementId}`, value: true })
          await notify({ audience: 'role:manager', kind: 'unusual_drop', text: unusualDropText(product.name, siteName), action: true })
        })
        res.unusual.push(pid)
      }
    }
    if (d.settings.levelPolicy === 'off' || o.forecast.observations === 0) continue
    const mine = existing.filter((s) => s.siteId === siteId && s.productId === pid && s.origin === 'forecast')
    if (mine.some((s) => s.status === 'dismissed' && now - Date.parse(s.decidedAt ?? s.createdAt) < NOT_NOW_DAYS * DAY)) continue
    if (!worthSuggesting(o.current, o.levels)) continue
    if (o.current && o.levels.keepAtLeast === o.current.min && o.levels.topUpTo === o.current.max) continue
    const open = mine.find((s) => s.status === 'open')
    const row: LevelSuggestion = {
      id: open?.id ?? uid(), practiceId: PRACTICE_ID, siteId, productId: pid, origin: 'forecast',
      currentMin: o.current?.min, currentMax: o.current?.max, min: o.levels.keepAtLeast, max: o.levels.topUpTo, reason: o.levels.reason,
      status: 'open', createdAt: open?.createdAt ?? new Date(now).toISOString(),
    }
    const small = d.settings.levelPolicy === 'auto_small' && o.current && !PROTECTED.has(product.category)
      && Math.abs(row.min - o.current.min) <= (d.settings.autoSmallPct / 100) * Math.max(1, o.current.min)
    if (small) {
      await applyLevel(siteId, pid, row.min, row.max, 'suggested', { id: 'system' }, { ...row, status: 'auto_applied', decidedBy: 'system', decidedAt: new Date(now).toISOString() }, 'level_auto_changed')
      res.autoApplied.push(pid)
    } else {
      // Re-read inside the transaction: two screens recomputing at once must not open two suggestions for one item.
      await tx(async () => {
        const openNow = (await db.levelSuggestions.where('productId').equals(pid).toArray()).find((x) => x.siteId === siteId && x.origin === 'forecast' && x.status === 'open')
        await write('levelSuggestions', openNow ? { ...row, id: openNow.id, createdAt: openNow.createdAt } : row)
      })
      res.suggested.push(pid)
    }
  }
  await db.meta.put({ key: lastKey, value: today })
  return res
}

/**
 * Write a level for a product at a site. If rules exist there, the largest one carries the change so the site totals
 * equal the new level; otherwise a rule is created where most of the stock is (else the store cupboard).
 */
async function applyLevel(siteId: string, productId: string, min: number, max: number, source: StockLevelRule['source'], user: { id: string }, record: LevelSuggestion, action: string) {
  return tx(async () => {
    const locations = await db.locations.toArray()
    const site = descendants(locations, siteId)
    const rules = (await db.rules.where('productId').equals(productId).toArray()).filter((r) => site.has(r.locationId))
    const at = nowIso()
    let rule: StockLevelRule
    let previous: LevelSuggestion['previous'] = null
    if (rules.length) {
      const main = [...rules].sort((a, b) => b.max - a.max)[0]
      const others = rules.filter((r) => r.id !== main.id)
      previous = { min: main.min, max: main.max, source: main.source }
      rule = { ...main, min: Math.max(0, min - others.reduce((s, r) => s + r.min, 0)), max: Math.max(0, max - others.reduce((s, r) => s + r.max, 0)), source, setBy: user.id, setAt: at }
    } else {
      const levels = deriveLevels((await db.movements.where('productId').equals(productId).toArray()).filter((m) => site.has(m.locationId)))
      const where = [...site].map((loc) => ({ loc, q: levelAt(levels, loc, productId) })).sort((a, b) => b.q - a.q)[0]
      const store = locations.find((l) => l.parentId === siteId && l.store)
      const home = where && where.q > 0 ? where.loc : locations.find((l) => l.parentId === store?.id)?.id ?? store?.id ?? siteId
      rule = { id: uid(), locationId: home, productId, min, max, source, setBy: user.id, setAt: at }
    }
    rule.max = Math.max(rule.max, rule.min)
    await write('rules', rule)
    await write('levelSuggestions', { ...record, ruleId: rule.id, previous })
    await audit(user, action, 'rule', rule.id, `keep at least ${min}, top up to ${max}`)
    return rule
  })
}

async function loadSuggestion(id: string) {
  const s = await db.levelSuggestions.get(id)
  if (!s || s.status !== 'open') throw new Error('This suggestion has already been dealt with')
  return s
}

/** Accept: the suggested level becomes the rule (source 'suggested', set by the person who tapped). */
export async function acceptSuggestion(id: string) {
  const u = await requireUser('edit_levels')
  const s = await loadSuggestion(id)
  return applyLevel(s.siteId, s.productId, s.min, s.max, 'suggested', u, { ...s, status: 'accepted', decidedBy: u.id, decidedAt: nowIso() }, 'level_suggestion_accepted')
}

/** Change: the person's own numbers become the rule; it is theirs now (source 'practice'). */
export async function changeSuggestion(id: string, min: number, max: number) {
  const u = await requireUser('edit_levels')
  const s = await loadSuggestion(id)
  if (max < min) throw new Error('"Top up to" must be at least "keep at least"')
  return applyLevel(s.siteId, s.productId, min, max, 'practice', u, { ...s, min, max, status: 'changed', decidedBy: u.id, decidedAt: nowIso() }, 'level_suggestion_changed')
}

/** Not now: nothing changes, and the same item is not suggested again for two weeks. */
export async function dismissSuggestion(id: string) {
  const u = await requireUser('edit_levels')
  const s = await loadSuggestion(id)
  await tx(async () => {
    await write('levelSuggestions', { ...s, status: 'dismissed', decidedBy: u.id, decidedAt: nowIso() })
    await audit(u, 'level_suggestion_not_now', 'product', s.productId, s.siteId)
  })
}

/** Undo an automatic small change: the rule goes back to what it was, and who set it. */
export async function undoAutoChange(id: string) {
  const u = await requireUser('edit_levels')
  const s = await db.levelSuggestions.get(id)
  if (!s || s.status !== 'auto_applied' || !s.ruleId) throw new Error('Nothing to undo')
  await tx(async () => {
    const rule = await db.rules.get(s.ruleId!)
    if (rule && s.previous) await write('rules', { ...rule, min: s.previous.min, max: s.previous.max, source: s.previous.source, setBy: u.id, setAt: nowIso() })
    await write('levelSuggestions', { ...s, status: 'undone', decidedBy: u.id, decidedAt: nowIso() })
    await audit(u, 'level_auto_change_undone', 'rule', s.ruleId!, `back to ${s.previous?.min}/${s.previous?.max}`)
  })
}

export async function openSuggestions(siteIds?: string[]) {
  return (await db.levelSuggestions.where('status').equals('open').toArray()).filter((s) => !siteIds || siteIds.includes(s.siteId)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** "Levels changed" this week: automatic small changes, each with Undo. */
export async function levelsChangedThisWeek(now = Date.now()) {
  return (await db.levelSuggestions.where('status').equals('auto_applied').toArray()).filter((s) => now - Date.parse(s.decidedAt ?? s.createdAt) < 7 * DAY)
}

// ---------- forecast-driven order lines ----------

export interface ForecastLine { productId: string; units: number; reason: string }

/**
 * For products whose level is learned or accepted (every rule at the site is 'suggested'), or that have no rule but a
 * confident forecast: order when stock projected at the earliest delivery falls below safety stock. Products with a
 * level a person set are left to that rule, so every existing reorder behaves exactly as before.
 */
export async function forecastReorderLines(siteId: string, positions: Position[], onlyProductIds?: string[], now = Date.now()): Promise<ForecastLine[]> {
  const d = await loadSite(siteId)
  const out: ForecastLine[] = []
  for (const p of positions) {
    if (onlyProductIds && !onlyProductIds.includes(p.productId)) continue
    const rules = d.rules.filter((r) => r.productId === p.productId && d.site.has(r.locationId))
    const learned = rules.length > 0 && rules.every((r) => r.source === 'suggested')
    if (!(p.learning || learned)) continue
    const product = d.products.find((x) => x.id === p.productId)
    if (!product) continue
    const o = await outlook(d, siteId, product, now)
    if (p.learning && o.forecast.confidence === 'check') continue
    const fo = forecastOrder({
      onHand: p.onHand, onOrder: p.onOrder, perDay: o.forecast.perDay, leadDays: o.leadDays, safetyStock: o.levels.safetyStock,
      topUpTo: learned ? Math.max(p.max, o.levels.topUpTo) : o.levels.topUpTo, bookedInLead: bookedKitUnits(p.productId, d.products, d.appointments, siteId, o.leadDays, now),
    })
    if (fo) out.push({ productId: p.productId, units: fo.units, reason: fo.reason })
  }
  return out
}
