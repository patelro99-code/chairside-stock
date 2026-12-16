// Supplier catalogue, per practice account: in-stock toggle, lead time, and "Send a new price list".
// Only this supplier's own items: never another supplier's prices or the practice's stock.

import { useState } from 'react'
import { offerImageLicence, priceListCsvTemplate, proposePriceList, setItemStock } from '../lib/supplierPortal'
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
  const [offer, setOffer] = useState<{ credit: string; brands: string; terms: string; until: string }>()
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
                <div><b>{shortItem(i.name)}</b><small>{i.sku} · {gbp(i.pricePence)}{i.packQty > 1 ? ` / ${i.packQty}` : ''}{i.demo ? ' · Demo' : ''}{i.stockConfirmed ? '' : ' · stock not confirmed in 48 hours'}</small>
                  {i.manufacturerRef || i.gtin14 || i.packDescription ? <small className="sup-codes">{[i.manufacturerRef && `REF ${i.manufacturerRef}`, i.gtin14 && `GTIN ${i.gtin14}`, i.packDescription ?? (i.unitsPerPack ? `${i.unitsPerPack} per pack` : undefined), i.listPricePence !== undefined && `list ${gbp(i.listPricePence)}`].filter(Boolean).join(' · ')}</small> : <small className="sup-codes muted">Add REF, GTIN and pack details in your next price list</small>}
                </div>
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
      {views[0] ? (
        <div className="s-card" data-testid="image-licence">
          <b>Product pictures</b>
          {views[0].imageLicence === 'active' ? <p className="muted small-text">The practice shows your product images, credited as you asked.</p>
            : views[0].imageLicence === 'offered' ? <p className="muted small-text">You have offered your images. They show once the practice owner approves.</p>
            : !offer ? (
              <>
                <p className="muted small-text">The practice shows a plain illustration unless you allow your own product images. Pictures are never copied from your website.</p>
                <button className="xl block" onClick={() => setOffer({ credit: '', brands: '', terms: 'You may show our product images in your practice stock app.', until: '' })}>Offer your product images</button>
              </>
            ) : (
              <div className="stack">
                <label>How to credit them<input value={offer.credit} placeholder="Image: your company" onChange={(e) => setOffer({ ...offer, credit: e.target.value })} /></label>
                <label>Brands covered (commas)<input value={offer.brands} onChange={(e) => setOffer({ ...offer, brands: e.target.value })} /></label>
                <label>What the practice may do<textarea rows={3} value={offer.terms} onChange={(e) => setOffer({ ...offer, terms: e.target.value })} /></label>
                <label>Until (optional)<input type="date" value={offer.until} onChange={(e) => setOffer({ ...offer, until: e.target.value })} /></label>
                <button className="xl primary block" onClick={() => run(async () => { await offerImageLicence({ attributionText: offer.credit, brands: offer.brands.split(',').map((b) => b.trim()).filter(Boolean), terms: offer.terms, expiresAt: offer.until || undefined }); setOffer(undefined) }, 'Offered. The practice owner decides.')}>Send the offer</button>
                <button className="link-btn" onClick={() => setOffer(undefined)}>Never mind</button>
              </div>
            )}
        </div>
      ) : null}
      {!sending ? (
        <button className="xl primary block" onClick={async () => { setCsv(await priceListCsvTemplate()); setSending(true) }}>Send a new price list</button>
      ) : (
        <div className="s-card">
          <b>Send a new price list</b>
          <p className="muted small-text">Change the prices below (or paste your own CSV: sku, name, pack_qty, price, and if you can manufacturer_ref, gtin, units_per_pack, pack_description, list_price). Nothing changes until the practice accepts. Orders they've already approved keep their prices.</p>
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
