import type { Role } from './types'

export type Action =
  | 'stocktake' | 'transfer' | 'receive' | 'use'
  | 'request_item' | 'fulfil_request'
  | 'draft_order' | 'approve_order' | 'approve_order_high' | 'send_po'
  | 'edit_catalogue' | 'edit_locations' | 'edit_levels' | 'edit_settings'
  | 'quarantine' | 'recall' | 'record_implant' | 'export_implants'
  | 'record_invoice' | 'approve_invoice' | 'pay_invoice' | 'pay_invoice_high'
  | 'view_audit' | 'manage_users' | 'view_spend' | 'discard_sync'

const FLOOR: Action[] = ['stocktake', 'transfer', 'receive', 'use', 'fulfil_request', 'request_item', 'draft_order', 'record_implant', 'quarantine']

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
