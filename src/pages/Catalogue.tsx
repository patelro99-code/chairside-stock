import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db, nowIso, uid } from '../lib/db'
import { parseCatalogueCsv } from '../lib/adapters'
import { toGtin14 } from '../lib/gs1'
import { PRACTICE_ID, upsertProduct, upsertSupplierItem } from '../lib/repo'
import { formatGBP, unitPrice } from '../lib/stock'
import { useCan, useToast } from '../components/ui'
import { PriceChanges } from '../components/PriceChanges'
import { stockConfirmed, STOCK_NOT_CONFIRMED } from '../lib/freshness'

export function Catalogue() {
  const canEdit = useCan('edit_catalogue')
  const toast = useToast()
  const [q, setQ] = useState('')
  const [importSupplier, setImportSupplier] = useState('')
  const data = useLiveQuery(async () => {
    const [products, items, suppliers, accounts] = await Promise.all([db.products.toArray(), db.supplierItems.toArray(), db.suppliers.toArray(), db.supplierAccounts.toArray()])
    return { products, items, suppliers, accounts }
  }, [])
  if (!data) return null
  const shown = data.products.filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()) || p.gtin?.includes(q))
    .sort((a, b) => a.name.localeCompare(b.name))
  const sName = (id: string) => data.suppliers.find((s) => s.id === id)?.name ?? id

  async function importFile(file: File) {
    const { rows, errors } = parseCatalogueCsv(await file.text())
    let added = 0, updated = 0
    for (const r of rows) {
      const existing = data!.items.find((i) => i.supplierId === importSupplier && i.sku === r.sku)
      let productId = existing?.productId
      if (!productId && r.gtin) productId = data!.products.find((p) => p.gtin === toGtin14(r.gtin!))?.id
      if (!productId) {
        productId = uid()
        await upsertProduct({ id: productId, practiceId: PRACTICE_ID, name: r.name, category: 'consumable', gtin: r.gtin ? toGtin14(r.gtin) : undefined, unit: 'each', trackBatch: false })
      }
      await upsertSupplierItem({ id: existing?.id ?? uid(), productId, supplierId: importSupplier, sku: r.sku, pricePence: r.pricePence, packQty: r.packQty, productUrl: r.productUrl, priceUpdatedAt: nowIso() })
      if (existing) updated++
      else added++
    }
    toast(`Imported ${added} new, ${updated} updated${errors.length ? `, ${errors.length} rows skipped` : ''}`)
  }

  return (
    <div>
      <h1>Catalogue &amp; prices</h1>
      <PriceChanges />
      <p className="muted">One master product per item, matched to each supplier's code and price. Prices come from your own price lists or invoices, imported as CSV. The app does not read prices from supplier websites.</p>
      {canEdit ? (
        <div className="card row">
          <select value={importSupplier} onChange={(e) => setImportSupplier(e.target.value)} style={{ flex: 1, minWidth: 180 }} aria-label="Supplier for import">
            <option value="">Import a supplier price list (CSV)…</option>
            {data.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <label className="btn small" style={{ marginBottom: 0, color: 'var(--ink)', opacity: importSupplier ? 1 : 0.45 }}>
            Choose CSV<input type="file" accept=".csv,text/csv" disabled={!importSupplier} style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = '' }} />
          </label>
          <span className="muted" style={{ fontSize: '0.8rem', width: '100%' }}>Columns: SKU/code, description, EAN/GTIN (optional), pack qty (optional), price ex VAT, URL (optional).</span>
        </div>
      ) : null}
      <input placeholder="Search name or barcode" value={q} onChange={(e) => setQ(e.target.value)} />
      {shown.map((p) => {
        const offers = data.items.filter((i) => i.productId === p.id).sort((a, b) => unitPrice(a) - unitPrice(b))
        return (
          <div className="card" key={p.id}>
            <div className="row"><b style={{ flex: 1 }}>{p.name}</b><span className="pill">{p.category.replace('_', ' ')}</span>{p.coshh?.hazardous ? <span className="pill warn">COSHH</span> : null}{p.trackBatch ? <span className="pill info">batch</span> : null}</div>
            <div className="muted" style={{ fontSize: '0.8rem' }}>{p.unit}{p.gtin ? ` · GTIN ${p.gtin}` : ''}</div>
            <table style={{ marginTop: 6 }}><tbody>{offers.map((o, i) => (
              <tr key={o.id}><td>{sName(o.supplierId)}</td><td className="muted">{o.sku}</td>
                <td className="num">{formatGBP(o.pricePence)}{o.packQty > 1 ? ` / ${o.packQty}` : ''}</td><td>{i === 0 ? <span className="pill ok">cheapest</span> : null}{o.inStock === false ? <span className="pill bad">out of stock</span> : !stockConfirmed(o, data.accounts.find((a) => a.supplierId === o.supplierId)) ? <span className="pill warn">{STOCK_NOT_CONFIRMED}</span> : null}</td></tr>
            ))}</tbody></table>
          </div>
        )
      })}
    </div>
  )
}
