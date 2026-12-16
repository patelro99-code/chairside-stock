// Desk view for dentists, practice managers and finance: everything live on one screen.
// Lays out as a grid on a laptop or tablet, stacks on a phone.

import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { positionsForSite, sendPO, tickedSupplierIds } from '../lib/purchasing'
import { bestAndFastest, compareOffers } from '../lib/pricing'
import { formatGBP } from '../lib/stock'
import { REQUEST_OPEN, label } from '../lib/machine'
import { useCan, useToast } from '../components/ui'
import { InvoicePill, POStatusPill, RequestStatusPill, SiteSelect, timeAgo, useSite, useTick } from '../components/workflow'
import type { POStatus } from '../lib/types'

const BOARD: { title: string; statuses: POStatus[] }[] = [
  { title: 'Draft', statuses: ['draft', 'rejected'] },
  { title: 'Approval', statuses: ['pending_approval', 'changes_proposed'] },
  { title: 'To send', statuses: ['approved', 'sending', 'send_failed'] },
  { title: 'With supplier', statuses: ['sent', 'acknowledged', 'dispatched'] },
  { title: 'Delivered', statuses: ['part_received', 'received'] },
]

export function Command() {
  useTick()
  const toast = useToast()
  const canSend = useCan('send_po')
  const [siteId, setSiteId] = useSite()
  const d = useLiveQuery(async () => {
    const [requests, products, locations, users, pos, suppliers, emails, receipts, invoices, positions, items, ticked] = await Promise.all([
      db.requests.where('siteId').equals(siteId).toArray(), db.products.toArray(), db.locations.toArray(), db.users.toArray(),
      db.pos.where('siteId').equals(siteId).toArray(), db.suppliers.toArray(), db.emails.orderBy('at').reverse().limit(8).toArray(),
      db.receipts.orderBy('at').reverse().limit(6).toArray(), db.invoices.toArray(), positionsForSite(siteId), db.supplierItems.toArray(), tickedSupplierIds(),
    ])
    const low = positions.filter((p) => p.onHand < p.min).sort((a, b) => a.onHand / Math.max(1, a.min) - b.onHand / Math.max(1, b.min))
    const matrix = low.filter((p) => p.toOrder > 0).slice(0, 6).map((p) => {
      const offers = compareOffers(p.productId, p.toOrder, items, suppliers, ticked)
      return { p, offers: offers.length, ...bestAndFastest(offers) }
    })
    return {
      requests: requests.filter((r) => REQUEST_OPEN.includes(r.status)).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.requestedAt.localeCompare(b.requestedAt)),
      doneToday: requests.filter((r) => r.fulfilledAt && r.fulfilledAt.slice(0, 10) === new Date().toISOString().slice(0, 10)).length,
      products: new Map(products.map((p) => [p.id, p])), locations, users: new Map(users.map((u) => [u.id, u])),
      pos, suppliers: new Map(suppliers.map((s) => [s.id, s])), emails, receipts, low, matrix,
      invoices: invoices.filter((i) => i.status !== 'paid').sort((a, b) => a.dueAt.localeCompare(b.dueAt)),
      poById: new Map(pos.map((p) => [p.id, p])),
    }
  }, [siteId])
  if (!d) return null
  const pname = (id: string) => d.products.get(id)?.name ?? id
  const room = (id: string) => d.locations.find((l) => l.id === id)?.name ?? id
  const sname = (id: string) => d.suppliers.get(id)?.name ?? id

  return (
    <div className="command">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ margin: 0 }}>Command view</h1>
        <SiteSelect value={siteId} onChange={setSiteId} />
      </div>
      <div className="cmd-grid">
        <section className="panel">
          <header><b>Live chairside requests</b><span className="muted">{d.requests.length} open · {d.doneToday} done today</span></header>
          {d.requests.map((r) => (
            <Link key={r.id} to={`/requests/${r.id}`} className={`cmd-row${r.urgent ? ' urgent' : ''}`}>
              <span>{r.urgent ? '⚡ ' : ''}<b>{pname(r.productId)}</b>{r.qty > 1 ? ` ×${r.qty}` : ''} <span className="muted">· {room(r.roomId)} · {timeAgo(r.requestedAt)}</span></span>
              <RequestStatusPill status={r.status} />
            </Link>
          ))}
          {!d.requests.length ? <p className="muted">No open requests.</p> : null}
        </section>

        <section className="panel">
          <header><b>Running low</b><Link to="/orders">Reorder</Link></header>
          <table className="small-text"><thead><tr><th>Item</th><th className="num">Have</th><th className="num">On order</th><th className="num">Min</th></tr></thead>
            <tbody>{d.low.slice(0, 10).map((p) => (
              <tr key={p.productId} className={p.toOrder ? 'row-due' : ''}><td>{pname(p.productId)}</td><td className="num">{p.onHand}</td><td className="num">{p.onOrder || ''}</td><td className="num">{p.min}</td></tr>
            ))}</tbody></table>
          {d.low.length > 10 ? <p className="muted small-text">+{d.low.length - 10} more</p> : null}
        </section>

        <section className="panel">
          <header><b>Supplier prices for what's due</b><Link to="/orders?tab=matrix">Matrix</Link></header>
          <table className="small-text"><thead><tr><th>Item</th><th>Best value</th><th>Fastest</th></tr></thead>
            <tbody>{d.matrix.map((m) => (
              <tr key={m.p.productId}><td>{pname(m.p.productId)} <span className="muted">×{m.p.toOrder}</span></td>
                <td>{m.best ? <>{m.best.supplier.name.split(' (')[0]} <span className="muted">{formatGBP(Math.round(m.best.perUnitIncVatPence))}/unit</span></> : '–'}</td>
                <td>{m.fastest ? <>{m.fastest.supplier.name.split(' (')[0]} <span className="muted">{m.fastest.leadTimeDays}d</span></> : '–'}</td></tr>
            ))}</tbody></table>
          {!d.matrix.length ? <p className="muted">Nothing due, or it's all on order.</p> : null}
        </section>

        <section className="panel wide">
          <header><b>Orders</b><Link to="/orders?tab=pos">All</Link></header>
          <div className="board">
            {BOARD.map((col) => {
              const list = d.pos.filter((p) => col.statuses.includes(p.status))
              return (
                <div key={col.title} className="board-col">
                  <div className="board-head">{col.title} <span className="muted">{list.length}</span></div>
                  {list.map((p) => (
                    <Link key={p.id} to={`/po/${p.id}`} className={`board-card${p.status === 'send_failed' ? ' bad' : ''}`}>
                      <b>{sname(p.supplierId).split(' (')[0]}</b>
                      <span className="muted">{p.ref} · {formatGBP(p.totalPence)}</span>
                      {p.status !== col.statuses[0] || col.statuses.length > 1 ? <POStatusPill status={p.status} /> : null}
                    </Link>
                  ))}
                </div>
              )
            })}
          </div>
        </section>

        <section className="panel">
          <header><b>Email dispatch log</b></header>
          {d.emails.map((e) => {
            const po = d.poById.get(e.poId)
            return (
              <div key={e.id} className="cmd-row">
                <span><span className={`pill ${e.status === 'sent' ? 'ok' : 'bad'}`}>{e.status}</span> {po?.ref ?? e.poId} → {e.to} <span className="muted">· {timeAgo(e.at)}{e.error ? ` · ${e.error}` : ''}</span></span>
                {e.status === 'failed' && po?.status === 'send_failed' && canSend ? <button className="small" onClick={async () => { const r = await sendPO(po.id); toast(r.ok ? 'Sent' : `Failed again: ${r.error}`) }}>Retry</button> : null}
              </div>
            )
          })}
          {!d.emails.length ? <p className="muted">No emails yet.</p> : null}
        </section>

        <section className="panel">
          <header><b>Delivered</b><Link to="/goods-in">Book in</Link></header>
          {d.pos.filter((p) => ['sent', 'acknowledged', 'dispatched', 'part_received'].includes(p.status)).map((p) => (
            <div key={p.id} className="cmd-row"><span>{p.ref} · {sname(p.supplierId)} <span className="muted">{p.expectedBy ? `· due ${p.expectedBy}` : ''}</span></span><POStatusPill status={p.status} /></div>
          ))}
          {d.receipts.map((r) => {
            const issues = r.lines.filter((l) => l.discrepancy)
            return <div key={r.id} className="cmd-row"><span className="muted">Booked {d.poById.get(r.poId)?.ref ?? ''} {timeAgo(r.at)}</span>{issues.length ? <span className="pill warn">{issues.map((i) => label(i.discrepancy!)).join(', ')}</span> : <span className="pill ok">all OK</span>}</div>
          })}
        </section>

        <section className="panel">
          <header><b>Invoices and payments</b><Link to="/finance">Finance</Link></header>
          {d.invoices.map((i) => (
            <div key={i.id} className="cmd-row"><span>{sname(i.supplierId).split(' (')[0]} {i.number} · {formatGBP(i.totalPence)} <span className="muted">· due {i.dueAt}</span></span><InvoicePill status={i.status} /></div>
          ))}
          {!d.invoices.length ? <p className="muted">Nothing outstanding.</p> : null}
        </section>
      </div>
    </div>
  )
}
