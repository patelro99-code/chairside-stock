// "Price changes to review": a supplier's new price list waits here until someone accepts it.
// Orders already approved keep the prices they were approved at.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { acceptPriceList } from '../lib/purchasing'
import { cue } from '../lib/feedback'
import { useCan, useToast } from './ui'

const gbp = (p: number) => `£${(p / 100).toFixed(2)}`

export function PriceChanges() {
  const canEdit = useCan('edit_catalogue')
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const [props, items, suppliers, products] = await Promise.all([
      db.priceProposals.where('status').equals('pending').toArray(), db.supplierItems.toArray(), db.suppliers.toArray(), db.products.toArray(),
    ])
    return { props: props.sort((a, b) => a.submittedAt.localeCompare(b.submittedAt)), items, suppliers, products }
  }, [])
  if (!data?.props.length) return null
  const p = data.props[0]
  const supplier = data.suppliers.find((s) => s.id === p.supplierId)?.name.split(' (')[0] ?? 'A supplier'
  const rows = p.rows.map((r) => {
    const it = data.items.find((i) => (r.supplierItemId ? i.id === r.supplierItemId : i.supplierId === p.supplierId && i.sku.toLowerCase() === r.sku.toLowerCase()))
    return { r, it, name: (it && data.products.find((x) => x.id === it.productId)?.name) ?? r.name ?? r.sku }
  })
  return (
    <div className="s-card price-changes" data-testid="price-changes">
      <b>Price changes to review</b>
      <p className="muted">{supplier} sent new prices from {new Date(p.effectiveFrom + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}.{data.props.length > 1 ? ` 1 of ${data.props.length}.` : ''}</p>
      <table className="small-text">
        <thead><tr><th>Item</th><th className="num">Now</th><th className="num">New</th></tr></thead>
        <tbody>{rows.map(({ r, it, name }) => (
          <tr key={r.sku}><td>{name}{!it ? <small className="muted"> · not in your catalogue, skipped</small> : null}</td><td className="num">{it ? gbp(it.pricePence) : ''}</td>
            <td className={`num ${it && r.pricePence > it.pricePence ? 'up' : ''}`}><b>{gbp(r.pricePence)}</b></td></tr>
        ))}</tbody>
      </table>
      {canEdit ? <button className="xl primary block" disabled={busy} onClick={async () => {
        setBusy(true)
        try { const res = await acceptPriceList(p.id); cue('ok'); toast(`${res.changed} price${res.changed === 1 ? '' : 's'} updated${res.skipped.length ? `, ${res.skipped.length} skipped` : ''}. Approved orders keep their prices.`) }
        catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
      }}>Accept</button> : <p className="muted">The practice manager accepts price changes.</p>}
    </div>
  )
}
