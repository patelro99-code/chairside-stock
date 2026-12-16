// v5 M8: the redesign. Role nav limits, every route still reachable, the dentist basket, the approve and pay
// baskets, order tracking, the owner's week, and the pack pictures.

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { evaluateReorder } from '../lib/purchasing'
import { ToastProvider } from '../components/ui'
import { navFor, moreFor } from '../App'
import { RequestPage } from '../pages/Request'
import { Approve } from '../simple/Manager'
import { InvoicesToPay } from '../simple/Invoices'
import { TrackPage } from '../simple/Track'
import { WeekCard } from '../simple/Owner'
import { V5_PRODUCTS } from '../lib/seedChairside'
import {
  addToBasket, approveBasket, basketLabel, basketSummary, orderTrack, productDisciplines, requestTrack, weeklySummary,
} from '../lib/feeds'
import type { Role } from '../lib/types'

const wrap = (ui: React.ReactNode) => render(<ToastProvider><MemoryRouter>{ui}</MemoryRouter></ToastProvider>)
const ROLES: Role[] = ['nurse', 'dentist', 'associate', 'manager', 'owner', 'finance']

describe('pure feed helpers', () => {
  it('discipline chips come from the kits; items in no kit are Everyday', () => {
    const d = productDisciplines(
      [{ discipline: 'endodontic', lines: [{ match: 'paper point', perCase: 2, mode: 'deduct' }] }, { discipline: 'restorative', lines: [{ match: 'composite', perCase: 1, mode: 'deduct' }] }],
      [{ id: 'pp', name: 'Paper points 25', category: 'consumable' }, { id: 'c', name: 'Composite A2', category: 'consumable' }, { id: 'g', name: 'Gloves', category: 'consumable' }],
    )
    expect(d.get('pp')).toEqual(['endodontic'])
    expect(d.get('c')).toEqual(['restorative'])
    expect(d.get('g')).toEqual(['everyday'])
  })

  it('the basket counts items, and taking the last one away removes it', () => {
    let b = addToBasket([], 'a')
    b = addToBasket(b, 'b'); b = addToBasket(b, 'a')
    expect(basketLabel(b)).toBe('Request 2 items')
    expect(b.find((x) => x.productId === 'a')!.qty).toBe(2)
    b = addToBasket(addToBasket(b, 'b', -1), 'a', -1)
    expect(basketLabel(b)).toBe('Request 1 item')
  })

  it('the approve basket takes only orders up to £250 that this person may sign', () => {
    const r = approveBasket([{ id: '1', totalPence: 10000 }, { id: '2', totalPence: 25000 }, { id: '3', totalPence: 25001 }, { id: '4', totalPence: 1200, needsOwner: true }])
    expect(r.under.map((o) => o.id)).toEqual(['1', '2'])
    expect(basketSummary(r.count, r.totalPence)).toBe('4 orders · £612')
  })

  it('trackers use plain words and mark the current step', () => {
    const t = orderTrack('acknowledged')
    expect(t.steps.map((s) => s.state)).toEqual(['done', 'done', 'done', 'now', 'todo'])
    expect(t.headline).toBe('Confirmed by the supplier')
    expect(orderTrack('received').tone).toBe('go')
    expect(orderTrack('send_failed').tone).toBe('bad')
    expect(requestTrack({ status: 'to_cupboard' }, 'Amy').headline).toBe('Amy is getting it from the cupboard')
    expect(requestTrack({ status: 'fulfilled_from_room' }).steps.every((s) => s.state === 'done')).toBe(true)
  })

  it('the weekly summary compares with the week before', () => {
    const now = new Date('2026-12-16T12:00:00Z')
    const w = weeklySummary({
      now,
      orders: [{ at: '2026-12-15T10:00:00Z', totalPence: 50000 }, { at: '2026-12-05T10:00:00Z', totalPence: 30000 }],
      waste: [], done: [{ at: '2026-12-15T10:00:00Z' }],
      checks: [{ at: '2026-12-15T10:00:00Z', noChanges: true }, { at: '2026-12-14T10:00:00Z', noChanges: false }],
    })
    expect(w.lines).toEqual(['£500 ordered (£200 more than the week before)', '1 appointment logged', '50% of kits needed no change', 'Nothing thrown away'])
  })
})

describe('navigation', () => {
  it('every role has at most 4 tabs (More included); only nurses get the floating Scan', () => {
    for (const r of ROLES) {
      const n = navFor(r)
      expect(n.items.length + 1).toBeLessThanOrEqual(4)
      expect(n.scan).toBe(r === 'nurse')
    }
  })

  it('every tab and every More entry points at a route that exists', () => {
    const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8')
    const routes = new Set([...app.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1]))
    const targets = new Set<string>()
    for (const r of ROLES) { navFor(r).items.forEach((i) => targets.add(i.to)); moreFor(r).forEach((m) => targets.add(m.to)) }
    targets.add('/scan')
    for (const t of targets) expect(routes.has(t), t).toBe(true)
  })

  it('routes from before v5 are all still there', () => {
    const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8')
    for (const r of ['/', '/scan', '/tomorrow', '/owner', '/request', '/my-requests', '/requests', '/requests/:id', '/approve', '/low', '/spend', '/invoices', '/desk', '/command', '/orders', '/shopping', '/po/:id', '/goods-in', '/finance', '/stocktake', '/move', '/expiry', '/implants', '/emergency', '/locations', '/catalogue', '/audit', '/settings', '/more', '/test-labels', '/install', '/levels', '/levels/start', '/today', '/shelves', '/shelves/:id/check', '/settings/kits']) {
      expect(app.includes(`<Route path="${r}"`), r).toBe(true)
    }
  })
})

describe('pack pictures', () => {
  it('every product picture in the seed is a file we ship, and none is a supplier logo', () => {
    const images = V5_PRODUCTS.map((p) => p.image).filter((x): x is string => !!x)
    expect(images.length).toBeGreaterThan(0)
    for (const img of images) {
      const file = resolve(__dirname, '../../public', `.${img}`)
      expect(existsSync(file), img).toBe(true)
      expect(readFileSync(file, 'utf8')).toMatch(/illustration/)
    }
  })
})

let n = 0
describe('screens', () => {
  beforeEach(async () => {
    useDatabase(`v5rd-${n++}`)
    await seedDemo(true)
  })

  it('dentist: browse a discipline, tap two pictures, one button sends both', async () => {
    await setCurrentUser('u-dentist')
    wrap(<RequestPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Endodontic' }))
    const tiles = await screen.findAllByRole('button', { name: /^Add / })
    fireEvent.click(tiles[0]); fireEvent.click(tiles[1])
    const send = await screen.findByRole('button', { name: /Request 2 items/ })
    expect(send.className).toMatch(/\bxl\b/)
    const before = await db.requests.count()
    fireEvent.click(send)
    await waitFor(async () => expect(await db.requests.count()).toBe(before + 2))
    expect(await screen.findByText('Sent to the nurses')).toBeTruthy()
  })

  it('manager: approve every order under £250 in one tap', async () => {
    await setCurrentUser('u-pm')
    for (const s of ['site-n', 'site-s']) await evaluateReorder(s)
    wrap(<Approve />)
    const bar = await screen.findByRole('button', { name: /Approve all under £250/ }, { timeout: 4000 })
    expect(bar.textContent).toMatch(/\d+ orders · £[\d,]+/)
    const small = (await db.pos.toArray()).filter((p) => ['draft', 'pending_approval'].includes(p.status) && p.lines.length && p.totalPence <= 25000).map((p) => p.id)
    expect(small.length).toBeGreaterThan(1)
    fireEvent.click(bar)
    await waitFor(async () => {
      const after = await db.pos.bulkGet(small)
      expect(after.every((p) => p && !['draft', 'pending_approval'].includes(p.status))).toBe(true)
    }, { timeout: 6000 })
  })

  it('finance: pay every matched invoice in one tap', async () => {
    await setCurrentUser('u-fin')
    const invs = await db.invoices.toArray()
    for (const i of invs.slice(0, 2)) await db.invoices.put({ ...i, status: 'approved' })
    wrap(<InvoicesToPay />)
    const ready = (await db.invoices.toArray()).filter((i) => i.status === 'approved')
    const bar = await screen.findByRole('button', { name: new RegExp(`Pay ${ready.length} matched invoices`) })
    fireEvent.click(bar)
    await waitFor(async () => expect((await db.invoices.bulkGet(ready.map((i) => i.id))).every((i) => i?.status === 'paid')).toBe(true), { timeout: 6000 })
  })

  it('manager: orders on their way show as tracking cards', async () => {
    await setCurrentUser('u-pm')
    wrap(<TrackPage />)
    const cards = await screen.findAllByTestId('track-card')
    expect(cards.length).toBeGreaterThan(0)
    expect(cards[0].querySelector('[role="progressbar"]')).toBeTruthy()
  })

  it('owner: the week in four plain lines', () => {
    render(<WeekCard lines={['£500 ordered', '3 appointments logged', '80% of kits needed no change', 'Nothing thrown away']} />)
    expect(screen.getByTestId('week-card').querySelectorAll('li').length).toBe(4)
  })
})
