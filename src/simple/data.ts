// Small read models for the simple screens: what is waiting for each role, worked out from the local database.

import { db } from '../lib/db'
import { REQUEST_OPEN, PO_RECEIVABLE } from '../lib/machine'
import { positionsForSite } from '../lib/purchasing'
import { daysUntil } from '../lib/stock'
import { compareOffers } from '../lib/pricing'
import { stockConfirmed } from '../lib/freshness'
import type { PurchaseOrder, Supplier, User } from '../lib/types'

export interface Todo {
  requests: number
  urgent: number
  myOpen: number
  ordersToApprove: number
  invoicesToCheck: number
  invoicesToPay: number
  waitingForManager: number
  deliveries: number
  runningLow: number
  notOrdered: number
  expiring: number
  spendThisMonthPence: number
}

/** Orders a manager needs to look at: drafts the system has filled in, and orders sent for sign-off. */
export const needsApproval = (p: PurchaseOrder) => (p.status === 'draft' && p.lines.length > 0) || p.status === 'pending_approval'

export async function sitesFor(user?: User): Promise<string[]> {
  if (user?.siteIds?.length) return user.siteIds
  return (await db.locations.where('kind').equals('site').toArray()).map((s) => s.id)
}

export async function loadTodo(user: User | undefined, siteId: string): Promise<Todo> {
  const sites = await sitesFor(user)
  const [requests, pos, invoices, batches] = await Promise.all([db.requests.toArray(), db.pos.toArray(), db.invoices.toArray(), db.batches.toArray()])
  const open = requests.filter((r) => r.siteId === siteId && REQUEST_OPEN.includes(r.status) && r.status !== 'out_of_stock')
  const positions = (await Promise.all(sites.map((s) => positionsForSite(s)))).flat()
  const low = positions.filter((p) => p.onHand < p.min)
  const month = new Date().toISOString().slice(0, 7)
  const spend = pos.filter((p) => !['draft', 'pending_approval', 'rejected', 'cancelled'].includes(p.status) && (p.approvedAt ?? p.createdAt).startsWith(month))
    .reduce((s, p) => s + p.totalPence, 0)
  const expiring = batches.filter((b) => b.expiry && daysUntil(b.expiry) <= 7 && !b.quarantined).length
  return {
    requests: open.length,
    urgent: open.filter((r) => r.urgent).length,
    myOpen: requests.filter((r) => r.requestedBy === user?.id && REQUEST_OPEN.includes(r.status)).length,
    ordersToApprove: pos.filter((p) => sites.includes(p.siteId) && needsApproval(p)).length,
    invoicesToCheck: invoices.filter((i) => i.status === 'matched' || i.status === 'mismatch').length,
    invoicesToPay: invoices.filter((i) => i.status === 'approved' || i.status === 'payment_failed').length,
    waitingForManager: invoices.filter((i) => i.status === 'matched' || i.status === 'mismatch' || i.status === 'received').length,
    deliveries: pos.filter((p) => sites.includes(p.siteId) && PO_RECEIVABLE.includes(p.status)).length,
    runningLow: low.length,
    notOrdered: low.filter((p) => p.belowMin).length,
    expiring,
    spendThisMonthPence: spend,
  }
}

export interface Suggestion {
  po: PurchaseOrder
  supplier: Supplier
  site: string
  label: 'Best price' | 'Fastest' | 'Your usual supplier'
  items: { name: string; packs: number }[]
  /** Other suppliers for the same items, cheapest first. */
  others: { productName: string; options: { supplier: string; perUnitPence: number; totalPence: number; leadDays: number; inStock: boolean; chosen: boolean; confirmed: boolean }[] }[]
}

/** Each order waiting for sign-off, turned into one plain suggestion with the alternatives tucked away. */
export async function suggestions(user?: User): Promise<Suggestion[]> {
  const sites = await sitesFor(user)
  const [pos, suppliers, items, products, locations, accounts] = await Promise.all([
    db.pos.toArray(), db.suppliers.toArray(), db.supplierItems.toArray(), db.products.toArray(), db.locations.toArray(), db.supplierAccounts.toArray(),
  ])
  const sById = new Map(suppliers.map((s) => [s.id, s]))
  const pById = new Map(products.map((p) => [p.id, p]))
  const iById = new Map(items.map((i) => [i.id, i]))
  return pos.filter((p) => sites.includes(p.siteId) && needsApproval(p))
    .sort((a, b) => Number(b.status === 'pending_approval') - Number(a.status === 'pending_approval') || b.totalPence - a.totalPence)
    .map((po) => {
      let cheapest = true, fastest = true
      const others = po.lines.map((l) => {
        const units = l.packs * (iById.get(l.supplierItemId)?.packQty ?? 1)
        const offers = compareOffers(l.productId, units, items, suppliers)
        const live = offers.filter((o) => o.inStock)
        const mine = offers.find((o) => o.supplier.id === po.supplierId)
        if (mine && live.some((o) => o.perUnitIncVatPence < mine.perUnitIncVatPence - 0.5)) cheapest = false
        if (mine && live.some((o) => o.leadTimeDays < mine.leadTimeDays)) fastest = false
        return {
          productName: pById.get(l.productId)?.name ?? l.productId,
          options: offers.slice(0, 4).map((o) => ({
            supplier: o.supplier.name, perUnitPence: Math.round(o.perUnitIncVatPence), totalPence: o.netPence + o.vatPence, leadDays: o.leadTimeDays,
            inStock: o.inStock, chosen: o.supplier.id === po.supplierId, confirmed: stockConfirmed(o.item, accounts.find((a) => a.supplierId === o.supplier.id)),
          })),
        }
      })
      return {
        po, supplier: sById.get(po.supplierId)!, site: locations.find((l) => l.id === po.siteId)?.name ?? po.siteId,
        label: cheapest ? 'Best price' : fastest ? 'Fastest' : 'Your usual supplier',
        items: po.lines.map((l) => ({ name: pById.get(l.productId)?.name ?? l.productId, packs: l.packs })),
        others,
      }
    })
}

/** v3 to-dos: supplier price lists waiting, and agreed returns to hand over at this site. */
export async function loadClinicExtras(user: User | undefined, siteId: string) {
  if (!user) return { priceLists: 0, returnsToSend: 0, returnPoId: '', install: '' }
  const [proposals, returns, pos] = await Promise.all([
    db.priceProposals.where('status').equals('pending').toArray(), db.returns.where('status').equals('authorised').toArray(), db.pos.where('siteId').equals(siteId).toArray(),
  ])
  const here = new Set(pos.map((p) => p.id))
  const mine = returns.filter((r) => here.has(r.poId))
  const install = (await db.installSessions.toArray()).find((s) => s.siteId === siteId && s.status !== 'complete')
  return { priceLists: proposals.length, returnsToSend: mine.length, returnPoId: mine[0]?.poId ?? '', install: install ? `Status: ${install.status}` : '' }
}
