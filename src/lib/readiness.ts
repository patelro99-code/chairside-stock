// Tomorrow's list: is everything for the surgical appointments on a date actually on the shelves?
// computeReadiness() is pure (tests call it directly); surgicalReadiness() loads the data for one site and date.

import { db } from './db'
import { KIT_BY_TREATMENT, resolveKits, type KitLine } from './kits'
import { daysUntil, deriveLevels, descendants } from './stock'
import type { Appointment, Batch, Location, Movement, Product } from './types'

export interface PickRow {
  productId: string
  name: string
  locationId: string
  /** Room › Cupboard › Shelf, so the nurse walks straight to it. */
  path: string
  batchId?: string
  lot?: string
  expiry?: string
  qty: number
}

export interface Shortfall {
  match: string
  /** The item in plain words, e.g. "collagen membrane". */
  label: string
  productIds: string[]
  needed: number
  available: number
  short: number
  treatments: string[]
}

export interface Readiness {
  siteId: string
  date: string
  appointments: Appointment[]
  /** treatment → number of appointments, surgical ones only. */
  byTreatment: Record<string, number>
  pick: PickRow[]
  shortfalls: Shortfall[]
  unmatched: { treatment: string; match: string }[]
}

export interface ReadinessInput {
  siteId: string
  date: string
  appointments: Appointment[]
  products: Pick<Product, 'id' | 'name' | 'archived'>[]
  batches: Batch[]
  locations: Location[]
  movements: Movement[]
  kits?: Record<string, KitLine[]>
}

function pathOf(locations: Map<string, Location>, id: string) {
  const parts: string[] = []
  let cur = locations.get(id)
  while (cur && cur.kind !== 'practice' && cur.kind !== 'site') { parts.unshift(cur.name); cur = cur.parentId ? locations.get(cur.parentId) : undefined }
  return parts.join(' › ')
}

/**
 * Sum the kit for every surgical appointment at the site on the date, then compare it with usable stock at
 * that site. Expired, recalled and quarantined batches don't count, nor do batches that expire before the
 * appointment date. Stock is counted once however many appointments share it: demand is pooled per kit line
 * first, then allocated first-expiry-first across the products that satisfy the line.
 */
export function computeReadiness(input: ReadinessInput): Readiness {
  const kits = input.kits ?? KIT_BY_TREATMENT
  const appts = input.appointments.filter((a) => a.siteId === input.siteId && a.date === input.date && kits[a.treatment]?.length)
  const resolved = resolveKits(input.products, kits)
  const byTreatment: Record<string, number> = {}
  for (const a of appts) byTreatment[a.treatment] = (byTreatment[a.treatment] ?? 0) + 1

  // Demand per kit line (match text), pooled across appointments.
  const demand = new Map<string, { needed: number; treatments: Set<string> }>()
  for (const a of appts) for (const l of kits[a.treatment]) {
    const k = l.match.toLowerCase()
    const d = demand.get(k) ?? { needed: 0, treatments: new Set<string>() }
    d.needed += l.perCase
    d.treatments.add(a.treatment)
    demand.set(k, d)
  }

  // Usable stock lots at this site.
  const locs = new Map(input.locations.map((l) => [l.id, l]))
  const site = descendants(input.locations, input.siteId)
  const batches = new Map(input.batches.map((b) => [b.id, b]))
  const today = new Date()
  const apptDays = daysUntil(input.date, today)
  const lots: { productId: string; locationId: string; batch?: Batch; qty: number }[] = []
  for (const [k, qty] of deriveLevels(input.movements)) {
    if (qty <= 0) continue
    const [loc, pid, bid] = k.split('|')
    if (!site.has(loc)) continue
    const b = bid ? batches.get(bid) : undefined
    if (b && (b.quarantined || b.recalled)) continue
    if (b?.expiry && daysUntil(b.expiry, today) < Math.max(0, apptDays)) continue // expired, or expires before the appointment
    lots.push({ productId: pid, locationId: loc, batch: b, qty })
  }
  lots.sort((a, b) => (a.batch?.expiry ?? '9999-12-31').localeCompare(b.batch?.expiry ?? '9999-12-31') || a.locationId.localeCompare(b.locationId))

  const names = new Map(input.products.map((p) => [p.id, p.name]))
  const used = new Map<string, number>() // lot key → units already allocated to an earlier kit line
  const pick: PickRow[] = []
  const shortfalls: Shortfall[] = []
  for (const [match, d] of demand) {
    const productIds = resolved.products.get(match) ?? []
    if (!productIds.length) continue // reported as unmatched
    let left = d.needed
    for (const lot of lots) {
      if (!productIds.includes(lot.productId)) continue
      const key = `${lot.locationId}|${lot.productId}|${lot.batch?.id ?? ''}`
      const free = lot.qty - (used.get(key) ?? 0)
      if (free <= 0) continue
      if (left <= 0) continue
      const take = Math.min(left, free)
      left -= take
      used.set(key, (used.get(key) ?? 0) + take)
      const prev = pick.find((p) => p.productId === lot.productId && p.locationId === lot.locationId && p.batchId === lot.batch?.id)
      if (prev) prev.qty += take
      else pick.push({ productId: lot.productId, name: names.get(lot.productId) ?? lot.productId, locationId: lot.locationId, path: pathOf(locs, lot.locationId), batchId: lot.batch?.id, lot: lot.batch?.lot, expiry: lot.batch?.expiry, qty: take })
    }
    if (left > 0) shortfalls.push({ match, label: match, productIds, needed: d.needed, available: d.needed - left, short: left, treatments: [...d.treatments] })
  }
  const unmatched = resolved.unmatched.filter((u) => appts.some((a) => a.treatment === u.treatment))
  return { siteId: input.siteId, date: input.date, appointments: appts, byTreatment, pick, shortfalls, unmatched }
}

export async function surgicalReadiness(siteId: string, date: string): Promise<Readiness> {
  const [appointments, products, batches, locations, movements] = await Promise.all([
    db.appointments.where('date').equals(date).toArray(), db.products.toArray(), db.batches.toArray(), db.locations.toArray(), db.movements.toArray(),
  ])
  return computeReadiness({ siteId, date, appointments, products, batches, locations, movements })
}

/** ISO date offsetDays from now, worked out the same way as the demo appointments. */
export const isoDay = (offsetDays = 0, from = new Date()) => {
  const d = new Date(from); d.setDate(d.getDate() + offsetDays)
  return d.toISOString().slice(0, 10)
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 || one.endsWith('s') ? '' : 's'}`

/** "2 implant placements and 1 surgical extraction" */
export function describeAppointments(byTreatment: Record<string, number>) {
  const parts = Object.entries(byTreatment).map(([t, n]) => plural(n, t.toLowerCase()))
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? ''
}

/** "Tomorrow's 4 implant placements are short 1 healing abutment" */
export function shortfallSentence(r: Readiness, when = 'Tomorrow'): string {
  const affected: Record<string, number> = {}
  for (const s of r.shortfalls) for (const t of s.treatments) affected[t] = r.byTreatment[t] ?? 0
  const what = r.shortfalls.map((s) => plural(s.short, s.label)).join(' and ')
  const n = Object.values(affected).reduce((a, b) => a + b, 0)
  return `${when}'s ${describeAppointments(affected)} ${n === 1 ? 'is' : 'are'} short ${what}`
}
