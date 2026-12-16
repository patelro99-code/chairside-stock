// Milestone 7b: owner reports from the ledger.

import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { recordMovement, setCurrentUser } from '../lib/repo'
import { seedDemo } from '../lib/seed'
import {
  costByClinician, costByProcedure, loadOwnerReports, rechargeCsv, valueOnHand, wasteByMonth, type UseLine,
} from '../lib/ownerReports'
import type { User } from '../lib/types'

let n = 0
beforeEach(async () => { useDatabase(`own-${n++}`); await seedDemo(true) })

describe('owner reports', () => {
  it('values units on hand against the newest deliveries first, then the catalogue price', () => {
    const layers = [{ at: '2026-12-10', units: 3, unitCostPence: 120 }, { at: '2026-11-01', units: 10, unitCostPence: 100 }]
    expect(valueOnHand(2, layers, 90)).toBe(240)
    expect(valueOnHand(5, layers, 90)).toBe(3 * 120 + 2 * 100)
    expect(valueOnHand(15, layers, 90)).toBe(360 + 1000 + 2 * 90)
  })

  it('stock value is worked out for both sites from the demo data', async () => {
    const r = await loadOwnerReports()
    expect(r.valuation.map((v) => v.siteId)).toEqual(['site-n', 'site-s'])
    expect(r.valuation.every((v) => v.valuePence > 0 && v.units > 0)).toBe(true)
  })

  it('waste is totalled by month at cost', async () => {
    await setCurrentUser('u-nurse')
    const store = (await db.locations.filter((l) => !!l.store && l.parentId === 'site-n').first())!
    await recordMovement({ locationId: store.id, productId: 'prod-1', type: 'waste', qty: -2, note: 'Expired' }, 'stocktake')
    const r = await loadOwnerReports()
    expect(r.waste[0]).toMatchObject({ month: new Date().toISOString().slice(0, 7), units: 2 })
    expect(r.waste[0].valuePence).toBeGreaterThan(0)
    expect(wasteByMonth([{ id: 'w', practiceId: 'p', locationId: 'l', productId: 'x', type: 'waste', qty: -3, userId: 'u', at: '2026-11-02T10:00:00Z' }], () => 150)).toEqual([{ month: '2026-11', units: 3, valuePence: 450 }])
  })

  it('materials per clinician, per procedure (shared across that day\'s appointments) and the associate recharge CSV', () => {
    const lines: UseLine[] = [
      { at: '2026-12-01T09:00:00Z', day: '2026-12-01', siteId: 'site-n', clinicianId: 'u-assoc', productId: 'imp', units: 1, valuePence: 15900 },
      { at: '2026-12-01T11:00:00Z', day: '2026-12-01', siteId: 'site-n', clinicianId: 'u-assoc', productId: 'gloves', units: 2, valuePence: 100 },
      { at: '2026-12-02T09:00:00Z', day: '2026-12-02', siteId: 'site-n', clinicianId: 'u-dentist', productId: 'bond', units: 1, valuePence: 500 },
      { at: '2026-12-03T09:00:00Z', day: '2026-12-03', productId: 'bibs', units: 1, valuePence: 20 },
    ]
    expect(costByClinician(lines)).toEqual([
      { clinicianId: 'u-assoc', valuePence: 16000, units: 3 }, { clinicianId: 'u-dentist', valuePence: 500, units: 1 }, { clinicianId: undefined, valuePence: 20, units: 1 },
    ])
    const appts = [
      { id: 'a1', siteId: 'site-n', date: '2026-12-01', treatment: 'Implant placement', clinicianId: 'u-assoc' },
      { id: 'a2', siteId: 'site-n', date: '2026-12-01', treatment: 'Implant review', clinicianId: 'u-assoc' },
    ]
    expect(costByProcedure(lines, appts)).toEqual([
      { treatment: 'Implant placement', procedures: 1, valuePence: 8000, perProcedurePence: 8000 },
      { treatment: 'Implant review', procedures: 1, valuePence: 8000, perProcedurePence: 8000 },
      { treatment: 'Not linked to an appointment', procedures: 0, valuePence: 520, perProcedurePence: 0 },
    ])
    const users = [{ id: 'u-assoc', name: 'Dr Okafor (visiting associate)', role: 'associate', siteIds: [] }, { id: 'u-dentist', name: 'Dr Shah (dentist)', role: 'dentist', siteIds: [] }] as unknown as User[]
    const csv = rechargeCsv('2026-12', lines, users, (id) => (id === 'imp' ? 'Implant 4.0, "tapered"' : id), (id) => (id === 'imp' ? 15900 : 50))
    expect(csv.split('\n')).toEqual([
      'date,clinician,item,units,unit_cost,total',
      '2026-12-01,Dr Okafor,"Implant 4.0, ""tapered""",1,159.00,159.00',
      '2026-12-01,Dr Okafor,gloves,2,0.50,1.00',
      ',Dr Okafor,Total,,,160.00',
    ])
  })
})
