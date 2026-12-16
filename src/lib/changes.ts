// "Changes to check": a supplier's proposed swaps, back-orders and quantity changes, one plain decision at a time.
// The sentence is pure; changesFor() loads the decisions this person can make right now.

import { db } from './db'
import { can } from './permissions'
import { SIGN_OFF_BY, shortName } from './purchasing'
import type { OrderLine, POAmendment, Product, PurchaseOrder, SupplierItem, User } from './types'

const pence = (p: number) => (Math.abs(p) < 100 ? `${Math.abs(p)}p` : `£${(Math.abs(p) / 100).toFixed(2).replace(/\.00$/, '')}`)
const day = (iso: string) => new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })

/** One plain sentence, e.g. "Northfield can't supply Patient bibs. Swap for Bibs XL, 40p more each?" */
export function changeSentence(a: POAmendment, line: OrderLine | undefined, supplier: string, itemName: (supplierItemId?: string) => string): string {
  const what = itemName(line?.supplierItemId)
  const was = line?.unitPricePence ?? 0
  switch (a.kind) {
    case 'substitute': {
      const now = a.proposed.unitPricePence ?? was
      const diff = now - was
      const cost = diff === 0 ? 'same price' : `${pence(diff)} ${diff > 0 ? 'more' : 'less'} each`
      return `${supplier} can't supply ${what}. Swap for ${(a.proposed.name ?? itemName(a.proposed.supplierItemId)).replace(/ \(demo\)$/, '')}, ${cost}?`
    }
    case 'backorder':
      return `${supplier} can't send ${what} yet. Back-ordered until ${a.proposed.eta ? day(a.proposed.eta) : 'a later date'}. Wait for it?`
    case 'quantity':
      return `${supplier} can only send ${a.proposed.packs} of ${what} (you ordered ${line?.packs ?? '?'}). Take ${a.proposed.packs}?`
    case 'price': {
      const diff = (a.proposed.unitPricePence ?? was) - was
      return `${supplier} says ${what} is now ${pence(a.proposed.unitPricePence ?? was)} each (${pence(diff)} ${diff > 0 ? 'more' : 'less'}). Accept the new price?`
    }
    case 'cancel_line':
      return `${supplier} can't supply ${what} at all. Take it off the order?`
  }
}

export interface ChangeToCheck {
  po: PurchaseOrder
  amendment: POAmendment
  sentence: string
  reason: string
  /** True when this person signs off as the clinician (the swap touches what goes into a patient). */
  clinical: boolean
}

/** Can this person decide this change now? Mirrors respondToChanges(). */
export function canDecide(user: User, po: PurchaseOrder, a: POAmendment): { ok: boolean; clinical: boolean } {
  if (a.status !== 'pending') return { ok: false, clinical: false }
  const mine = a.needs.filter((r) => SIGN_OFF_BY[r].includes(user.role) && !a.signOffs.some((s) => s.role === r))
  const allowed = mine.filter((r) => !((r === 'manager' || r === 'owner') && po.source === 'manual' && po.createdBy === user.id))
  const general = a.needs.length === 0 && (can(user.role, 'approve_order') || can(user.role, 'draft_order'))
  return { ok: allowed.length > 0 || general, clinical: allowed.includes('clinician') }
}

export async function changesFor(user: User | undefined, opts: { clinicalOnly?: boolean } = {}): Promise<ChangeToCheck[]> {
  if (!user) return []
  const [pos, items, products, suppliers] = await Promise.all([
    db.pos.where('status').equals('changes_proposed').toArray(), db.supplierItems.toArray(), db.products.toArray(), db.suppliers.toArray(),
  ])
  const iById = new Map<string, SupplierItem>(items.map((i) => [i.id, i]))
  const pById = new Map<string, Product>(products.map((p) => [p.id, p]))
  const sName = new Map(suppliers.map((s) => [s.id, shortName(s.name)]))
  const itemName = (id?: string) => {
    const it = id ? iById.get(id) : undefined
    return (it && pById.get(it.productId)?.name.replace(/ \(demo\)$/, '')) ?? 'this item'
  }
  const out: ChangeToCheck[] = []
  for (const po of pos.filter((p) => user.siteIds.includes(p.siteId))) {
    for (const a of po.amendments ?? []) {
      const d = canDecide(user, po, a)
      if (!d.ok || (opts.clinicalOnly && !d.clinical)) continue
      out.push({ po, amendment: a, sentence: changeSentence(a, a.was ? { ...po.lines[a.lineIndex], ...a.was } : po.lines[a.lineIndex], sName.get(po.supplierId) ?? 'The supplier', itemName), reason: a.reason, clinical: d.clinical })
    }
  }
  return out.sort((x, y) => x.amendment.at.localeCompare(y.amendment.at))
}
