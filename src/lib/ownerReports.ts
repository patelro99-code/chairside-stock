// Owner reports (v3 stretch b): stock value at cost, waste by month, materials cost per clinician and per procedure,
// and an associate material recharge CSV. Pure functions over the ledger, plus one loader.
//
// Cost basis: what the practice actually paid. Stock is used oldest-expiry first (FEFO), so what is left on the shelf
// is mostly what was bought last: units on hand are valued against the most recent deliveries first, then the
// cheapest catalogue price for anything never received through the app.

import { weeklySummary } from './feeds'
import { db } from './db'
import { deriveLevels } from './stock'
import type { Appointment, ChairsideRequest, GoodsReceipt, ImplantRecord, Location, Movement, PurchaseOrder, SupplierItem, User } from './types'

export interface CostLayer { at: string; units: number; unitCostPence: number }

/** Delivery layers per product, newest first, priced at the order line's pack price ÷ pack size. */
export function costLayers(pos: PurchaseOrder[], receipts: GoodsReceipt[], items: Map<string, SupplierItem>): Map<string, CostLayer[]> {
  const poById = new Map(pos.map((p) => [p.id, p]))
  const out = new Map<string, CostLayer[]>()
  for (const r of receipts) {
    const po = poById.get(r.poId)
    if (!po) continue
    for (const l of r.lines) {
      const line = po.lines.find((x) => x.productId === l.productId)
      if (!line || l.accepted <= 0) continue
      const unit = line.unitPricePence / (items.get(line.supplierItemId)?.packQty ?? 1)
      const list = out.get(l.productId) ?? []
      list.push({ at: r.at, units: l.accepted, unitCostPence: unit })
      out.set(l.productId, list)
    }
  }
  for (const list of out.values()) list.sort((a, b) => b.at.localeCompare(a.at))
  return out
}

/** Cheapest catalogue price per unit, for stock never received through the app. */
export function catalogueUnitCost(items: SupplierItem[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const i of items) {
    const u = i.pricePence / (i.packQty || 1)
    if (!m.has(i.productId) || u < m.get(i.productId)!) m.set(i.productId, u)
  }
  return m
}

/** Value of `units` on hand: newest delivery layers first, then the catalogue price. */
export function valueOnHand(units: number, layers: CostLayer[] = [], fallbackPence = 0): number {
  let left = Math.max(0, units), value = 0
  for (const l of layers) {
    if (left <= 0) break
    const take = Math.min(left, l.units)
    value += take * l.unitCostPence
    left -= take
  }
  return Math.round(value + left * fallbackPence)
}

/** Unit cost of a use or waste: the most recent delivery price, else catalogue. */
export const unitCost = (productId: string, layers: Map<string, CostLayer[]>, catalogue: Map<string, number>) =>
  layers.get(productId)?.[0]?.unitCostPence ?? catalogue.get(productId) ?? 0

export interface SiteValue { siteId: string; valuePence: number; units: number }

export function stockValuation(movements: Movement[], locations: Location[], layers: Map<string, CostLayer[]>, catalogue: Map<string, number>): SiteValue[] {
  const byId = new Map(locations.map((l) => [l.id, l]))
  const siteOf = (id: string): string | undefined => { let l = byId.get(id); while (l && l.kind !== 'site') l = l.parentId ? byId.get(l.parentId) : undefined; return l?.id }
  const units = new Map<string, Map<string, number>>() // site -> product -> units
  for (const [k, q] of deriveLevels(movements)) {
    if (q <= 0) continue
    const [loc, product] = k.split('|')
    const site = siteOf(loc)
    if (!site) continue
    const m = units.get(site) ?? new Map<string, number>()
    m.set(product, (m.get(product) ?? 0) + q)
    units.set(site, m)
  }
  // Layers are shared across sites: value each site's units against the same newest-first layers (an estimate per site).
  return [...units.entries()].map(([siteId, m]) => ({
    siteId,
    units: [...m.values()].reduce((s, q) => s + q, 0),
    valuePence: [...m.entries()].reduce((s, [p, q]) => s + valueOnHand(q, layers.get(p), catalogue.get(p) ?? 0), 0),
  })).sort((a, b) => a.siteId.localeCompare(b.siteId))
}

export function wasteByMonth(movements: Movement[], cost: (productId: string) => number): { month: string; units: number; valuePence: number }[] {
  const m = new Map<string, { units: number; valuePence: number }>()
  for (const x of movements.filter((y) => y.type === 'waste' && y.qty < 0)) {
    const k = x.at.slice(0, 7)
    const cur = m.get(k) ?? { units: 0, valuePence: 0 }
    cur.units += -x.qty
    cur.valuePence += Math.round(-x.qty * cost(x.productId))
    m.set(k, cur)
  }
  return [...m.entries()].map(([month, v]) => ({ month, ...v })).sort((a, b) => b.month.localeCompare(a.month))
}

export interface UseLine { at: string; day: string; siteId?: string; clinicianId?: string; productId: string; units: number; valuePence: number }

/**
 * Every 'use' movement, with the clinician it was for: the dentist who asked (chairside requests, via the movement's
 * groupId), or the clinician who recorded the implant (implant uses are written by them). Otherwise unattributed.
 */
export function useLines(movements: Movement[], requests: ChairsideRequest[], implants: ImplantRecord[], users: User[], locations: Location[], cost: (productId: string) => number): UseLine[] {
  const reqById = new Map(requests.map((r) => [r.id, r]))
  const clinicians = new Set(users.filter((u) => u.role === 'dentist' || u.role === 'associate' || u.role === 'owner').map((u) => u.id))
  const byId = new Map(locations.map((l) => [l.id, l]))
  const siteOf = (id: string): string | undefined => { let l = byId.get(id); while (l && l.kind !== 'site') l = l.parentId ? byId.get(l.parentId) : undefined; return l?.id }
  return movements.filter((m) => m.type === 'use' && m.qty < 0).map((m) => {
    const req = m.groupId ? reqById.get(m.groupId) : undefined
    const implant = implants.find((i) => i.placedAt === m.at && i.productId === m.productId)
    const clinicianId = req?.requestedBy ?? implant?.clinicianId ?? (clinicians.has(m.userId) ? m.userId : undefined)
    return { at: m.at, day: m.at.slice(0, 10), siteId: req?.siteId ?? implant?.siteId ?? siteOf(m.locationId), clinicianId, productId: m.productId, units: -m.qty, valuePence: Math.round(-m.qty * cost(m.productId)) }
  })
}

export function costByClinician(lines: UseLine[]): { clinicianId?: string; valuePence: number; units: number }[] {
  const m = new Map<string | undefined, { valuePence: number; units: number }>()
  for (const l of lines) { const c = m.get(l.clinicianId) ?? { valuePence: 0, units: 0 }; c.valuePence += l.valuePence; c.units += l.units; m.set(l.clinicianId, c) }
  return [...m.entries()].map(([clinicianId, v]) => ({ clinicianId, ...v })).sort((a, b) => b.valuePence - a.valuePence)
}

/**
 * Materials per procedure, an estimate: a clinician's materials on a day are shared equally across their appointments
 * that day at that site. Use with no matching appointment stays "Not linked to an appointment".
 */
export function costByProcedure(lines: UseLine[], appointments: Appointment[]): { treatment: string; procedures: number; valuePence: number; perProcedurePence: number }[] {
  const out = new Map<string, { valuePence: number; appts: Set<string> }>()
  const add = (t: string, v: number, apptId?: string) => {
    const c = out.get(t) ?? { valuePence: 0, appts: new Set<string>() }
    c.valuePence += v
    if (apptId) c.appts.add(apptId)
    out.set(t, c)
  }
  for (const l of lines) {
    const appts = appointments.filter((a) => a.date === l.day && a.clinicianId && a.clinicianId === l.clinicianId && (!l.siteId || a.siteId === l.siteId))
    if (!appts.length) { add('Not linked to an appointment', l.valuePence); continue }
    for (const a of appts) add(a.treatment, l.valuePence / appts.length, a.id)
  }
  return [...out.entries()].map(([treatment, v]) => ({
    treatment, procedures: v.appts.size, valuePence: Math.round(v.valuePence), perProcedurePence: v.appts.size ? Math.round(v.valuePence / v.appts.size) : 0,
  })).sort((a, b) => b.valuePence - a.valuePence)
}

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

/** Materials used for each visiting associate in a month, at cost, for recharging. */
export function rechargeCsv(month: string, lines: UseLine[], users: User[], productName: (id: string) => string, unitCostOf: (id: string) => number): string {
  const associates = new Map(users.filter((u) => u.role === 'associate').map((u) => [u.id, u]))
  const rows = lines.filter((l) => l.at.slice(0, 7) === month && l.clinicianId && associates.has(l.clinicianId)).sort((a, b) => a.at.localeCompare(b.at))
  const out = ['date,clinician,item,units,unit_cost,total']
  const totals = new Map<string, number>()
  for (const l of rows) {
    const who = associates.get(l.clinicianId!)!.name.split(' (')[0]
    out.push([l.day, cell(who), cell(productName(l.productId)), String(l.units), (unitCostOf(l.productId) / 100).toFixed(2), (l.valuePence / 100).toFixed(2)].join(','))
    totals.set(who, (totals.get(who) ?? 0) + l.valuePence)
  }
  for (const [who, t] of totals) out.push(['', cell(who), 'Total', '', '', (t / 100).toFixed(2)].join(','))
  return out.join('\n')
}

export async function loadOwnerReports() {
  const [pos, receipts, items, movements, locations, requests, implants, users, appointments, products] = await Promise.all([
    db.pos.toArray(), db.receipts.toArray(), db.supplierItems.toArray(), db.movements.toArray(), db.locations.toArray(), db.requests.toArray(),
    db.implants.toArray(), db.users.toArray(), db.appointments.toArray(), db.products.toArray(),
  ])
  const layers = costLayers(pos, receipts, new Map(items.map((i) => [i.id, i])))
  const catalogue = catalogueUnitCost(items)
  const cost = (p: string) => unitCost(p, layers, catalogue)
  const lines = useLines(movements, requests, implants, users, locations, cost)
  const pName = new Map(products.map((p) => [p.id, p.name]))
  return {
    sites: locations.filter((l) => l.kind === 'site'), users,
    valuation: stockValuation(movements, locations, layers, catalogue),
    waste: wasteByMonth(movements, cost),
    byClinician: costByClinician(lines),
    byProcedure: costByProcedure(lines, appointments),
    recharge: (month: string) => rechargeCsv(month, lines, users, (id) => pName.get(id) ?? id, cost),
    week: weeklySummary({
      now: new Date(),
      orders: pos.filter((p) => !['draft', 'pending_approval', 'rejected', 'cancelled'].includes(p.status)).map((p) => ({ at: p.approvedAt ?? p.createdAt, totalPence: p.totalPence })),
      waste: movements.filter((m) => m.type === 'waste' && m.qty < 0).map((m) => ({ at: m.at, valuePence: -m.qty * cost(m.productId) })),
      done: appointments.filter((a) => a.status === 'done' && a.doneAt).map((a) => ({ at: a.doneAt! })),
      checks: (await db.appointmentLogs.toArray()).filter((l) => l.kind === 'end_check' && !l.undoneAt).map((l) => ({ at: l.at, noChanges: l.outcome === 'no_changes' })),
    }),
  }
}
