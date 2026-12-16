// v5 milestone 3: backflushing on Done, the end check, traceable scans, undo, and the two-tap no-change appointment.

import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import {
  EndCheckError, PermissionError, recordMovement, finishEndCheck, markAppointmentDone, scanForAppointment, setCurrentUser, undoAppointmentDone, ScanLineError,
} from '../lib/repo'
import { planDeduction, returnPlan } from '../lib/backflush'
import { deriveLevels } from '../lib/stock'
import { appointmentEffort } from '../lib/pilot'
import { templateFor, lineProducts } from '../lib/kits'
import { ToastProvider } from '../components/ui'
import { TodayFeed } from '../simple/Today'
import type { Batch, KitTemplate, Location, Movement, Product } from '../lib/types'

// ---------- pure ----------

const L = (id: string, parentId: string | null, kind: Location['kind'], extra: Partial<Location> = {}): Location => ({ id, practiceId: 'x', parentId, kind, name: id, code: id.toUpperCase(), ...extra })
const locations: Location[] = [
  L('p', null, 'practice'), L('s1', 'p', 'site'),
  L('r1', 's1', 'room'), L('c1', 'r1', 'cupboard'), L('tu', 'c1', 'shelf', { topUp: true }),
  L('r2', 's1', 'room'), L('c2', 'r2', 'cupboard'),
  L('st', 's1', 'room', { store: true }), L('st1', 'st', 'shelf'),
]
const products: Pick<Product, 'id' | 'name' | 'category' | 'usageMode'>[] = [
  { id: 'cmp', name: 'Composite compule A2', category: 'consumable', usageMode: 'kit' },
  { id: 'glv', name: 'Nitrile gloves M', category: 'consumable', usageMode: 'top_up' },
  { id: 'imp', name: 'Test implant 4.0', category: 'implant' },
  { id: 'drl', name: 'Surgical drill kit', category: 'instrument' },
]
const kit: KitTemplate = {
  id: 'k', practiceId: 'x', treatment: 'Filling', discipline: 'restorative', version: 1, lines: [
    { match: 'composite compule', perCase: 3, mode: 'deduct' },
    { match: 'nitrile gloves', perCase: 2, mode: 'deduct' },
    { match: 'test implant', perCase: 1, mode: 'scan' },
    { match: 'surgical drill kit', perCase: 1, mode: 'check' },
  ],
}
let mid = 0
const count = (loc: string, productId: string, qty: number, batchId?: string): Movement =>
  ({ id: `m${mid++}`, practiceId: 'x', locationId: loc, productId, batchId, type: 'count', qty, userId: 'u', at: '2026-01-01T00:00:00Z' })
const batch = (id: string, expiry: string, extra: Partial<Batch> = {}): Batch => ({ id, productId: 'cmp', lot: id, expiry, quarantined: false, ...extra })
const today = new Date('2026-06-01T09:00:00Z')
const appt = { siteId: 's1', roomId: 'r1' }

describe('planDeduction (pure)', () => {
  it('takes from the surgery first, then the store, first-expiry-first, never expired or recalled', () => {
    const batches = [batch('old', '2026-05-01'), batch('soon', '2026-07-01'), batch('late', '2027-01-01'), batch('rec', '2026-06-15', { recalled: true }), batch('st', '2026-06-10')]
    const movements = [count('c1', 'cmp', 5, 'old'), count('c1', 'cmp', 1, 'late'), count('c1', 'cmp', 1, 'soon'), count('c1', 'cmp', 4, 'rec'), count('st1', 'cmp', 5, 'st')]
    const plan = planDeduction(appt, kit, { movements, batches, products }, locations, today)
    expect(plan.moves.map((m) => [m.locationId, m.batchId, m.qty])).toEqual([['c1', 'soon', 1], ['c1', 'late', 1], ['st1', 'st', 1]])
    expect(plan.shortfalls).toEqual([])
  })

  it('a short surgery and store report a shortfall and never plan more than exists', () => {
    const plan = planDeduction(appt, kit, { movements: [count('c1', 'cmp', 1), count('c2', 'cmp', 9)], batches: [], products }, locations, today)
    expect(plan.moves.map((m) => [m.locationId, m.qty])).toEqual([['c1', 1]]) // another surgery's stock is not this one's
    expect(plan.shortfalls).toEqual([{ match: 'composite compule', label: 'composite compule', productIds: ['cmp'], needed: 3, short: 2 }])
  })

  it('A9: top-up items, instruments and traceable items are never deducted from a kit', () => {
    const movements = [count('c1', 'cmp', 9), count('tu', 'glv', 50), count('c1', 'glv', 50), count('c1', 'imp', 3), count('c1', 'drl', 1)]
    const plan = planDeduction(appt, kit, { movements, batches: [], products }, locations, today)
    expect(plan.moves.every((m) => m.productId === 'cmp')).toBe(true)
    expect(plan.skipped).toEqual([{ match: 'nitrile gloves', reason: 'Top-up items are counted at the weekly shelf check, not per patient' }])
    expect(plan.scanLines.map((l) => l.match)).toEqual(['test implant'])
    expect(plan.checkLines.map((l) => l.match)).toEqual(['surgical drill kit'])
  })

  it('"not used" goes back where the kit took it from, capped at what the kit took', () => {
    const r = returnPlan([{ locationId: 'c1', productId: 'cmp', batchId: 'a', qty: -2 }, { locationId: 'st1', productId: 'cmp', qty: -1 }], 'cmp', 5)
    expect(r.moves).toEqual([{ locationId: 'st1', batchId: undefined, qty: 1 }, { locationId: 'c1', batchId: 'a', qty: 2 }])
    expect(r.unreturned).toBe(2)
  })

  it('pilot effort: median seconds and taps per discipline, undone logs ignored', () => {
    const now = Date.parse('2026-06-01T12:00:00Z')
    const log = (i: number, discipline: string, taps: number, seconds: number, extra = {}) => ({ id: `l${i}`, appointmentId: `a${i}`, siteId: 's', treatment: 't', discipline: discipline as 'endodontic', kind: 'end_check' as const, at: '2026-05-30T10:00:00Z', by: 'u', taps, seconds, outcome: taps === 2 ? 'no_changes' as const : 'changes' as const, ...extra })
    const rows = appointmentEffort([log(1, 'endodontic', 2, 4), log(2, 'endodontic', 2, 6), log(3, 'endodontic', 5, 20), log(4, 'restorative', 2, 3), log(5, 'restorative', 9, 99, { undoneAt: '2026-05-30T11:00:00Z' })], now)
    expect(rows).toEqual([
      { discipline: 'endodontic', appointments: 3, medianSeconds: 6, medianTaps: 2, noChangeShare: 0.67 },
      { discipline: 'restorative', appointments: 1, medianSeconds: 3, medianTaps: 2, noChangeShare: 1 },
    ])
  })
})

// ---------- seeded practice ----------

let n = 0
beforeEach(async () => {
  useDatabase(`v5bf-${n++}`)
  await seedDemo(true)
  await setCurrentUser('u-nurse')
})

const levels = async () => deriveLevels(await db.movements.toArray())
const total = (lv: Map<string, number>, productIds: string[]) => [...lv].filter(([k]) => productIds.includes(k.split('|')[1])).reduce((s, [, q]) => s + q, 0)

describe('Done and the end check (seeded)', () => {
  it('done deducts the kit once; a second done deducts nothing', async () => {
    const before = (await db.movements.count())
    const a = (await db.appointments.get('v5-n-t1'))!
    const first = await markAppointmentDone(a.id, a.version)
    expect(first.already).toBe(false)
    expect(first.moves.length).toBeGreaterThan(0)
    expect(first.moves.every((m) => m.source === 'kit' && m.appointmentId === a.id && m.type === 'use' && m.qty < 0)).toBe(true)
    const second = await markAppointmentDone(a.id, a.version)
    expect(second.already).toBe(true)
    expect(await db.movements.count()).toBe(before + first.moves.length)
    expect((await db.appointments.get(a.id))!.status).toBe('done')
    const outbox = await db.outbox.toArray()
    expect(outbox.filter((o) => o.table === 'movements' && String(o.row.id).startsWith(`kit:${a.id}:`)).length).toBe(first.moves.length)
    expect((await db.audit.toArray()).filter((x) => x.action === 'appointment_done' && x.entityId === a.id)).toHaveLength(1)
  })

  it('never goes negative: a short kit item becomes a recount to-do', async () => {
    const a = (await db.appointments.get('v5-n-t2'))! // molar root canal, surgery 2
    const kit = templateFor(await db.kitTemplates.toArray(), a.treatment)!
    const sealer = lineProducts(kit.lines.find((l) => l.match.includes('sealer'))!, await db.products.toArray()).map((p) => p.id)
    // empty every place the sealer is kept at Northgate
    const lv = await levels()
    for (const [k, q] of lv) { const [loc, pid, bid] = k.split('|'); if (sealer.includes(pid) && q > 0) await db.movements.add({ id: `zero-${k}`, practiceId: 'p', locationId: loc, productId: pid, batchId: bid || undefined, type: 'count', qty: 0, userId: 'u', at: new Date().toISOString() }) }
    const r = await markAppointmentDone(a.id)
    expect(r.plan!.shortfalls.map((s) => s.match)).toContain(kit.lines.find((l) => l.match.includes('sealer'))!.match)
    for (const [, q] of await levels()) expect(q).toBeGreaterThanOrEqual(0)
    expect((await db.notifications.toArray()).some((x) => x.kind === 'recount' && /Recount/.test(x.text))).toBe(true)
  })

  it('"No changes" writes no movement; extra and not-used write only the differences', async () => {
    const a = (await db.appointments.get('v5-n-t1'))!
    const done = await markAppointmentDone(a.id)
    const after = await db.movements.count()
    const { log, moves } = await finishEndCheck(a.id, { seconds: 4.2, taps: 2 })
    expect(moves).toEqual([])
    expect(await db.movements.count()).toBe(after)
    expect(log).toMatchObject({ outcome: 'no_changes', taps: 2, seconds: 4, discipline: 'restorative' })
    await expect(finishEndCheck(a.id)).rejects.toBeInstanceOf(EndCheckError) // logged once

    const b = (await db.appointments.get('v5-n-t4'))! // simple extraction
    const d2 = await markAppointmentDone(b.id)
    const m1 = d2.moves[0]
    const m2 = d2.moves.find((m) => m.productId !== m1.productId)!
    const before = await levels()
    const r = await finishEndCheck(b.id, { deltas: [{ match: 'x', productId: m1.productId, delta: 1 }, { match: 'y', productId: m2.productId, delta: m2.qty }] })
    expect(r.log.outcome).toBe('changes')
    expect(r.moves.map((m) => [m.type, m.productId, m.qty, m.source])).toEqual([['use', m1.productId, -1, 'end_check'], ['adjust', m2.productId, -m2.qty, 'end_check']])
    const lv = await levels()
    expect(total(lv, [m1.productId]) - total(before, [m1.productId])).toBe(-1)
    expect(total(lv, [m2.productId]) - total(before, [m2.productId])).toBe(-m2.qty)
    expect(done.moves.length).toBeGreaterThan(0)
  })

  it('top-up items cannot be logged per patient, even as an extra', async () => {
    const a = (await db.appointments.get('v5-n-t1'))!
    await markAppointmentDone(a.id)
    const gloves = (await db.products.toArray()).find((p) => p.usageMode === 'top_up')!
    await expect(finishEndCheck(a.id, { extras: [{ productId: gloves.id, qty: 1 }] })).rejects.toThrow(/top-up item/)
    const kitMoves = (await db.movements.toArray()).filter((m) => m.appointmentId === a.id)
    const modes = new Map((await db.products.toArray()).map((p) => [p.id, p.usageMode]))
    expect(kitMoves.every((m) => modes.get(m.productId) !== 'top_up')).toBe(true)
  })

  it('an implant placement cannot finish without its scans or "Not used today"', async () => {
    const a = (await db.appointments.get('v5-n-t3'))!
    const r = await markAppointmentDone(a.id)
    expect(r.plan!.scanLines.map((l) => l.match)).toEqual(['implant', 'healing abutment', 'collagen membrane'])
    const cat = new Map((await db.products.toArray()).map((p) => [p.id, p.category]))
    expect(r.moves.every((m) => !['implant', 'component', 'biomaterial'].includes(cat.get(m.productId)!))).toBe(true) // A9: never without a scan
    await expect(finishEndCheck(a.id)).rejects.toThrow(/Scan the implant/)
    await expect(finishEndCheck(a.id, { traceable: [{ match: 'implant', outcome: 'scanned', implantId: 'nope' }, { match: 'healing abutment', outcome: 'not_used' }, { match: 'collagen membrane', outcome: 'not_used' }] }))
      .rejects.toThrow(/not recorded for this appointment/)

    // scan a real implant lot from the seeded stock, through recordImplant
    const [products, batches] = await Promise.all([db.products.toArray(), db.batches.toArray()])
    const kit = templateFor(await db.kitTemplates.toArray(), a.treatment)!
    const implantIds = lineProducts(kit.lines.find((l) => l.match === 'implant')!, products).map((p) => p.id)
    const lv = await levels()
    const site = new Set((await db.locations.toArray()).filter((l) => l.code.startsWith('N')).map((l) => l.id))
    const [key] = [...lv].find(([k, q]) => q > 0 && implantIds.includes(k.split('|')[1]) && site.has(k.split('|')[0]) && batches.some((b) => b.id === k.split('|')[2] && !b.recalled && !b.quarantined && (!b.expiry || b.expiry > '2027'))) ?? []
    expect(key).toBeTruthy()
    const [, pid, bid] = key!.split('|')
    await expect(scanForAppointment(a.id, 'implant', products.find((p) => p.usageMode === 'top_up')!.id)).rejects.toBeInstanceOf(ScanLineError)
    const s = await scanForAppointment(a.id, 'implant', pid, bid, { acceptWarnings: true })
    expect(s.record?.caseRef).toBe('APT-V5NT3')
    const use = (await db.movements.toArray()).find((m) => m.appointmentId === a.id && m.source === 'scan')!
    expect(use).toMatchObject({ productId: pid, batchId: bid, qty: -1, type: 'use' })
    const done = await finishEndCheck(a.id, { traceable: [{ match: 'implant', outcome: 'scanned', implantId: s.record!.id }, { match: 'healing abutment', outcome: 'not_used' }, { match: 'collagen membrane', outcome: 'not_used' }] })
    expect(done.log.traceable).toHaveLength(3)
  })

  it('a recalled lot is refused in plain English', async () => {
    const a = (await db.appointments.get('v5-n-t3'))!
    await markAppointmentDone(a.id)
    const kit = templateFor(await db.kitTemplates.toArray(), a.treatment)!
    const p = lineProducts(kit.lines.find((l) => l.match === 'implant')!, await db.products.toArray())[0]
    await db.batches.put({ id: 'b-recalled', productId: p.id, lot: 'RC1', expiry: '2029-01-01', quarantined: false, recalled: true, recallRef: 'FSN-1' })
    await expect(scanForAppointment(a.id, 'implant', p.id, 'b-recalled')).rejects.toThrow(/recalled/)
  })

  it('undo done reverses the kit movements and is audited; nurses cannot, and not after 24 hours', async () => {
    const a = (await db.appointments.get('v5-n-t1'))!
    const before = await levels()
    const done = await markAppointmentDone(a.id)
    await finishEndCheck(a.id, { deltas: [{ match: 'x', productId: done.moves[0].productId, delta: 1 }] })
    await expect(undoAppointmentDone(a.id)).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('u-pm')
    await expect(undoAppointmentDone(a.id, { now: new Date(Date.now() + 25 * 3600000) })).rejects.toThrow(/24 hours/)
    const back = await undoAppointmentDone(a.id, { reason: 'Wrong patient' })
    expect(back.status).toBe('booked')
    const after = await levels()
    for (const [k, q] of before) expect(after.get(k) ?? 0).toBe(q)
    expect((await db.audit.toArray()).find((x) => x.action === 'appointment_undo_done')?.detail).toMatch(/Wrong patient/)
    expect((await db.appointmentLogs.where('appointmentId').equals(a.id).toArray()).every((l) => l.undoneAt)).toBe(true)
    // and it can be done again, deducting once more
    await setCurrentUser('u-nurse')
    const again = await markAppointmentDone(a.id)
    expect(again.already).toBe(false)
  })

  it('a scanned use the records cannot cover lands at zero with a recount, never at -1 (the v4 as-you-go glitch)', async () => {
    const p = (await db.products.toArray()).find((x) => x.usageMode === 'kit')!
    const loc = 'site-n-surg1-c1'
    await recordMovement({ locationId: loc, productId: p.id, type: 'use', qty: -1, note: 'test' })
    const lv = await levels()
    expect(lv.get(`${loc}|${p.id}|`)).toBe(0)
    expect((await db.notifications.toArray()).some((x) => x.kind === 'recount')).toBe(true)
  })

  it('a stale version is refused (another phone changed it)', async () => {
    const a = (await db.appointments.get('v5-n-t5'))!
    await expect(markAppointmentDone(a.id, (a.version ?? 1) + 5)).rejects.toThrow(/another phone/)
  })
})

describe('Today (render)', () => {
  it('median taps for a no-change appointment is 2: Done, No changes', async () => {
    render(<ToastProvider><MemoryRouter><TodayFeed siteId="site-n" /></MemoryRouter></ToastProvider>)
    const cards = await screen.findAllByTestId('appt-card', {}, { timeout: 3000 })
    expect(cards.length).toBe(7) // the seven Northgate appointments today, in time order
    let taps = 0
    const tap = (el: HTMLElement) => { taps++; fireEvent.click(el) }
    const first = cards[0]
    expect(first.textContent).toMatch(/Composite filling \(posterior\)/)
    expect(first.textContent).toMatch(/Kit ready/)
    tap([...first.querySelectorAll('button')].find((b) => b.textContent === 'Done')!)
    const sheet = await screen.findByTestId('end-check', {}, { timeout: 3000 })
    expect(sheet.textContent).toMatch(/Anything extra or not used\?/)
    const main = await waitFor(() => { const b = sheet.querySelector('button.action-main') as HTMLButtonElement; expect(b.textContent).toBe('No changes'); return b })
    tap(main)
    await waitFor(async () => expect((await db.appointmentLogs.where('appointmentId').equals('v5-n-t1').toArray()).length).toBe(1))
    const [log] = await db.appointmentLogs.where('appointmentId').equals('v5-n-t1').toArray()
    expect(taps).toBe(2)
    expect(log).toMatchObject({ taps: 2, outcome: 'no_changes' })
    expect(appointmentEffort(await db.appointmentLogs.toArray()).find((r) => r.discipline === 'restorative')?.medianTaps).toBe(2)
    await waitFor(() => expect(screen.getAllByTestId('appt-card')[0].textContent).toMatch(/Logged/))
  })

  it('one extra item: Done, one more, Save changes', async () => {
    render(<ToastProvider><MemoryRouter><TodayFeed siteId="site-n" /></MemoryRouter></ToastProvider>)
    const [first] = await screen.findAllByTestId('appt-card', {}, { timeout: 3000 })
    fireEvent.click([...first.querySelectorAll('button')].find((b) => b.textContent === 'Done')!)
    const sheet = await screen.findByTestId('end-check', {}, { timeout: 3000 })
    const more = await waitFor(() => { const b = sheet.querySelector('button[aria-label^="One more"]') as HTMLButtonElement; expect(b).toBeTruthy(); return b })
    fireEvent.click(more)
    const main = sheet.querySelector('button.action-main') as HTMLButtonElement
    expect(main.textContent).toBe('Save changes')
    fireEvent.click(main)
    await waitFor(async () => expect((await db.appointmentLogs.where('appointmentId').equals('v5-n-t1').toArray())[0]).toMatchObject({ outcome: 'changes', taps: 3 }))
  })

  it('an implant placement blocks the main button until each traceable line is scanned or marked', async () => {
    render(<ToastProvider><MemoryRouter><TodayFeed siteId="site-n" /></MemoryRouter></ToastProvider>)
    const cards = await screen.findAllByTestId('appt-card', {}, { timeout: 3000 })
    const imp = cards.find((c) => c.getAttribute('data-appt') === 'v5-n-t3')!
    fireEvent.click([...imp.querySelectorAll('button')].find((b) => b.textContent === 'Done')!)
    const sheet = await screen.findByTestId('end-check', {}, { timeout: 3000 })
    const main = await waitFor(() => { const b = sheet.querySelector('button.action-main') as HTMLButtonElement; expect(b.textContent).toMatch(/Scan or mark 3 items first/); return b })
    expect(main.disabled).toBe(true)
    for (const b of [...sheet.querySelectorAll('button')].filter((x) => x.textContent === 'Not used today')) fireEvent.click(b)
    await waitFor(() => expect(main.textContent).toBe('No changes'))
  })
})
