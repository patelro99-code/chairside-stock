// v4: gated reads of the records installers must never see. Screens that show invoices or implant records go through
// these, so the check that guards writes also guards reading on the device. (In the database, 0005 does the same.)

import { db } from './db'
import { requireUser } from './repo'

export async function listInvoices() {
  await requireUser('view_spend').catch(async () => requireUser('record_invoice'))
  return db.invoices.toArray()
}

export async function listImplantRecords() {
  await requireUser('export_implants')
  return db.implants.toArray()
}

export async function listAudit() {
  await requireUser('view_audit')
  return db.audit.toArray()
}
