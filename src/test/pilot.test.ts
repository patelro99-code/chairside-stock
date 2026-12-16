// Milestone 7c: the pilot panel. Stock-take time is now stored, and the four numbers come out right.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { saveStocktake, setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import { computePilot, loadPilot, median, pilotPdf } from '../lib/pilot'
import type { ChairsideRequest, PurchaseOrder } from '../lib/types'

let n = 0
beforeEach(async () => { useDatabase(`pilot-${n++}`); await seedDemo(true) })

describe('pilot panel', () => {
  it("saves each stock-take's duration", async () => {
    await setCurrentUser('u-nurse')
    const shelf = (await db.locations.where('kind').equals('shelf').first())!
    await saveStocktake(shelf.id, [{ productId: 'prod-1', qty: 4 }], undefined, 83.6)
    const s = (await db.stocktakes.toArray())[0]
    expect(s).toMatchObject({ locationId: shelf.id, lines: 1, seconds: 84, userId: 'u-nurse' })
    expect((await db.outbox.toArray()).some((o) => o.table === 'stocktake_sessions')).toBe(true)
    expect((await loadPilot()).medianSecondsPerCupboard).toBe(84)
  })

  it('median seconds, urgent orders a week, write-off and request-to-done minutes', () => {
    const now = Date.parse('2026-12-16T12:00:00Z')
    const ago = (d: number, h = 0) => new Date(now - d * 86400000 - h * 3600000).toISOString()
    const m = computePilot({
      now, cost: () => 250,
      sessions: [60, 90, 120, 600].map((seconds, i) => ({ id: `s${i}`, locationId: 'l', groupId: 'g', lines: 3, seconds, userId: 'u', at: ago(i) })),
      pos: [ago(1), ago(10), ago(20), ago(40)].map((createdAt, i) => ({ id: `p${i}`, urgent: true, createdAt }) as unknown as PurchaseOrder),
      movements: [
        { id: 'w1', practiceId: 'p', locationId: 'l', productId: 'x', type: 'waste', qty: -2, userId: 'u', at: ago(3) },
        { id: 'w2', practiceId: 'p', locationId: 'l', productId: 'x', type: 'waste', qty: -5, userId: 'u', at: ago(45) },
      ],
      requests: [[ago(2, 1), ago(2)], [ago(3, 0.5), ago(3)], [ago(4, 0.1), ago(4)]].map(([requestedAt, fulfilledAt], i) => ({ id: `r${i}`, requestedAt, fulfilledAt }) as unknown as ChairsideRequest),
    })
    expect(m).toMatchObject({ medianSecondsPerCupboard: 105, stocktakes: 4, urgentOrdersPerWeek: 0.8, expiryWriteOffPence: 500, medianRequestToDoneMinutes: 30, requestsDone: 3 })
    expect(median([])).toBeUndefined()
  })

  it('makes a one-page PDF', () => {
    const pdf = pilotPdf({ stocktakes: 0, urgentOrdersPerWeek: 0, expiryWriteOffPence: 0, requestsDone: 0, periodDays: 30 }, 'Riverside Dental Group (demo)', 'Northgate')
    const text = new TextDecoder('latin1').decode(pdf)
    expect(text.startsWith('%PDF-')).toBe(true)
    expect(text.match(/\/Type \/Page\b/g)).toHaveLength(1)
    expect(text).toContain('Chairside Stock pilot')
  })
})
