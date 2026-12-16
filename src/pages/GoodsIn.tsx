// Goods in: pick the delivery's PO (or scan an item to find it), scan each box, then book it in.
// GS1 codes fill in lot and expiry; the checks happen on booking (wrong item, expired, recalled, short-dated, damaged).

import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { receivableFor, receiveGoods, type ReceiveInput } from '../lib/purchasing'
import { createReturn, returnLinesFromReceipt } from '../lib/returns'
import { resolveScan } from '../lib/lookup'
import { descendants } from '../lib/stock'
import { label } from '../lib/machine'
import { cue } from '../lib/feedback'
import { Scanner } from '../components/Scanner'
import { Counter, locationPath, useCan, useToast } from '../components/ui'
import { POStatusPill, SiteSelect, useSite } from '../components/workflow'
import { Icon } from '../simple/kit'
import type { GoodsReceipt } from '../lib/types'
import { AsnGoodsIn } from './AsnGoodsIn'

interface Line extends ReceiveInput { key: string }

export function GoodsIn() {
  const toast = useToast()
  const canReceive = useCan('receive')
  const [params, setParams] = useSearchParams()
  const [siteId, setSiteId] = useSite()
  const poId = params.get('po') ?? ''
  const asnId = params.get('asn') ?? ''
  const [lines, setLines] = useState<Line[]>([])
  const [result, setResult] = useState<GoodsReceipt>()
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const [pos, suppliers, products, locations, rules, items, asns] = await Promise.all([
      receivableFor(siteId), db.suppliers.toArray(), db.products.toArray(), db.locations.toArray(), db.rules.toArray(), db.supplierItems.toArray(),
      db.asns.where('status').equals('in_transit').toArray(),
    ])
    const open = new Set(pos.map((p) => p.id))
    const picked = asnId ? await db.asns.get(asnId) : undefined
    const pickedPo = picked ? await db.pos.get(picked.poId) : undefined
    return { picked, pickedPo, pos, asns: asns.filter((a) => open.has(a.poId)).sort((a, b) => a.expectedDate.localeCompare(b.expectedDate)), suppliers: new Map(suppliers.map((s) => [s.id, s])), products: new Map(products.map((p) => [p.id, p])), locations, rules, items: new Map(items.map((i) => [i.id, i])) }
  }, [siteId, asnId])
  const po = data?.pos.find((p) => p.id === poId) ?? (poId ? undefined : undefined)
  useEffect(() => { setLines([]); setResult(undefined) }, [poId])

  const store = useMemo(() => data?.locations.find((l) => l.store && l.parentId === siteId), [data, siteId])
  /** Each product goes to its home shelf on this site (where its reorder rule is), else the store room. */
  const homeOf = (productId: string) => {
    if (!data) return undefined
    const site = descendants(data.locations, siteId)
    return data.rules.find((r) => r.productId === productId && site.has(r.locationId))?.locationId
      ?? data.locations.find((l) => l.parentId === store?.id)?.id
  }

  async function onScan(code: string) {
    const r = await resolveScan(code)
    if (r.kind !== 'product') { cue('error'); toast(r.kind === 'unknown_product' ? `Barcode ${r.gtin} isn't in the catalogue yet` : 'Not a product barcode'); return }
    if (!po) {
      const candidates = await receivableFor(siteId, r.product.id)
      if (!candidates.length) { cue('warn'); toast(`No open order for ${r.product.name}`); return }
      setParams({ po: candidates[0].id })
      toast(`Found ${candidates[0].ref}`)
    }
    const onPo = (po ?? (await receivableFor(siteId, r.product.id))[0])?.lines.some((l) => l.productId === r.product.id)
    cue(onPo ? 'ok' : 'warn')
    if (!onPo) toast(`${r.product.name} is not on this order`)
    setLines((ls) => {
      const k = `${r.product.id}|${r.lot ?? ''}`
      const i = ls.findIndex((l) => l.key === k)
      if (i >= 0) { const c = [...ls]; c[i] = { ...c[i], units: c[i].units + 1 }; return [c[i], ...c.filter((_, j) => j !== i)] }
      return [{ key: k, productId: r.product.id, units: 1, lot: r.lot, expiry: r.expiry, locationId: homeOf(r.product.id) }, ...ls]
    })
  }

  if (!canReceive) return <div className="banner">Your role can't book in deliveries.</div>
  if (!data) return null

  const asn = data.picked
  const asnPo = data.pickedPo
  if (asn && asnPo) {
    return <AsnGoodsIn key={asn.id} po={asnPo} asn={asn} supplierName={data.suppliers.get(asnPo.supplierId)?.name.split(' (')[0] ?? ''} products={data.products}
      homeOf={homeOf} pathOf={(id) => locationPath(data.locations, id)} onBack={() => setParams({})} />
  }

  if (result) {
    const issues = result.lines.filter((l) => l.discrepancy)
    return (
      <div>
        <h1>Delivery booked in</h1>
        <div className={`alert ${issues.length ? 'warn' : 'ok'}`}>{result.lines.reduce((s, l) => s + l.accepted, 0)} units added to stock. {issues.length ? `${issues.length} line(s) need attention.` : 'Everything matched the order.'}</div>
        <div className="card">
          {result.lines.map((l, i) => (
            <div className="line" key={i}>
              <div className="name"><b>{data.products.get(l.productId)?.name}</b><small className="muted">{l.accepted} of {l.units} accepted{l.lot ? ` · lot ${l.lot}` : ''}{l.expiry ? ` · exp ${l.expiry}` : ''}</small></div>
              {l.discrepancy ? <span className={`pill ${['expired', 'recalled', 'wrong_item'].includes(l.discrepancy) ? 'bad' : 'warn'}`}>{label(l.discrepancy)}</span> : <span className="pill ok">OK</span>}
              {l.note ? <small className="muted" style={{ flexBasis: '100%' }}>{l.note}</small> : null}
            </div>
          ))}
        </div>
        {returnLinesFromReceipt(result).length ? (
          <button className="xl primary block" onClick={async () => {
            try { await createReturn(result.poId, returnLinesFromReceipt(result)); cue('ok'); toast('Return requested. The supplier is asked to collect.') } catch (e) { cue('error'); toast((e as Error).message) }
          }}>Send back {returnLinesFromReceipt(result).reduce((s, l) => s + l.units, 0)} item(s)</button>
        ) : null}
        <div className="row"><Link className="btn primary" to={`/po/${result.poId}`}>Open the order</Link><button onClick={() => { setResult(undefined); setParams({}) }}>Next delivery</button></div>
      </div>
    )
  }

  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ margin: 0 }}>Delivered</h1>
        <SiteSelect value={siteId} onChange={(s) => { setSiteId(s); setParams({}) }} />
      </div>
      {!po ? (
        <>
          {data.asns.length ? (
            <>
              <h2 className="s-h2">Pick the shipment</h2>
              <div className="s-list">
                {data.asns.map((a) => {
                  const p = data.pos.find((x) => x.id === a.poId)!
                  return (
                    <button key={a.id} type="button" className="todo" onClick={() => setParams({ asn: a.id })}>
                      <span className="todo-ico"><Icon name="truck" /></span>
                      <span className="todo-text"><b>{data.suppliers.get(p.supplierId)?.name.split(' (')[0]} · {a.lines.reduce((n, l) => n + l.units, 0)} items</b><small>{p.ref} · {a.carrier ?? 'courier'} · due {new Date(a.expectedDate + 'T12:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}</small></span>
                      <Icon name="chevron" size={22} className="todo-chev" />
                    </button>
                  )
                })}
              </div>
              <h2 className="s-h2">Or pick the order</h2>
            </>
          ) : null}
          <p className="muted">Pick the order this delivery is for, or just scan a box and the app will find it.</p>
          <div className="card">
            {data.pos.map((p) => (
              <button key={p.id} className="line po-line as-button" onClick={() => setParams({ po: p.id })}>
                <div className="name"><b>{p.ref} · {data.suppliers.get(p.supplierId)?.name}</b><small className="muted">{p.lines.length} lines{p.expectedBy ? ` · expected ${p.expectedBy}` : ''}</small></div>
                <POStatusPill status={p.status} />
              </button>
            ))}
            {!data.pos.length ? <p className="muted">No orders waiting for delivery at this site.</p> : null}
          </div>
        </>
      ) : (
        <div className="card">
          <div className="row" style={{ justifyContent: 'space-between' }}><b>{po.ref} · {data.suppliers.get(po.supplierId)?.name}</b><button className="small" onClick={() => setParams({})}>Change</button></div>
          <table className="small-text" style={{ marginTop: 6 }}>
            <thead><tr><th>Ordered</th><th className="num">Units</th><th className="num">Already in</th><th className="num">Scanned now</th></tr></thead>
            <tbody>{po.lines.map((l) => {
              const ordered = l.packs * (data.items.get(l.supplierItemId)?.packQty ?? 1)
              const now = lines.filter((x) => x.productId === l.productId).reduce((s, x) => s + x.units, 0)
              const total = (l.receivedUnits ?? 0) + now
              return <tr key={l.supplierItemId} className={total === ordered ? 'row-ok' : total > ordered ? 'row-due' : ''}><td>{data.products.get(l.productId)?.name}</td><td className="num">{ordered}</td><td className="num">{l.receivedUnits ?? 0}</td><td className="num"><b>{now || ''}</b></td></tr>
            })}</tbody>
          </table>
          <p className="muted small-text">One scan = one unit (one box, bag or item as listed in the catalogue). Items without a barcode: add what's still to come and adjust the counts.</p>
          <button className="small" onClick={() => setLines((ls) => {
            const add: Line[] = []
            for (const l of po.lines) {
              const ordered = l.packs * (data.items.get(l.supplierItemId)?.packQty ?? 1)
              const have = (l.receivedUnits ?? 0) + ls.filter((x) => x.productId === l.productId).reduce((s2, x) => s2 + x.units, 0)
              if (ordered > have) add.push({ key: `${l.productId}|manual`, productId: l.productId, units: ordered - have, locationId: homeOf(l.productId) })
            }
            return [...ls, ...add]
          })}>Add everything still to come</button>
        </div>
      )}

      <Scanner hint="Scan each box as you unpack it" paused={busy} onScan={onScan} />

      {lines.length ? (
        <div className="card">
          {lines.map((l, i) => {
            const p = data.products.get(l.productId)
            return (
              <div className="line" key={l.key}>
                <div className="name"><b>{p?.name}</b><small className="muted">{l.lot ? `lot ${l.lot}` : p?.trackBatch ? 'no lot scanned' : ''}{l.expiry ? ` · exp ${l.expiry}` : ''} · to {locationPath(data.locations, l.locationId)}</small></div>
                <Counter value={l.units} onChange={(n) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, units: n } : x)))} />
                <label className="row small-text" style={{ margin: 0 }}>Damaged <input style={{ width: 64, minHeight: 40 }} inputMode="numeric" value={l.damagedUnits ?? 0} onChange={(e) => setLines((ls) => ls.map((x, j) => (j === i ? { ...x, damagedUnits: Number(e.target.value.replace(/\D/g, '')) || 0 } : x)))} /></label>
              </div>
            )
          })}
          <button className="xl primary block" disabled={busy || !po} onClick={async () => {
            setBusy(true)
            try {
              const r = await receiveGoods(po!.id, homeOf(lines[0].productId) ?? store!.id, lines)
              cue(r.lines.some((l) => l.discrepancy) ? 'warn' : 'ok')
              setResult(r); setLines([])
            } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
          }}>Book in {lines.reduce((s, l) => s + l.units, 0)} units</button>
        </div>
      ) : null}
    </div>
  )
}
