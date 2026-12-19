// v5 M8: pure helpers behind the role feeds. No database access here, so each is tested directly.

import { PO_TRACK } from './machine'
import { lineProducts } from './kits'
import type { ChairsideRequest, Discipline, KitTemplate, POStatus, Product } from './types'

export type DisciplineChip = Discipline | 'everyday'

export const CHIP_ORDER: DisciplineChip[] = ['restorative', 'endodontic', 'prosthodontic', 'periodontal', 'oral_surgery', 'everyday']

/**
 * Which disciplines use each product, from the kits: a product named in an endodontic kit is "Endodontic".
 * Products in no kit are "Everyday" (gloves, bibs, cups): the chips are a browsing aid, not a stock rule.
 */
export function productDisciplines(templates: Pick<KitTemplate, 'discipline' | 'lines'>[], products: Pick<Product, 'id' | 'name' | 'category' | 'archived'>[]): Map<string, DisciplineChip[]> {
  const out = new Map<string, Set<DisciplineChip>>()
  for (const t of templates) {
    for (const line of t.lines) {
      for (const p of lineProducts(line, products)) {
        if (!out.has(p.id)) out.set(p.id, new Set())
        out.get(p.id)!.add(t.discipline)
      }
    }
  }
  const result = new Map<string, DisciplineChip[]>()
  for (const p of products) {
    if (p.archived) continue
    const set = out.get(p.id)
    result.set(p.id, set ? CHIP_ORDER.filter((c) => set.has(c)) : ['everyday'])
  }
  return result
}

// ---------- dentist basket ----------

export interface BasketLine { productId: string; qty: number }

export function addToBasket(basket: BasketLine[], productId: string, delta = 1): BasketLine[] {
  const found = basket.find((b) => b.productId === productId)
  if (!found) return delta > 0 ? [...basket, { productId, qty: delta }] : basket
  return basket.map((b) => (b.productId === productId ? { ...b, qty: b.qty + delta } : b)).filter((b) => b.qty > 0)
}

/** "Request 2 items": counts distinct items, as the nurse sees one card per item. */
export function basketLabel(basket: BasketLine[]): string {
  const n = basket.length
  return n ? `Request ${n} ${n === 1 ? 'item' : 'items'}` : 'Request items'
}

// ---------- manager approve basket ----------

/** Orders up to this total (inclusive) can be approved together in one tap. Matches the v2 auto-approval limit. */
export const BASKET_LIMIT_PENCE = 25_000

export interface ApproveCandidate { id: string; totalPence: number; needsOwner?: boolean }

export function approveBasket<T extends ApproveCandidate>(orders: T[], limitPence = BASKET_LIMIT_PENCE) {
  const under = orders.filter((o) => !o.needsOwner && o.totalPence <= limitPence)
  const all = orders.reduce((s, o) => s + o.totalPence, 0)
  return { under, count: orders.length, totalPence: all, underPence: under.reduce((s, o) => s + o.totalPence, 0) }
}

export const pounds = (pence: number) => `£${Math.round(pence / 100).toLocaleString('en-GB')}`

/** "4 orders · £612". */
export function basketSummary(count: number, pence: number, noun = 'order'): string {
  return `${count} ${noun}${count === 1 ? '' : 's'} · ${pounds(pence)}`
}

// ---------- live status trackers ----------

export interface Step { label: string; state: 'done' | 'now' | 'todo' }

function steps(labels: string[], reachedIdx: number): Step[] {
  return labels.map((label, i) => ({ label, state: i < reachedIdx ? 'done' : i === reachedIdx ? 'now' : 'todo' }))
}

/** Order tracking card: Approved → Sent → Confirmed → On its way → Delivered, with plain words. */
export function orderTrack(status: POStatus, ship?: { stage: string; problem?: { kind: string; note?: string; eta?: string } }): { steps: Step[]; headline: string; tone: 'go' | 'wait' | 'bad' } {
  const labels = ['Approved', 'Sent', 'Confirmed', 'On its way', 'Delivered']
  const keys = ['approved', 'sent', 'acknowledged', 'dispatched', 'received']
  const reached = keys.filter((k) => PO_TRACK.find((t) => t.key === k)!.reached(status)).length
  const delivered = reached === labels.length
  const idx = delivered ? labels.length : Math.max(0, reached)
  const s = steps(labels, idx)
  if (status === 'send_failed') return { steps: s, headline: "The order didn't send. Try again.", tone: 'bad' }
  if (status === 'changes_proposed') return { steps: s, headline: 'The supplier suggested changes. Your answer is needed.', tone: 'wait' }
  if (status === 'part_received' && !ship) return { steps: s, headline: 'Part delivered. The rest is on its way.', tone: 'wait' }
  // v8: live updates from the supplier's portal, while the parcel is on the road.
  if (ship && (status === 'dispatched' || status === 'part_received')) {
    const day = (iso?: string) => (iso ? new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) : 'a later date')
    if (ship.problem?.kind === 'delayed') return { steps: s, headline: `Delayed to ${day(ship.problem.eta)}${ship.problem.note ? `: ${ship.problem.note}` : ''}`, tone: 'bad' }
    if (ship.problem?.kind === 'failed_attempt') return { steps: s, headline: `The courier could not deliver${ship.problem.note ? `: ${ship.problem.note}` : ''}`, tone: 'bad' }
    if (ship.stage === 'delivered') return { steps: s, headline: 'The supplier says it has arrived. Book it in.', tone: 'go' }
    if (ship.stage === 'out_for_delivery') return { steps: s, headline: 'Out for delivery today', tone: 'go' }
    if (status === 'part_received') return { steps: s, headline: 'Part delivered. The rest is on its way.', tone: 'wait' }
  }
  const headline = ['Waiting for approval', 'Approved, sending now', 'Sent. Waiting for the supplier to confirm.', 'Confirmed by the supplier', 'On its way', 'Delivered'][idx]
  return { steps: s, headline, tone: delivered ? 'go' : 'wait' }
}

/** A dentist's request: Sent → Nurse on it → Brought. */
export function requestTrack(r: Pick<ChairsideRequest, 'status'>, nurse?: string): { steps: Step[]; headline: string; tone: 'go' | 'wait' | 'bad' } {
  const labels = ['Sent', 'Nurse on it', 'Brought']
  switch (r.status) {
    case 'requested': return { steps: steps(labels, 1), headline: 'Sent to the nurses', tone: 'wait' }
    case 'checking_room': return { steps: steps(labels, 1), headline: `${nurse ?? 'A nurse'} is looking in your room`, tone: 'wait' }
    case 'to_cupboard': return { steps: steps(labels, 2), headline: `${nurse ?? 'A nurse'} is getting it from the cupboard`, tone: 'wait' }
    case 'fulfilled_from_room': case 'fulfilled_from_cupboard': return { steps: steps(labels, 3), headline: 'Brought to your room', tone: 'go' }
    case 'out_of_stock': return { steps: steps(labels, 1), headline: 'Out of stock. More is on order.', tone: 'bad' }
    default: return { steps: steps(labels, 0), headline: 'Cancelled', tone: 'wait' }
  }
}

// ---------- owner weekly summary ----------

export interface WeekInput {
  now: Date
  /** Orders approved: approvedAt (or createdAt) and total. */
  orders: { at: string; totalPence: number }[]
  /** Written-off stock value. */
  waste: { at: string; valuePence: number }[]
  /** Appointments marked done. */
  done: { at: string }[]
  /** End checks: "no_changes" or not. */
  checks: { at: string; noChanges: boolean }[]
}

export function weeklySummary(w: WeekInput) {
  const end = w.now.getTime()
  const start = end - 7 * 86_400_000
  const prevStart = start - 7 * 86_400_000
  const inWeek = (iso: string) => { const t = Date.parse(iso); return t > start && t <= end }
  const inPrev = (iso: string) => { const t = Date.parse(iso); return t > prevStart && t <= start }
  const spend = w.orders.filter((o) => inWeek(o.at)).reduce((s, o) => s + o.totalPence, 0)
  const spendPrev = w.orders.filter((o) => inPrev(o.at)).reduce((s, o) => s + o.totalPence, 0)
  const waste = w.waste.filter((x) => inWeek(x.at)).reduce((s, x) => s + x.valuePence, 0)
  const appointments = w.done.filter((d) => inWeek(d.at)).length
  const checks = w.checks.filter((c) => inWeek(c.at))
  const noChange = checks.filter((c) => c.noChanges).length
  const lines: string[] = []
  lines.push(`${pounds(spend)} ordered${spendPrev ? ` (${spend >= spendPrev ? `${pounds(spend - spendPrev)} more` : `${pounds(spendPrev - spend)} less`} than the week before)` : ''}`)
  lines.push(`${appointments} appointment${appointments === 1 ? '' : 's'} logged`)
  if (checks.length) lines.push(`${Math.round((noChange / checks.length) * 100)}% of kits needed no change`)
  lines.push(waste ? `${pounds(waste)} thrown away` : 'Nothing thrown away')
  return { spend, spendPrev, waste, appointments, checks: checks.length, noChange, lines }
}
