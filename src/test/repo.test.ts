import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import {
  recordImplant, saveStocktake, saveTransfer, setCurrentUser, setQuarantine,
} from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { deriveLevels, levelAt } from '../lib/stock'
import { push } from '../lib/sync'

let n = 0
beforeEach(async () => {
  useDatabase(`test-${n++}`)
  await seedDemo(true)
})

describe('repository writes', () => {
  it('a stock-take writes count movements, an audit entry and outbox rows', async () => {
    await setCurrentUser('u-nurse')
    const before = await db.outbox.count()
    await saveStocktake('site-n-surg1-c1-sh1', [{ productId: 'prod-1', qty: 7 }])
    const lv = deriveLevels(await db.movements.toArray())
    expect(levelAt(lv, 'site-n-surg1-c1-sh1', 'prod-1')).toBe(7)
    expect(await db.audit.where('entity').equals('location').count()).toBe(1)
    expect(await db.outbox.count()).toBe(before + 2)
  })

  it('a room-to-room transfer moves stock and keeps the total', async () => {
    await setCurrentUser('u-nurse')
    await saveStocktake('site-n-stock-c1-sh1', [{ productId: 'prod-1', qty: 10 }])
    await saveStocktake('site-n-surg2-c1-sh1', [{ productId: 'prod-1', qty: 0 }])
    await saveTransfer('site-n-stock-c1-sh1', 'site-n-surg2-c1-sh1', [{ productId: 'prod-1', qty: 4 }])
    const lv = deriveLevels(await db.movements.toArray())
    expect(levelAt(lv, 'site-n-stock-c1-sh1', 'prod-1')).toBe(6)
    expect(levelAt(lv, 'site-n-surg2-c1-sh1', 'prod-1')).toBe(4)
  })

  it('blocks implants from quarantined batches and non-pseudonymised refs', async () => {
    await setCurrentUser('u-pm')
    await setQuarantine('b-18-a', true, 'Manufacturer recall')
    await setCurrentUser('u-dentist')
    await expect(recordImplant({ caseRef: 'IMP-1', productId: 'prod-18', batchId: 'b-18-a', siteId: 'site-n' })).rejects.toThrow(/quarantined/)
    await expect(recordImplant({ caseRef: 'Jane Doe', productId: 'prod-18', batchId: 'b-18-b', siteId: 'site-n' })).rejects.toThrow(/pseudonymised/)
    const r = await recordImplant({ caseRef: 'IMP-1', productId: 'prod-18', batchId: 'b-18-b', siteId: 'site-n' }, 'site-n-imp-c1-sh3')
    expect(r.clinicianId).toBe('u-dentist')
  })
})

describe('sync engine', () => {
  it('pushes the outbox in order and stops on the first failure', async () => {
    await setCurrentUser('u-nurse')
    await saveStocktake('site-n-surg1-c1-sh1', [{ productId: 'prod-1', qty: 1 }])
    const total = await db.outbox.count()
    const seen: string[] = []
    let calls = 0
    const fake = {
      from: (t: string) => ({
        upsert: async () => { seen.push(t); calls++; return { error: calls === 2 ? { message: 'offline' } : null } },
      }),
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await push(fake as any)
    expect(r).toEqual({ pushed: 1, failed: 1 })
    expect(await db.outbox.count()).toBe(total - 1)
    expect(seen[0]).toBe('movements')
  })
})
