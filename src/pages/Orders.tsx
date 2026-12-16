// Orders hub: what is below its reorder point (with stock on order netted off), the supplier
// price matrix on landed cost, and every purchase order by status.

import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import {
  evaluateReorder, getStrategy, positionsForSite, setDraftLine, setStrategy, setTickedSuppliers, submitPO, tickedSupplierIds,
} from '../lib/purchasing'
import { bestAndFastest, compareOffers, type Strategy } from '../lib/pricing'
import { formatGBP } from '../lib/stock'
import { PO_OPEN } from '../lib/machine'
import { cue } from '../lib/feedback'
import { useCan, useToast } from '../components/ui'
import { POStatusPill, SiteSelect, timeAgo, useSite } from '../components/workflow'
import type { POStatus } from '../lib/types'

type Tab = 'reorder' | 'matrix' | 'pos'

export function Orders() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab) ?? 'reorder'
  const [siteId, setSiteId] = useSite()
  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ margin: 0 }}>Orders</h1>
        <SiteSelect value={siteId} onChange={setSiteId} />
      </div>
      <div className="tabs" role="tablist">
        {([['reorder', 'Running low'], ['matrix', 'Compare prices'], ['pos', 'Orders']] as const).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setParams({ tab: k })}>{l}</button>
        ))}
      </div>
      {tab === 'reorder' ? <Reorder siteId={siteId} /> : tab === 'matrix' ? <Matrix siteId={siteId} /> : <POList siteId={siteId} />}
    </div>
  )
}

function SupplierTicks() {
  const suppliers = useLiveQuery(() => db.suppliers.toArray(), [])
  const ticked = useLiveQuery(() => tickedSupplierIds(), [])
  const strategy = useLiveQuery(() => getStrategy(), [])
  const [, force] = useState(0)
  if (!suppliers || !ticked) return null
  return (
    <details className="card">
      <summary><b>Suppliers and buying rule</b> <span className="muted">· {ticked.length} ticked · {strategy === 'fastest' ? 'fastest delivery' : strategy === 'preferred' ? 'preferred supplier' : 'best value'}</span></summary>
      <div className="row" style={{ margin: '10px 0' }}>
        <label style={{ margin: 0 }}>Buy by</label>
        <select style={{ width: 'auto' }} value={strategy} onChange={async (e) => { await setStrategy(e.target.value as Strategy); force((n) => n + 1) }}>
          <option value="best_value">Best value (landed cost inc VAT and delivery)</option>
          <option value="fastest">Fastest delivery</option>
          <option value="preferred">Preferred supplier, else best value</option>
        </select>
      </div>
      <div className="tick-grid">
        {suppliers.map((s) => (
          <label key={s.id} className="tick">
            <input type="checkbox" checked={ticked.includes(s.id)} onChange={async (e) => {
              await setTickedSuppliers(e.target.checked ? [...ticked, s.id] : ticked.filter((x) => x !== s.id)); force((n) => n + 1)
            }} />
            <span>{s.name}<small className="muted"> · Tier {s.tier}{s.onContract === false ? ' · off contract' : ''}{s.deliveryPence ? ` · £${(s.deliveryPence / 100).toFixed(2)} delivery${s.freeDeliveryOverPence ? ` (free over £${s.freeDeliveryOverPence / 100})` : ''}` : ' · free delivery'} · {s.leadTimeDays ?? 2}d</small></span>
          </label>
        ))}
      </div>
    </details>
  )
}

function Reorder({ siteId }: { siteId: string }) {
  const toast = useToast()
  const canDraft = useCan('draft_order')
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const [positions, products] = await Promise.all([positionsForSite(siteId), db.products.toArray(), db.pos.count(), db.movements.count()])
    return { positions: positions.sort((a, b) => Number(b.belowMin) - Number(a.belowMin) || a.onHand - a.min - (b.onHand - b.min)), products: new Map(products.map((p) => [p.id, p])) }
  }, [siteId])
  if (!data) return null
  const due = data.positions.filter((p) => p.toOrder > 0)
  const covered = data.positions.filter((p) => !p.belowMin && p.onOrder > 0 && p.onHand < p.min)
  return (
    <div>
      <SupplierTicks />
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><b>{due.length} item{due.length === 1 ? '' : 's'} to order</b><div className="muted small-text">Running low, after counting what is already on order. {covered.length ? `${covered.length} more are low but already covered by open orders.` : ''}</div></div>
          {canDraft ? <button className="primary" disabled={busy || !due.length} onClick={async () => {
            setBusy(true)
            try {
              const r = await evaluateReorder(siteId)
              cue('ok')
              toast(`${r.created.length} new draft order${r.created.length === 1 ? '' : 's'}, ${r.merged.length} updated${r.unsourced.length ? `, ${r.unsourced.length} not sourced` : ''}`)
            } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
          }}>Draft the orders</button> : null}
        </div>
        <table style={{ marginTop: 10 }}>
          <thead><tr><th>Item</th><th className="num">On hand</th><th className="num">On order</th><th className="num">Running low below</th><th className="num">Top up to</th><th className="num">To order</th></tr></thead>
          <tbody>{data.positions.filter((p) => p.onHand < p.min || p.onOrder).slice(0, 60).map((p) => (
            <tr key={p.productId} className={p.toOrder ? 'row-due' : ''}>
              <td>{data.products.get(p.productId)?.name}</td>
              <td className="num">{p.onHand}</td><td className="num">{p.onOrder || ''}</td><td className="num">&lt; {p.min}</td><td className="num">{p.max}</td>
              <td className="num"><b>{p.toOrder || '–'}</b></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </div>
  )
}

function Matrix({ siteId }: { siteId: string }) {
  const toast = useToast()
  const canDraft = useCan('draft_order')
  const [filterPick, setFilter] = useState<'due' | 'all'>()
  const [q, setQ] = useState('')
  const data = useLiveQuery(async () => {
    const [positions, products, items, suppliers, ticked] = await Promise.all([
      positionsForSite(siteId), db.products.toArray(), db.supplierItems.toArray(), db.suppliers.toArray(), tickedSupplierIds(),
    ])
    return { positions, products, items, suppliers: suppliers.filter((s) => ticked.includes(s.id)), ticked }
  }, [siteId])
  const anyDue = !!data?.positions.some((p) => p.toOrder > 0)
  const filter = filterPick ?? (anyDue ? 'due' : 'all')
  const rows = useMemo(() => {
    if (!data) return []
    const pos = new Map(data.positions.map((p) => [p.productId, p]))
    return data.products
      .filter((p) => (filter === 'all' || (pos.get(p.id)?.toOrder ?? 0) > 0) && p.name.toLowerCase().includes(q.toLowerCase()))
      .map((p) => {
        const units = Math.max(1, pos.get(p.id)?.toOrder ?? 1)
        const offers = compareOffers(p.id, units, data.items, data.suppliers, data.ticked)
        return { p, units, offers, ...bestAndFastest(offers) }
      })
      .filter((r) => r.offers.length)
  }, [data, filter, q])
  if (!data) return null
  const used = data.suppliers.filter((s) => rows.some((r) => r.offers.some((o) => o.supplier.id === s.id)))
  return (
    <div>
      <SupplierTicks />
      <div className="row" style={{ margin: '8px 0' }}>
        <select style={{ width: 'auto' }} value={filter} onChange={(e) => setFilter(e.target.value as 'due' | 'all')}><option value="due">Items to order</option><option value="all">All items</option></select>
        <input style={{ flex: 1, minWidth: 160 }} placeholder="Filter items" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <p className="muted small-text">Price per single unit inc VAT (pack sizes normalised). <span className="pill ok">best</span> best value · <span className="pill info">fast</span> fastest delivery · grey = out of stock. Tap a price to put it on that supplier's draft order.</p>
      <div className="matrix-wrap">
        <table className="matrix">
          <thead><tr><th>Item</th><th className="num">Need</th>{used.map((s) => <th key={s.id} className="num">{s.name.split(' (')[0]}</th>)}</tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.p.id}>
              <td>{r.p.name}<small className="muted"> · {r.p.unit}</small></td>
              <td className="num">{r.units}</td>
              {used.map((s) => {
                const o = r.offers.find((x) => x.supplier.id === s.id)
                if (!o) return <td key={s.id} className="num muted">–</td>
                const best = r.best?.item.id === o.item.id, fast = r.fastest?.item.id === o.item.id
                return (
                  <td key={s.id} className={`num cell${o.inStock ? '' : ' oos'}${best ? ' best' : ''}`}>
                    <button className="cell-btn" disabled={!canDraft || !o.inStock} title={`${o.packs} pack(s) of ${o.item.packQty} · ${formatGBP(o.netPence)} ex VAT · ${o.leadTimeDays}d${o.overageUnits ? ` · ${o.overageUnits} extra unit(s) from pack size` : ''}`}
                      onClick={async () => { try { await setDraftLine(siteId, o.item.id, o.packs); cue('ok'); toast(`${r.p.name}: ${o.packs} pack(s) on the ${s.name} draft`) } catch (e) { cue('error'); toast((e as Error).message) } }}>
                      {formatGBP(Math.round(o.perUnitIncVatPence))}
                      <small>{o.inStock ? `${o.leadTimeDays}d` : 'out'}{best ? ' · best' : ''}{fast && !best ? ' · fast' : ''}{o.item.demo || o.item.priceSource === 'demo' ? ' · Demo' : ''}</small>
                    </button>
                  </td>
                )
              })}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!rows.length ? <p className="muted">Nothing to show.</p> : null}
    </div>
  )
}

const GROUPS: { label: string; statuses: POStatus[] }[] = [
  { label: 'Drafts', statuses: ['draft', 'rejected'] },
  { label: 'Waiting for approval', statuses: ['pending_approval'] },
  { label: 'Supplier changes to check', statuses: ['changes_proposed'] },
  { label: 'Ready to send', statuses: ['approved', 'sending', 'send_failed'] },
  { label: 'With the supplier', statuses: ['sent', 'acknowledged', 'dispatched'] },
  { label: 'Part received', statuses: ['part_received'] },
  { label: 'Received / closed', statuses: ['received', 'closed', 'cancelled'] },
]

function POList({ siteId }: { siteId: string }) {
  const toast = useToast()
  const canDraft = useCan('draft_order')
  const data = useLiveQuery(async () => {
    const [pos, suppliers] = await Promise.all([db.pos.where('siteId').equals(siteId).toArray(), db.suppliers.toArray()])
    return { pos: pos.sort((a, b) => b.createdAt.localeCompare(a.createdAt)), suppliers: new Map(suppliers.map((s) => [s.id, s])) }
  }, [siteId])
  if (!data) return null
  const drafts = data.pos.filter((p) => p.status === 'draft' && p.lines.length)
  const openTotal = data.pos.filter((p) => PO_OPEN.includes(p.status)).reduce((s, p) => s + p.totalPence, 0)
  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between', margin: '6px 0' }}>
        <span className="muted">{formatGBP(openTotal)} on open orders</span>
        {canDraft && drafts.length ? <button className="primary" onClick={async () => {
          let auto = 0, sent = 0
          for (const d of drafts) { const r = await submitPO(d.id); if (r.status === 'approved') auto++; else sent++ }
          cue('ok'); toast(`${auto} auto-approved, ${sent} sent for sign-off`)
        }}>Submit {drafts.length} draft{drafts.length > 1 ? 's' : ''}</button> : null}
      </div>
      {GROUPS.map((g) => {
        const list = data.pos.filter((p) => g.statuses.includes(p.status))
        if (!list.length) return null
        return (
          <div key={g.label}>
            <h2>{g.label} <span className="muted">({list.length})</span></h2>
            <div className="card">
              {list.map((p) => (
                <Link key={p.id} to={`/po/${p.id}`} className="line po-line">
                  <div className="name"><b>{p.ref} · {data.suppliers.get(p.supplierId)?.name}</b>
                    <small className="muted">{p.lines.length} line{p.lines.length === 1 ? '' : 's'} · {formatGBP(p.totalPence)} · {p.source === 'auto_reorder' ? 'auto reorder' : 'manual'} · {timeAgo(p.createdAt)}{p.status === 'draft' ? ` · route: ${p.approvalRoute}` : ''}</small></div>
                  <POStatusPill status={p.status} />
                </Link>
              ))}
            </div>
          </div>
        )
      })}
      {!data.pos.length ? <p className="muted">No orders yet.</p> : null}
    </div>
  )
}
