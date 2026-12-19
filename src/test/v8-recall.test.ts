// v8: recall reach. From one lot: what is still on shelves, which cases it went into, what was used without a case.

import { describe, expect, it } from 'vitest'
import { recallReach } from '../lib/recallReach'
import type { ImplantRecord, Location, Movement } from '../lib/types'

const locations = [{ id: 'A', kind: 'site' }, { id: 'A1', kind: 'room', parentId: 'A' }, { id: 'B', kind: 'site' }, { id: 'B1', kind: 'room', parentId: 'B' }] as unknown as Location[]
let n = 0
const mv = (locationId: string, qty: number, type: Movement['type'], batchId = 'lot1') => ({ id: `m${n++}`, practiceId: 'p', locationId, productId: 'imp', batchId, qty, type, userId: 'u', at: '2027-01-01T10:00:00Z' }) as Movement
const imp = (caseRef: string, siteId: string, placedAt: string, batchId = 'lot1') => ({ id: caseRef, practiceId: 'p', siteId, caseRef, productId: 'imp', batchId, clinicianId: 'u-d', placedAt }) as ImplantRecord

describe('recall reach', () => {
  it('finds every shelf, every case and the gaps, across sites, for this lot only', () => {
    const r = recallReach({ id: 'lot1' }, {
      locations,
      movements: [
        mv('A1', 10, 'receive'), mv('A1', -4, 'transfer_out'), mv('B1', 4, 'transfer_in'),
        mv('A1', -1, 'use'), mv('A1', -1, 'use'), mv('B1', -1, 'use'), mv('B1', -1, 'use'), // 4 used
        mv('A1', -1, 'waste'), mv('B1', -1, 'return_out'),
        mv('A1', 50, 'receive', 'other-lot'), mv('A1', -3, 'use', 'other-lot'),
      ],
      implants: [imp('CASE-0101', 'A', '2027-01-03'), imp('CASE-0207', 'B', '2027-01-05'), imp('CASE-0102', 'A', '2027-01-04'), imp('CASE-9999', 'A', '2027-01-06', 'other-lot')],
    })
    expect(r.onShelf).toEqual([{ locationId: 'A1', siteId: 'A', qty: 3 }, { locationId: 'B1', siteId: 'B', qty: 1 }])
    expect(r.unitsOnShelf).toBe(4)
    expect(r.cases.map((c) => c.caseRef)).toEqual(['CASE-0207', 'CASE-0102', 'CASE-0101']) // newest first, other lot left out
    expect(r).toMatchObject({ usedWithoutCase: 1, unitsWasted: 1, unitsReturned: 1, sites: ['A', 'B'] })
    // every unit received is accounted for
    expect(r.unitsOnShelf + r.cases.length + r.usedWithoutCase + r.unitsWasted + r.unitsReturned).toBe(10)
  })

  it('a lot nobody has used reaches no cases', () => {
    expect(recallReach({ id: 'lot1' }, { locations, movements: [mv('A1', 2, 'receive')], implants: [] })).toMatchObject({ unitsOnShelf: 2, cases: [], usedWithoutCase: 0, sites: ['A'] })
  })
})
