// v4 milestone 2: as you go, and levels at the start.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { PermissionError, setCurrentUser } from '../lib/repo'
import { evaluateReorder, positionsForSite } from '../lib/purchasing'
import { answerLevelPrompt, cupboardLevelCards, needsLevelPrompt, promptSuggestion, saveStartLevel, useSuggestionsForCupboard } from '../lib/levels'
import { createInstallGrant } from '../lib/install'
import { choosePracticeSetup } from '../lib/setup'
import { sitePositions } from '../lib/stock'
import { priorLevels, zFor } from '../lib/priors'

const BLX = 'prod-19' // BLX implant 4.5 x 12mm: no usage history, so no forecast either
let n = 0
beforeEach(async () => {
  useDatabase(`v4levels-${n++}`)
  await seedDemo(true)
  await setCurrentUser('u-pm')
})

async function dropRule(productId: string, siteId: string) {
  await db.rules.delete(`r-${productId.slice(5)}-${siteId}`)
}

describe('unruled items and the learning state', () => {
  it('the pure function keeps its old behaviour unless asked to learn', () => {
    const base = { siteLocationIds: new Set(['a']), levels: new Map([['a|p|', 1]]), rules: [], batches: [], openLines: [], defaults: { min: 5, max: 10 }, stockedProductIds: ['p'] }
    expect(sitePositions(base)[0]).toMatchObject({ min: 5, toOrder: 9, belowMin: true })
    expect(sitePositions({ ...base, unruled: 'learning' })[0]).toMatchObject({ learning: true, toOrder: 0, belowMin: false, onHand: 1 })
  })

  it('items with stock but no rule now appear in positions, as learning', async () => {
    await dropRule(BLX, 'site-n')
    const p = (await positionsForSite('site-n')).find((x) => x.productId === BLX)!
    expect(p).toMatchObject({ learning: true, toOrder: 0 })
    expect(p.onHand).toBeGreaterThan(0)
    // ruled items are exactly as before
    const gloves = (await positionsForSite('site-n')).find((x) => x.productId === 'prod-1')!
    expect(gloves.learning).toBeUndefined()
    expect(gloves.min).toBe(5)
  })

  it('an unruled implant never reorders from the global defaults (5 and 10 suit gloves, not implants)', async () => {
    await dropRule(BLX, 'site-n')
    const r = await evaluateReorder('site-n', [BLX])
    const lines = (await db.pos.where('status').equals('draft').toArray()).flatMap((p) => p.lines).filter((l) => l.productId === BLX)
    expect(lines).toHaveLength(0)
    expect(r.created.length + r.merged.length).toBe(0)
  })
})

describe('as you go', () => {
  it('asks once per item per site; Save writes a rule recording who set it', async () => {
    await dropRule(BLX, 'site-n'); await dropRule(BLX, 'site-s')
    await setCurrentUser('u-nurse')
    expect(await needsLevelPrompt('site-n', BLX)).toBe(true)
    const s = await promptSuggestion(BLX)
    expect(s.keepAtLeast).toBeGreaterThanOrEqual(1)
    await answerLevelPrompt('site-n', BLX, { keepAtLeast: 2, locationId: 'site-n-imp-c1-sh1' })
    expect(await needsLevelPrompt('site-n', BLX)).toBe(false)
    expect(await needsLevelPrompt('site-s', BLX)).toBe(true) // per site
    const rule = (await db.rules.where('productId').equals(BLX).toArray())[0]
    expect(rule).toMatchObject({ min: 2, source: 'practice', setBy: 'u-nurse', locationId: 'site-n-imp-c1-sh1' })
    expect(rule.max).toBeGreaterThan(2)
    await expect(answerLevelPrompt('site-n', BLX, 'skip')).rejects.toThrow(/Already answered/)
    expect((await db.audit.toArray()).some((a) => a.action === 'level_set_first_scan')).toBe(true)
  })

  it('Skip is remembered: no rule, never asked again, and the item stays learning', async () => {
    await dropRule(BLX, 'site-n')
    await setCurrentUser('u-nurse')
    await answerLevelPrompt('site-n', BLX, 'skip')
    expect(await needsLevelPrompt('site-n', BLX)).toBe(false)
    expect((await db.rules.where('productId').equals(BLX).toArray()).filter((r) => r.locationId.startsWith('site-n'))).toHaveLength(0)
    expect((await db.levelSuggestions.toArray())[0]).toMatchObject({ origin: 'prompt', status: 'skipped' })
    expect((await positionsForSite('site-n')).find((x) => x.productId === BLX)?.learning).toBe(true)
  })

  it('an item that already has a rule is never asked about', async () => {
    expect(await needsLevelPrompt('site-n', 'prod-1')).toBe(false)
  })

  it('a finance lead (no floor role) cannot answer it', async () => {
    await dropRule(BLX, 'site-n')
    await setCurrentUser('u-fin')
    await expect(answerLevelPrompt('site-n', BLX, 'skip')).rejects.toBeInstanceOf(PermissionError)
  })
})

describe('levels at the start', () => {
  it('cupboard review cards cover items without a person-set level; Save and "Use suggestions" record source and setBy', async () => {
    // Implant suite cupboard at Northgate: drop its rules so it looks like a fresh install
    for (const r of (await db.rules.toArray()).filter((x) => x.locationId.startsWith('site-n-imp-c1'))) await db.rules.delete(r.id)
    const cards = await cupboardLevelCards('site-n-imp-c1')
    expect(cards.length).toBeGreaterThan(3)
    expect(cards.every((c) => c.keepAtLeast >= 1 && c.topUpTo > c.keepAtLeast)).toBe(true)
    const first = cards[0]
    await saveStartLevel(first.locationId, first.product.id, 3, 5)
    expect((await cupboardLevelCards('site-n-imp-c1')).some((c) => c.product.id === first.product.id)).toBe(false)
    const saved = await useSuggestionsForCupboard('site-n-imp-c1')
    expect(saved.length).toBe(cards.length - 1)
    expect(saved.every((r) => r.source === 'practice' && r.setBy === 'u-pm' && r.setAt)).toBe(true)
  })

  it('installers set levels only if the practice chose "Our installers", and only with the levels scope', async () => {
    for (const r of (await db.rules.toArray()).filter((x) => x.locationId.startsWith('site-n-imp-c1'))) await db.rules.delete(r.id)
    const g1 = await createInstallGrant({ siteIds: ['site-n'], installerIds: ['inst-robin'], scopes: ['capture'] })
    await setCurrentUser('inst-robin')
    const card = (await cupboardLevelCards('site-n-imp-c1'))[0]
    await expect(saveStartLevel(card.locationId, card.product.id, 2, 4)).rejects.toBeInstanceOf(PermissionError) // no levels scope
    await setCurrentUser('u-pm')
    await createInstallGrant({ siteIds: ['site-n'], installerIds: ['inst-robin'], scopes: ['levels'] })
    await setCurrentUser('inst-robin')
    await expect(saveStartLevel(card.locationId, card.product.id, 2, 4)).rejects.toThrow(/setting its own levels/) // practice chose 'practice'
    await setCurrentUser('u-pm')
    await choosePracticeSetup({ levelsAtStart: 'installers' })
    await setCurrentUser('inst-robin')
    const rule = await saveStartLevel(card.locationId, card.product.id, 2, 4)
    expect(rule).toMatchObject({ source: 'installer', setBy: 'inst-robin' })
    expect(g1.scopes).toEqual(['capture'])
  })
})

describe('prior maths', () => {
  it('z values and cautious priors', () => {
    expect(zFor(0.95)).toBeCloseTo(1.645, 2)
    expect(zFor(0.99)).toBeCloseTo(2.326, 2)
    const imp = priorLevels('implant', 2, 7)
    expect(imp.keepAtLeast).toBeGreaterThanOrEqual(1)
    expect(priorLevels('emergency_drug', 2, 7).keepAtLeast).toBeGreaterThanOrEqual(1)
    // a longer lead time never lowers the suggestion
    expect(priorLevels('consumable', 6, 7).keepAtLeast).toBeGreaterThan(priorLevels('consumable', 1, 7).keepAtLeast)
  })
})

