// v5 milestone 5: readiness for every treatment with a kit, tonight's card, and the pick sheet by surgery and time.

import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { setCurrentUser } from '../lib/repo'
import { computeTreatmentReadiness, isoDay, pickSheet, surgicalReadiness, treatmentReadiness } from '../lib/readiness'
import { ToastProvider } from '../components/ui'
import { loadReadiness, TonightCard, TomorrowPage } from '../simple/Tomorrow'
import { db } from '../lib/db'
import type { Appointment, KitTemplate, Location, Movement, Product } from '../lib/types'

const L = (id: string, parentId: string | null, kind: Location['kind'], extra: Partial<Location> = {}): Location => ({ id, practiceId: 'x', parentId, kind, name: id, code: id, ...extra })
const locations = [L('p', null, 'practice'), L('s', 'p', 'site'), L('r', 's', 'room', { name: 'Surgery 1' }), L('c', 'r', 'cupboard', { name: 'Cupboard' }), L('tu', 'c', 'shelf', { topUp: true }), L('st', 's', 'room', { store: true, name: 'Store' })]
const products: Pick<Product, 'id' | 'name' | 'archived' | 'category' | 'usageMode'>[] = [
  { id: 'cmp', name: 'Composite compule', category: 'consumable', usageMode: 'kit' },
  { id: 'glv', name: 'Nitrile gloves', category: 'consumable', usageMode: 'top_up' },
  { id: 'imp', name: 'Fixture implant 4.0', category: 'implant' },
  { id: 'mot', name: 'Endo motor', category: 'instrument' },
]
const templates: KitTemplate[] = [{
  id: 'k', practiceId: 'x', treatment: 'Filling', discipline: 'restorative', version: 1, lines: [
    { match: 'composite compule', perCase: 2, mode: 'deduct' }, { match: 'nitrile gloves', perCase: 2, mode: 'deduct' },
    { match: 'implant', perCase: 1, mode: 'scan', category: 'implant' }, { match: 'endo motor', perCase: 1, mode: 'check', label: 'Endo motor, charged' },
  ],
}]
const day = isoDay(1)
const appt = (id: string, time: string): Appointment => ({ id, siteId: 's', date: day, treatment: 'Filling', roomId: 'r', time })
let mid = 0
const count = (loc: string, productId: string, qty: number): Movement => ({ id: `m${mid++}`, practiceId: 'x', locationId: loc, productId, type: 'count', qty, userId: 'u', at: '2026-01-01T00:00:00Z' })

describe('readiness for every treatment (pure)', () => {
  it('kit items and traceable items are counted; top-up items never; instruments are listed, never counted', () => {
    const r = computeTreatmentReadiness({ siteId: 's', date: day, appointments: [appt('b', '11:00'), appt('a', '09:00')], products, batches: [], locations, templates,
      movements: [count('c', 'cmp', 3), count('tu', 'cmp', 50), count('c', 'imp', 2)] })
    expect(r.shortfalls.map((s) => [s.match, s.needed, s.short])).toEqual([['composite compule', 4, 1]]) // the 50 on the top-up shelf don't count
    expect(r.shortfalls.some((s) => s.match === 'nitrile gloves')).toBe(false)
    expect(r.checks).toEqual([{ appointmentId: 'b', treatment: 'Filling', label: 'Endo motor, charged' }, { appointmentId: 'a', treatment: 'Filling', label: 'Endo motor, charged' }])
    const sheet = pickSheet(r, templates, products, locations)
    expect(sheet).toHaveLength(1)
    expect(sheet[0].room).toBe('Surgery 1')
    expect(sheet[0].appts.map((a) => a.time)).toEqual(['09:00', '11:00'])
    expect(sheet[0].appts[0].lines.map((l) => [l.kind, l.label, l.qty, l.short])).toEqual([
      ['item', 'Composite compule', 2, true], ['item', 'nitrile gloves', 2, false], ['scan', 'Fixture implant 4.0', 1, false], ['check', 'Endo motor, charged', 1, false],
    ])
  })
})

let n = 0
beforeEach(async () => {
  useDatabase(`v5rd-${n++}`)
  await seedDemo(true)
  await setCurrentUser('u-nurse')
})

describe('readiness (seeded)', () => {
  it('Northgate tomorrow: twelve appointments across disciplines, short a healing abutment and two sealer capsules', async () => {
    const r = await treatmentReadiness('site-n', isoDay(1))
    expect(r.appointments).toHaveLength(12)
    expect(r.shortfalls.map((s) => [s.match, s.short])).toEqual([['healing abutment', 1], ['root canal sealer capsule', 2]])
    const v3 = await surgicalReadiness('site-n', isoDay(1)) // the v3 wrapper still sees surgery only
    expect(v3.byTreatment).toEqual({ 'Implant placement': 4, 'Surgical extraction': 1 })
  })

  it('the card offers the spare at Southbank and names the low top-up shelves', async () => {
    const v = await loadReadiness('site-n')
    expect(v.spare).toContain('Southbank has 5 spare root canal sealer capsules')
    expect(v.shelvesLow).toBe(2)
    expect(v.sheet.map((r) => r.room)).toEqual(expect.arrayContaining(['Surgery 1', 'Surgery 2']))
  })

  it("tonight's card: nothing before 4 pm; the red card after; all set in mint when nothing is short", async () => {
    const short = await loadReadiness('site-n')
    const afternoon = new Date(); afternoon.setHours(15, 0, 0, 0)
    const evening = new Date(); evening.setHours(17, 0, 0, 0)
    const { container, unmount } = render(<ToastProvider><MemoryRouter><TonightCard view={short} role="nurse" now={afternoon} /></MemoryRouter></ToastProvider>)
    expect(container.textContent).toBe('')
    unmount()
    render(<ToastProvider><MemoryRouter><TonightCard view={short} role="manager" now={evening} /></MemoryRouter></ToastProvider>)
    const red = await screen.findByTestId('readiness-card')
    expect(red.textContent).toMatch(/short 1 healing abutment and 2 root canal sealer capsules/)
    expect(red.textContent).toMatch(/Southbank has 5 spare/)
    expect(red.textContent).toMatch(/2 top-up shelves are below half/)
    expect([...red.querySelectorAll('button.xl.primary')].map((b) => b.textContent)).toEqual(['Order now, fastest'])

    const fine = await loadReadiness('site-s')
    expect(fine.r.shortfalls).toEqual([])
    render(<ToastProvider><MemoryRouter><TonightCard view={fine} role="nurse" now={evening} /></MemoryRouter></ToastProvider>)
    expect((await screen.findByTestId('tonight-card')).textContent).toMatch(/Tomorrow is all set/)
  })

  it('the pick sheet groups by surgery, then time', async () => {
    render(<ToastProvider><MemoryRouter><TomorrowPage /></MemoryRouter></ToastProvider>)
    const rooms = await screen.findAllByTestId('sheet-room', {}, { timeout: 3000 })
    expect(rooms.length).toBeGreaterThanOrEqual(2)
    const s1 = rooms.find((r) => r.querySelector('h2')?.textContent === 'Surgery 1')!
    const times = [...s1.querySelectorAll('.appt-time')].map((p) => p.textContent!.slice(0, 5))
    expect(times).toEqual([...times].sort())
    expect(s1.textContent).toMatch(/Molar root canal/)
    expect(await db.appointments.count()).toBeGreaterThan(20)
  })
})
