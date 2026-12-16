// The supplier side of the order loop. Supplier screens (src/supplier/) read and write ONLY through this module.
// Every write: requireSupplier (role, own org, portal active), version check, assertTransition, tx, write, audit, notification.
// Every read returns plain view objects for the supplier's own org: no clinic stock, requests, implants, staff,
// approval reasons, internal notes, user ids, or other suppliers' prices or orders.

import { db, nowIso, uid } from './db'
import { assertTransition, PO_FLOW } from './machine'
import { isValidGtin } from './gs1'
import { daysUntil } from './stock'
import { addInvoice, addCreditNote, type CreditNoteInput, type InvoiceInput } from './finance'
import { stepReturn } from './returns'
import { applyAmendments, ConflictError, PRACTICE_NAME, priced, shortName } from './purchasing'
import { audit, currentPrincipal, getSettings, notify, PermissionError, PRACTICE_ID, requireSupplier, tx, write } from './repo'
import { parseCatalogueCsv } from './adapters'
import { parseCatalogueFile } from './catalogueImport'
import { stockConfirmed } from './freshness'
import type {
  AdvanceShipNotice, AmendmentKind, ASNLine, Category, POAmendment, POStatus, PriceProposal, PriceProposalRow, PurchaseOrder, SignOffRole, SupplierUser,
} from './types'

// ---------- helpers ----------

const CLINICAL: Category[] = ['implant', 'component', 'biomaterial', 'medicine']
const ROUTE_RANK = { auto: 0, manager: 1, owner: 2 } as const

async function loadOwnPO(action: Parameters<typeof requireSupplier>[0], poId: string, expectedVersion?: number) {
  const ctx = await requireSupplier(action, poId)
  const po = ctx.po!
  if (expectedVersion !== undefined && po.version !== expectedVersion) throw new ConflictError('The practice changed this order. Refresh and try again.')
  return { ...ctx, po }
}

function moved(po: PurchaseOrder, to: POStatus, user: SupplierUser, note?: string): PurchaseOrder {
  assertTransition(PO_FLOW, po.status, to, 'order')
  return { ...po, status: to, version: po.version + 1, history: [...po.history, { at: nowIso(), userId: user.id, from: po.status, to, note }] }
}

const siteName = async (siteId: string) => (await db.locations.get(siteId))?.name ?? siteId

// ---------- writes ----------

/** Accept the order with the date it will arrive. */
export async function acknowledgeOrder(poId: string, expectedBy: string, version?: number) {
  return tx(async () => {
    const { user, po } = await loadOwnPO('acknowledge_po', poId, version)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(expectedBy) || daysUntil(expectedBy) < 0) throw new Error('Pick a delivery date from today on')
    const next = { ...moved(po, 'acknowledged', user, `Accepted, arriving ${expectedBy}`), acknowledgedAt: nowIso(), expectedBy }
    await write('pos', next)
    await audit(user, 'supplier_acknowledged', 'purchase_order', poId, `${po.ref}: arriving ${expectedBy}`)
    await notify({ audience: 'role:manager', kind: 'order_accepted', text: `${shortName((await db.suppliers.get(po.supplierId))?.name ?? '')} accepted ${po.ref}: arriving ${expectedBy}`, poId, action: false })
    return next
  })
}

export interface ProposedChange { kind: AmendmentKind; lineIndex: number; proposed: POAmendment['proposed']; reason: string }

/**
 * Swap, back-order, quantity, price or cancel a line. Only from sent or acknowledged. Swaps in a category the
 * practice has closed to substitutes (default: implants, components, biomaterials) are refused. Each change
 * records who at the practice must sign it off; the order waits in changes_proposed until they do.
 */
export async function proposeChanges(poId: string, changes: ProposedChange[], version?: number) {
  return tx(async () => {
    const { user, po, account } = await loadOwnPO('propose_changes', poId, version)
    if (!['sent', 'acknowledged'].includes(po.status)) throw new Error('Changes can only be proposed before dispatch')
    if (!changes.length) throw new Error('Nothing to propose')
    const [items, products, settings] = await Promise.all([db.supplierItems.toArray(), db.products.toArray(), getSettings()])
    const iById = new Map(items.map((i) => [i.id, i]))
    const pById = new Map(products.map((p) => [p.id, p]))
    const at = nowIso()
    const amendments: POAmendment[] = []
    for (const c of changes) {
      const line = po.lines[c.lineIndex]
      if (!line) throw new Error('That line is not on the order')
      if (!c.reason?.trim()) throw new Error('Say why, in a few words, for the practice')
      const product = pById.get(line.productId)
      const proposed = { ...c.proposed }
      if (c.kind === 'substitute') {
        if (product && account.noSubstituteCategories.includes(product.category)) {
          throw new Error(`The practice doesn't accept swaps for ${product.category === 'biomaterial' ? 'biomaterials' : `${product.category}s`}. Offer a back-order or cancel the line instead.`)
        }
        const it = proposed.supplierItemId ? iById.get(proposed.supplierItemId) : undefined
        if (!it || it.supplierId !== po.supplierId) throw new Error("Pick the swap from your own catalogue for this practice")
        const swapTo = pById.get(it.productId)
        if (swapTo && account.noSubstituteCategories.includes(swapTo.category)) throw new Error(`The practice doesn't accept swaps into ${swapTo.category}s`)
        proposed.sku = it.sku
        proposed.name = swapTo?.name
        proposed.unitPricePence = proposed.unitPricePence ?? it.pricePence
      }
      if (c.kind === 'backorder' && (!proposed.eta || daysUntil(proposed.eta) < 0)) throw new Error('Give the date it will be back in stock')
      if (c.kind === 'quantity' && !(proposed.packs! >= 1)) throw new Error('Give the new number of packs, or cancel the line')
      const orig = po.lines[c.lineIndex]
      amendments.push({ id: uid(), kind: c.kind, lineIndex: c.lineIndex, proposed, was: { supplierItemId: orig.supplierItemId, packs: orig.packs, unitPricePence: orig.unitPricePence }, reason: c.reason.trim(), by: user.id, at, status: 'pending', needs: [], signOffs: [] })
    }
    // Who must sign each change off: clinician for clinical lines; manager if the money or route goes up; owner if it crosses the owner limit.
    const before = await priced(po)
    const all = await priced({ ...po, lines: applyAmendments(po.lines, amendments.map((a) => ({ ...a, status: 'accepted' as const })), iById) })
    for (const a of amendments) {
      const alone = await priced({ ...po, lines: applyAmendments(po.lines, [{ ...a, status: 'accepted' }], iById) })
      const needs: SignOffRole[] = []
      const line = po.lines[a.lineIndex]
      const cats = [pById.get(line.productId)?.category, a.proposed.supplierItemId ? pById.get(iById.get(a.proposed.supplierItemId)?.productId ?? '')?.category : undefined]
      if (cats.some((c) => c && CLINICAL.includes(c))) needs.push('clinician')
      if (alone.totalPence > before.totalPence || ROUTE_RANK[alone.approvalRoute] > ROUTE_RANK[before.approvalRoute]) needs.push('manager')
      if (all.totalPence > settings.ownerApprovalOverPence && before.totalPence <= settings.ownerApprovalOverPence && alone.totalPence > before.totalPence) needs.push('owner')
      a.needs = needs
    }
    const next: PurchaseOrder = { ...moved(po, 'changes_proposed', user, `${amendments.length} change(s) proposed`), amendments: [...(po.amendments ?? []), ...amendments] }
    await write('pos', next)
    await audit(user, 'supplier_proposed_changes', 'purchase_order', poId, amendments.map((a) => `${a.kind} line ${a.lineIndex + 1}`).join(', '))
    const supplier = shortName((await db.suppliers.get(po.supplierId))?.name ?? '')
    await notify({ audience: 'role:manager', kind: 'change_waiting', text: `${supplier} proposed ${amendments.length} change(s) to ${po.ref}`, poId, action: true })
    if (amendments.some((a) => a.needs.includes('clinician'))) await notify({ audience: 'role:clinician', kind: 'change_waiting', text: `${supplier} proposed a swap on ${po.ref} that needs a clinician`, poId, action: true })
    return next
  })
}

export interface ASNInput {
  carrier?: string
  trackingRef?: string
  trackingUrl?: string
  expectedDate: string
  lines: Omit<ASNLine, 'sku' | 'productId'> & { supplierItemId: string } extends infer L ? (L & { productId?: string; sku?: string })[] : never
  overShipReason?: string
}

/** Check an ASN against the order. Pure apart from its inputs; returns the cleaned lines or throws a plain message. */
export function validateAsn(po: PurchaseOrder, input: ASNInput, ctx: { packQty: (supplierItemId: string) => number; sku: (supplierItemId: string) => string; trackBatch: (productId: string) => boolean; inTransitUnits: (supplierItemId: string) => number }): ASNLine[] {
  if (input.trackingUrl && !/^https:\/\//i.test(input.trackingUrl)) throw new Error('The tracking link must start with https://')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expectedDate)) throw new Error('Give the expected delivery date')
  if (!input.lines.length || input.lines.every((l) => l.units <= 0)) throw new Error('Add what is in the box')
  const out: ASNLine[] = []
  let over = false
  for (const l of input.lines.filter((x) => x.units > 0)) {
    const line = po.lines.find((x) => x.supplierItemId === l.supplierItemId)
    if (!line) throw new Error('That item is not on this order')
    if (ctx.trackBatch(line.productId)) {
      if (!l.lot?.trim()) throw new Error(`Add the lot for ${ctx.sku(l.supplierItemId)}: it is batch tracked`)
      if (!l.expiry) throw new Error(`Add the expiry for ${ctx.sku(l.supplierItemId)}: it is batch tracked`)
    }
    if (l.expiry && daysUntil(l.expiry) < 0) throw new Error(`${ctx.sku(l.supplierItemId)} lot ${l.lot ?? ''} has expired. It can't be sent.`)
    if (l.gtin && !isValidGtin(l.gtin)) throw new Error(`The barcode number ${l.gtin} has a wrong check digit`)
    const outstanding = line.packs * ctx.packQty(line.supplierItemId) - (line.receivedUnits ?? 0) - ctx.inTransitUnits(line.supplierItemId)
    const thisLine = input.lines.filter((x) => x.supplierItemId === l.supplierItemId).reduce((s, x) => s + x.units, 0)
    if (thisLine > outstanding) over = true
    out.push({ productId: line.productId, supplierItemId: l.supplierItemId, sku: ctx.sku(l.supplierItemId), units: l.units, lot: l.lot?.trim() || undefined, expiry: l.expiry || undefined, serial: l.serial || undefined, gtin: l.gtin || undefined })
  }
  if (over && !input.overShipReason?.trim()) throw new Error('This sends more than is still outstanding. Say why (e.g. a minimum pack size).')
  return out
}

/** Dispatch: an ASN is the dispatch. From acknowledged the order becomes dispatched; a further shipment leaves the status alone. */
export async function dispatchWithAsn(poId: string, input: ASNInput, version?: number) {
  return tx(async () => {
    const { user, po } = await loadOwnPO('dispatch_po', poId, version)
    if (po.status === 'changes_proposed' || (po.amendments ?? []).some((a) => a.status === 'pending')) throw new Error('The practice is still deciding on your proposed changes. Dispatch once they have answered.')
    if (!['acknowledged', 'dispatched', 'part_received'].includes(po.status)) throw new Error(po.status === 'sent' ? 'Accept the order with a delivery date first' : `This order is ${po.status.replace(/_/g, ' ')}`)
    const [items, products, asns] = await Promise.all([db.supplierItems.toArray(), db.products.toArray(), db.asns.where('poId').equals(poId).toArray()])
    const iById = new Map(items.map((i) => [i.id, i]))
    const pById = new Map(products.map((p) => [p.id, p]))
    const lines = validateAsn(po, input, {
      packQty: (id) => iById.get(id)?.packQty ?? 1, sku: (id) => iById.get(id)?.sku ?? id, trackBatch: (pid) => !!pById.get(pid)?.trackBatch,
      inTransitUnits: (id) => asns.filter((a) => a.status === 'in_transit').flatMap((a) => a.lines).filter((l) => l.supplierItemId === id).reduce((s, l) => s + l.units, 0),
    })
    const at = nowIso()
    const asn: AdvanceShipNotice = {
      id: uid(), poId, supplierOrgId: user.supplierOrgId, carrier: input.carrier?.trim() || undefined, trackingRef: input.trackingRef?.trim() || undefined,
      trackingUrl: input.trackingUrl?.trim() || undefined, expectedDate: input.expectedDate, lines, overShipReason: input.overShipReason?.trim() || undefined,
      status: 'in_transit', sentAt: at, sentBy: user.id,
    }
    await write('asns', asn)
    const note = `Shipment ${asns.length + 1}${asn.carrier ? ` with ${asn.carrier}` : ''}, arriving ${asn.expectedDate}`
    const next = po.status === 'acknowledged'
      ? { ...moved(po, 'dispatched', user, note), dispatchedAt: at, expectedBy: asn.expectedDate }
      : { ...po, version: po.version + 1, expectedBy: asn.expectedDate, history: [...po.history, { at, userId: user.id, from: po.status, to: po.status, note }] }
    await write('pos', next)
    await audit(user, 'supplier_dispatched', 'purchase_order', poId, `${po.ref}: ${note}`)
    await notify({ audience: 'role:nurse', kind: 'dispatched', text: `${po.ref} is on its way${asn.carrier ? ` with ${asn.carrier}` : ''}, arriving ${asn.expectedDate}`, poId, action: false })
    return { po: next, asn }
  })
}

/** Send the invoice. Same rules as recordInvoice(); it lands in the practice's match queue. */
export async function submitInvoice(poId: string, input: InvoiceInput) {
  return tx(async () => {
    const { user } = await loadOwnPO('submit_invoice', poId)
    const { inv, po } = await addInvoice(user, poId, input)
    await audit(user, 'supplier_invoiced', 'invoice', inv.id, `${inv.number} for ${po.ref}: ${inv.status}`)
    await notify({ audience: 'role:finance', kind: 'invoice_in', text: `Invoice ${inv.number} for ${po.ref}: ${inv.status === 'matched' ? 'matches the delivery' : 'needs checking'}`, poId, action: inv.status !== 'matched' })
    return { id: inv.id, number: inv.number, status: inv.status, totalPence: inv.totalPence }
  })
}

export async function submitCreditNote(input: CreditNoteInput) {
  return tx(async () => {
    const { user } = await loadOwnPO('submit_credit_note', input.poId)
    const c = await addCreditNote(user, input)
    await audit(user, 'supplier_credit_note', 'credit_note', c.id, `${c.number}: ${(c.totalPence / 100).toFixed(2)}`)
    await notify({ audience: 'role:finance', kind: 'credit_in', text: `Credit note ${c.number} received`, poId: input.poId, action: false })
    return { id: c.id, number: c.number, totalPence: c.totalPence }
  })
}

export async function authoriseReturn(returnId: string, rmaRef: string) {
  return tx(async () => {
    const { user } = await requireSupplier('authorise_return', returnId)
    if (!rmaRef.trim()) throw new Error('Give your returns number')
    const r = (await db.returns.get(returnId))!
    const next = { ...stepReturn(r, 'authorised', user.id, `RMA ${rmaRef.trim()}`), rmaRef: rmaRef.trim(), authorisedAt: nowIso() }
    await write('returns', next)
    await audit(user, 'supplier_authorised_return', 'return', returnId, rmaRef.trim())
    await notify({ audience: 'role:nurse', kind: 'return_decided', text: `Return agreed (${rmaRef.trim()}): pack it for collection`, poId: r.poId, action: true })
    return next.status
  })
}

export async function rejectReturn(returnId: string, reason: string) {
  return tx(async () => {
    const { user } = await requireSupplier('authorise_return', returnId)
    if (!reason.trim()) throw new Error('Say why, for the practice')
    const r = (await db.returns.get(returnId))!
    const next = { ...stepReturn(r, 'rejected', user.id, reason.trim()), rejectedReason: reason.trim() }
    await write('returns', next)
    await audit(user, 'supplier_rejected_return', 'return', returnId, reason.trim())
    await notify({ audience: 'role:manager', kind: 'return_decided', text: `Return refused: ${reason.trim()}`, poId: r.poId, action: true })
    return next.status
  })
}

/** In stock or not, and lead time, for one of this supplier's items at this practice. Records when it was confirmed. */
export async function setItemStock(supplierItemId: string, inStock: boolean, leadTimeDays?: number) {
  return tx(async () => {
    const { user } = await requireSupplier('manage_catalogue', supplierItemId)
    const it = (await db.supplierItems.get(supplierItemId))!
    await write('supplierItems', { ...it, inStock, leadTimeDays: leadTimeDays ?? it.leadTimeDays, stockUpdatedAt: nowIso() })
    await audit(user, 'supplier_stock_set', 'supplier_item', supplierItemId, `${it.sku}: ${inStock ? 'in stock' : 'out of stock'}${leadTimeDays !== undefined ? `, ${leadTimeDays} days` : ''}`)
  })
}

/** A dated price list. It changes nothing until the practice accepts it; approved orders keep their prices. */
export async function proposePriceList(rows: PriceProposalRow[] | string, effectiveFrom: string) {
  return tx(async () => {
    const { user, account } = await requireSupplier('manage_catalogue')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom)) throw new Error('Give the date the prices start')
    let list: PriceProposalRow[]
    if (typeof rows === 'string') {
      const parsed = parseCatalogueCsv(rows)
      if (parsed.errors.length) throw new Error(parsed.errors[0])
      // v6: the richer parser reads REF, GTIN and pack columns when the list has them (an invalid GTIN is refused).
      const rich = parseCatalogueFile(rows)
      const bad = rich.errors.find((e) => /GTIN/.test(e.message))
      if (bad) throw new Error(`Row ${bad.rowNo}: ${bad.message}`)
      list = parsed.rows.map((r) => {
        const x = rich.rows.find((y) => y.sku === r.sku)
        return {
          sku: r.sku, name: r.name, packQty: r.packQty, pricePence: r.pricePence,
          ...(x?.ref ? { ref: x.ref } : {}), ...(x?.gtin ? { gtin14: x.gtin } : {}), ...(x?.unitsPerPack && rich.mapping.unitsPerPack !== undefined ? { unitsPerPack: x.unitsPerPack } : {}),
          ...(x?.packDescription && rich.mapping.packDescription !== undefined && rich.mapping.unitsPerPack !== undefined ? { packDescription: x.packDescription } : {}),
          ...(x?.listPricePence !== undefined ? { listPricePence: x.listPricePence } : {}),
        }
      })
    } else list = rows
    if (!list.length) throw new Error('The price list is empty')
    const items = await db.supplierItems.where('supplierId').equals(account.supplierId).toArray()
    const p: PriceProposal = {
      id: uid(), supplierOrgId: user.supplierOrgId, supplierId: account.supplierId, effectiveFrom, status: 'pending', submittedBy: user.id, submittedAt: nowIso(),
      rows: list.map((r) => ({ ...r, supplierItemId: r.supplierItemId ?? items.find((i) => i.sku === r.sku)?.id })),
    }
    await write('priceProposals', p)
    await audit(user, 'supplier_price_list', 'price_proposal', p.id, `${list.length} row(s) from ${effectiveFrom}`)
    await notify({ audience: 'role:manager', kind: 'price_list', text: `${shortName((await db.suppliers.get(account.supplierId))?.name ?? '')} sent new prices from ${effectiveFrom}`, action: true })
    return { id: p.id, rows: p.rows.length }
  })
}

// ---------- reads: plain views for the supplier's own org ----------

export interface SupplierOrderLineView { index: number; supplierItemId: string; name: string; sku: string; gtin?: string; packQty: number; vatRate: number; packs: number; unitPricePence: number; units: number; receivedUnits: number; inTransitUnits: number; batchTracked: boolean; category: Category; backorderedUntil?: string }
export interface SupplierOrderView {
  id: string; ref: string; version: number; practiceName: string; deliverySite: string; deliveryAddress: string; accountNumber?: string
  status: POStatus; statusText: string; nextAction: 'accept' | 'waiting' | 'dispatch' | 'invoice' | 'done' | 'closed'
  urgent: boolean; neededBy?: string; expectedBy?: string; sentAt?: string
  lines: SupplierOrderLineView[]; subtotalPence: number; deliveryPence: number; vatPence: number; totalPence: number
  amendments: { id: string; kind: AmendmentKind; lineIndex: number; proposed: POAmendment['proposed']; reason: string; status: POAmendment['status']; waitingFor: SignOffRole[] }[]
  shipments: { id: string; carrier?: string; trackingRef?: string; trackingUrl?: string; expectedDate: string; status: AdvanceShipNotice['status']; units: number }[]
  invoices: { number: string; status: string; totalPence: number }[]
  timeline: { at: string; text: string }[]
}

const STATUS_TEXT: Partial<Record<POStatus, string>> = {
  sent: 'New order', acknowledged: 'Accepted', changes_proposed: 'Waiting for the practice', dispatched: 'On its way', part_received: 'Part delivered',
  received: 'Delivered', closed: 'Closed', cancelled: 'Cancelled',
}
const VISIBLE: POStatus[] = ['sent', 'acknowledged', 'changes_proposed', 'dispatched', 'part_received', 'received', 'closed', 'cancelled']

async function ownOrders(user: SupplierUser) {
  const accounts = (await db.supplierAccounts.where('supplierOrgId').equals(user.supplierOrgId).toArray()).filter((a) => a.portal === 'active')
  const supplierIds = new Set(accounts.map((a) => a.supplierId))
  const pos = (await db.pos.toArray()).filter((p) => supplierIds.has(p.supplierId) && (!p.supplierOrgId || p.supplierOrgId === user.supplierOrgId) && VISIBLE.includes(p.status) && p.sentAt)
  return { accounts, pos }
}

export async function listOrders(): Promise<SupplierOrderView[]> {
  const { user } = await requireSupplier('view_orders')
  const { accounts, pos } = await ownOrders(user)
  const [items, products, asns, invoices] = await Promise.all([db.supplierItems.toArray(), db.products.toArray(), db.asns.where('supplierOrgId').equals(user.supplierOrgId).toArray(), db.invoices.toArray()])
  const iById = new Map(items.map((i) => [i.id, i]))
  const pById = new Map(products.map((p) => [p.id, p]))
  const out: SupplierOrderView[] = []
  for (const po of pos.sort((a, b) => (b.sentAt ?? '').localeCompare(a.sentAt ?? ''))) {
    const account = accounts.find((a) => a.supplierId === po.supplierId)
    const mine = asns.filter((a) => a.poId === po.id)
    const inv = invoices.filter((i) => i.poId === po.id)
    const lines = po.lines.map((l, index) => {
      const it = iById.get(l.supplierItemId), p = pById.get(l.productId)
      return {
        index, supplierItemId: l.supplierItemId, name: p?.name ?? '', sku: it?.sku ?? '', gtin: p?.gtin, packQty: it?.packQty ?? 1, vatRate: l.vatRate ?? 0.2, packs: l.packs, unitPricePence: l.unitPricePence, units: l.packs * (it?.packQty ?? 1),
        receivedUnits: l.receivedUnits ?? 0, inTransitUnits: mine.filter((a) => a.status === 'in_transit').flatMap((a) => a.lines).filter((x) => x.supplierItemId === l.supplierItemId).reduce((s, x) => s + x.units, 0),
        batchTracked: !!p?.trackBatch, category: p?.category ?? 'consumable', backorderedUntil: l.backorderedUntil,
      }
    })
    const outstanding = lines.some((l) => l.units - l.receivedUnits - l.inTransitUnits > 0)
    const nextAction: SupplierOrderView['nextAction'] =
      po.status === 'sent' ? 'accept' : po.status === 'changes_proposed' ? 'waiting'
        : ['acknowledged', 'dispatched', 'part_received'].includes(po.status) && outstanding ? 'dispatch'
          : ['dispatched', 'part_received', 'received'].includes(po.status) && !inv.length ? 'invoice'
            : po.status === 'cancelled' ? 'closed' : 'done'
    out.push({
      id: po.id, ref: po.ref, version: po.version, practiceName: PRACTICE_NAME, deliverySite: await siteName(po.siteId),
      deliveryAddress: `${PRACTICE_NAME}, ${await siteName(po.siteId)} site (demo address)`, accountNumber: account?.accountNumber,
      status: po.status, statusText: STATUS_TEXT[po.status] ?? po.status, nextAction, urgent: !!po.urgent, neededBy: po.neededBy, expectedBy: po.expectedBy, sentAt: po.sentAt,
      lines, subtotalPence: po.subtotalPence, deliveryPence: po.deliveryPence, vatPence: po.vatPence, totalPence: po.totalPence,
      amendments: (po.amendments ?? []).map((a) => ({ id: a.id, kind: a.kind, lineIndex: a.lineIndex, proposed: a.proposed, reason: a.reason, status: a.status, waitingFor: a.needs.filter((r) => !a.signOffs.some((s) => s.role === r)) })),
      shipments: mine.map((a) => ({ id: a.id, carrier: a.carrier, trackingRef: a.trackingRef, trackingUrl: a.trackingUrl, expectedDate: a.expectedDate, status: a.status, units: a.lines.reduce((s, l) => s + l.units, 0) })),
      invoices: inv.map((i) => ({ number: i.number, status: i.status === 'matched' || i.status === 'approved' || i.status === 'paid' ? (i.status === 'paid' ? 'Paid' : 'Matched') : i.status === 'mismatch' ? 'Being checked' : 'Received', totalPence: i.totalPence })),
      // History in plain words only: no user ids, approval reasons or internal notes.
      timeline: po.history.filter((h) => VISIBLE.includes(h.to) || h.to === 'sending').filter((h) => h.to !== 'sending').map((h) => ({ at: h.at, text: STATUS_TEXT[h.to] === 'New order' ? 'Order received' : h.from === h.to ? 'Another shipment sent' : STATUS_TEXT[h.to] ?? h.to })),
    })
  }
  return out
}

/** A ready-to-send invoice for an order: billed for what was shipped (whole packs), plus delivery. The supplier can change it. */
export function invoiceDraft(o: SupplierOrderView, today: string, termsDays = 30): InvoiceInput {
  const lines = o.lines.filter((l) => l.receivedUnits + l.inTransitUnits > 0 || o.shipments.length === 0)
    .map((l) => ({ supplierItemId: l.supplierItemId, sku: l.sku, packs: Math.ceil(Math.max(l.receivedUnits + l.inTransitUnits, o.shipments.length ? 0 : l.units) / l.packQty), unitPricePence: l.unitPricePence, vatRate: l.vatRate }))
    .filter((l) => l.packs > 0)
  const goods = lines.reduce((s, l) => s + l.packs * l.unitPricePence, 0)
  const vat = Math.round(lines.reduce((s, l) => s + l.packs * l.unitPricePence * l.vatRate, 0) + o.deliveryPence * 0.2)
  const due = new Date(today + 'T12:00:00Z'); due.setUTCDate(due.getUTCDate() + termsDays)
  return { number: '', netPence: goods + o.deliveryPence, vatPence: vat, issuedAt: today, dueAt: due.toISOString().slice(0, 10), lines: lines.map(({ vatRate: _v, ...l }) => l) }
}

export async function getOrder(poId: string): Promise<SupplierOrderView> {
  await requireSupplier('view_orders', poId)
  const o = (await listOrders()).find((x) => x.id === poId)
  if (!o) throw new PermissionError('Not found')
  return o
}

export interface SupplierReturnView { id: string; poId: string; poRef: string; status: string; rmaRef?: string; lines: { name: string; units: number; reason: string }[]; requestedAt: string }

export async function listReturns(): Promise<SupplierReturnView[]> {
  const { user } = await requireSupplier('view_orders')
  const { accounts } = await ownOrders(user)
  const supplierIds = new Set(accounts.map((a) => a.supplierId))
  const [returns, products, pos] = await Promise.all([db.returns.toArray(), db.products.toArray(), db.pos.toArray()])
  return returns.filter((r) => supplierIds.has(r.supplierId)).map((r) => ({
    id: r.id, poId: r.poId, poRef: pos.find((p) => p.id === r.poId)?.ref ?? '', status: r.status, rmaRef: r.rmaRef, requestedAt: r.requestedAt,
    lines: r.lines.map((l) => ({ name: products.find((p) => p.id === l.productId)?.name ?? '', units: l.units, reason: l.reason.replace(/_/g, ' ') })),
  }))
}

export interface SupplierCatalogueRow {
  supplierItemId: string; sku: string; name: string; packQty: number; pricePence: number; inStock: boolean; leadTimeDays?: number; stockConfirmed: boolean; stockUpdatedAt?: string
  /** v6: the richer columns a supplier can keep up to date. */
  manufacturerRef?: string; gtin14?: string; unitsPerPack?: number; packDescription?: string; listPricePence?: number; demo?: boolean
}
export interface SupplierAccountView {
  accountId: string; practiceName: string; accountNumber?: string; noSubstituteCategories: Category[]; items: SupplierCatalogueRow[]; pendingPriceLists: number
  /** v6 (C5): whether this supplier has offered the practice a licence to show its product images, and its state. */
  imageLicence?: 'offered' | 'active' | 'withdrawn' | 'expired'
}

/** This supplier's own items and prices at each practice account. Never another supplier's prices. */
export async function catalogue(): Promise<SupplierAccountView[]> {
  const { user } = await requireSupplier('view_orders')
  const { accounts } = await ownOrders(user)
  const [products, proposals, sources, licences] = await Promise.all([db.products.toArray(), db.priceProposals.where('supplierOrgId').equals(user.supplierOrgId).toArray(), db.dataSources.toArray(), db.imageLicences.toArray()])
  const out: SupplierAccountView[] = []
  for (const a of accounts) {
    const items = await db.supplierItems.where('supplierId').equals(a.supplierId).toArray()
    out.push({
      accountId: a.id, practiceName: PRACTICE_NAME, accountNumber: a.accountNumber, noSubstituteCategories: a.noSubstituteCategories,
      pendingPriceLists: proposals.filter((p) => p.supplierId === a.supplierId && p.status === 'pending').length,
      items: items.map((i) => ({
        supplierItemId: i.id, sku: i.sku, name: products.find((p) => p.id === i.productId)?.name ?? '', packQty: i.packQty, pricePence: i.pricePence, inStock: i.inStock !== false, leadTimeDays: i.leadTimeDays, stockConfirmed: stockConfirmed(i, a), stockUpdatedAt: i.stockUpdatedAt,
        manufacturerRef: i.manufacturerRef, gtin14: i.gtin14, unitsPerPack: i.unitsPerPack, packDescription: i.packDescription, listPricePence: i.listPricePence, demo: !!i.demo || i.priceSource === 'demo',
      })),
      imageLicence: (() => {
        const lic = sources.filter((s) => s.supplierId === a.supplierId && s.imageLicenceId).map((s) => licences.find((l) => l.id === s.imageLicenceId)).find(Boolean)
        return lic ? (lic.status === 'waiting_for_rohit' ? 'offered' : lic.status) : undefined
      })(),
    })
  }
  return out
}

export interface SupplierHome { name: string; orgName: string; newOrders: number; waitingForPractice: number; readyToDispatch: number; toInvoice: number; returnsToAuthorise: number; urgent: number }

export async function supplierHome(): Promise<SupplierHome> {
  const { user } = await requireSupplier('view_orders')
  const [orders, returns, org] = await Promise.all([listOrders(), listReturns(), db.supplierOrgs.get(user.supplierOrgId)])
  return {
    name: user.name, orgName: org?.name ?? '',
    newOrders: orders.filter((o) => o.nextAction === 'accept').length,
    waitingForPractice: orders.filter((o) => o.nextAction === 'waiting').length,
    readyToDispatch: orders.filter((o) => o.nextAction === 'dispatch').length,
    toInvoice: orders.filter((o) => o.nextAction === 'invoice').length,
    returnsToAuthorise: returns.filter((r) => r.status === 'requested').length,
    urgent: orders.filter((o) => o.urgent && ['accept', 'dispatch'].includes(o.nextAction)).length,
  }
}

/**
 * v6 (C5): a supplier offers the practice a licence to show its own product images in the app. It is recorded as an
 * image licence and a data source, both waiting: nothing shows until a practice owner approves the source.
 */
export async function offerImageLicence(input: { attributionText: string; brands: string[]; expiresAt?: string; terms: string }) {
  return tx(async () => {
    const { user, account } = await requireSupplier('manage_catalogue')
    if (!account) throw new Error('No practice account')
    if (!input.attributionText.trim() || !input.terms.trim()) throw new Error('Say how images should be credited and what the practice may do with them')
    const org = await db.supplierOrgs.get(user.supplierOrgId)
    const at = nowIso()
    const lic = { id: uid(), grantor: org?.name ?? 'Supplier', scope: { practiceOnly: true, brands: input.brands }, evidence: { note: `Offered through the supplier portal by ${user.name}, ${at.slice(0, 10)}: "${input.terms.trim()}"` }, attributionText: input.attributionText.trim(), expiresAt: input.expiresAt, status: 'offered' as const, addedBy: user.id, addedAt: at }
    await write('imageLicences', lic)
    await write('dataSources', {
      id: uid(), practiceId: PRACTICE_ID, kind: 'licensed_feed', supplierId: account.supplierId, name: `${org?.name ?? 'Supplier'}: product images`, owner: org?.name ?? 'Supplier',
      permission: `Offered through the supplier portal, ${at.slice(0, 10)}`, permittedUses: ['Show product images in this practice\'s stock app, with credit'], attribution: lic.attributionText,
      imageLicenceId: lic.id, expiresAt: input.expiresAt, status: 'waiting_approval', priceFreshDays: 0, createdBy: user.id, createdAt: at, ...(org?.name?.includes('(demo)') ? { demo: true } : {}),
    })
    await audit(user, 'image_licence_offered', 'image_licence', lic.id, `${input.brands.join(', ')} · ${lic.attributionText}`)
    return lic
  })
}

/** Who is signed in to the portal (the demo switcher). */
export async function portalUser(): Promise<{ id: string; name: string; role: string; orgName: string } | undefined> {
  const p = await currentPrincipal()
  if (p?.kind !== 'supplier') return undefined
  return { id: p.user.id, name: p.user.name, role: p.user.role, orgName: (await db.supplierOrgs.get(p.user.supplierOrgId))?.name ?? '' }
}

/** For the supplier's catalogue screen: a CSV template of their own items at this practice. */
export async function priceListCsvTemplate(): Promise<string> {
  const views = await catalogue()
  const items = new Map((await db.supplierItems.toArray()).map((i) => [i.id, i]))
  // v6: the richer columns (manufacturer REF, GTIN of the pack sold, units per pack, pack description, list price).
  return ['sku,name,pack_qty,price,manufacturer_ref,gtin,units_per_pack,pack_description,list_price', ...views.flatMap((v) => v.items.map((i) => {
    const it = items.get(i.supplierItemId)
    return `${i.sku},"${i.name}",${i.packQty},${(i.pricePence / 100).toFixed(2)},${it?.manufacturerRef ?? ''},${it?.gtin14 ?? ''},${it?.unitsPerPack ?? ''},"${it?.packDescription ?? ''}",${it?.listPricePence !== undefined ? (it.listPricePence / 100).toFixed(2) : ''}`
  }))].join('\n')
}
