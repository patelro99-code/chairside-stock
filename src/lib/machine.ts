// State machines for requests, purchase orders, invoices and payments.
// Every status change in the app goes through `assertTransition`, so an illegal jump
// (e.g. paying an unmatched invoice, or receiving an order that was never sent) fails loudly.

import type { Appointment, AppointmentStatus, ImportStatus, InstallStatus, InvoiceStatus, POStatus, Payment, RequestStatus, ReturnStatus } from './types'

export class TransitionError extends Error {}

type Graph<S extends string> = Record<S, readonly S[]>

export const REQUEST_FLOW: Graph<RequestStatus> = {
  requested: ['checking_room', 'cancelled'],
  checking_room: ['fulfilled_from_room', 'to_cupboard', 'cancelled'],
  to_cupboard: ['fulfilled_from_cupboard', 'out_of_stock', 'cancelled'],
  out_of_stock: ['to_cupboard', 'cancelled'], // stock arrived or found: try again
  fulfilled_from_room: [],
  fulfilled_from_cupboard: [],
  cancelled: [],
}

export const PO_FLOW: Graph<POStatus> = {
  draft: ['pending_approval', 'approved', 'cancelled'], // approved directly only via auto-approve rules
  pending_approval: ['approved', 'rejected', 'cancelled'],
  rejected: ['draft'],
  approved: ['sending', 'cancelled'],
  sending: ['sent', 'send_failed'],
  send_failed: ['sending', 'cancelled'],
  sent: ['acknowledged', 'changes_proposed', 'dispatched', 'part_received', 'received', 'cancelled'],
  acknowledged: ['changes_proposed', 'dispatched', 'part_received', 'received', 'cancelled'],
  // The supplier proposed a swap, back-order, quantity, price or cancelled line. The practice decides; there is no
  // 'asn_sent': an advance ship notice IS the dispatch.
  changes_proposed: ['acknowledged', 'cancelled'],
  dispatched: ['part_received', 'received'],
  part_received: ['part_received', 'received', 'closed'], // 'closed' = accept the shortfall
  received: ['closed'],
  closed: [],
  cancelled: [],
}

export const INVOICE_FLOW: Graph<InvoiceStatus> = {
  received: ['matched', 'mismatch'],
  mismatch: ['matched', 'disputed', 'approved'], // approved = a manager overrides with a reason
  disputed: ['received'],
  matched: ['approved'],
  approved: ['paying', 'paid'], // straight to paid = settled by Direct Debit or on account, outside the payment adapter
  paying: ['paid', 'payment_failed'],
  payment_failed: ['paying', 'approved'],
  paid: [],
}

/** Returns: the supplier authorises (or refuses), the courier collects, a credit note closes it. A credit may come before collection. */
export const RETURN_FLOW: Graph<ReturnStatus> = {
  requested: ['authorised', 'rejected'],
  authorised: ['collected', 'credited'],
  collected: ['credited'],
  credited: [],
  rejected: [],
}

/** v4: an install session. Mirrored by the install_session_transition_ok() trigger in 0005_onboarding_ai.sql. */
export const INSTALL_FLOW: Graph<InstallStatus> = {
  planned: ['capturing'],
  capturing: ['reviewing'],
  reviewing: ['capturing', 'complete'],
  complete: [],
}

/**
 * v5: an appointment. Mirrored by the appointment_transition_ok() trigger in 0006_chairside_flow.sql.
 * done → booked is the manager's "undo done": only within 24 hours, audited, and it reverses the kit movements
 * (repo.undoAppointmentDone checks the role and the clock; the database function does the same).
 */
export const APPOINTMENT_FLOW: Graph<AppointmentStatus> = {
  booked: ['in_chair', 'done', 'cancelled', 'no_show'],
  in_chair: ['done'],
  done: ['booked'],
  cancelled: [],
  no_show: [],
}

/** Older appointments have no status: they are booked. */
export const apptStatus = (a: Pick<Appointment, 'status'>): AppointmentStatus => a.status ?? 'booked'

/** How long after Done a manager may still undo it. */
export const UNDO_DONE_HOURS = 24

/**
 * v6: a catalogue import. Mirrored by catalogue_import_transition_ok() in 0007_branded_catalogue.sql, which also refuses
 * 'applied' unless the import's data source is approved (C2). Re-matching after a review is allowed.
 */
export const IMPORT_FLOW: Graph<ImportStatus> = {
  uploaded: ['parsed', 'discarded'],
  parsed: ['matched', 'discarded'],
  matched: ['reviewed', 'matched', 'discarded'],
  reviewed: ['applied', 'matched', 'discarded'],
  applied: [],
  discarded: [],
}

export const PAYMENT_FLOW: Graph<Payment['status']> = {
  initiated: ['succeeded', 'failed'],
  succeeded: [],
  failed: [],
}

export function canTransition<S extends string>(graph: Graph<S>, from: S, to: S): boolean {
  return graph[from]?.includes(to) ?? false
}

export function assertTransition<S extends string>(graph: Graph<S>, from: S, to: S, what = 'item') {
  if (!canTransition(graph, from, to)) throw new TransitionError(`A ${what} can't go from ${label(from)} to ${label(to)}`)
}

/** POs whose stock is on its way: counted as "on order" so the same item is never ordered twice. */
export const PO_OPEN: readonly POStatus[] = [
  'draft', 'pending_approval', 'approved', 'sending', 'send_failed', 'sent', 'acknowledged', 'changes_proposed', 'dispatched', 'part_received',
]

/** POs that can be received against at goods-in. */
export const PO_RECEIVABLE: readonly POStatus[] = ['sent', 'acknowledged', 'dispatched', 'part_received']

export const REQUEST_OPEN: readonly RequestStatus[] = ['requested', 'checking_room', 'to_cupboard', 'out_of_stock']

const PLAIN_LABEL: Record<string, string> = { changes_proposed: 'waiting for you', part_received: 'part delivered', received: 'delivered' }
export const label = (s: string) => PLAIN_LABEL[s] ?? s.replace(/_/g, ' ')

/** Human label and pill colour for PO status. */
export const PO_TONE: Record<POStatus, 'ok' | 'warn' | 'bad' | 'info' | ''> = {
  draft: '', pending_approval: 'warn', approved: 'info', rejected: 'bad', sending: 'info', send_failed: 'bad',
  sent: 'info', acknowledged: 'info', changes_proposed: 'warn', dispatched: 'info', part_received: 'warn', received: 'ok', closed: 'ok', cancelled: '',
}

export const INVOICE_TONE: Record<InvoiceStatus, 'ok' | 'warn' | 'bad' | 'info' | ''> = {
  received: '', matched: 'info', mismatch: 'bad', approved: 'info', paying: 'info', paid: 'ok', payment_failed: 'bad', disputed: 'warn',
}

/** The PO tracking strip shown on every PO: Draft → Sent → Acknowledged → Dispatched → Received. */
export const PO_TRACK: { key: string; label: string; reached: (s: POStatus) => boolean; only?: (s: POStatus) => boolean }[] = [
  { key: 'draft', label: 'Draft', reached: () => true },
  { key: 'approved', label: 'Approved', reached: (s) => !['draft', 'pending_approval', 'rejected', 'cancelled'].includes(s) },
  { key: 'sent', label: 'Sent', reached: (s) => ['sent', 'acknowledged', 'dispatched', 'part_received', 'received', 'closed'].includes(s) },
  { key: 'acknowledged', label: 'Acknowledged', reached: (s) => ['acknowledged', 'changes_proposed', 'dispatched', 'part_received', 'received', 'closed'].includes(s) },
  // Shown only while the supplier's proposed changes are waiting for the practice.
  { key: 'changes', label: 'Waiting for you', reached: (s) => s === 'changes_proposed', only: (s) => s === 'changes_proposed' },
  { key: 'dispatched', label: 'Dispatched', reached: (s) => ['dispatched', 'part_received', 'received', 'closed'].includes(s) },
  { key: 'received', label: 'Received', reached: (s) => ['received', 'closed'].includes(s) },
]
