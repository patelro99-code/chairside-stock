// v4 milestone 1: start modes, data and settings.

import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import Dexie from 'dexie'
import { ChairsideDB, db, useDatabase } from '../lib/db'
import { seedDemo, seedEmptyPractice, HISTORY_PLAN, INSTALLERS } from '../lib/seed'
import { currentPrincipal, getSettings, setCurrentUser, PermissionError } from '../lib/repo'
import { choosePracticeSetup, getPracticeSetup } from '../lib/setup'
import { deriveLevels } from '../lib/stock'
import { ToastProvider } from '../components/ui'
import { Home } from '../simple/Home'

let n = 0
beforeEach(async () => {
  useDatabase(`v4start-${n++}`)
  await seedDemo(true)
})

describe('start modes and settings', () => {
  it('Riverside stays live; settings gain the v4 defaults', async () => {
    expect(await getPracticeSetup()).toMatchObject({ status: 'live' })
    expect(await getSettings()).toMatchObject({ levelPolicy: 'ask', autoSmallPct: 20, reviewPeriodDays: 7, defaultMin: 5, defaultMax: 10 })
    expect((await db.rules.toArray()).every((r) => r.source === 'practice')).toBe(true)
  })

  it('the empty demo practice has staff, catalogue and suppliers but no rooms or stock, and is not started', async () => {
    await seedEmptyPractice()
    expect(await db.users.count()).toBeGreaterThan(0)
    expect(await db.products.count()).toBeGreaterThan(30)
    expect(await db.suppliers.count()).toBeGreaterThan(10)
    expect((await db.locations.toArray()).map((l) => l.kind).sort()).toEqual(['practice', 'site', 'site'])
    expect(await db.movements.count()).toBe(0)
    expect(await db.rules.count()).toBe(0)
    expect((await getPracticeSetup()).status).toBe('not_started')
  })

  it('the empty demo practice opens on the start screen for a manager, and the choice persists and is audited', async () => {
    await seedEmptyPractice()
    await setCurrentUser('u-pm')
    render(<ToastProvider><MemoryRouter initialEntries={['/']}><Routes><Route path="/" element={<Home />} /><Route path="/install" element={<p>install hub</p>} /></Routes></MemoryRouter></ToastProvider>)
    expect(await screen.findByText('How would you like to start?')).toBeTruthy()
    expect(screen.getByText(/Book an install day/)).toBeTruthy()
    expect(screen.getByText(/Do it yourselves with the camera/)).toBeTruthy()
    fireEvent.click(screen.getByText(/Start now and set levels as you go/))
    expect(await screen.findByText('Minimum levels: who sets them?')).toBeTruthy()
    expect(screen.queryByText('Our installers')).toBeNull() // only offered with an install day
    fireEvent.click(screen.getByText('Let the app learn them'))
    await waitFor(async () => expect(await getPracticeSetup()).toMatchObject({ mode: 'as_you_go', levelsAtStart: 'learn', status: 'live' }))
    const a = (await db.audit.toArray()).find((e) => e.action === 'setup_chosen')!
    expect(a.detail).toContain('mode=as_you_go')
    // changeable later
    await choosePracticeSetup({ levelsAtStart: 'practice' })
    expect(await getPracticeSetup()).toMatchObject({ mode: 'as_you_go', levelsAtStart: 'practice', status: 'live' })
  })

  it('an install day choice creates a grant for the installers and a planned session', async () => {
    await seedEmptyPractice()
    await setCurrentUser('u-pm')
    render(<ToastProvider><MemoryRouter initialEntries={['/']}><Routes><Route path="/" element={<Home />} /><Route path="/install" element={<p>install hub</p>} /></Routes></MemoryRouter></ToastProvider>)
    fireEvent.click(await screen.findByText(/Book an install day/))
    fireEvent.click(await screen.findByText('Our installers'))
    expect(await screen.findByText('install hub')).toBeTruthy()
    expect(await getPracticeSetup()).toMatchObject({ mode: 'install_assisted', levelsAtStart: 'installers', status: 'in_progress' })
    const [g] = await db.installGrants.toArray()
    expect(g.installerIds.sort()).toEqual(INSTALLERS.map((i) => i.id).sort())
    expect(Date.parse(g.expiresAt) - Date.parse(g.startsAt)).toBe(7 * 86400000)
    expect((await db.installSessions.toArray())[0]).toMatchObject({ mode: 'assisted', status: 'planned' })
  })

  it('nurses cannot choose how the practice starts, and an installer is not a practice user', async () => {
    await setCurrentUser('u-nurse')
    await expect(choosePracticeSetup({ mode: 'as_you_go' })).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('inst-robin')
    expect((await currentPrincipal())?.kind).toBe('installer')
    await expect(choosePracticeSetup({ mode: 'as_you_go' })).rejects.toBeInstanceOf(PermissionError)
  })
})

describe('demo history', () => {
  it('adds 90 days of counts and scanned uses for about 20 products, without changing today’s levels', async () => {
    const all = await db.movements.toArray()
    const hist = all.filter((m) => m.id.startsWith('h-'))
    const v3 = all.filter((m) => !m.id.startsWith('h-'))
    expect(HISTORY_PLAN.length).toBe(20)
    expect(new Set(hist.map((m) => m.productId)).size).toBe(20)
    expect(hist.some((m) => m.type === 'use')).toBe(true)
    expect(hist.filter((m) => m.type === 'count').length).toBeGreaterThan(200)
    const firstV3Count = v3.filter((m) => m.type === 'count').map((m) => m.at).sort()[0]
    expect(hist.every((m) => m.at < firstV3Count)).toBe(true)
    const days = (Date.now() - Date.parse(hist.map((m) => m.at).sort()[0])) / 86400000
    expect(days).toBeGreaterThan(90)
    const withHistory = deriveLevels(all), without = deriveLevels(v3)
    for (const [k, q] of without) expect(withHistory.get(k)).toBe(q)
    for (const [k, q] of withHistory) if (!without.has(k)) expect(q).toBe(0)
  })

  it('is the same on every device (seeded random)', async () => {
    const a = (await db.movements.toArray()).filter((m) => m.id.startsWith('h-')).map((m) => `${m.id}:${m.type}:${m.qty}`).sort()
    useDatabase(`v4start-again-${n++}`)
    await seedDemo(true)
    const b = (await db.movements.toArray()).filter((m) => m.id.startsWith('h-')).map((m) => `${m.id}:${m.type}:${m.qty}`).sort()
    expect(b).toEqual(a)
  })
})

describe('database upgrade', () => {
  it('a database created at the v3 version (5) opens at version 6 with its data intact', async () => {
    const name = `upgrade5-${Date.now()}`
    // Build a real v3 database: today's schema minus the v6 stores.
    const old = new Dexie(name)
    const stores = new ChairsideDB(`${name}-probe`)
    const v5Schema: Record<string, string> = {}
    for (const t of stores.tables) if (!['practiceSetup', 'installerUsers', 'installGrants', 'installSessions', 'capturePhotos', 'detections', 'productReferences', 'levelSuggestions', 'visionUsage', 'demandEstimates'].includes(t.name)) {
      v5Schema[t.name] = [t.schema.primKey.src, ...t.schema.indexes.map((i) => i.src)].join(', ')
    }
    old.version(5).stores(v5Schema)
    await old.open()
    await old.table('rules').put({ id: 'r-old', locationId: 'L', productId: 'P', min: 2, max: 6 })
    await old.table('stocktakes').put({ id: 'st-old', locationId: 'L', groupId: 'g', lines: 3, seconds: 40, userId: 'u', at: '2026-12-01' })
    await old.table('outbox').add({ table: 'stock_level_rules', op: 'upsert', row: { id: 'r-old' }, at: '2026-12-01' })
    old.close()
    const upgraded = new ChairsideDB(name)
    await upgraded.open()
    expect(upgraded.verno).toBe(8) // v6: Dexie version 8 (forced by the v6 command; see docs/v6-branded-catalogue.md). v5 made it 7.
    expect(await upgraded.rules.get('r-old')).toMatchObject({ min: 2, max: 6 })
    expect(await upgraded.stocktakes.get('st-old')).toMatchObject({ seconds: 40 })
    expect(await upgraded.outbox.count()).toBe(1)
    expect(await upgraded.practiceSetup.count()).toBe(0)
    expect(await upgraded.levelSuggestions.count()).toBe(0)
    upgraded.close()
    // a pre-v4 practice with no setup row counts as live, so nobody is sent to the start screen
    await db.practiceSetup.clear()
    expect((await getPracticeSetup()).status).toBe('live')
  })
})
