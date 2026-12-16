// One adapter interface for every supplier, in tiers (see the Phase 0 brief).
// Tier A: official API/punchout/EDI — only with a signed agreement and practice-held credentials. None live yet.
// Tier B: order as CSV / email in the supplier's format, plus catalogue CSV import.
// Tier C: assisted ordering — a checklist and links to the supplier's own site; a person places the order.
// No adapter logs in to a supplier site, scrapes it, or stores supplier passwords or card details.

import type { OrderLine, Product, Supplier, SupplierItem } from './types'
import { formatGBP } from './stock'

export interface OrderHandoff {
  supplierId: string
  supplierName: string
  tier: Supplier['tier']
  /** A real pre-filled basket URL, only when the supplier publicly supports one. */
  basketUrl?: string
  /** Per-line links to the product on the supplier's own site (stored URL, then search URL, then homepage). */
  lineLinks: { productName: string; sku: string; packs: number; url: string }[]
  /** Plain-text checklist to copy into the supplier's quick-order box or read down the phone. */
  checklist: string
  csv: string
  /** mailto: link with a pre-written order email, when the supplier takes email orders. */
  mailto?: string
  totalPence: number
  /** Which handoff the UI should lead with. */
  mode: 'basket_link' | 'email_order' | 'assisted_checklist'
}

export interface SupplierAdapter {
  tier: Supplier['tier']
  buildHandoff(supplier: Supplier, lines: OrderLine[], ctx: HandoffContext): OrderHandoff
}

export interface HandoffContext {
  products: Map<string, Product>
  items: Map<string, SupplierItem>
  practiceName: string
  siteName: string
  accountNumber?: string
  orderRef: string
}

const csvCell = (v: string | number) => {
  const s = String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function productLink(supplier: Supplier, item: SupplierItem): string {
  if (item.productUrl) return item.productUrl
  if (supplier.searchUrlTemplate) return supplier.searchUrlTemplate.replace('{q}', encodeURIComponent(item.sku))
  return supplier.website
}

export function basketUrl(supplier: Supplier, lines: { sku: string; packs: number }[]): string | undefined {
  // Template form: "https://example/cart?add={items}" with items "SKU:QTY,SKU:QTY". Only used when verified.
  if (!supplier.basketUrlTemplate) return undefined
  const items = lines.map((l) => `${encodeURIComponent(l.sku)}:${l.packs}`).join(',')
  return supplier.basketUrlTemplate.replace('{items}', items)
}

/** C3: a demo price says "Demo" wherever it goes, exports and order drafts included. */
export const isDemoPrice = (item: Pick<SupplierItem, 'demo' | 'priceSource'>) => !!item.demo || item.priceSource === 'demo'

function common(supplier: Supplier, lines: OrderLine[], ctx: HandoffContext) {
  const rows = lines.map((l) => {
    const item = ctx.items.get(l.supplierItemId)!
    const product = ctx.products.get(l.productId)!
    return { l, item, product }
  })
  const lineLinks = rows.map(({ l, item, product }) => ({
    productName: product.name, sku: item.sku, packs: l.packs, url: productLink(supplier, item),
  }))
  const totalPence = lines.reduce((s, l) => s + l.packs * l.unitPricePence, 0)
  const checklist = [
    `${supplier.name} order ${ctx.orderRef} for ${ctx.practiceName}, ${ctx.siteName}`,
    ...rows.map(({ l, item, product }) => `[ ] ${item.sku}  x${l.packs}  ${product.name}${isDemoPrice(item) ? '  (Demo price)' : ''}`),
    `Estimated total ${formatGBP(totalPence)} ex VAT (practice-entered prices — check on the supplier site)`,
    ...(rows.some(({ item }) => isDemoPrice(item)) ? ['Prices marked Demo are made up for the demo. They are not quotes.'] : []),
  ].join('\n')
  const csv = [
    ['Order ref', 'Supplier SKU', 'Product', 'Packs', 'Pack size', 'Unit price ex VAT', 'Line total ex VAT', 'Price note'].join(','),
    ...rows.map(({ l, item, product }) => [
      ctx.orderRef, item.sku, product.name, l.packs, item.packQty,
      (l.unitPricePence / 100).toFixed(2), ((l.packs * l.unitPricePence) / 100).toFixed(2), isDemoPrice(item) ? 'Demo' : '',
    ].map(csvCell).join(',')),
  ].join('\n')
  return { lineLinks, totalPence, checklist, csv }
}

export const tierCAdapter: SupplierAdapter = {
  tier: 'C',
  buildHandoff(supplier, lines, ctx) {
    const c = common(supplier, lines, ctx)
    const bUrl = basketUrl(supplier, c.lineLinks)
    return {
      supplierId: supplier.id, supplierName: supplier.name, tier: supplier.tier, ...c,
      basketUrl: bUrl, mode: bUrl ? 'basket_link' : 'assisted_checklist',
    }
  },
}

export const tierBAdapter: SupplierAdapter = {
  tier: 'B',
  buildHandoff(supplier, lines, ctx) {
    const base = tierCAdapter.buildHandoff(supplier, lines, ctx)
    let mailto: string | undefined
    if (supplier.orderEmail) {
      const body = [
        `Please supply the following for ${ctx.practiceName}, ${ctx.siteName}.`,
        ctx.accountNumber ? `Account number: ${ctx.accountNumber}` : 'Account number: (add before sending)',
        `Our order reference: ${ctx.orderRef}`, '',
        ...base.lineLinks.map((l) => `${l.sku}  x${l.packs}  ${l.productName}`), '',
        'Please confirm prices and delivery date. Thank you.',
      ].join('\n')
      mailto = `mailto:${supplier.orderEmail}?subject=${encodeURIComponent(`Order ${ctx.orderRef} – ${ctx.practiceName}`)}&body=${encodeURIComponent(body)}`
    }
    return { ...base, tier: 'B', mailto, mode: base.basketUrl ? 'basket_link' : mailto ? 'email_order' : 'assisted_checklist' }
  },
}

/** Tier A placeholder: refuses until a signed agreement and credentials exist. */
export const tierAAdapter: SupplierAdapter = {
  tier: 'A',
  buildHandoff(supplier, lines, ctx) {
    // Until a real integration is contracted, behave like Tier B so nothing is ever sent automatically.
    return tierBAdapter.buildHandoff(supplier, lines, ctx)
  },
}

export function adapterFor(supplier: Supplier): SupplierAdapter {
  return supplier.tier === 'A' ? tierAAdapter : supplier.tier === 'B' ? tierBAdapter : tierCAdapter
}

// ---------- Tier B catalogue import ----------

export interface CatalogueRow { sku: string; name: string; gtin?: string; packQty: number; pricePence: number; productUrl?: string }

/** Parse a supplier catalogue/price CSV. Header names are matched loosely. */
export function parseCatalogueCsv(text: string): { rows: CatalogueRow[]; errors: string[] } {
  const lines = splitCsv(text)
  if (!lines.length) return { rows: [], errors: ['Empty file'] }
  const header = lines[0].map((h) => h.toLowerCase().trim())
  // Try each name in priority order, skipping columns already taken.
  const taken = new Set<number>()
  const find = (...names: string[]) => {
    for (const n of names) {
      const i = header.findIndex((h, idx) => !taken.has(idx) && h.includes(n))
      if (i >= 0) { taken.add(i); return i }
    }
    return -1
  }
  const iSku = find('sku', 'code', 'item')
  const iName = find('description', 'name', 'product')
  const iGtin = find('gtin', 'ean', 'barcode')
  const iPack = find('pack', 'qty', 'quantity')
  const iPrice = find('price', 'cost')
  const iUrl = find('url', 'link')
  const errors: string[] = []
  if (iSku < 0 || iPrice < 0) return { rows: [], errors: ['Need at least SKU and price columns'] }
  const rows: CatalogueRow[] = []
  lines.slice(1).forEach((cols, n) => {
    if (cols.every((c) => !c.trim())) return
    const price = Number(String(cols[iPrice] ?? '').replace(/[£,\s]/g, ''))
    if (!cols[iSku] || !Number.isFinite(price)) { errors.push(`Row ${n + 2}: missing SKU or price`); return }
    rows.push({
      sku: cols[iSku].trim(),
      name: (iName >= 0 && iName !== iSku ? cols[iName] : cols[iSku]).trim(),
      gtin: iGtin >= 0 ? cols[iGtin]?.trim() || undefined : undefined,
      packQty: iPack >= 0 ? Math.max(1, Number(cols[iPack]) || 1) : 1,
      pricePence: Math.round(price * 100),
      productUrl: iUrl >= 0 ? cols[iUrl]?.trim() || undefined : undefined,
    })
  })
  return { rows, errors }
}

export function splitCsv(text: string): string[][] {
  const out: string[][] = []
  let row: string[] = []
  let cell = ''
  let q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell); out.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell || row.length) { row.push(cell); out.push(row) }
  return out
}
