// v6 milestone 9: every real catalogue source, recorded and waiting for Rohit (C2). Nothing in this build approves,
// loads, downloads or requests any of them. The facts in `notes` are what we could state without guessing; anything
// unconfirmed says so. See docs/catalogue-sources.md for what to ask for and from whom.

import type { DataSource } from './types'

const WAIT = 'Waiting for Rohit: no permission requested or given yet.'

type Seed = Pick<DataSource, 'id' | 'kind' | 'name' | 'owner' | 'supplierId' | 'permittedUses' | 'attribution' | 'notes' | 'priceFreshDays'>

const supplierFile = (id: string, name: string, supplierId: string, notes?: string): Seed => ({
  id, kind: 'supplier_file', name: `${name}: customer price file`, owner: name, supplierId, priceFreshDays: 90,
  permittedUses: ['Load into this practice\'s own stock software (once agreed in writing)'],
  notes: notes ?? 'Ask the account manager for a customer price file (CSV). Whether one is offered, and in what format, is unconfirmed.',
})

export const REAL_SOURCES: Seed[] = [
  supplierFile('ds-real-hs', 'Henry Schein UK', 'sup-hs'),
  supplierFile('ds-real-ke', 'Kent Express', 'sup-ke'),
  supplierFile('ds-real-wr', 'Wrights', 'sup-wr'),
  supplierFile('ds-real-dd', 'DD (Dental Directory)', 'sup-dd'),
  supplierFile('ds-real-ds', 'Dental Sky', 'sup-ds'),
  supplierFile('ds-real-op', 'Optident', 'sup-op', 'Ask sales for a customer price file. A link with Henry Schein is unconfirmed.'),
  supplierFile('ds-real-tc', 'Trycare', 'sup-tc', 'No email ordering is published; ask the area sales manager. Price file availability unconfirmed.'),
  supplierFile('ds-real-vs', 'VSDent', 'sup-vs', 'Webshop only is published. Ask whether a customer price file exists: unconfirmed.'),
  supplierFile('ds-real-dk', 'Denka', 'sup-dk'),
  supplierFile('ds-real-st', 'Straumann (incl. Neodent)', 'sup-st', 'Implant maker. Ask for the practice\'s price list and article numbers. Images need separate permission.'),
  supplierFile('ds-real-nb', 'Nobel Biocare', 'sup-nb', 'Implant maker. Ask for the practice\'s price list and article numbers. Images need separate permission.'),
  supplierFile('ds-real-dsi', 'Dentsply Sirona (incl. MIS)', 'sup-dsi', 'Ask for the practice\'s price list. Whether MIS lines come in the same file is unconfirmed.'),
  supplierFile('ds-real-os', 'Osstem UK', 'sup-os', 'Takes orders by phone or email. Ask for a price list file.'),
  {
    id: 'ds-real-gudid', kind: 'public_udi', name: 'AccessGUDID (US FDA, via NLM)', owner: 'US FDA / National Library of Medicine', priceFreshDays: 0,
    permittedUses: ['Device identifiers, brand, model and catalogue numbers, to help match products', 'No prices'],
    attribution: 'Device data from AccessGUDID, a service of the U.S. National Library of Medicine (NLM) in partnership with the U.S. FDA. NLM does not endorse this product. (Exact wording to confirm against the AccessGUDID terms before use.)',
    notes: 'US records: every field must be confirmed for UK packs. D-U-N-S labeler fields are dropped (their terms restrict commercial use) and GMDN terms are dropped (a GMDN Agency licence is needed for commercial services built on them). Nothing downloaded.',
  },
  {
    id: 'ds-real-eudamed', kind: 'public_udi', name: 'EUDAMED (European Commission)', owner: 'European Commission', priceFreshDays: 0,
    permittedUses: ['Not set up'],
    notes: 'Whether EUDAMED offers a bulk public download and on what terms is unconfirmed. The adapter refuses until there is an access agreement. EU records may not match UK (MHRA) packs.',
  },
  {
    id: 'ds-real-gs1uk', kind: 'licensed_feed', name: 'GS1 UK GTIN check', owner: 'GS1 UK', priceFreshDays: 0,
    permittedUses: ['Not set up'],
    notes: 'Access is for GS1 UK members or partners and may cost money: unconfirmed. The adapter refuses until Rohit agrees and there is an access agreement.',
  },
]

/** The rows as they are seeded: real, waiting for Rohit, never approved here. */
export function realSourceRows(practiceId: string, at: string): DataSource[] {
  return REAL_SOURCES.map((s) => ({ ...s, practiceId, permission: WAIT, status: 'waiting_for_rohit', real: true, createdBy: 'system', createdAt: at }))
}

/** The demo source: invented data, approved so the demo can show the whole import. */
export function demoSourceRows(practiceId: string, at: string): DataSource[] {
  return [
    { id: 'ds-demo', practiceId, kind: 'demo', name: 'Demo catalogue (invented)', owner: 'Chairside Stock demo', permission: 'Invented data, made for the demo', permittedUses: ['Demo only'], status: 'approved', approvedBy: 'u-owner', approvedAt: at, priceFreshDays: 90, createdBy: 'system', createdAt: at, demo: true },
    { id: 'ds-demo-nf', practiceId, kind: 'supplier_file', supplierId: 'sup-nf', name: 'Northfield Dental Supply (demo): price file', owner: 'Northfield Dental Supply (demo)', permission: 'Fictional supplier, invented file (demo)', permittedUses: ['Load into this practice\'s stock software', 'Show product images with attribution'], attribution: 'Images: Northfield Dental Supply (demo)', imageLicenceId: 'lic-demo-nf', status: 'approved', approvedBy: 'u-owner', approvedAt: at, priceFreshDays: 90, createdBy: 'system', createdAt: at, demo: true },
    { id: 'ds-demo-portal-nf', practiceId, kind: 'portal', supplierId: 'sup-nf', name: 'Northfield Dental Supply (demo): portal price lists', owner: 'Northfield Dental Supply (demo)', permission: 'Supplier portal account (demo)', permittedUses: ['Price lists sent through the portal'], status: 'approved', approvedBy: 'u-owner', approvedAt: at, priceFreshDays: 30, createdBy: 'system', createdAt: at, demo: true },
    { id: 'ds-demo-pending', practiceId, kind: 'supplier_file', supplierId: 'sup-ax', name: 'Apex Implant Co. (demo): price file', owner: 'Apex Implant Co. (demo)', permission: 'Asked by email (demo); no written yes yet', permittedUses: [], status: 'waiting_approval', priceFreshDays: 90, createdBy: 'u-pm', createdAt: at, demo: true },
    { id: 'ds-invoices', practiceId, kind: 'invoice', name: 'Our own invoices', owner: 'This practice', permission: 'The practice\'s own records', permittedUses: ['Last price paid'], status: 'approved', approvedBy: 'u-owner', approvedAt: at, priceFreshDays: 180, createdBy: 'system', createdAt: at },
  ]
}
