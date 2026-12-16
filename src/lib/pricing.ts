// Supplier price comparison on landed cost: pack sizes normalised to single units, VAT added,
// delivery charges shared out, minimum order values respected, out-of-stock and lead times weighed.
// Pure functions: no database access, so they are tested directly.

import type { InvoiceLine, OrderLine, PurchaseOrder, Settings, Supplier, SupplierItem } from './types'
import type { DataSource, GenericItem, PriceSource, Product, Substitution } from './types'
import { allowedProducts, effectiveSubstitution, pricePerUnit, unitsPerPack } from './catalogue'

export const DEFAULT_VAT = 0.2

export interface Offer {
  item: SupplierItem
  supplier: Supplier
  units: number // units wanted
  packs: number // whole packs to cover them
  netPence: number // packs x pack price, ex VAT
  vatPence: number
  /** Delivery for this line if it were the only thing ordered from this supplier. */
  standaloneDeliveryPence: number
  /** Landed cost per product unit actually needed, inc VAT and standalone delivery. */
  landedPerUnitPence: number
  /** Cost per unit inc VAT, delivery excluded (the price once the order is big enough to ship free). */
  perUnitIncVatPence: number
  leadTimeDays: number
  inStock: boolean
  onContract: boolean
  /** Packs bought beyond what is needed, because of pack size. */
  overageUnits: number
}

export const vatOf = (netPence: number, rate = DEFAULT_VAT) => Math.round(netPence * rate)

export function deliveryFor(supplier: Supplier, subtotalPence: number): number {
  if (!supplier.deliveryPence) return 0
  if (supplier.freeDeliveryOverPence !== undefined && subtotalPence >= supplier.freeDeliveryOverPence) return 0
  return supplier.deliveryPence
}

export function makeOffer(item: SupplierItem, supplier: Supplier, units: number): Offer {
  const packs = Math.max(1, Math.ceil(units / Math.max(1, item.packQty)))
  const netPence = packs * item.pricePence
  const vatPence = vatOf(netPence, item.vatRate ?? DEFAULT_VAT)
  const standaloneDeliveryPence = deliveryFor(supplier, netPence)
  const deliveryInc = standaloneDeliveryPence + vatOf(standaloneDeliveryPence)
  return {
    item, supplier, units, packs, netPence, vatPence, standaloneDeliveryPence,
    landedPerUnitPence: (netPence + vatPence + deliveryInc) / Math.max(1, units),
    perUnitIncVatPence: (item.pricePence * (1 + (item.vatRate ?? DEFAULT_VAT))) / Math.max(1, item.packQty),
    leadTimeDays: item.leadTimeDays ?? supplier.leadTimeDays ?? 2,
    inStock: item.inStock !== false,
    onContract: supplier.onContract !== false,
    overageUnits: packs * item.packQty - units,
  }
}

/** Every ticked supplier's offer for one product, best value first. Out-of-stock offers sort last. */
export function compareOffers(productId: string, units: number, items: SupplierItem[], suppliers: Supplier[], ticked?: string[]): Offer[] {
  const sById = new Map(suppliers.map((s) => [s.id, s]))
  return items
    .filter((i) => i.productId === productId && sById.has(i.supplierId) && (!ticked || ticked.includes(i.supplierId)))
    .map((i) => makeOffer(i, sById.get(i.supplierId)!, units))
    .sort((a, b) => Number(b.inStock) - Number(a.inStock) || a.perUnitIncVatPence - b.perUnitIncVatPence || a.leadTimeDays - b.leadTimeDays)
}

/** Best value = cheapest per unit inc VAT among in-stock offers; fastest = shortest lead time, then cheapest. */
export function bestAndFastest(offers: Offer[]): { best?: Offer; fastest?: Offer } {
  const live = offers.filter((o) => o.inStock)
  const pool = live.length ? live : offers
  const best = [...pool].sort((a, b) => a.perUnitIncVatPence - b.perUnitIncVatPence || a.leadTimeDays - b.leadTimeDays)[0]
  const fastest = [...pool].sort((a, b) => a.leadTimeDays - b.leadTimeDays || a.perUnitIncVatPence - b.perUnitIncVatPence)[0]
  return { best, fastest }
}

export type Strategy = 'best_value' | 'fastest' | 'preferred'

export interface PlanInput {
  needs: { productId: string; units: number }[]
  items: SupplierItem[]
  suppliers: Supplier[]
  ticked: string[]
  strategy: Strategy
  /** productId → supplierId the practice prefers (used by 'preferred', falls back to best value). */
  preferred?: Record<string, string>
  /** Products already on an open PO with a supplier: kept there to avoid splitting deliveries. */
}

export interface SupplierPlan {
  supplierId: string
  lines: OrderLine[]
  subtotalPence: number
  deliveryPence: number
  vatPence: number
  totalPence: number
  belowMinimum: boolean
  leadTimeDays: number
}

export interface Plan {
  bySupplier: SupplierPlan[]
  unsourced: { productId: string; units: number; reason: string }[]
  totalPence: number
  /** Notes such as "Moved saliva ejectors to Dental Sky to save £4.95 delivery". */
  notes: string[]
}

function summarise(supplier: Supplier, lines: OrderLine[], items: Map<string, SupplierItem>): SupplierPlan {
  const subtotalPence = lines.reduce((s, l) => s + l.packs * l.unitPricePence, 0)
  const deliveryPence = deliveryFor(supplier, subtotalPence)
  const vatPence = lines.reduce((s, l) => s + vatOf(l.packs * l.unitPricePence, l.vatRate ?? DEFAULT_VAT), 0) + vatOf(deliveryPence)
  const lead = Math.max(0, ...lines.map((l) => items.get(l.supplierItemId)?.leadTimeDays ?? supplier.leadTimeDays ?? 2))
  return {
    supplierId: supplier.id, lines, subtotalPence, deliveryPence, vatPence,
    totalPence: subtotalPence + deliveryPence + vatPence,
    belowMinimum: !!supplier.minOrderPence && subtotalPence < supplier.minOrderPence,
    leadTimeDays: lead,
  }
}

const toLine = (o: Offer): OrderLine => ({
  productId: o.item.productId, supplierItemId: o.item.id, supplierId: o.supplier.id,
  packs: o.packs, unitPricePence: o.item.pricePence, vatRate: o.item.vatRate ?? DEFAULT_VAT,
})

/**
 * Pick a supplier per product, then consolidate: if moving every line off a small order onto
 * suppliers already in the basket lowers the landed total (saved delivery, avoided minimums), do it.
 */
export function planBasket(input: PlanInput): Plan {
  const units = new Map<string, number>()
  for (const n of input.needs) if (n.units > 0) units.set(n.productId, (units.get(n.productId) ?? 0) + n.units)
  const sById = new Map(input.suppliers.map((s) => [s.id, s]))
  const iById = new Map(input.items.map((i) => [i.id, i]))
  const unsourced: Plan['unsourced'] = []
  const notes: string[] = []
  const choice = new Map<string, Offer>()
  const offersByProduct = new Map<string, Offer[]>()

  for (const [productId, u] of units) {
    const offers = compareOffers(productId, u, input.items, input.suppliers, input.ticked)
    offersByProduct.set(productId, offers)
    if (!offers.length) { unsourced.push({ productId, units: u, reason: 'No ticked supplier lists it' }); continue }
    const live = offers.filter((o) => o.inStock)
    if (!live.length) { unsourced.push({ productId, units: u, reason: 'Out of stock at every ticked supplier' }); continue }
    let pick: Offer | undefined
    if (input.strategy === 'preferred' && input.preferred?.[productId]) pick = live.find((o) => o.supplier.id === input.preferred![productId])
    if (!pick && input.strategy === 'fastest') pick = bestAndFastest(live).fastest
    if (!pick) pick = bestAndFastest(live).best
    choice.set(productId, pick!)
  }

  const build = () => {
    const groups = new Map<string, OrderLine[]>()
    for (const o of choice.values()) groups.set(o.supplier.id, [...(groups.get(o.supplier.id) ?? []), toLine(o)])
    return [...groups].map(([sid, lines]) => summarise(sById.get(sid)!, lines, iById))
  }
  const total = (plans: SupplierPlan[]) => plans.reduce((s, p) => s + p.totalPence + (p.belowMinimum ? 1e9 : 0), 0)

  // Consolidation (not for 'fastest', where speed beats a delivery charge). Greedy, a few passes.
  if (input.strategy !== 'fastest') {
    for (let pass = 0; pass < 4; pass++) {
      const plans = build()
      let improved = false
      for (const small of [...plans].sort((a, b) => a.subtotalPence - b.subtotalPence)) {
        if (!small.deliveryPence && !small.belowMinimum) continue
        const others = new Set(plans.filter((p) => p.supplierId !== small.supplierId).map((p) => p.supplierId))
        const moved = new Map<string, Offer>()
        for (const l of small.lines) {
          if (input.strategy === 'preferred' && input.preferred?.[l.productId] === small.supplierId) break
          const alt = (offersByProduct.get(l.productId) ?? [])
            .filter((o) => o.inStock && others.has(o.supplier.id))
            .sort((a, b) => a.netPence - b.netPence)[0]
          if (!alt) break
          moved.set(l.productId, alt)
        }
        if (moved.size !== small.lines.length) continue
        const before = total(plans)
        const saved = new Map(choice)
        for (const [pid, o] of moved) choice.set(pid, o)
        const after = total(build())
        if (after < before) {
          const s = sById.get(small.supplierId)!
          notes.push(`Moved ${small.lines.length} line${small.lines.length > 1 ? 's' : ''} off ${s.name} to save ${((before - after) / 100).toFixed(2)} (delivery or minimum order)`)
          improved = true
          break
        }
        for (const [k, v] of saved) choice.set(k, v)
      }
      if (!improved) break
    }
  }

  const bySupplier = build().sort((a, b) => b.totalPence - a.totalPence)
  for (const p of bySupplier) if (p.belowMinimum) notes.push(`${sById.get(p.supplierId)!.name} order is under its minimum of £${((sById.get(p.supplierId)!.minOrderPence ?? 0) / 100).toFixed(2)}`)
  return { bySupplier, unsourced, totalPence: bySupplier.reduce((s, p) => s + p.totalPence, 0), notes }
}

// ---------- approval routing ----------

export interface Route { route: PurchaseOrder['approvalRoute']; reasons: string[] }

/** Auto-approve small on-contract orders; manager for the rest; owner for high value. */
export function approvalRoute(po: Pick<PurchaseOrder, 'totalPence' | 'lines'>, supplier: Supplier, settings: Settings, offContractProductIds: Set<string> = new Set()): Route {
  const reasons: string[] = []
  if (po.totalPence > settings.ownerApprovalOverPence) {
    reasons.push(`Over £${(settings.ownerApprovalOverPence / 100).toFixed(0)}: owner sign-off`)
    return { route: 'owner', reasons }
  }
  if (supplier.onContract === false) reasons.push(`${supplier.name} is not on contract`)
  if (po.lines.some((l) => offContractProductIds.has(l.productId))) reasons.push('Includes an off-contract item')
  if (po.totalPence > settings.autoApproveUnderPence) reasons.push(`Over the £${(settings.autoApproveUnderPence / 100).toFixed(0)} auto-approve limit`)
  if (reasons.length) return { route: 'manager', reasons }
  return { route: 'auto', reasons: [`On contract and under £${(settings.autoApproveUnderPence / 100).toFixed(0)}`] }
}

export const DEFAULT_SETTINGS: Settings = {
  autoApproveUnderPence: 25000,
  ownerApprovalOverPence: 250000,
  defaultMin: 5,
  defaultMax: 10,
  matchTolerancePence: 100,
  ownerPaymentOverPence: 250000,
  // v4: learning levels and AI photo checks
  levelPolicy: 'ask',
  autoSmallPct: 20,
  serviceLevel: {},
  reviewPeriodDays: 7,
  visionMonthlyCap: 500, cloudPhotoChecks: true, onDeviceRecogniser: false, shelfCheckDay: 1, trayCheck: false,
}

// ---------- invoice matching (three-way: PO, goods received, invoice) ----------

export interface MatchResult { ok: boolean; notes: string[]; expectedNetPence: number }

/** Compare the invoice with what was ordered AND what actually arrived, line by line. */
export function matchInvoice(
  po: Pick<PurchaseOrder, 'lines' | 'deliveryPence'>,
  items: Map<string, SupplierItem>,
  invoice: { netPence: number; vatPence: number; totalPence: number },
  tolerancePence: number,
  /** Optional invoice lines (portal invoices): each is matched against the order line and what arrived. */
  lines?: InvoiceLine[],
): MatchResult {
  const notes: string[] = []
  if (lines?.length) {
    for (const il of lines) {
      const i = po.lines.findIndex((l) => (il.supplierItemId && l.supplierItemId === il.supplierItemId) || items.get(l.supplierItemId)?.sku === il.sku)
      if (i < 0) { notes.push(`Line ${il.sku} is not on the order`); continue }
      const l = po.lines[i]
      const received = Math.floor((l.receivedUnits ?? 0) / (items.get(l.supplierItemId)?.packQty ?? 1))
      if (il.packs > received) notes.push(`Line ${il.sku}: billed ${il.packs} pack(s), ${received} arrived`)
      if (Math.abs(il.unitPricePence - l.unitPricePence) * il.packs > tolerancePence) notes.push(`Line ${il.sku}: price £${(il.unitPricePence / 100).toFixed(2)} differs from the order's £${(l.unitPricePence / 100).toFixed(2)}`)
    }
  }
  let expectedNet = po.deliveryPence
  let expectedVat = vatOf(po.deliveryPence)
  for (const l of po.lines) {
    const packQty = items.get(l.supplierItemId)?.packQty ?? 1
    const receivedPacks = Math.floor((l.receivedUnits ?? 0) / packQty)
    if (receivedPacks < l.packs) notes.push(`${l.packs - receivedPacks} pack(s) of a line not yet received`)
    const billable = Math.min(l.packs, receivedPacks)
    expectedNet += billable * l.unitPricePence
    expectedVat += vatOf(billable * l.unitPricePence, l.vatRate ?? DEFAULT_VAT)
  }
  if (Math.abs(invoice.netPence + invoice.vatPence - invoice.totalPence) > 1) notes.push('Invoice net + VAT does not add up to its total')
  const diff = invoice.netPence - expectedNet
  if (Math.abs(diff) > tolerancePence) notes.push(`Invoice net is ${diff > 0 ? 'over' : 'under'} what was received by £${(Math.abs(diff) / 100).toFixed(2)}`)
  if (Math.abs(invoice.vatPence - expectedVat) > tolerancePence) notes.push(`VAT differs from expected £${(expectedVat / 100).toFixed(2)}`)
  const blocking = notes.filter((n) => !n.includes('not yet received'))
  // Billing for goods not yet received is a mismatch only if the money is over what arrived (caught above).
  return { ok: blocking.length === 0, notes, expectedNetPence: expectedNet }
}

// ---------- v6: price per clinical unit, provenance and equivalents (C3, C8) ----------
// compareOffers above is unchanged: it compares one product. The functions below compare
// branded variants of one generic item, per clinical unit, and say where every price came from.


/** Default days before a price is called stale (C3): supplier files and invoices 90, the supplier portal 30. */
export const PRICE_FRESH_DAYS: Record<PriceSource, number> = { supplier_file: 90, invoice: 90, manual: 90, demo: 90, portal: 30 }

export const PRICE_SOURCE_LABEL: Record<PriceSource, string> = {
  supplier_file: 'Supplier price file', portal: 'Supplier portal', invoice: 'Last price paid', manual: 'Typed in', demo: 'Demo',
}

export interface Provenance {
  source: PriceSource
  label: string
  /** "Demo" on every demo price (C3), on screens, exports and order drafts. */
  demo: boolean
  date: string
  stale: boolean
  /** Short line for a screen, e.g. "Demo price · 4 Sept" or "Price from 4 Sept, may have changed". */
  text: string
}

const shortDate = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'June', 'July', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]
  return `${d.getUTCDate()} ${m}`
}

/** Where a price came from, how old it is and whether it is stale. */
export function priceProvenance(item: Pick<SupplierItem, 'priceSource' | 'priceSourceId' | 'priceUpdatedAt' | 'demo'>, now: string, sources: Pick<DataSource, 'id' | 'priceFreshDays'>[] = []): Provenance {
  const source: PriceSource = item.priceSource ?? 'manual'
  const demo = !!item.demo || source === 'demo'
  const fresh = sources.find((s) => s.id === item.priceSourceId)?.priceFreshDays ?? PRICE_FRESH_DAYS[source]
  const ageDays = (Date.parse(now) - Date.parse(item.priceUpdatedAt)) / 86_400_000
  const stale = Number.isFinite(ageDays) && ageDays > fresh
  const when = shortDate(item.priceUpdatedAt)
  const text = stale ? `Price from ${when}, may have changed` : `${demo ? 'Demo price' : PRICE_SOURCE_LABEL[source]} · ${when}`
  return { source, label: demo ? 'Demo' : PRICE_SOURCE_LABEL[source], demo, date: item.priceUpdatedAt, stale, text: demo && stale ? `Demo price. ${text}` : text }
}

/** "£0.52 per compule (Demo)" style text. Every demo price carries "Demo" (C3). */
export function perUnitText(pence: number, unit: string | undefined, demo: boolean): string {
  return `£${(pence / 100).toFixed(2)} per ${unit ?? 'unit'}${demo ? ' (Demo)' : ''}`
}

export interface EquivalentOffer {
  product: Pick<Product, 'id' | 'name'> & Partial<Pick<Product, 'brand' | 'productLine' | 'variantLabel'>>
  item: SupplierItem
  supplier: Supplier
  /** Price per clinical unit, ex VAT, in pence (may be fractional). */
  perUnitPence: number
  unitsPerPack: number
  provenance: Provenance
  /** True when this is the product that was asked for. */
  asked: boolean
}

export interface EquivalentInput {
  /** What was asked: a product, a generic item, or both (a product chosen for a generic). */
  productId?: string
  genericId?: string
  substitution?: Substitution
  listedProductIds?: string[]
  products: (Pick<Product, 'id' | 'name' | 'category' | 'archived' | 'genericId' | 'attributes'> & Partial<Pick<Product, 'brand' | 'productLine' | 'variantLabel' | 'mergedInto'>>)[]
  generics: Pick<GenericItem, 'id' | 'attributeSchemaId' | 'attributes' | 'category'>[]
  items: SupplierItem[]
  suppliers: Supplier[]
  ticked?: string[]
  sources?: Pick<DataSource, 'id' | 'priceFreshDays'>[]
  now: string
}

/**
 * Every offer for the products the dentist's policy allows, cheapest per clinical unit first.
 * The policy decides the set (C8): implants, components, biomaterials and medicines are always exact.
 */
export function compareEquivalents(input: EquivalentInput): EquivalentOffer[] {
  const allowed = allowedProducts(
    { productId: input.productId, genericId: input.genericId, substitution: input.substitution, listedProductIds: input.listedProductIds },
    input.products, input.generics,
  )
  const sById = new Map(input.suppliers.map((s) => [s.id, s]))
  const out: EquivalentOffer[] = []
  for (const p of allowed) {
    for (const i of input.items) {
      if (i.productId !== p.id || !sById.has(i.supplierId)) continue
      if (input.ticked && !input.ticked.includes(i.supplierId)) continue
      out.push({
        product: p, item: i, supplier: sById.get(i.supplierId)!, perUnitPence: pricePerUnit(i), unitsPerPack: unitsPerPack(i),
        provenance: priceProvenance(i, input.now, input.sources), asked: p.id === input.productId,
      })
    }
  }
  return out.sort((a, b) => Number(b.item.inStock !== false) - Number(a.item.inStock !== false) || a.perUnitPence - b.perUnitPence)
}

export interface EquivalentSuggestion {
  productId: string
  suggestedProductId: string
  supplierId: string
  supplierItemId: string
  savingPercent: number
  /** e.g. "Gradia Direct A2 is 18% cheaper per compule at Northfield (demo). Dr Shah allows any equivalent." */
  text: string
}

export interface EquivalentNeed {
  productId: string
  genericId?: string
  substitution?: Substitution
  listedProductIds?: string[]
  /** Who set the policy, for the sentence, e.g. "Dr Shah". */
  allowedBy?: string
}

/**
 * C8: a cheaper equivalent is only ever a suggestion beside the basket, never a swap.
 * Returns at most one suggestion per need, when an allowed variant is at least `minSavingPercent` cheaper per unit.
 */
export function suggestCheaperEquivalents(
  plan: Pick<Plan, 'bySupplier'>, needs: EquivalentNeed[], ctx: Omit<EquivalentInput, 'productId' | 'genericId' | 'substitution' | 'listedProductIds'> & { clinicalUnitOf?: (genericId?: string) => string | undefined; minSavingPercent?: number },
): EquivalentSuggestion[] {
  const out: EquivalentSuggestion[] = []
  const iById = new Map(ctx.items.map((i) => [i.id, i]))
  const pById = new Map(ctx.products.map((p) => [p.id, p]))
  for (const n of needs) {
    const line = plan.bySupplier.flatMap((s) => s.lines).find((l) => l.productId === n.productId)
    if (!line) continue
    const chosen = iById.get(line.supplierItemId)
    if (!chosen) continue
    const asked = pById.get(n.productId)
    const sub = effectiveSubstitution(n.substitution, asked?.category)
    if (sub === 'exact') continue
    const offers = compareEquivalents({ ...ctx, productId: n.productId, genericId: n.genericId ?? asked?.genericId, substitution: sub, listedProductIds: n.listedProductIds })
      .filter((o) => !o.asked && o.item.inStock !== false)
    const best = offers[0]
    if (!best) continue
    const mine = pricePerUnit(chosen)
    const saving = Math.round((1 - best.perUnitPence / mine) * 100)
    if (saving < (ctx.minSavingPercent ?? 5)) continue
    const unit = ctx.clinicalUnitOf?.(n.genericId ?? asked?.genericId) ?? 'unit'
    const where = `${best.supplier.name.replace(/\s*\(demo\)\s*$/i, '').replace(/\s+Dental Supply$/i, '')}${best.provenance.demo ? ' (demo)' : ''}`
    const name = best.product.productLine && best.product.variantLabel ? `${best.product.productLine} ${best.product.variantLabel}` : best.product.name
    const policy = sub === 'any_equivalent' ? 'allows any equivalent' : 'allows this one'
    out.push({
      productId: n.productId, suggestedProductId: best.product.id, supplierId: best.supplier.id, supplierItemId: best.item.id, savingPercent: saving,
      text: `${name} is ${saving}% cheaper per ${unit} at ${where}.${n.allowedBy ? ` ${n.allowedBy} ${policy}.` : ''}`,
    })
  }
  return out
}
