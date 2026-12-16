// v5 milestone 4: top-up shelves, restock, the weekly shelf check, and forecasting without double counting.

import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { restockShelf, saveShelfCheck, saveSettings, setCurrentUser } from '../lib/repo'
import { checkDue, lastCheckDay, restockPlan, shelfStatus } from '../lib/topup'
import { deriveLevels } from '../lib/stock'
import { demandSeries } from '../lib/forecast'
import { ToastProvider } from '../components/ui'
import { ShelfCheckPage, loadShelves } from '../simple/Shelves'
import type { Location, Movement, StockLevelRule } from '../lib/types'

const L = (id: string, parentId: string | null, kind: Location['kind'], extra: Partial<Location> = {}): Location => ({ id, practiceId: 'x', parentId, kind, name: id, code: id, ...extra })
const locations: Location[] = [L('p', null, 'practice'), L('s', 'p', 'site'), L('r', 's', 'room'), L('tu', 'r', 'shelf', { topUp: true }), L('st', 's', 'room', { store: true }), L('st1', 'st', 'shelf')]
const rule = (productId: string, max: number): StockLevelRule => ({ id: `r-${productId}`, locationId: 'tu', productId, min: Math.floor(max / 2), max, source: 'practice' } as StockLevelRule)
let mid = 0
const mv = (locationId: string, productId: string, type: Movement['type'], qty: number, at: string, extra: Partial<Movement> = {}): Movement =>
  ({ id: `m${mid++}`, practiceId: 'x', locationId, productId, type, qty, userId: 'u', at, ...extra })

describe('top-up shelves (pure)', () => {
  it('fullness per item and for the shelf; below half is flagged', () => {
    const levels = deriveLevels([mv('tu', 'g', 'count', 2, '2026-01-01T00:00:00Z'), mv('tu', 'b', 'count', 50, '2026-01-01T00:00:00Z')])
    const s = shelfStatus(locations[3], [rule('g', 10), rule('b', 100)], levels)
    expect(s.lines.map((l) => [l.productId, l.onShelf, l.fillTo, l.fraction])).toEqual([['g', 2, 10, 0.2], ['b', 50, 100, 0.5]])
    expect(s.fraction).toBeCloseTo(0.35)
    expect(s.belowHalf).toBe(true)
  })

  it('restock takes first-expiry-first from the store, never expired, and reports what the store cannot cover', () => {
    const movements = [mv('tu', 'g', 'count', 2, '2026-01-01T00:00:00Z'), mv('st1', 'g', 'count', 3, '2026-01-01T00:00:00Z', { batchId: 'late' }), mv('st1', 'g', 'count', 2, '2026-01-01T00:00:00Z', { batchId: 'soon' }), mv('st1', 'g', 'count', 9, '2026-01-01T00:00:00Z', { batchId: 'gone' })]
    const batches = [{ id: 'late', productId: 'g', lot: 'L', expiry: '2028-01-01', quarantined: false }, { id: 'soon', productId: 'g', lot: 'S', expiry: '2027-01-01', quarantined: false }, { id: 'gone', productId: 'g', lot: 'G', expiry: '2025-01-01', quarantined: false }]
    const status = shelfStatus(locations[3], [rule('g', 10)], deriveLevels(movements))
    const r = restockPlan(locations[3], status, locations, movements, batches, new Date('2026-06-01'))
    expect(r.moves.map((m) => [m.batchId, m.qty])).toEqual([['soon', 2], ['late', 3]])
    expect(r.short).toEqual([{ productId: 'g', qty: 3 }])
  })

  it('a shelf is due until checked on or after this week\'s check day (Monday by default)', () => {
    const wed = new Date(2026, 11, 16, 10) // Wednesday 16 Dec 2026
    expect(lastCheckDay(1, wed).getDate()).toBe(14)
    expect(lastCheckDay(3, wed).getDate()).toBe(16)
    expect(checkDue('tu', [], 1, wed)).toBe(true)
    expect(checkDue('tu', [{ locationId: 'tu', at: new Date(2026, 11, 13, 9).toISOString() }], 1, wed)).toBe(true) // last Sunday: before Monday
    expect(checkDue('tu', [{ locationId: 'tu', at: new Date(2026, 11, 14, 9).toISOString() }], 1, wed)).toBe(false)
  })

  it('forecast: a restock is not demand; the shelf check gap is, once', () => {
    const now = Date.parse('2026-06-15T12:00:00Z')
    const s = demandSeries([
      mv('tu', 'g', 'count', 20, '2026-06-01T09:00:00Z', { source: 'shelf_check' }),
      mv('st1', 'g', 'transfer_out', -10, '2026-06-04T09:00:00Z', { source: 'restock' }),
      mv('tu', 'g', 'transfer_in', 10, '2026-06-04T09:00:00Z', { source: 'restock' }),
      mv('tu', 'g', 'count', 18, '2026-06-08T09:00:00Z', { source: 'shelf_check' }),
    ], now)
    expect(s.unrecorded).toBe(12) // 20 + 10 restocked - 18 left
    expect(s.daily.reduce((a, b) => a + b, 0)).toBeCloseTo(12)
    expect(s.excluded.transferred).toBe(20)
  })

  it('forecast: kit not used (end check) and an undone Done net out of demand', () => {
    const now = Date.parse('2026-06-15T12:00:00Z')
    const s = demandSeries([
      mv('c', 'k', 'count', 10, '2026-06-01T09:00:00Z'),
      mv('c', 'k', 'use', -2, '2026-06-02T09:00:00Z', { source: 'kit', appointmentId: 'a' }),
      mv('c', 'k', 'adjust', 1, '2026-06-02T09:05:00Z', { source: 'end_check', appointmentId: 'a' }),
      mv('c', 'k', 'use', -3, '2026-06-03T09:00:00Z', { source: 'kit', appointmentId: 'b' }),
      mv('c', 'k', 'adjust', 3, '2026-06-03T10:00:00Z', { source: 'kit', appointmentId: 'b' }),
      mv('c', 'k', 'adjust', 4, '2026-06-03T11:00:00Z'), // an ordinary correction stays out of demand
    ], now)
    expect(s.daily.reduce((a, b) => a + b, 0)).toBe(1)
    expect(s.excluded.adjusted).toBe(4)
  })
})

let n = 0
beforeEach(async () => {
  useDatabase(`v5tu-${n++}`)
  await seedDemo(true)
  await setCurrentUser('u-nurse')
})

describe('top-up shelves (seeded)', () => {
  it('Northgate has three top-up shelves; two are below half and all are due', async () => {
    const v = await loadShelves('site-n')
    expect(v.shelves.map((s) => s.shelf.id).sort()).toEqual(['site-n-imp-tu', 'site-n-surg1-tu', 'site-n-surg2-tu'])
    expect(v.shelves.filter((s) => s.belowHalf).map((s) => s.shelf.id).sort()).toEqual(['site-n-imp-tu', 'site-n-surg2-tu'])
    expect(v.shelves.every((s) => s.due)).toBe(true)
  })

  it('restock fills the shelf from the store with restock transfers; the shelf side holds no lot', async () => {
    const before = deriveLevels(await db.movements.toArray())
    const r = await restockShelf('site-n-surg2-tu')
    expect(r.moves.length).toBeGreaterThan(0)
    expect(r.moves.every((m) => m.source === 'restock')).toBe(true)
    const ins = r.moves.filter((m) => m.type === 'transfer_in')
    expect(ins.every((m) => m.locationId === 'site-n-surg2-tu' && !m.batchId)).toBe(true)
    const outs = r.moves.filter((m) => m.type === 'transfer_out')
    expect(outs.reduce((s, m) => s + m.qty, 0)).toBe(-ins.reduce((s, m) => s + m.qty, 0))
    const v = await loadShelves('site-n')
    const s2 = v.shelves.find((s) => s.shelf.id === 'site-n-surg2-tu')!
    for (const l of s2.lines) if (!r.short.some((x) => x.productId === l.productId)) expect(l.onShelf).toBe(l.fillTo)
    const after = deriveLevels(await db.movements.toArray())
    for (const [, q] of after) expect(q).toBeGreaterThanOrEqual(0)
    expect(after).not.toEqual(before)
  })

  it('"Looks right" saves the shown numbers as shelf_check counts and the shelf is no longer due', async () => {
    const v = await loadShelves('site-n')
    const s = v.shelves.find((x) => x.shelf.id === 'site-n-surg1-tu')!
    const check = await saveShelfCheck(s.shelf.id, s.lines.map((l) => ({ productId: l.productId, qty: l.onShelf, shown: l.onShelf })), { seconds: 21 })
    expect(check).toMatchObject({ changed: 0, method: 'count', seconds: 21, siteId: 'site-n', lines: s.lines.length })
    const counts = (await db.movements.toArray()).filter((m) => m.groupId === check.groupId)
    expect(counts.every((m) => m.type === 'count' && m.source === 'shelf_check')).toBe(true)
    expect((await loadShelves('site-n')).shelves.find((x) => x.shelf.id === s.shelf.id)!.due).toBe(false)
  })

  it('the check day comes from Settings', async () => {
    await setCurrentUser('u-pm')
    await saveSettings({ shelfCheckDay: 3 })
    const v = await loadShelves('site-n')
    expect(v.day).toBe(3)
  })

  it('the check screen: "Looks right" when nothing changed, "Save count" after a change, and it saves', async () => {
    render(<ToastProvider><MemoryRouter initialEntries={['/shelves/site-n-surg2-tu/check']}><Routes>
      <Route path="/shelves/:id/check" element={<ShelfCheckPage />} /><Route path="/shelves" element={<p>shelves list</p>} />
    </Routes></MemoryRouter></ToastProvider>)
    const page = await screen.findByTestId('shelf-check', {}, { timeout: 3000 })
    const main = await waitFor(() => { const b = page.querySelector('button.action-main') as HTMLButtonElement; expect(b.textContent).toBe('Looks right'); return b })
    fireEvent.click(page.querySelector('button[aria-label^="One more"]')!)
    await waitFor(() => expect(main.textContent).toMatch(/^Save count/))
    fireEvent.click(main)
    await screen.findByText('shelves list', {}, { timeout: 3000 })
    const [check] = await db.shelfChecks.toArray()
    expect(check).toMatchObject({ locationId: 'site-n-surg2-tu', changed: 1 })
  })
})
