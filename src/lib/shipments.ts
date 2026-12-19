// v8: shipment tracking rules, shared by the supplier portal (who posts updates) and the practice tracker (who reads them).
// Pure. Mirrored by supplier_post_shipment_event() in supabase/migrations/0009_supplier_portal.sql.

import { daysUntil } from './stock'
import type { AdvanceShipNotice, ShipmentEvent, ShipmentEventKind } from './types'

export const SHIPMENT_TEXT: Record<ShipmentEventKind, string> = {
  dispatched: 'Packed and sent', in_transit: 'In transit', out_for_delivery: 'Out for delivery', delivered: 'Delivered',
  delayed: 'Delayed', failed_attempt: 'Delivery attempt failed',
}

/** Progress only moves forward: dispatched < in transit < out for delivery < delivered. */
const RANK: Partial<Record<ShipmentEventKind, number>> = { dispatched: 0, in_transit: 1, out_for_delivery: 2, delivered: 3 }
const PROGRESS: Exclude<ShipmentEventKind, 'dispatched'>[] = ['in_transit', 'out_for_delivery', 'delivered']

export interface ShipmentState {
  /** The furthest point reached. */
  stage: ShipmentEventKind
  /** The latest event, when it is a problem that has not been followed by progress. */
  problem?: { kind: 'delayed' | 'failed_attempt'; note?: string; eta?: string }
  text: string
  /** Updates that may still be posted. Empty once delivered or booked in. */
  next: Exclude<ShipmentEventKind, 'dispatched'>[]
}

export function shipmentState(asn: Pick<AdvanceShipNotice, 'status'>, events: Pick<ShipmentEvent, 'kind' | 'at' | 'note' | 'eta'>[]): ShipmentState {
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at))
  let rank = 0
  for (const e of sorted) rank = Math.max(rank, RANK[e.kind] ?? 0)
  const last = sorted[sorted.length - 1]
  const failedLast = last?.kind === 'failed_attempt'
  // A failed attempt puts the parcel back with the courier: "out for delivery" can be posted again.
  if (failedLast && rank === 2) rank = 1
  const stage = (Object.keys(RANK) as ShipmentEventKind[]).find((k) => RANK[k] === rank)!
  const closed = asn.status === 'received' || rank === 3
  const problem = !closed && (last?.kind === 'delayed' || last?.kind === 'failed_attempt') ? { kind: last.kind, note: last.note, eta: last.eta } : undefined
  const text = asn.status === 'received' ? 'Booked in by the practice' : problem ? SHIPMENT_TEXT[problem.kind] : SHIPMENT_TEXT[stage]
  const next = closed ? [] : [...PROGRESS.filter((k) => RANK[k]! > rank), 'delayed' as const, 'failed_attempt' as const]
  return { stage, problem, text, next }
}

/** Checks one update against the shipment so far. Returns the cleaned eta and note, or throws a plain message. */
export function checkShipmentEvent(
  asn: Pick<AdvanceShipNotice, 'status'>, events: Pick<ShipmentEvent, 'kind' | 'at' | 'note' | 'eta'>[],
  input: { kind: ShipmentEventKind; eta?: string; note?: string }, today: Date = new Date(),
): { eta?: string; note?: string } {
  if (asn.status === 'received') throw new Error('The practice has already booked this delivery in')
  const st = shipmentState(asn, events)
  if (st.stage === 'delivered') throw new Error('This shipment is already marked delivered')
  if (input.kind === 'dispatched' || !st.next.includes(input.kind)) throw new Error(`A shipment that is ${SHIPMENT_TEXT[st.stage].toLowerCase()} cannot go back to ${SHIPMENT_TEXT[input.kind].toLowerCase()}`)
  const note = input.note?.trim().slice(0, 280) || undefined
  const eta = input.eta || undefined
  if (eta !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(eta) || daysUntil(eta, today) < 0)) throw new Error('Give a delivery date from today on')
  if (input.kind === 'delayed' && !eta) throw new Error('Give the new delivery date')
  if ((input.kind === 'delayed' || input.kind === 'failed_attempt') && !note) throw new Error('Say why, for the practice')
  if (input.kind === 'delivered' && eta) throw new Error('A delivered shipment has no new date')
  return { ...(eta ? { eta } : {}), ...(note ? { note } : {}) }
}
