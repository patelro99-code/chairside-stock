// v4 milestone 3: learning consumption, suggesting levels and orders. Synthetic series first, then the seeded practice.

import { beforeEach, describe, expect, it } from 'vitest'
import { demandSeries, forecast, forecastOrder, isUnusualGap, suggestLevels, worthSuggesting, unusualDropText, type Forecast } from '../lib/forecast'
import { CATEGORY_PRIORS } from '../lib/priors'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { saveSettings, setCurrentUser } from '../lib/repo'
import { acceptSuggestion, dismissSuggestion, forecastReorderLines, openSuggestions, recomputeSuggestions, undoAutoChange } from '../lib/learning'
import { evaluateReorder, positionsForSite } from '../lib/purchasing'
import type { Movement } from '../lib/types'

const NOW = Date.parse('2026-12-16T12:00:00Z')
const DAY = 86400000
let id = 0
const mv = (type: Movement['type'], qty: number, daysAgo: number, loc = 'L1', batchId?: string): Movement =>
  ({ id: `t${id++}`, practiceId: 'x', locationId: loc, productId: 'P', batchId, type, qty, userId: 'u', at: new Date(NOW - daysAgo * DAY).toISOString() })
const prior = CATEGORY_PRIORS.consumable

describe('demand from the ledger', () => {
  it('steady scanned use gives the expected rate (smooth demand, weighted average)', () => {
    const ms = [mv('count', 500, 120), ...Array.from({ length: 120 }, (_, i) => mv('use', -2, 119 - i))]
    const f = forecast(demandSeries(ms, NOW), prior)
    expect(f.method).toBe('ewma')
    expect(f.observedPerDay).toBeCloseTo(2, 1)
    expect(f.perDay).toBeGreaterThan(1.5) // 120 days of data outweigh the prior
    expect(f.confidence).toBe('sure')
  })

  it('intermittent use (one every 5 days) selects Croston with the Syntetos-Boylan correction', () => {
    const ms = [mv('count', 50, 100), ...Array.from({ length: 20 }, (_, i) => mv('use', -1, 100 - i * 5 - 1))]
    const f = forecast(demandSeries(ms, NOW), CATEGORY_PRIORS.implant)
    expect(f.adi).toBeGreaterThan(1.32)
    expect(f.method).toBe('croston')
    expect(f.observedPerDay).toBeCloseTo(0.2 * 0.95, 1)
  })

  it('count gaps add unrecorded use, after receipts are taken into account', () => {
    // nothing scanned: 7 a week disappear between weekly counts; a delivery of 20 arrives in week 3
    const ms: Movement[] = [mv('count', 60, 63)]
    let level = 60
    for (let w = 1; w <= 9; w++) {
      if (w === 3) { ms.push(mv('receive', 20, 63 - w * 7 + 3)); level += 20 }
      level -= 7
      ms.push(mv('count', level, 63 - w * 7))
    }
    const s = demandSeries(ms, NOW)
    expect(s.scanned).toBe(0)
    expect(s.unrecorded).toBe(63)
    expect(s.gaps).toHaveLength(9)
    expect(forecast(s, prior).observedPerDay).toBeCloseTo(1, 0)
  })

  it('waste, returns and transfers are not demand; they are reported separately', () => {
    const ms = [mv('count', 30, 40), mv('waste', -5, 30), mv('return_out', -3, 20), mv('transfer_out', -4, 10), mv('count', 18, 5)]
    const s = demandSeries(ms, NOW)
    expect(s.daily.reduce((a, b) => a + b, 0)).toBe(0)
    expect(s.excluded).toMatchObject({ waste: 5, returned: 3, transferred: 4 })
    expect(s.observations).toBe(0)
  })

  it('a count with no earlier movement on that shelf is an opening count, not use', () => {
    const s = demandSeries([mv('count', 12, 3, 'L1', 'b1')], NOW)
    expect(s.unrecorded).toBe(0)
  })

  it('a cold start leans on the category prior and reports low confidence', () => {
    const ms = [mv('count', 40, 5), ...Array.from({ length: 5 }, (_, i) => mv('use', -3, 4 - i))]
    const f = forecast(demandSeries(ms, NOW), prior)
    expect(f.confidence).toBe('check')
    expect(f.days).toBeLessThanOrEqual(7)
    expect(f.dataWeight).toBeLessThan(0.2)
    expect(f.perDay).toBeLessThan(1) // far below the 3/day it saw, because the prior dominates
    expect(f.perDay).toBeGreaterThan(prior.perDay)
  })
})

const fc = (perDay: number, sdPerDay: number): Forecast => ({ perDay, sdPerDay, method: 'ewma', adi: 1, days: 90, observations: 50, dataWeight: 0.75, confidence: 'sure', observedPerDay: perDay })

describe('suggested levels', () => {
  it('safety stock rises with lead time', () => {
    const a = suggestLevels({ forecast: fc(1, 1), category: 'consumable', leadDays: 1, reviewDays: 7 })
    const b = suggestLevels({ forecast: fc(1, 1), category: 'consumable', leadDays: 6, reviewDays: 7 })
    expect(b.safetyStock).toBeGreaterThan(a.safetyStock)
    expect(b.keepAtLeast).toBeGreaterThan(a.keepAtLeast)
    // 95% for consumables: keep = 1 x 8 + 1.645 x 1 x sqrt(8) = 12.65 -> 13
    expect(a.keepAtLeast).toBe(13)
  })

  it('clinical items get the 99% service level', () => {
    const c = suggestLevels({ forecast: fc(0.2, 0.4), category: 'biomaterial', leadDays: 3, reviewDays: 7 })
    expect(c.safetyStock).toBeCloseTo(2.326 * 0.4 * Math.sqrt(10), 1)
  })

  it('the expiry cap limits the top-up level so stock is used before it expires', () => {
    const free = suggestLevels({ forecast: fc(0.5, 0.5), category: 'medicine', leadDays: 2, reviewDays: 28 })
    const capped = suggestLevels({ forecast: fc(0.5, 0.5), category: 'medicine', leadDays: 2, reviewDays: 28, shelfLifeDays: 20 })
    expect(capped.cappedByExpiry).toBe(true)
    expect(capped.topUpTo).toBeLessThan(free.topUpTo)
    expect(capped.topUpTo).toBeGreaterThanOrEqual(capped.keepAtLeast)
  })

  it('emergency drugs never drop below their current level, however little is used', () => {
    const s = suggestLevels({ forecast: fc(0, 0), category: 'emergency_drug', leadDays: 2, reviewDays: 7, current: { min: 2, max: 4 } })
    expect(s.keepAtLeast).toBe(2)
    expect(s.topUpTo).toBe(4)
    expect(s.floors).toContain('emergency')
  })

  it('the implant floor follows booked cases in the next 14 days', () => {
    const s = suggestLevels({ forecast: fc(0.02, 0.1), category: 'implant', leadDays: 2, reviewDays: 7, booked14: 4 })
    expect(s.keepAtLeast).toBe(4)
    expect(s.floors).toContain('booked cases')
  })

  it('a change is proposed only when it is at least 1 unit and at least 15%', () => {
    expect(worthSuggesting({ min: 10 }, { keepAtLeast: 11 })).toBe(false) // 10%
    expect(worthSuggesting({ min: 10 }, { keepAtLeast: 12 })).toBe(true)
    expect(worthSuggesting({ min: 2 }, { keepAtLeast: 2 })).toBe(false)
    expect(worthSuggesting({ min: 1 }, { keepAtLeast: 2 })).toBe(true)
    expect(worthSuggesting(undefined, { keepAtLeast: 1 })).toBe(true)
  })

  it('reason in plain words', () => {
    expect(suggestLevels({ forecast: fc(1 / 7, 0.3), category: 'biomaterial', leadDays: 3, reviewDays: 7 }).reason).toBe('You use about 1 a week and delivery takes 3 days.')
  })
})

describe('forecast-driven orders and unusual drops (pure)', () => {
  it('orders when stock projected at delivery falls below safety stock, with a plain reason', () => {
    expect(forecastOrder({ onHand: 20, onOrder: 0, perDay: 1, leadDays: 2, safetyStock: 3, topUpTo: 25 })).toBeNull()
    const o = forecastOrder({ onHand: 5, onOrder: 0, perDay: 1, leadDays: 2, safetyStock: 4, topUpTo: 12 })!
    expect(o.units).toBe(7)
    expect(o.reason).toBe('Runs out in about 5 days; delivery takes 2')
  })

  it('a gap more than 3 standard deviations above normal is unusual; wording is neutral', () => {
    expect(isUnusualGap({ at: '', units: 3, days: 7, movementId: 'm' }, { perDay: 0.3, sdPerDay: 0.5 })).toBe(false)
    expect(isUnusualGap({ at: '', units: 12, days: 7, movementId: 'm' }, { perDay: 0.3, sdPerDay: 0.5 })).toBe(true)
    expect(unusualDropText('Collagen membrane 25x30', 'Northgate')).toBe('Collagen membranes went down faster than usual at Northgate. Recount?')
  })
})

describe('the seeded practice', () => {
  let n = 0
  beforeEach(async () => {
    useDatabase(`v4forecast-${n++}`)
    await seedDemo(true)
    await setCurrentUser('u-pm')
  })

  it('suggestions are recomputed at most once a day unless forced, with one open suggestion per item and site', async () => {
    const a = await recomputeSuggestions('site-n')
    expect(a.skipped).toBe(false)
    expect(a.suggested.length).toBeGreaterThan(0)
    expect((await recomputeSuggestions('site-n')).skipped).toBe(true)
    await recomputeSuggestions('site-n', { force: true })
    const open = await openSuggestions(['site-n'])
    const keys = open.map((s) => s.productId)
    expect(new Set(keys).size).toBe(keys.length)
    expect(open.every((s) => s.reason.startsWith('You use'))).toBe(true)
    expect((await db.demandEstimates.count())).toBeGreaterThan(10)
    expect((await db.outbox.toArray()).some((o) => o.table === 'demand_estimates')).toBe(false) // never synced
  })

  it('suggestions never lower emergency drugs or kit', async () => {
    await recomputeSuggestions('site-n')
    const products = await db.products.toArray()
    const rules = await db.rules.toArray()
    for (const s of await openSuggestions(['site-n'])) {
      const p = products.find((x) => x.id === s.productId)!
      if (p.category.startsWith('emergency')) {
        const cur = rules.filter((r) => r.productId === p.id && r.locationId.startsWith('site-n')).reduce((t, r) => t + r.min, 0)
        expect(s.min).toBeGreaterThanOrEqual(cur)
      }
    }
  })

  it('Accept writes the rule as suggested and set by the person; Not now hides it', async () => {
    await recomputeSuggestions('site-n')
    const [first, second] = await openSuggestions(['site-n'])
    const rule = await acceptSuggestion(first.id)
    expect(rule).toMatchObject({ source: 'suggested', setBy: 'u-pm' })
    const totals = (await db.rules.toArray()).filter((r) => r.productId === first.productId && r.locationId.startsWith('site-n')).reduce((t, r) => t + r.min, 0)
    expect(totals).toBe(first.min)
    await dismissSuggestion(second.id)
    await recomputeSuggestions('site-n', { force: true })
    expect((await openSuggestions(['site-n'])).some((s) => s.productId === second.productId)).toBe(false)
    expect((await db.audit.toArray()).some((e) => e.action === 'level_suggestion_accepted')).toBe(true)
  })

  it("'auto_small' never touches the excluded categories, and every automatic change can be undone", async () => {
    await saveSettings({ levelPolicy: 'auto_small', autoSmallPct: 1000 })
    const r = await recomputeSuggestions('site-n')
    const products = await db.products.toArray()
    const cat = (pid: string) => products.find((p) => p.id === pid)!.category
    expect(r.autoApplied.length).toBeGreaterThan(0)
    for (const pid of r.autoApplied) expect(['emergency_drug', 'emergency_kit', 'implant', 'component', 'biomaterial', 'medicine']).not.toContain(cat(pid))
    // protected items still come as suggestions for a person
    expect((await openSuggestions(['site-n'])).every((s) => ['emergency_drug', 'emergency_kit', 'implant', 'component', 'biomaterial', 'medicine'].includes(cat(s.productId)))).toBe(true)
    const changed = (await db.levelSuggestions.where('status').equals('auto_applied').toArray())[0]
    const before = changed.previous!
    await undoAutoChange(changed.id)
    expect(await db.rules.get(changed.ruleId!)).toMatchObject({ min: before.min, max: before.max, source: 'practice' })
  })

  it('levels a person set stay the trigger: no forecast lines for Riverside as seeded', async () => {
    expect(await forecastReorderLines('site-n', await positionsForSite('site-n'))).toEqual([])
  })

  it('forecast orders carry a reason once a level is learned', async () => {
    // Gloves M at Northgate: make its level a learned one, then let stock fall
    const rule = (await db.rules.get('r-1-site-n'))!
    await db.rules.put({ ...rule, source: 'suggested', min: 2, max: 6 })
    await db.movements.add({ id: 'low-1', practiceId: 'practice-demo', locationId: rule.locationId, productId: 'prod-1', type: 'count', qty: 1, userId: 'u-nurse', at: new Date().toISOString() })
    await evaluateReorder('site-n', ['prod-1'])
    const line = (await db.pos.where('status').equals('draft').toArray()).flatMap((p) => p.lines).find((l) => l.productId === 'prod-1')!
    expect(line.reason).toMatch(/^Runs out (now|in about \d+ days?); delivery takes \d+$/)
  })

  it('an unusual drop creates a neutral recount to-do for the manager, once', async () => {
    const rule = (await db.rules.get('r-16-site-n'))! // collagen membrane
    // the demo count left 1 on the main batch; a fresh count finds the shelf emptier than months of normal use explain
    await db.movements.add({ id: 'drop-r', practiceId: 'practice-demo', locationId: rule.locationId, productId: 'prod-16', batchId: 'b-16-a', type: 'receive', qty: 12, userId: 'u-nurse', at: new Date(Date.now() - 2 * DAY).toISOString() })
    await db.movements.add({ id: 'drop-c', practiceId: 'practice-demo', locationId: rule.locationId, productId: 'prod-16', batchId: 'b-16-a', type: 'count', qty: 1, userId: 'u-nurse', at: new Date(Date.now() - 3600000).toISOString() })
    const r = await recomputeSuggestions('site-n', { force: true, productIds: ['prod-16'] })
    expect(r.unusual).toEqual(['prod-16'])
    const n = (await db.notifications.toArray()).find((x) => x.kind === 'unusual_drop')!
    expect(n.audience).toBe('role:manager')
    expect(n.text).toBe('Collagen membranes went down faster than usual at Northgate. Recount?')
    expect((await recomputeSuggestions('site-n', { force: true, productIds: ['prod-16'] })).unusual).toEqual([])
  })
})

describe('reasons explain bigger numbers', () => {
  it('names the booked surgery added on top of usage', async () => {
    const { suggestLevels } = await import('../lib/forecast')
    const r = suggestLevels({ forecast: fc(1 / 7, 0.3), category: 'biomaterial', leadDays: 3, reviewDays: 7, bookedUnits: 4 }).reason
    expect(r).toBe('You use about 1 a week and delivery takes 3 days. Plus 4 for booked surgery.')
  })
})
