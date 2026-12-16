// Tomorrow's list: is everything for the surgical appointments on a date actually on the shelves?
// computeReadiness() is pure (tests call it directly); surgicalReadiness() loads the data for one site and date.

import { db } from './db'
import { KIT_BY_TREATMENT, resolveKits, lineLabel, lineProducts, templateFor, usageModeOf, type KitLine } from './kits'
import { daysUntil, deriveLevels, descendants } from './stock'
import type { Appointment, Batch, GenericItem, KitTemplate, Location, Movement, Product } from './types'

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
  /** v6: set when the line accepts any equivalent of a generic item: "2 compules of universal composite, A2 (any brand)". */
  unit?: string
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
  /** v5: instrument lines (sterilised drill kit, endo motor): listed for the pick sheet, never counted. */
  checks?: { appointmentId: string; treatment: string; label: string }[]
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
  /** v5: kit line (match, lower case) → the products that satisfy it, when the caller resolved them (templates do). */
  resolved?: Map<string, string[]>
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
  const resolved = input.resolved ? { products: input.resolved, unmatched: [...input.resolved].filter(([, ids]) => !ids.length).flatMap(([m]) => Object.entries(kits).filter(([, ls]) => ls.some((l) => l.match.toLowerCase() === m)).map(([treatment]) => ({ treatment, match: m }))) } : resolveKits(input.products, kits)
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

/**
 * v5: readiness for every treatment that has a kit (KitTemplate), not only surgery. Deduct lines count kit items only
 * and scan lines count traceable items (A9: a top-up item is never counted per appointment, its shelf is checked
 * weekly); check lines (instruments) are listed, never counted. Stock on top-up shelves is left out.
 */
export function computeTreatmentReadiness(input: Omit<ReadinessInput, 'kits' | 'resolved' | 'products'> & {
  products: (Pick<Product, 'id' | 'name' | 'archived' | 'category' | 'usageMode'> & Partial<Pick<Product, 'genericId' | 'mergedInto'>>)[]; templates: KitTemplate[]
  /** v6: generic items, so a shortfall names the need ("universal composite, A2 (any brand)") rather than the match text. */
  generics?: Pick<GenericItem, 'id' | 'name' | 'clinicalUnit'>[]
}): Readiness {
  const kits: Record<string, KitLine[]> = {}
  const resolved = new Map<string, string[]>()
  for (const t of input.templates) {
    const lines = t.lines.filter((l) => l.mode !== 'check')
    if (!lines.length) continue
    kits[t.treatment] = lines.map((l) => ({ match: l.match, perCase: l.perCase }))
    for (const l of lines) {
      const want = l.mode === 'scan' ? 'traceable' : 'kit'
      const ids = lineProducts(l, input.products).filter((p) => usageModeOf(p) === want).map((p) => p.id)
      resolved.set(l.match.toLowerCase(), [...new Set([...(resolved.get(l.match.toLowerCase()) ?? []), ...ids])])
    }
  }
  const topUp = new Set(input.locations.filter((l) => l.topUp).map((l) => l.id))
  const r = computeReadiness({ ...input, kits, resolved, movements: input.movements.filter((m) => !topUp.has(m.locationId)) })
  // v6: say what is short in the dentist's terms: the generic need, or the exact product the line names.
  for (const sf of r.shortfalls) {
    const line = input.templates.flatMap((t) => t.lines).find((l) => l.match.toLowerCase() === sf.match && (l.genericId || l.productId))
    if (!line) continue
    const named = line.productId ? input.products.find((p) => p.id === line.productId) : undefined
    const g = input.generics?.find((x) => x.id === line.genericId)
    if (named && (line.substitution ?? 'exact') === 'exact') sf.label = named.name
    else if (g) {
      const unit = g.clinicalUnit ?? 'unit'
      sf.label = `${g.name.replace(new RegExp(`,\\s*${unit}$`, 'i'), '').replace(/^./, (c) => c.toLowerCase())} (any brand)`
      sf.unit = unit
    }
  }
  const checks: NonNullable<Readiness['checks']> = []
  for (const a of r.appointments) for (const l of templateFor(input.templates, a.treatment)?.lines.filter((x) => x.mode === 'check') ?? []) checks.push({ appointmentId: a.id, treatment: a.treatment, label: lineLabel(l) })
  // appointments with only check lines still belong on the list
  const extra = input.appointments.filter((a) => a.siteId === input.siteId && a.date === input.date && !kits[a.treatment] && templateFor(input.templates, a.treatment))
  return { ...r, appointments: [...r.appointments, ...extra], checks }
}

async function loadInputs(date: string) {
  const [appointments, products, batches, locations, movements, templates, generics] = await Promise.all([
    db.appointments.where('date').equals(date).toArray(), db.products.toArray(), db.batches.toArray(), db.locations.toArray(), db.movements.toArray(), db.kitTemplates.toArray(), db.genericItems.toArray(),
  ])
  return { appointments: appointments.filter((a) => a.status !== 'cancelled' && a.status !== 'no_show'), products, batches, locations, movements, templates, generics }
}

/** Every treatment with a kit, at one site on one date. */
export async function treatmentReadiness(siteId: string, date: string): Promise<Readiness> {
  return computeTreatmentReadiness({ siteId, date, ...(await loadInputs(date)) })
}

/** v3's surgical-only readiness, kept as a wrapper: the v3 surgical kit list through the same computation. */
export async function surgicalReadiness(siteId: string, date: string): Promise<Readiness> {
  const { templates: _t, generics: _g, ...rest } = await loadInputs(date)
  void _t; void _g
  return computeReadiness({ siteId, date, ...rest })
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

const describeList = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0] ?? '')

/** "Tomorrow's 4 implant placements are short 1 healing abutment" */
export function shortfallSentence(r: Readiness, when = 'Tomorrow'): string {
  const affected: Record<string, number> = {}
  for (const s of r.shortfalls) for (const t of s.treatments) affected[t] = r.byTreatment[t] ?? 0
  const items = r.shortfalls.map((s) => (s.unit ? `${s.short} ${s.unit}${s.short === 1 ? '' : 's'} of ${s.label}` : plural(s.short, s.label)))
  const n = Object.values(affected).reduce((a, b) => a + b, 0)
  // v5: with many treatment types the list of treatments buries the point, so lead with what is short.
  if (Object.keys(affected).length > 2) return `${when}'s kits are short ${describeList(items)} (${n} appointments)`
  const what = items.join(' and ')
  return `${when}'s ${describeAppointments(affected)} ${n === 1 ? 'is' : 'are'} short ${what}`
}

// ---------- v5: the pick sheet, grouped by surgery and time ----------

export interface SheetLine { key: string; label: string; qty: number; kind: 'item' | 'scan' | 'check'; where?: string; short: boolean }
export interface SheetAppt { appointmentId: string; time?: string; treatment: string; lines: SheetLine[] }
export interface SheetRoom { roomId: string; room: string; appts: SheetAppt[] }

/** Tomorrow's kit, surgery by surgery and appointment by appointment, so each tray is laid out in order. */
export function pickSheet(r: Readiness, templates: KitTemplate[], products: Pick<Product, 'id' | 'name' | 'archived' | 'category' | 'usageMode'>[], locations: Location[]): SheetRoom[] {
  const byId = new Map(locations.map((l) => [l.id, l]))
  const name = new Map(products.map((p) => [p.id, p.name]))
  const short = new Set(r.shortfalls.map((s) => s.match.toLowerCase()))
  const rooms = new Map<string, SheetRoom>()
  for (const a of [...r.appointments].sort((x, y) => (x.time ?? '99').localeCompare(y.time ?? '99'))) {
    const t = templateFor(templates, a.treatment)
    if (!t) continue
    const roomId = a.roomId ?? 'unassigned'
    const roomName = byId.get(roomId)?.name ?? 'No surgery set'
    const lines: SheetLine[] = t.lines.map((l, i) => {
      if (l.mode === 'check') return { key: `${a.id}:${i}`, label: lineLabel(l), qty: l.perCase, kind: 'check' as const, short: false }
      const want = l.mode === 'scan' ? 'traceable' : 'kit'
      const ids = lineProducts(l, products).filter((p) => usageModeOf(p) === want).map((p) => p.id)
      const rows = r.pick.filter((p) => ids.includes(p.productId))
      const best = rows.find((p) => p.path.startsWith(roomName)) ?? rows[0]
      return {
        key: `${a.id}:${i}`, label: best ? best.name : name.get(ids[0]) ?? l.match, qty: l.perCase, kind: l.mode === 'scan' ? 'scan' as const : 'item' as const,
        where: best?.path, short: short.has(l.match.toLowerCase()),
      }
    })
    const room = rooms.get(roomId) ?? { roomId, room: roomName, appts: [] }
    room.appts.push({ appointmentId: a.id, time: a.time, treatment: a.treatment, lines })
    rooms.set(roomId, room)
  }
  return [...rooms.values()].sort((a, b) => a.room.localeCompare(b.room))
}
