// Supplier catalogue, per practice account: in-stock toggle, lead time, and "Send a new price list".
// Only this supplier's own items: never another supplier's prices or the practice's stock.

import { useState } from 'react'
import { priceListCsvTemplate, proposePriceList, setItemStock } from '../lib/supplierPortal'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'
import { Empty, Title } from '../simple/kit'
import { gbp, isoDay, shortItem, useCatalogue } from './shared'

export function SupplierCatalogue() {
  const views = useCatalogue()
  const toast = useToast()
  const [sending, setSending] = useState(false)
  const [csv, setCsv] = useState('')
  const [from, setFrom] = useState(isoDay(7))
  if (!views) return null
  if (!views.length) return <div className="screen"><Title>Catalogue</Title><Empty icon="list" title="No practice accounts">A practice links your account to the app first.</Empty></div>

  async function run(fn: () => Promise<unknown>, ok: string) {
    try { await fn(); cue('ok'); toast(ok) } catch (e) { cue('error'); toast((e as Error).message) }
  }

  return (
    <div className="screen">
      <Title sub="What the practice sees when it compares offers">Catalogue</Title>
      {views.map((v) => (
        <div key={v.accountId}>
          <h2 className="s-h2">{v.practiceName}{v.accountNumber ? ` · ${v.accountNumber}` : ''}</h2>
          {v.pendingPriceLists ? <p className="muted">{v.pendingPriceLists} price list waiting for the practice to accept.</p> : null}
          <div className="s-list">
            {v.items.map((i) => (
              <div key={i.supplierItemId} className="s-card sup-item">
                <div><b>{shortItem(i.name)}</b><small>{i.sku} · {gbp(i.pricePence)}{i.packQty > 1 ? ` / ${i.packQty}` : ''}{i.stockConfirmed ? '' : ' · stock not confirmed in 48 hours'}</small></div>
                <div className="sup-item-ctl">
                  <button type="button" className={`switch-row compact${i.inStock ? ' on' : ''}`} aria-pressed={i.inStock}
                    onClick={() => run(() => setItemStock(i.supplierItemId, !i.inStock), i.inStock ? 'Marked out of stock' : 'Marked in stock')}>
                    <span>{i.inStock ? 'In stock' : 'Out of stock'}</span><span className="switch" aria-hidden="true"><span /></span>
                  </button>
                  <label className="lead">Days<select aria-label={`Lead time for ${i.sku}`} value={i.leadTimeDays ?? 2} onChange={(e) => run(() => setItemStock(i.supplierItemId, i.inStock, Number(e.target.value)), 'Lead time saved')}>
                    {[1, 2, 3, 5, 7, 10, 14].map((d) => <option key={d} value={d}>{d}</option>)}
                  </select></label>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {!sending ? (
        <button className="xl primary block" onClick={async () => { setCsv(await priceListCsvTemplate()); setSending(true) }}>Send a new price list</button>
      ) : (
        <div className="s-card">
          <b>Send a new price list</b>
          <p className="muted small-text">Change the prices below (or paste your own CSV: sku, name, pack_qty, price). Nothing changes until the practice accepts. Orders they've already approved keep their prices.</p>
          <textarea rows={8} value={csv} onChange={(e) => setCsv(e.target.value)} aria-label="Price list CSV" />
          <label>Prices start<input type="date" min={isoDay(0)} value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="btn block">Or choose a CSV file<input type="file" accept=".csv,text/csv" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) setCsv(await f.text()) }} /></label>
          <button className="xl primary block" onClick={() => run(async () => { await proposePriceList(csv, from); setSending(false) }, 'Sent. The practice reviews it in their app.')}>Send to the practice</button>
          <button className="link-btn" onClick={() => setSending(false)}>Never mind</button>
        </div>
      )}
    </div>
  )
}
