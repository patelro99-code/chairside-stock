// v8: how far a recalled or suspect lot has reached. One answer for the three questions a recall notice asks:
// where is it still on our shelves, which cases was it placed in, and how much has already been used or sent back.
// Pure: give it the records. Case references are pseudonymised (never a patient name), as everywhere in the app.

import { deriveLevels, siteOf } from './stock'
import type { Batch, ImplantRecord, Location, Movement } from './types'

export interface RecallReach {
  batchId: string
  /** Units still held, by location (any site). These are what to pull and quarantine. */
  onShelf: { locationId: string; siteId?: string; qty: number }[]
  unitsOnShelf: number
  /** Cases the lot was placed in, newest first: the list the clinician works through. */
  cases: { caseRef: string; siteId: string; placedAt: string; tooth?: string; clinicianId: string }[]
  /** Units taken for use that have no implant record against them (consumables, biomaterials, or a missed scan). */
  usedWithoutCase: number
  unitsWasted: number
  unitsReturned: number
  sites: string[]
}

export function recallReach(batch: Pick<Batch, 'id'>, input: { movements: Movement[]; implants: ImplantRecord[]; locations: Location[] }): RecallReach {
  const mine = input.movements.filter((m) => m.batchId === batch.id)
  const onShelf = [...deriveLevels(mine)].filter(([, qty]) => qty > 0).map(([k, qty]) => { const locationId = k.split('|')[0]; return { locationId, siteId: siteOf(input.locations, locationId), qty } })
    .sort((a, b) => b.qty - a.qty)
  const cases = input.implants.filter((i) => i.batchId === batch.id).sort((a, b) => b.placedAt.localeCompare(a.placedAt))
    .map((i) => ({ caseRef: i.caseRef, siteId: i.siteId, placedAt: i.placedAt, tooth: i.tooth, clinicianId: i.clinicianId }))
  const out = (type: Movement['type']) => mine.filter((m) => m.type === type && m.qty < 0).reduce((s, m) => s - m.qty, 0)
  const sites = [...new Set([...onShelf.map((x) => x.siteId), ...cases.map((c) => c.siteId)].filter((s): s is string => !!s))].sort()
  return {
    batchId: batch.id, onShelf, unitsOnShelf: onShelf.reduce((s, x) => s + x.qty, 0), cases,
    usedWithoutCase: Math.max(0, out('use') - cases.length), unitsWasted: out('waste'), unitsReturned: out('return_out'), sites,
  }
}
