// Purchase order documents: a plain-text email summary and a small PDF built by hand
// (no PDF library, so it works offline and adds nothing to the bundle).

import type { Location, Product, PurchaseOrder, Supplier, SupplierItem } from './types'

export interface PODocContext {
  po: PurchaseOrder
  supplier: Supplier
  products: Map<string, Product>
  items: Map<string, SupplierItem>
  practiceName: string
  site?: Location
  deliveryAddress: string
  accountNumber?: string
  approvedByName?: string
}

const gbp = (p: number) => `£${(p / 100).toFixed(2)}`

export function poRows(ctx: PODocContext) {
  return ctx.po.lines.map((l) => {
    const item = ctx.items.get(l.supplierItemId)
    const product = ctx.products.get(l.productId)
    return {
      sku: item?.sku ?? '?', name: product?.name ?? l.productId, unit: product?.unit ?? '', packs: l.packs,
      packQty: item?.packQty ?? 1, price: l.unitPricePence, total: l.packs * l.unitPricePence,
      demo: !!item && (!!item.demo || item.priceSource === 'demo'),
    }
  })
}

export function poEmail(ctx: PODocContext) {
  const { po, supplier } = ctx
  const subject = `Purchase order ${po.ref} from ${ctx.practiceName}`
  const body = [
    `Dear ${supplier.name} orders team,`,
    '',
    `Please supply the items below against purchase order ${po.ref}. The PO is attached as ${poFileName(po)}.`,
    ctx.accountNumber ? `Account number: ${ctx.accountNumber}` : 'Account number: to be added by the practice',
    `Deliver to: ${ctx.deliveryAddress}`,
    '',
    ...poRows(ctx).map((r) => `${r.sku.padEnd(12)} x${String(r.packs).padEnd(4)} ${r.name} (${r.unit}) @ ${gbp(r.price)} = ${gbp(r.total)}${r.demo ? ' (Demo price)' : ''}`),
    '',
    ...(poRows(ctx).some((r) => r.demo) ? ['Prices marked Demo are made up for the demo. They are not quotes.', ''] : []),
    `Subtotal ${gbp(po.subtotalPence)} · Delivery ${gbp(po.deliveryPence)} · VAT ${gbp(po.vatPence)} · Total ${gbp(po.totalPence)}`,
    '',
    'Please reply to confirm prices, stock and the delivery date, quoting the PO number.',
    'Please do not substitute items without asking first.',
    '',
    `Approved by ${ctx.approvedByName ?? 'the practice'}`,
    ctx.practiceName,
  ].join('\n')
  return { subject, body }
}

export const poFileName = (po: PurchaseOrder) => `PO-${po.ref}.pdf`

// ---------- minimal PDF ----------

const WINANSI: Record<string, number> = { '£': 0xa3, '€': 0x80, '–': 0x96, '—': 0x97, '·': 0xb7, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '×': 0xd7 }

function encodeLatin(text: string): number[] {
  const out: number[] = []
  for (const ch of text) {
    if (WINANSI[ch] !== undefined) out.push(WINANSI[ch])
    else { const c = ch.charCodeAt(0); out.push(c < 256 ? c : 0x3f) }
  }
  return out
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')

interface TextOp { x: number; y: number; size: number; bold?: boolean; text: string }

/** Builds a valid single- or multi-page A4 PDF from positioned text and rules. */
export function buildPdf(pages: { text: TextOp[]; lines?: [number, number, number, number][] }[]): Uint8Array {
  const objects: number[][] = []
  const add = (s: string | number[]) => { objects.push(typeof s === 'string' ? encodeLatin(s) : s); return objects.length }
  const catalogId = add('') // placeholder, filled after pages
  const pagesId = add('')
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  const boldId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  const pageIds: number[] = []
  for (const p of pages) {
    const ops: string[] = []
    for (const [x1, y1, x2, y2] of p.lines ?? []) ops.push(`0.8 G ${x1} ${y1} m ${x2} ${y2} l S`)
    for (const t of p.text) ops.push(`BT /${t.bold ? 'F2' : 'F1'} ${t.size} Tf ${t.x} ${t.y} Td (${esc(t.text)}) Tj ET`)
    const content = encodeLatin(ops.join('\n'))
    const contentId = add([...encodeLatin(`<< /Length ${content.length} >>\nstream\n`), ...content, ...encodeLatin('\nendstream')])
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R /F2 ${boldId} 0 R >> >> /Contents ${contentId} 0 R >>`))
  }
  objects[catalogId - 1] = encodeLatin(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)
  objects[pagesId - 1] = encodeLatin(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`)

  const out: number[] = [...encodeLatin('%PDF-1.4\n'), 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]
  const offsets: number[] = []
  objects.forEach((body, i) => {
    offsets.push(out.length)
    out.push(...encodeLatin(`${i + 1} 0 obj\n`), ...body, ...encodeLatin('\nendobj\n'))
  })
  const xref = out.length
  out.push(...encodeLatin(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`))
  for (const o of offsets) out.push(...encodeLatin(`${String(o).padStart(10, '0')} 00000 n \n`))
  out.push(...encodeLatin(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`))
  return new Uint8Array(out)
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…`.replace('…', '.') : s)

export function poPdf(ctx: PODocContext): Uint8Array {
  const { po, supplier } = ctx
  const pages: { text: TextOp[]; lines: [number, number, number, number][] }[] = []
  let page = { text: [] as TextOp[], lines: [] as [number, number, number, number][] }
  pages.push(page)
  const T = (x: number, y: number, text: string, size = 10, bold = false) => page.text.push({ x, y, text, size, bold })
  T(50, 790, 'PURCHASE ORDER', 20, true)
  T(400, 790, po.ref, 14, true)
  T(50, 765, ctx.practiceName, 11, true)
  T(50, 750, `Deliver to: ${ctx.deliveryAddress}`)
  T(50, 735, `Supplier: ${supplier.name}${supplier.orderEmail ? ` <${supplier.orderEmail}>` : ''}`)
  if (ctx.accountNumber) T(50, 720, `Account: ${ctx.accountNumber}`)
  T(400, 765, `Date: ${(po.approvedAt ?? po.createdAt).slice(0, 10)}`)
  T(400, 750, `Status: ${po.status.replace(/_/g, ' ')}`)
  if (po.expectedBy) T(400, 735, `Expected by: ${po.expectedBy}`)
  let y = 690
  const head = () => {
    T(50, y, 'SKU', 9, true); T(140, y, 'Item', 9, true); T(370, y, 'Packs', 9, true); T(420, y, 'Pack price', 9, true); T(500, y, 'Line total', 9, true)
    page.lines.push([50, y - 5, 545, y - 5]); y -= 20
  }
  head()
  for (const r of poRows(ctx)) {
    if (y < 120) {
      page = { text: [], lines: [] }; pages.push(page); y = 790; head()
    }
    T(50, y, clip(r.sku, 16)); T(140, y, clip(`${r.demo ? 'Demo price · ' : ''}${r.name} (${r.unit})`, 44)); T(370, y, String(r.packs))
    T(420, y, gbp(r.price)); T(500, y, gbp(r.total)); y -= 16
  }
  page.lines.push([50, y + 8, 545, y + 8]); y -= 8
  for (const [k, v] of [['Subtotal', po.subtotalPence], ['Delivery', po.deliveryPence], ['VAT', po.vatPence], ['Total', po.totalPence]] as const) {
    T(420, y, k, 10, k === 'Total'); T(500, y, gbp(v), 10, k === 'Total'); y -= 15
  }
  y -= 15
  T(50, y, `Approved by: ${ctx.approvedByName ?? '-'}${po.approvedAt ? ` on ${po.approvedAt.slice(0, 10)}` : ''}`, 9)
  T(50, y - 14, 'Please quote the PO number on the delivery note and invoice. No substitutions without agreement.', 9)
  return buildPdf(pages)
}
