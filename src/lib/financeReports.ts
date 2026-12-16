// Finance extras (v3 stretch a): supplier statement reconciliation, goods received not invoiced,
// and a CSV of bills and credit notes with a cost centre per site. Pure functions plus thin loaders.

import { db } from './db'
import type { CreditNote, GoodsReceipt, Invoice, Location, PurchaseOrder, Supplier, SupplierItem } from './types'

// ---------- statement reconciliation ----------

export interface StatementRow { ref: string; amountPence: number; date?: string }

/** A supplier statement as CSV: a reference column (invoice / credit note number) and an amount (credits negative). */
export function parseStatementCsv(text: string): { rows: StatementRow[]; errors: string[] } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (!lines.length) return { rows: [], errors: ['The statement is empty'] }
  const split = (l: string) => {
    const out: string[] = []
    let cur = '', q = false
    for (let i = 0; i < l.length; i++) {
      const ch = l[i]
      if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++ } else if (ch === '"') q = false; else cur += ch }
      else if (ch === '"') q = true
      else if (ch === ',') { out.push(cur.trim()); cur = '' }
      else cur += ch
    }
    out.push(cur.trim())
    return out
  }
  const head = split(lines[0]).map((h) => h.toLowerCase())
  const refCol = head.findIndex((h) => /^(ref|reference|invoice|number|document|doc)/.test(h))
  const amtCol = head.findIndex((h) => /^(amount|total|value|gross)/.test(h))
  const dateCol = head.findIndex((h) => /date/.test(h))
  if (refCol < 0 || amtCol < 0) return { rows: [], errors: ['Need a reference column and an amount column'] }
  const rows: StatementRow[] = []
  const errors: string[] = []
  lines.slice(1).forEach((l, i) => {
    const c = split(l)
    const raw = (c[amtCol] ?? '').replace(/[£,\s]/g, '')
    const neg = /^\(.*\)$/.test(raw) || /CR$/i.test(raw)
    const n = Number(raw.replace(/[()]|CR$/gi, ''))
    if (!c[refCol] || Number.isNaN(n)) { errors.push(`Row ${i + 2}: can't read it`); return }
    rows.push({ ref: c[refCol], amountPence: Math.round(n * 100) * (neg ? -1 : 1), date: dateCol >= 0 ? c[dateCol] : undefined })
  })
  return { rows, errors }
}

export interface Reconciliation {
  matched: { ref: string; amountPence: number }[]
  amountDiffers: { ref: string; statementPence: number; oursPence: number }[]
  /** On the supplier's statement but not in our books: ask for a copy. */
  notInOurBooks: StatementRow[]
  /** In our books but not on the statement: maybe already paid, or the supplier hasn't posted it. */
  notOnStatement: { ref: string; amountPence: number; kind: 'invoice' | 'credit' }[]
  statementTotalPence: number
  oursTotalPence: number
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '')

/** Unpaid invoices (positive) and unapplied credit notes (negative) against the statement lines. */
export function reconcileStatement(rows: StatementRow[], invoices: Invoice[], credits: CreditNote[]): Reconciliation {
  const ours = [
    ...invoices.filter((i) => i.status !== 'paid').map((i) => ({ ref: i.number, amountPence: i.totalPence, kind: 'invoice' as const })),
    ...credits.filter((c) => c.status === 'received').map((c) => ({ ref: c.number, amountPence: -c.totalPence, kind: 'credit' as const })),
  ]
  const byRef = new Map(ours.map((o) => [norm(o.ref), o]))
  const seen = new Set<string>()
  const r: Reconciliation = { matched: [], amountDiffers: [], notInOurBooks: [], notOnStatement: [], statementTotalPence: 0, oursTotalPence: 0 }
  for (const row of rows) {
    r.statementTotalPence += row.amountPence
    const o = byRef.get(norm(row.ref))
    if (!o) { r.notInOurBooks.push(row); continue }
    seen.add(norm(row.ref))
    if (o.amountPence === row.amountPence) r.matched.push({ ref: o.ref, amountPence: o.amountPence })
    else r.amountDiffers.push({ ref: o.ref, statementPence: row.amountPence, oursPence: o.amountPence })
  }
  for (const o of ours) {
    r.oursTotalPence += o.amountPence
    if (!seen.has(norm(o.ref))) r.notOnStatement.push(o)
  }
  return r
}

// ---------- goods received, not invoiced ----------

export interface GrniRow { poId: string; ref: string; supplierId: string; siteId: string; receivedAt: string; valuePence: number }

/** Deliveries booked in with no invoice yet, valued at the order's prices (ex VAT) for the units accepted. */
export function goodsReceivedNotInvoiced(pos: PurchaseOrder[], receipts: GoodsReceipt[], invoices: Invoice[], items: Map<string, SupplierItem>): GrniRow[] {
  const invoiced = new Set(invoices.map((i) => i.poId))
  const out: GrniRow[] = []
  for (const po of pos) {
    if (invoiced.has(po.id)) continue
    const rs = receipts.filter((r) => r.poId === po.id)
    if (!rs.length) continue
    let value = 0
    for (const l of po.lines) {
      const units = rs.flatMap((r) => r.lines).filter((x) => x.productId === l.productId).reduce((s, x) => s + x.accepted, 0)
      const packQty = items.get(l.supplierItemId)?.packQty ?? 1
      value += Math.round((units / packQty) * l.unitPricePence)
    }
    out.push({ poId: po.id, ref: po.ref, supplierId: po.supplierId, siteId: po.siteId, receivedAt: rs.map((r) => r.at).sort().at(-1)!, valuePence: value })
  }
  return out.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt))
}

// ---------- bills and credit notes CSV ----------

const csvCell = (v: string | number) => (typeof v === 'number' ? (v / 100).toFixed(2) : /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

/** One row per bill or credit note, with the site as cost centre (its short code, e.g. N for Northgate). */
export function billsCsv(invoices: Invoice[], credits: CreditNote[], pos: Map<string, PurchaseOrder>, sites: Map<string, Location>, suppliers: Map<string, Supplier>): string {
  const head = ['type', 'date', 'supplier', 'number', 'po_ref', 'cost_centre', 'site', 'net', 'vat', 'total', 'status']
  const row = (type: string, date: string, supplierId: string, number: string, poId: string, net: number, vat: number, total: number, status: string) => {
    const po = pos.get(poId)
    const site = po ? sites.get(po.siteId) : undefined
    return [type, date.slice(0, 10), suppliers.get(supplierId)?.name ?? supplierId, number, po?.ref ?? '', site?.code ?? '', site?.name ?? '', net, vat, total, status].map(csvCell).join(',')
  }
  const lines = [
    ...invoices.map((i) => ({ at: i.issuedAt, s: row('bill', i.issuedAt, i.supplierId, i.number, i.poId, i.netPence, i.vatPence, i.totalPence, i.status) })),
    ...credits.map((c) => ({ at: c.createdAt, s: row('credit', c.createdAt, c.supplierId, c.number, c.poId, -c.netPence, -c.vatPence, -c.totalPence, c.status) })),
  ].sort((a, b) => a.at.localeCompare(b.at)).map((x) => x.s)
  return [head.join(','), ...lines].join('\n')
}

export async function loadFinanceExtras() {
  const [pos, receipts, invoices, credits, items, locations, suppliers] = await Promise.all([
    db.pos.toArray(), db.receipts.toArray(), db.invoices.toArray(), db.creditNotes.toArray(), db.supplierItems.toArray(), db.locations.toArray(), db.suppliers.toArray(),
  ])
  const sites = new Map(locations.filter((l) => l.kind === 'site').map((l) => [l.id, l]))
  return {
    grni: goodsReceivedNotInvoiced(pos, receipts, invoices, new Map(items.map((i) => [i.id, i]))),
    csv: () => billsCsv(invoices, credits, new Map(pos.map((p) => [p.id, p])), sites, new Map(suppliers.map((s) => [s.id, s]))),
    invoices, credits, suppliers, sites,
  }
}
