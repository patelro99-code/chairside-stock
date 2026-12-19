// The order page timeline: one vertical list of what happened, in plain words, built from the order's own records.
// Pure: give it the records, get back the steps.

import { label } from './machine'
import { SHIPMENT_TEXT } from './shipments'
import type { AdvanceShipNotice, CreditNote, GoodsReceipt, Invoice, POStatus, PurchaseOrder, ReturnRequest, ShipmentEvent } from './types'

export interface TimelineStep {
  at: string
  title: string
  detail?: string
  link?: { href: string; text: string }
  tone?: 'ok' | 'warn' | 'bad'
}

const STATUS_TITLE: Partial<Record<POStatus, string>> = {
  draft: 'Order started', pending_approval: 'Waiting for approval', approved: 'Approved', rejected: 'Declined',
  sending: 'Sending', sent: 'Sent to the supplier', send_failed: "Didn't send", acknowledged: 'Supplier accepted',
  changes_proposed: 'Supplier asked for changes', dispatched: 'On its way', part_received: 'Part delivered',
  received: 'Delivered', closed: 'Closed', cancelled: 'Cancelled',
}

const AMEND_TITLE = { substitute: 'Swap', backorder: 'Back-ordered', quantity: 'Quantity change', price: 'Price change', cancel_line: 'Line taken off' } as const

const day = (iso: string) => new Date(iso.length === 10 ? iso + 'T12:00:00' : iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })

export function orderTimeline(input: {
  po: PurchaseOrder
  asns?: AdvanceShipNotice[]
  /** v8: tracking updates the supplier posted after dispatch. */
  shipmentEvents?: ShipmentEvent[]
  receipts?: GoodsReceipt[]
  returns?: ReturnRequest[]
  invoices?: Invoice[]
  credits?: CreditNote[]
  who?: (userId: string) => string
  itemName?: (supplierItemId?: string) => string
}): TimelineStep[] {
  const { po } = input
  const who = input.who ?? (() => '')
  const name = input.itemName ?? (() => 'an item')
  const steps: TimelineStep[] = []

  for (const h of po.history) {
    if (h.to === 'sending') continue
    const title = h.from === 'changes_proposed' && h.to === 'acknowledged' ? 'You answered the changes' : STATUS_TITLE[h.to] ?? label(h.to)
    const by = who(h.userId)
    steps.push({
      at: h.at, title,
      detail: [h.note, h.to === 'acknowledged' && !h.note && po.expectedBy ? `Arriving ${day(po.expectedBy)}` : '', by ? `by ${by}` : ''].filter(Boolean).join(' · ') || undefined,
      tone: h.to === 'send_failed' || h.to === 'rejected' || h.to === 'cancelled' ? 'bad' : h.to === 'changes_proposed' ? 'warn' : undefined,
    })
  }
  for (const a of po.amendments ?? []) {
    const line = a.was ?? po.lines[a.lineIndex]
    const what = a.kind === 'substitute' ? `${name(line?.supplierItemId)} → ${a.proposed.name ?? name(a.proposed.supplierItemId)}`
      : a.kind === 'backorder' ? `${name(line?.supplierItemId)} until ${a.proposed.eta ? day(a.proposed.eta) : 'later'}`
        : a.kind === 'quantity' ? `${name(line?.supplierItemId)}: ${line?.packs} → ${a.proposed.packs}` : name(line?.supplierItemId)
    const outcome = a.status === 'pending' ? 'waiting for you' : a.status === 'accepted' ? 'accepted' : 'kept as ordered'
    steps.push({ at: a.at, title: `${AMEND_TITLE[a.kind]} proposed`, detail: `${what} · ${a.reason} · ${outcome}`, tone: a.status === 'pending' ? 'warn' : undefined })
  }
  for (const s of input.asns ?? []) {
    const units = s.lines.reduce((n, l) => n + l.units, 0)
    steps.push({
      at: s.sentAt, title: 'Shipped',
      detail: [`${units} units`, s.carrier, s.trackingRef, `due ${day(s.expectedDate)}`, s.status === 'received' ? 'booked in' : ''].filter(Boolean).join(' · '),
      link: s.trackingUrl && /^https:\/\//i.test(s.trackingUrl) ? { href: s.trackingUrl, text: 'Track parcel' } : undefined,
    })
  }
  for (const e of input.shipmentEvents ?? []) {
    if (e.kind === 'dispatched') continue // already shown as "Shipped"
    const bad = e.kind === 'delayed' || e.kind === 'failed_attempt'
    steps.push({ at: e.at, title: SHIPMENT_TEXT[e.kind], detail: [e.note, e.eta ? `now due ${day(e.eta)}` : '', e.kind === 'delivered' ? 'the supplier says it has arrived' : ''].filter(Boolean).join(' · ') || undefined, tone: bad ? 'warn' : e.kind === 'delivered' ? 'ok' : undefined })
  }
  for (const r of input.receipts ?? []) {
    const units = r.lines.reduce((n, l) => n + l.accepted, 0)
    const issues = r.lines.filter((l) => l.discrepancy).length
    steps.push({ at: r.at, title: 'Booked in', detail: `${units} units into stock${issues ? ` · ${issues} problem${issues > 1 ? 's' : ''}` : ''} · by ${who(r.receivedBy)}`, tone: issues ? 'warn' : 'ok' })
  }
  for (const r of input.returns ?? []) {
    const units = r.lines.reduce((n, l) => n + l.units, 0)
    steps.push({ at: r.requestedAt, title: 'Sending back', detail: `${units} item${units > 1 ? 's' : ''} · ${r.status === 'requested' ? 'waiting for the supplier' : r.status}${r.rmaRef ? ` · ref ${r.rmaRef}` : ''}`, tone: r.status === 'rejected' ? 'bad' : undefined })
  }
  for (const i of input.invoices ?? []) {
    steps.push({ at: i.createdAt, title: `Invoice ${i.number}`, detail: `£${(i.totalPence / 100).toFixed(2)} · ${i.status === 'mismatch' ? "doesn't match" : label(i.status)}`, tone: i.status === 'mismatch' ? 'bad' : i.status === 'paid' ? 'ok' : undefined })
  }
  for (const c of input.credits ?? []) {
    steps.push({ at: c.createdAt, title: `Credit note ${c.number}`, detail: `£${(c.totalPence / 100).toFixed(2)} off · ${c.status}`, tone: 'ok' })
  }
  return steps.sort((a, b) => a.at.localeCompare(b.at))
}
