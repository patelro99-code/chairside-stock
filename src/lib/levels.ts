// v4: setting levels without a big setup job.
//  - As you go: the first time an item with no level is scanned at a site, one question: "How many should you keep here?"
//    Save or Skip; either way it is never asked again for that item at that site. Later changes come only as suggestions.
//  - Levels at the start: room by room, cupboard by cupboard, one item per card, by the installers or the manager.
// Every rule written records who set it (source, setBy, setAt).

import { db, nowIso, uid } from './db'
import { audit, getSettings, PermissionError, PRACTICE_ID, requireUser, tx, write } from './repo'
import { bestAndFastest, compareOffers } from './pricing'
import { priorLevels } from './priors'
import { deriveLevels, descendants, levelAt } from './stock'
import { getPracticeSetup } from './setup'
import { requireInstallActor } from './install'
import type { LevelSource, LevelSuggestion, Location, Product, StockLevelRule } from './types'

/** Lead time from the offer the practice would actually use (best value, or fastest if that is the practice's strategy). */
export async function leadTimeFor(productId: string): Promise<number> {
  // Read the practice's ticked suppliers and strategy directly (as purchasing.ts stores them), to keep imports one-way.
  const [items, suppliers, t, st] = await Promise.all([db.supplierItems.toArray(), db.suppliers.toArray(), db.meta.get('tickedSuppliers'), db.meta.get('strategy')])
  const ticked = (t?.value as string[] | undefined) ?? suppliers.map((x) => x.id)
  const strategy = (st?.value as string | undefined) ?? 'best_value'
  const pick = bestAndFastest(compareOffers(productId, 1, items, suppliers, ticked))
  return (strategy === 'fastest' ? pick.fastest : pick.best)?.leadTimeDays ?? 2
}

export async function siteOfLocation(locationId: string): Promise<string | undefined> {
  const byId = new Map((await db.locations.toArray()).map((l) => [l.id, l]))
  let cur = byId.get(locationId)
  while (cur && cur.kind !== 'site') cur = cur.parentId ? byId.get(cur.parentId) : undefined
  return cur?.id
}

async function rulesAtSite(siteId: string, productId: string) {
  const ids = descendants(await db.locations.toArray(), siteId)
  return (await db.rules.where('productId').equals(productId).toArray()).filter((r) => ids.has(r.locationId))
}

// ---------- as you go ----------

/** True when this item has no level at this site and nobody has answered the question for it here yet. */
export async function needsLevelPrompt(siteId: string, productId: string): Promise<boolean> {
  if ((await rulesAtSite(siteId, productId)).length) return false
  const asked = (await db.levelSuggestions.where('productId').equals(productId).toArray()).some((s) => s.siteId === siteId && s.origin === 'prompt')
  return !asked
}

/** The number to start the stepper at: the category prior through the level maths, so it is cautious. */
export async function promptSuggestion(productId: string) {
  const [p, settings] = await Promise.all([db.products.get(productId), getSettings()])
  if (!p) throw new Error('Item not found')
  return priorLevels(p.category, await leadTimeFor(productId), settings.reviewPeriodDays, settings.serviceLevel)
}

/**
 * Answer the as-you-go question. Save writes a rule where the item was scanned (source 'practice', set by this person);
 * Skip writes nothing but remembers the answer, so the app learns instead. Either way the question is not asked again.
 */
export async function answerLevelPrompt(siteId: string, productId: string, answer: { keepAtLeast: number; locationId?: string } | 'skip') {
  const u = await requireUser('set_first_level')
  const prior = await promptSuggestion(productId)
  return tx(async () => {
    if (!(await needsLevelPrompt(siteId, productId))) throw new Error('Already answered for this item here')
    const at = nowIso()
    const rec: LevelSuggestion = {
      id: uid(), practiceId: PRACTICE_ID, siteId, productId, origin: 'prompt', min: 0, max: 0, reason: 'First scan at this site',
      status: answer === 'skip' ? 'skipped' : 'set', createdAt: at, decidedBy: u.id, decidedAt: at,
    }
    if (answer !== 'skip') {
      const min = Math.max(0, Math.round(answer.keepAtLeast))
      const locationId = answer.locationId ?? (await defaultHome(siteId))
      if (!locationId) throw new Error('No room to keep it in yet')
      const rule: StockLevelRule = { id: uid(), locationId, productId, min, max: Math.max(min + 1, prior.topUpTo, Math.ceil(min * 1.5)), source: 'practice', setBy: u.id, setAt: at }
      await write('rules', rule)
      Object.assign(rec, { min: rule.min, max: rule.max, ruleId: rule.id, previous: null })
      await audit(u, 'level_set_first_scan', 'rule', rule.id, `keep at least ${rule.min}, top up to ${rule.max}`)
    } else {
      await audit(u, 'level_prompt_skipped', 'product', productId, `at ${siteId}: let the app learn`)
    }
    await write('levelSuggestions', rec)
    return rec
  })
}

/** Where a new rule goes when nobody said: the site's store room shelf or cupboard, else any room. */
async function defaultHome(siteId: string): Promise<string | undefined> {
  const locations = await db.locations.toArray()
  const store = locations.find((l) => l.parentId === siteId && l.store) ?? locations.find((l) => l.parentId === siteId && l.kind === 'room')
  if (!store) return undefined
  return locations.find((l) => l.parentId === store.id && l.kind === 'cupboard')?.id ?? store.id
}

// ---------- levels at the start ----------

export interface StartLevelCard {
  locationId: string
  product: Pick<Product, 'id' | 'name' | 'category'>
  onHand: number
  keepAtLeast: number
  topUpTo: number
  /** An existing rule here, if any (a level a person set is shown, never silently replaced). */
  rule?: StockLevelRule
}

/**
 * The review list for one cupboard: each item with stock on the cupboard or its shelves and drawers, what is there now,
 * and a suggested keep-at-least and top-up-to. Items that already have a level a person set are left out.
 */
export async function cupboardLevelCards(cupboardId: string): Promise<StartLevelCard[]> {
  const [locations, movements, rules, products, settings] = await Promise.all([db.locations.toArray(), db.movements.toArray(), db.rules.toArray(), db.products.toArray(), getSettings()])
  const ids = descendants(locations, cupboardId)
  const levels = deriveLevels(movements.filter((m) => ids.has(m.locationId)))
  const byProduct = new Map<string, { qty: number; locationId: string; best: number }>()
  for (const [k, q] of levels) {
    const [loc, pid] = k.split('|')
    if (q <= 0) continue
    const cur = byProduct.get(pid) ?? { qty: 0, locationId: loc, best: 0 }
    cur.qty += q
    const here = levelAt(levels, loc, pid)
    if (here > cur.best) { cur.best = here; cur.locationId = loc }
    byProduct.set(pid, cur)
  }
  const out: StartLevelCard[] = []
  for (const [pid, v] of byProduct) {
    const p = products.find((x) => x.id === pid)
    if (!p) continue
    const rule = rules.find((r) => r.productId === pid && ids.has(r.locationId))
    if (rule && rule.source !== 'default') continue
    const m = priorLevels(p.category, await leadTimeFor(pid), settings.reviewPeriodDays, settings.serviceLevel)
    out.push({ locationId: v.locationId, product: { id: p.id, name: p.name, category: p.category }, onHand: v.qty, keepAtLeast: m.keepAtLeast, topUpTo: m.topUpTo, rule })
  }
  return out.sort((a, b) => a.product.name.localeCompare(b.product.name))
}

/**
 * Who may set levels at the start: an installer with the levels scope, but only if the practice chose "Our installers";
 * otherwise a manager or owner. Returns the actor and the rule source to record.
 */
async function startLevelActor(siteId: string): Promise<{ user: { id: string }; source: LevelSource }> {
  const setup = await getPracticeSetup()
  const a = await requireInstallActor('levels', siteId)
  if (a.kind === 'installer') {
    if (setup.levelsAtStart !== 'installers') throw new PermissionError('The practice is setting its own levels')
    return { user: a.user, source: 'installer' }
  }
  return { user: a.user, source: 'practice' }
}

export async function saveStartLevel(locationId: string, productId: string, keepAtLeast: number, topUpTo: number) {
  const siteId = await siteOfLocation(locationId)
  if (!siteId) throw new Error('Place not found')
  const { user, source } = await startLevelActor(siteId)
  if (topUpTo < keepAtLeast) throw new Error('"Top up to" must be at least "keep at least"')
  return tx(async () => {
    const existing = (await db.rules.where('productId').equals(productId).toArray()).find((r) => r.locationId === locationId)
    const rule: StockLevelRule = { id: existing?.id ?? uid(), locationId, productId, min: Math.round(keepAtLeast), max: Math.round(topUpTo), source, setBy: user.id, setAt: nowIso() }
    await write('rules', rule)
    await audit(user, 'level_set_at_start', 'rule', rule.id, `keep at least ${rule.min}, top up to ${rule.max} (${source})`)
    return rule
  })
}

/** "Use suggestions for this cupboard": save every remaining card's suggested levels in one go. */
export async function useSuggestionsForCupboard(cupboardId: string) {
  const cards = await cupboardLevelCards(cupboardId)
  const out: StockLevelRule[] = []
  for (const c of cards) out.push(await saveStartLevel(c.locationId, c.product.id, c.keepAtLeast, c.topUpTo))
  return out
}

/** Cupboards at a site in walking order: room by room, then cupboard. */
export function cupboardsInOrder(locations: Location[], siteId: string): { room: Location; cupboard: Location }[] {
  const rooms = locations.filter((l) => l.parentId === siteId && l.kind === 'room').sort((a, b) => a.name.localeCompare(b.name))
  return rooms.flatMap((room) => locations.filter((l) => l.parentId === room.id && l.kind === 'cupboard').sort((a, b) => a.name.localeCompare(b.name)).map((cupboard) => ({ room, cupboard })))
}

/** The site's cupboards in walking order. Anyone who may set levels there (manager, or installer with the levels scope). */
export async function siteCupboards(siteId: string) {
  await requireInstallActor('levels', siteId)
  return cupboardsInOrder(await db.locations.toArray(), siteId)
}
