// The pilot panel (v3 stretch c): the handful of numbers that say whether the app is earning its place.
// Pure: computePilot() takes the records and a clock; pilotPdf() makes the one-page summary with buildPdf().

import { db } from './db'
import { buildPdf } from './podoc'
import { catalogueUnitCost, costLayers, unitCost } from './ownerReports'
import type { AppointmentLog, ChairsideRequest, Movement, PurchaseOrder, StocktakeSession } from './types'

export const median = (xs: number[]): number | undefined => {
  if (!xs.length) return undefined
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)
}

export interface PilotMetrics {
  /** Median seconds to count one cupboard or shelf (timed stock-takes). */
  medianSecondsPerCupboard?: number
  stocktakes: number
  /** Urgent orders per week, averaged over the last 4 weeks. */
  urgentOrdersPerWeek: number
  /** Stock thrown away in the last 30 days, at cost. */
  expiryWriteOffPence: number
  /** Median minutes from a dentist's request to it being in the room. */
  medianRequestToDoneMinutes?: number
  requestsDone: number
  periodDays: number
}

const DAY = 86400000

export function computePilot(input: {
  sessions: StocktakeSession[]; pos: PurchaseOrder[]; movements: Movement[]; requests: ChairsideRequest[]; cost: (productId: string) => number; now?: number
}): PilotMetrics {
  const now = input.now ?? Date.now()
  const since = (days: number) => (iso: string) => now - Date.parse(iso) <= days * DAY
  const in28 = since(28), in30 = since(30)
  const urgent = input.pos.filter((p) => p.urgent && in28(p.createdAt)).length
  const done = input.requests.filter((r) => r.fulfilledAt && in30(r.fulfilledAt))
  return {
    medianSecondsPerCupboard: median(input.sessions.filter((s) => in30(s.at)).map((s) => s.seconds)),
    stocktakes: input.sessions.filter((s) => in30(s.at)).length,
    urgentOrdersPerWeek: Math.round((urgent / 4) * 10) / 10,
    expiryWriteOffPence: Math.round(input.movements.filter((m) => m.type === 'waste' && m.qty < 0 && in30(m.at)).reduce((s, m) => s + -m.qty * input.cost(m.productId), 0)),
    medianRequestToDoneMinutes: median(done.map((r) => Math.max(0, Math.round((Date.parse(r.fulfilledAt!) - Date.parse(r.requestedAt)) / 60000)))),
    requestsDone: done.length,
    periodDays: 30,
  }
}

const gbp = (p: number) => `£${(p / 100).toFixed(2)}`

export function pilotRows(m: PilotMetrics): { label: string; value: string; note: string }[] {
  return [
    { label: 'Time to count a cupboard', value: m.medianSecondsPerCupboard !== undefined ? `${m.medianSecondsPerCupboard} s` : 'no counts yet', note: `median of ${m.stocktakes} timed count${m.stocktakes === 1 ? '' : 's'}` },
    { label: 'Urgent orders', value: `${m.urgentOrdersPerWeek} a week`, note: 'average over the last 4 weeks' },
    { label: 'Thrown away (expired or damaged)', value: gbp(m.expiryWriteOffPence), note: `last ${m.periodDays} days, at cost` },
    { label: 'Request to in the room', value: m.medianRequestToDoneMinutes !== undefined ? `${m.medianRequestToDoneMinutes} min` : 'no requests yet', note: `median of ${m.requestsDone} request${m.requestsDone === 1 ? '' : 's'}` },
  ]
}

/** One A4 page. */
export function pilotPdf(m: PilotMetrics, practice: string, site: string, date = new Date()): Uint8Array {
  const text: { x: number; y: number; size: number; bold?: boolean; text: string }[] = []
  const lines: [number, number, number, number][] = []
  text.push({ x: 50, y: 790, size: 20, bold: true, text: 'Chairside Stock pilot' })
  text.push({ x: 50, y: 768, size: 11, text: `${practice} · ${site} · ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` })
  lines.push([50, 755, 545, 755])
  let y = 720
  for (const r of pilotRows(m)) {
    text.push({ x: 50, y, size: 12, bold: true, text: r.label })
    text.push({ x: 330, y, size: 16, bold: true, text: r.value })
    text.push({ x: 50, y: y - 16, size: 9, text: r.note })
    lines.push([50, y - 28, 545, y - 28])
    y -= 60
  }
  text.push({ x: 50, y: y - 10, size: 9, text: 'Demo data. Counts are timed from opening a shelf to saving it. Costs are at the most recent delivery price.' })
  return buildPdf([{ text, lines }])
}

export async function loadPilot() {
  const [sessions, pos, movements, requests, receipts, items] = await Promise.all([
    db.stocktakes.toArray(), db.pos.toArray(), db.movements.toArray(), db.requests.toArray(), db.receipts.toArray(), db.supplierItems.toArray(),
  ])
  const layers = costLayers(pos, receipts, new Map(items.map((i) => [i.id, i])))
  const catalogue = catalogueUnitCost(items)
  return computePilot({ sessions, pos, movements, requests, cost: (p) => unitCost(p, layers, catalogue) })
}

// ---------- v5: effort per appointment ----------

export interface EffortRow { discipline: string; appointments: number; medianSeconds?: number; medianTaps?: number; noChangeShare: number }

/** Median seconds and taps from Done to the end of the end check, per discipline (end checks in the last 30 days). */
export function appointmentEffort(logs: AppointmentLog[], now = Date.now()): EffortRow[] {
  const recent = logs.filter((l) => l.kind === 'end_check' && !l.undoneAt && now - Date.parse(l.at) <= 30 * DAY)
  const by = new Map<string, AppointmentLog[]>()
  for (const l of recent) { const k = l.discipline ?? 'other'; by.set(k, [...(by.get(k) ?? []), l]) }
  return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([discipline, ls]) => ({
    discipline, appointments: ls.length,
    medianSeconds: median(ls.filter((l) => l.seconds !== undefined).map((l) => l.seconds!)),
    medianTaps: median(ls.filter((l) => l.taps !== undefined).map((l) => l.taps!)),
    noChangeShare: Math.round((ls.filter((l) => l.outcome === 'no_changes').length / ls.length) * 100) / 100,
  }))
}

export async function loadEffort() { return appointmentEffort(await db.appointmentLogs.toArray()) }
