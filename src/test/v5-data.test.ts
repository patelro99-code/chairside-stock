// v5 milestone 2: data for the five disciplines. Usage modes, kit templates, the appointment flow, Dexie 7 and seed 8.

import { beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import 'fake-indexeddb/auto'
import { ChairsideDB, db, useDatabase } from '../lib/db'
import { seedDemo, SEED_VERSION } from '../lib/seed'
import { KIT_BY_TREATMENT, isSurgical, lineModeFor, resolveKits, resolveTemplates, standardKitTemplates, usageModeOf, STANDARD_KITS } from '../lib/kits'
import { APPOINTMENT_FLOW, assertTransition, TransitionError, apptStatus } from '../lib/machine'
import { ConflictError, PermissionError, resetKitTemplate, saveKitTemplate, setAppointmentStatus, setCurrentUser, TABLE_NAMES } from '../lib/repo'
import { SYNCED_TABLES } from '../lib/sync'
import type { Category, Discipline } from '../lib/types'

let n = 0
beforeEach(async () => { useDatabase(`v5d-${n++}`); await seedDemo(true) })

describe('usage modes', () => {
  it('default from category: implants, components, biomaterials, medicines and emergency drugs are traceable; instruments are instruments; consumables are kit items', () => {
    const by = (category: Category) => usageModeOf({ category })
    expect(['implant', 'component', 'biomaterial', 'medicine', 'emergency_drug'].map((c) => by(c as Category))).toEqual(Array(5).fill('traceable'))
    expect(by('instrument')).toBe('instrument')
    expect(by('consumable')).toBe('kit')
    expect(usageModeOf({ category: 'consumable', usageMode: 'top_up' })).toBe('top_up')
    expect(usageModeOf({ category: 'medicine', usageMode: 'kit' })).toBe('kit') // local anaesthetic is a kit item by choice
    expect([lineModeFor('kit'), lineModeFor('traceable'), lineModeFor('instrument'), lineModeFor('top_up')]).toEqual(['deduct', 'scan', 'check', undefined])
  })

  it('the seeded top-up items are marked so, and nothing else is', async () => {
    const tu = (await db.products.toArray()).filter((p) => usageModeOf(p) === 'top_up').map((p) => p.name).sort()
    expect(tu).toContain('Nitrile exam gloves M')
    expect(tu).toContain('Saliva ejectors')
    expect(tu).not.toContain('Universal composite A2')
  })
})

describe('kit templates', () => {
  it('every seeded kit line resolves to a product, and its mode follows the product', async () => {
    const products = await db.products.toArray()
    const templates = await db.kitTemplates.toArray()
    expect(templates.map((t) => t.treatment).sort()).toEqual(STANDARD_KITS.map((k) => k.treatment).sort())
    expect(new Set(templates.map((t) => t.discipline))).toEqual(new Set<Discipline>(['restorative', 'endodontic', 'prosthodontic', 'periodontal', 'oral_surgery']))
    const r = resolveTemplates(templates, products)
    expect(r.unmatched).toEqual([])
    for (const t of templates) for (const l of t.lines) {
      const ids = r.products.get(`${l.match.toLowerCase()}${l.category ? `#${l.category}` : ''}`)!
      const modes = new Set(ids.map((id) => lineModeFor(usageModeOf(products.find((p) => p.id === id)!))))
      expect(modes.has(l.mode), `${t.treatment}: ${l.match}`).toBe(true)
      expect(modes.has(undefined), `${t.treatment}: ${l.match} matches a top-up item`).toBe(false)
    }
    const implant = templates.find((t) => t.treatment === 'Implant placement')!
    expect(implant.lines.filter((l) => l.mode === 'scan').map((l) => l.label)).toEqual(['Scan the implant', 'Scan the healing abutment', 'Scan the membrane'])
    expect(implant.lines.find((l) => l.mode === 'check')?.match).toBe('surgical drill kit')
  })

  it('a kit line that matches nothing is reported, not silently dropped', async () => {
    const products = await db.products.toArray()
    const t = (await db.kitTemplates.toArray())[0]
    const r = resolveTemplates([{ ...t, lines: [...t.lines, { match: 'piezo tip', perCase: 1, mode: 'deduct' }] }], products)
    expect(r.unmatched).toEqual([{ treatment: t.treatment, match: 'piezo tip' }])
    expect(standardKitTemplates([], 'p').unmatched.length).toBeGreaterThan(0)
  })

  it('v3 kits are kept: KIT_BY_TREATMENT, isSurgical and resolveKits still work', async () => {
    expect(Object.keys(KIT_BY_TREATMENT)).toEqual(['Implant placement', 'Surgical extraction', 'Bone graft'])
    expect(isSurgical('Implant placement')).toBe(true)
    expect(isSurgical('Molar root canal')).toBe(false)
    expect(resolveKits(await db.products.toArray()).unmatched).toEqual([])
  })

  it('managers and dentists edit kits, nurses cannot; edits record who and when; reset brings back the standard kit', async () => {
    const t = (await db.kitTemplates.where('treatment').equals('Molar root canal').first())!
    await setCurrentUser('u-nurse')
    await expect(saveKitTemplate(t.id, t.lines, t.version)).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('u-dentist')
    const lines = t.lines.map((l) => (l.match === 'paper point cell' ? { ...l, perCase: 3 } : l))
    const edited = await saveKitTemplate(t.id, lines, t.version)
    expect(edited).toMatchObject({ editedBy: 'u-dentist', version: t.version + 1 })
    expect(edited.lines.find((l) => l.match === 'paper point cell')!.perCase).toBe(3)
    await expect(saveKitTemplate(t.id, lines, t.version)).rejects.toBeInstanceOf(ConflictError)
    await setCurrentUser('u-pm')
    const reset = await resetKitTemplate(t.id)
    expect(reset.editedBy).toBeUndefined()
    expect(reset.lines.find((l) => l.match === 'paper point cell')!.perCase).toBe(2)
    expect((await db.audit.orderBy('seq').toArray()).filter((a) => a.entityId === t.id).map((a) => a.action)).toEqual(['kit_edited', 'kit_reset'])
    expect((await db.outbox.toArray()).some((o) => o.table === 'kit_templates')).toBe(true)
  })
})

describe('appointment flow', () => {
  it('refuses illegal moves', () => {
    expect(() => assertTransition(APPOINTMENT_FLOW, 'booked', 'in_chair')).not.toThrow()
    expect(() => assertTransition(APPOINTMENT_FLOW, 'in_chair', 'done')).not.toThrow()
    expect(() => assertTransition(APPOINTMENT_FLOW, 'cancelled', 'done')).toThrow(TransitionError)
    expect(() => assertTransition(APPOINTMENT_FLOW, 'no_show', 'in_chair')).toThrow(TransitionError)
    expect(() => assertTransition(APPOINTMENT_FLOW, 'in_chair', 'cancelled')).toThrow(TransitionError)
    expect(() => assertTransition(APPOINTMENT_FLOW, 'done', 'in_chair')).toThrow(TransitionError)
    expect(apptStatus({})).toBe('booked')
  })

  it('status changes are written through the flow, audited and synced', async () => {
    await setCurrentUser('u-nurse')
    const a = await setAppointmentStatus('v5-n-t1', 'in_chair', 1)
    expect(a).toMatchObject({ status: 'in_chair', version: 2 })
    await expect(setAppointmentStatus('v5-n-t1', 'cancelled')).rejects.toBeInstanceOf(TransitionError)
    await expect(setAppointmentStatus('v5-n-t2', 'in_chair', 7)).rejects.toBeInstanceOf(ConflictError)
    expect((await db.outbox.toArray()).some((o) => o.table === 'appointments' && o.row.id === 'v5-n-t1')).toBe(true)
  })
})

describe('seed 8 and Dexie 7', () => {
  it('seed 8 adds data with new ids only: a1 to a7 are as they were, and each surgery has a top-up shelf', async () => {
    expect(SEED_VERSION).toBe(10) // v8: seed 10 (scoped supplier staff; see docs/v8-supplier-order-portal.md)
    const old = await db.appointments.where('id').anyOf(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']).toArray()
    expect(old).toHaveLength(7)
    for (const a of old) expect(Object.keys(a).sort()).toEqual(a.clinicianId ? ['clinicianId', 'date', 'id', 'siteId', 'treatment'] : ['date', 'id', 'siteId', 'treatment'])
    const shelves = (await db.locations.toArray()).filter((l) => l.topUp)
    expect(shelves.map((l) => l.id).sort()).toEqual(['site-n-imp-tu', 'site-n-surg1-tu', 'site-n-surg2-tu', 'site-s-imp-tu', 'site-s-surg1-tu', 'site-s-surg2-tu'])
    const today = await db.appointments.where('status').equals('booked').toArray()
    expect(new Set(today.map((a) => a.discipline))).toEqual(new Set(['restorative', 'endodontic', 'prosthodontic', 'periodontal', 'oral_surgery']))
    expect(today.every((a) => a.roomId && a.time && a.id.startsWith('v5-'))).toBe(true)
  })

  it('new tables are synced, and there is no tray photo table anywhere (A10)', () => {
    for (const t of ['appointments', 'kit_templates', 'appointment_logs', 'shelf_checks', 'kit_suggestions']) expect(SYNCED_TABLES).toContain(t)
    expect(Object.values(TABLE_NAMES).some((t) => /tray/.test(t))).toBe(false)
    expect(db.tables.map((t) => t.name).some((t) => /tray/i.test(t))).toBe(false)
  })

  it('a database at version 6 opens at version 7 with its data intact', async () => {
    const name = `v6-${n++}`
    const v6 = new Dexie(name)
    const v6Stores: Record<string, string> = {}
    // the version 6 schema, as v4 shipped it
    const current = new ChairsideDB(`probe-${n++}`)
    for (const t of current.tables) v6Stores[t.name] = [t.schema.primKey.src, ...t.schema.indexes.map((i) => i.src)].join(', ')
    for (const t of ['kitTemplates', 'appointmentLogs', 'shelfChecks', 'kitSuggestions']) delete v6Stores[t]
    v6Stores.appointments = 'id, date, siteId'
    v6.version(6).stores(v6Stores)
    await v6.open()
    await v6.table('appointments').add({ id: 'old-1', siteId: 'site-n', date: '2026-12-01', treatment: 'Implant placement' })
    await v6.table('movements').add({ id: 'mv-old', practiceId: 'p', locationId: 'l', productId: 'x', type: 'count', qty: 3, userId: 'u', at: '2026-12-01T09:00:00Z' })
    v6.close()
    const up = new ChairsideDB(name)
    await up.open()
    expect(up.verno).toBe(9) // v8: Dexie 9 (forced; see docs/v8-supplier-order-portal.md)
    expect(await up.appointments.get('old-1')).toMatchObject({ treatment: 'Implant placement' })
    expect(apptStatus((await up.appointments.get('old-1'))!)).toBe('booked')
    expect(await up.movements.get('mv-old')).toMatchObject({ qty: 3 })
    expect(await up.kitTemplates.count()).toBe(0)
    await up.appointments.add({ id: 'new-1', siteId: 's', date: '2026-12-02', treatment: 'Crown fit', status: 'done' })
    expect(await up.appointments.where('status').equals('done').count()).toBe(1)
  })
})
