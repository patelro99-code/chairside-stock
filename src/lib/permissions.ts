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

const FLOOR: Action[] = ['stocktake', 'transfer', 'receive', 'use', 'fulfil_request', 'request_item', 'draft_order', 'record_implant', 'quarantine', 'set_first_level']

const MATRIX: Record<Role, Action[]> = {
  nurse: FLOOR,
  dentist: [...FLOOR, 'export_implants'],
  associate: ['stocktake', 'transfer', 'use', 'request_item', 'record_implant', 'export_implants'],
  manager: [
    ...FLOOR, 'approve_order', 'send_po', 'edit_catalogue', 'edit_locations', 'edit_levels', 'edit_settings',
    'recall', 'export_implants', 'record_invoice', 'approve_invoice', 'view_audit', 'manage_users', 'view_spend', 'discard_sync',
  ],
  // Finance lead: invoices and payments, read-only on stock. Cannot approve the orders they pay.
  finance: ['record_invoice', 'pay_invoice', 'view_audit', 'view_spend'],
  owner: [
    ...FLOOR, 'approve_order', 'approve_order_high', 'send_po', 'edit_catalogue', 'edit_locations', 'edit_levels', 'edit_settings',
    'recall', 'export_implants', 'record_invoice', 'approve_invoice', 'pay_invoice', 'pay_invoice_high',
    'view_audit', 'manage_users', 'view_spend', 'discard_sync',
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

const SUPPLIER_ALL: SupplierAction[] = ['view_orders', 'acknowledge_po', 'propose_changes', 'dispatch_po', 'submit_invoice', 'submit_credit_note', 'authorise_return', 'manage_catalogue', 'manage_reps']

const SUPPLIER_MATRIX: Record<SupplierRole, SupplierAction[]> = {
  supplier_rep: SUPPLIER_ALL.filter((a) => a !== 'manage_reps'),
  supplier_admin: SUPPLIER_ALL,
}

export function canSupplier(role: SupplierRole, action: SupplierAction): boolean {
  return SUPPLIER_MATRIX[role]?.includes(action) ?? false
}

export const SUPPLIER_ROLE_LABEL: Record<SupplierRole, string> = { supplier_rep: 'Supplier rep', supplier_admin: 'Supplier admin' }
