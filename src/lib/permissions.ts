import type { Role, SupplierRole } from './types'

export type Action =
  | 'stocktake' | 'transfer' | 'receive' | 'use'
  | 'request_item' | 'fulfil_request'
  | 'draft_order' | 'approve_order' | 'approve_order_high' | 'send_po'
  | 'edit_catalogue' | 'edit_locations' | 'edit_levels' | 'edit_settings'
  | 'quarantine' | 'recall' | 'record_implant' | 'export_implants'
  | 'record_invoice' | 'approve_invoice' | 'pay_invoice' | 'pay_invoice_high'
  | 'view_audit' | 'manage_users' | 'view_spend' | 'discard_sync'
  /** v4: answer "How many should you keep here?" the first time an item with no level is scanned at a site. */
  | 'set_first_level'
  /** v5: mark an appointment done (its kit is deducted) and fill in the end check. */
  | 'mark_done'
  /** v5: edit a treatment's kit (Settings > Kits). Managers and dentists. */
  | 'edit_kits'
  /** v5: undo Done within 24 hours, reversing the kit movements. Managers only, audited. */
  | 'undo_done'
  /** v6 (C2): approve a data source so its rows may leave staging. Owners only. */
  | 'approve_source'
  /** v6: undo a product merge. Managers and owners. */
  | 'undo_merge'
  /** v6: set your own usual products. Dentists and associates. */
  | 'set_preferences'

const FLOOR: Action[] = ['stocktake', 'transfer', 'receive', 'use', 'fulfil_request', 'request_item', 'draft_order', 'record_implant', 'quarantine', 'set_first_level', 'mark_done']

const MATRIX: Record<Role, Action[]> = {
  nurse: FLOOR,
  dentist: [...FLOOR, 'export_implants', 'edit_kits', 'set_preferences'],
  associate: ['stocktake', 'transfer', 'use', 'request_item', 'record_implant', 'export_implants', 'mark_done', 'set_preferences'],
  manager: [
    ...FLOOR, 'approve_order', 'send_po', 'edit_catalogue', 'edit_locations', 'edit_levels', 'edit_settings',
    'recall', 'export_implants', 'record_invoice', 'approve_invoice', 'view_audit', 'manage_users', 'view_spend', 'discard_sync', 'edit_kits', 'undo_done', 'undo_merge',
  ],
  // Finance lead: invoices and payments, read-only on stock. Cannot approve the orders they pay.
  finance: ['record_invoice', 'pay_invoice', 'view_audit', 'view_spend'],
  owner: [
    ...FLOOR, 'approve_order', 'approve_order_high', 'send_po', 'edit_catalogue', 'edit_locations', 'edit_levels', 'edit_settings',
    'recall', 'export_implants', 'record_invoice', 'approve_invoice', 'pay_invoice', 'pay_invoice_high',
    'view_audit', 'manage_users', 'view_spend', 'discard_sync', 'edit_kits', 'undo_done', 'approve_source', 'undo_merge', 'set_preferences',
  ],
}

export function can(role: Role, action: Action): boolean {
  return MATRIX[role].includes(action)
}

export const ROLE_LABEL: Record<Role, string> = {
  nurse: 'Dental nurse', dentist: 'Dentist', associate: 'Visiting associate', manager: 'Practice manager',
  finance: 'Finance lead', owner: 'Owner',
}

// ---------- supplier portal (a separate kind of user, never in the practice matrix above) ----------

export type SupplierAction =
  | 'view_orders' | 'acknowledge_po' | 'propose_changes' | 'dispatch_po' | 'submit_invoice' | 'submit_credit_note'
  | 'authorise_return' | 'manage_catalogue' | 'manage_reps'
  /** v8: post a tracking update (out for delivery, delayed, delivered) on a shipment. */
  | 'track_shipment'
  /** v8: see order prices and totals. Warehouse staff pack and ship without them. */
  | 'view_prices'

const SUPPLIER_ALL: SupplierAction[] = ['view_orders', 'view_prices', 'acknowledge_po', 'propose_changes', 'dispatch_po', 'track_shipment', 'submit_invoice', 'submit_credit_note', 'authorise_return', 'manage_catalogue', 'manage_reps']

/**
 * v8: supplier staff get the smallest set that fits their job, like a restaurant's tablet roles:
 * the order desk accepts and amends, the warehouse packs and ships, billing invoices and credits.
 * supplier_rep is the v3 all-rounder, kept so existing memberships keep working.
 * Mirrored by supplier_may() in supabase/migrations/0009_supplier_portal.sql (a test compares the two).
 */
const SUPPLIER_MATRIX: Record<SupplierRole, SupplierAction[]> = {
  supplier_rep: SUPPLIER_ALL.filter((a) => a !== 'manage_reps'),
  supplier_admin: SUPPLIER_ALL,
  order_desk: ['view_orders', 'view_prices', 'acknowledge_po', 'propose_changes', 'authorise_return', 'manage_catalogue'],
  dispatch: ['view_orders', 'dispatch_po', 'track_shipment'],
  billing: ['view_orders', 'view_prices', 'submit_invoice', 'submit_credit_note'],
}

export const SUPPLIER_ROLES = Object.keys(SUPPLIER_MATRIX) as SupplierRole[]
export const SUPPLIER_ACTIONS = SUPPLIER_ALL

export function canSupplier(role: SupplierRole, action: SupplierAction): boolean {
  return SUPPLIER_MATRIX[role]?.includes(action) ?? false
}

export const SUPPLIER_ROLE_LABEL: Record<SupplierRole, string> = {
  supplier_rep: 'Supplier rep', supplier_admin: 'Supplier admin', order_desk: 'Order desk', dispatch: 'Warehouse and dispatch', billing: 'Billing',
}
