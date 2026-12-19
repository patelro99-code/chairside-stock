import { DemoTag } from '../ui/catalogue'
import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import {
  approvePO, cancelPO, closeShort, markAcknowledged, markDispatched, markPlacedManually, poContext, rejectPO, reopenPO, sendPO,
  setDraftLine, submitPO,
} from '../lib/purchasing'
import { adapterFor } from '../lib/adapters'
import { poEmail, poFileName, poPdf } from '../lib/podoc'
import { canTransition, label, PO_FLOW, PO_RECEIVABLE } from '../lib/machine'
import { formatGBP } from '../lib/stock'
import { emailAdapter } from '../lib/integrations'
import { cue } from '../lib/feedback'
import { useCan, useToast, useUser } from '../components/ui'
import { InvoicePill, POStatusPill, POTrack } from '../components/workflow'
import { ReturnsCard } from '../components/Returns'
import { ChangesCard, useChanges } from '../components/Changes'
import { orderTimeline } from '../lib/timeline'
import { accountForSupplier } from '../lib/repo'

function download(name: string, bytes: Uint8Array | string, type: string) {
  const blob = new Blob([bytes as BlobPart], { type })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

export function PODetail() {
  const { id = '' } = useParams()
  const toast = useToast()
  const user = useUser()
  const canDraft = useCan('draft_order'), canApprove = useCan('approve_order'), canSend = useCan('send_po'), canReceive = useCan('receive')
  const [preview, setPreview] = useState<{ subject: string; body: string }>()
  const [busy, setBusy] = useState(false)
  const [byHand, setByHand] = useState(false)
  const changes = useChanges({ poId: id })
  const data = useLiveQuery(async () => {
    const po = await db.pos.get(id)
    if (!po) return undefined
    const shipmentEvents = await db.shipmentEvents.where('poId').equals(id).toArray()
    const [supplier, products, items, users, emails, invoices, receipts, asns, returns, credits, supplierUsers, account] = await Promise.all([
      db.suppliers.get(po.supplierId), db.products.toArray(), db.supplierItems.toArray(), db.users.toArray(),
      db.emails.where('poId').equals(id).toArray(), db.invoices.where('poId').equals(id).toArray(), db.receipts.where('poId').equals(id).toArray(),
      db.asns.where('poId').equals(id).toArray(), db.returns.where('poId').equals(id).toArray(), db.creditNotes.where('poId').equals(id).toArray(),
      db.supplierUsers.toArray(), accountForSupplier(po.supplierId),
    ])
    const names = new Map<string, string>([...users, ...supplierUsers].map((u) => [u.id, u.name.split(' (')[0]]))
    return {
      po, supplier: supplier!, products: new Map(products.map((p) => [p.id, p])), items: new Map(items.map((i) => [i.id, i])),
      users: new Map(users.map((u) => [u.id, u])), emails: emails.sort((a, b) => b.at.localeCompare(a.at)), invoices, receipts,
      asns, shipmentEvents, returns, credits, names, portal: account?.portal === 'active',
    }
  }, [id])
  if (!data) return <p className="muted">Loading…</p>
  const { po, supplier, products, items } = data
  const who = (uid?: string) => (uid === 'system' ? 'Auto-approval' : uid ? data.names.get(uid) ?? uid : '')
  const itemName = (sid?: string) => { const it = sid ? items.get(sid) : undefined; return (it && products.get(it.productId)?.name) ?? 'an item' }
  const timeline = orderTimeline({ po, asns: data.asns, shipmentEvents: data.shipmentEvents, receipts: data.receipts, returns: data.returns, invoices: data.invoices, credits: data.credits, who, itemName })
  const can = (to: Parameters<typeof canTransition<typeof po.status>>[2]) => canTransition(PO_FLOW, po.status, to)

  async function act(fn: () => Promise<unknown>, msg: string) {
    setBusy(true)
    try { await fn(); cue('ok'); toast(msg) } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  const handoff = adapterFor(supplier).buildHandoff(supplier, po.lines, {
    products, items, practiceName: 'Riverside Dental Group (demo)', siteName: '', orderRef: po.ref,
  })

  return (
    <div>
      <Link to="/orders?tab=pos" className="muted">← Orders</Link>
      <div className="row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
        <h1 style={{ margin: 0 }}>{po.ref}</h1>
        <POStatusPill status={po.status} />
      </div>
      <p className="muted" style={{ marginTop: 4 }}>{supplier.name} · Tier {supplier.tier}{supplier.orderEmail ? ` · ${supplier.orderEmail}` : ' · no email ordering'} · {po.source === 'auto_reorder' ? 'raised by auto reorder' : 'raised by hand'} by {who(po.createdBy)}</p>
      <POTrack status={po.status} />
      <ChangesCard changes={changes} title="Supplier changes to check" />

      <div className="card timeline-card">
        <b>What's happened</b>
        <ol className="timeline" data-testid="order-timeline">
          {timeline.map((t, i) => (
            <li key={i} className={t.tone ?? ''}>
              <span className="tl-dot" aria-hidden="true" />
              <div><b>{t.title}</b> <small className="muted">{new Date(t.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>
                {t.detail ? <p>{t.detail}</p> : null}
                {t.link ? <a href={t.link.href} target="_blank" rel="noreferrer noopener">{t.link.text}</a> : null}
              </div>
            </li>
          ))}
        </ol>
      </div>

      <div className="card">
        <table>
          <thead><tr><th>Item</th><th className="hide-sm">SKU</th><th className="num">Packs</th><th className="num">Pack price</th><th className="num">Line</th><th className="num">Received</th></tr></thead>
          <tbody>{po.lines.map((l) => {
            const it = items.get(l.supplierItemId)
            const ordered = l.packs * (it?.packQty ?? 1)
            return (
              <tr key={l.supplierItemId}>
                <td>{products.get(l.productId)?.name}<small className="muted"> · {products.get(l.productId)?.unit}</small></td>
                <td className="muted hide-sm">{it?.sku}</td>
                <td className="num">{po.status === 'draft' && canDraft ? (
                  <span className="mini-counter">
                    <button className="small" onClick={() => setDraftLine(po.siteId, l.supplierItemId, l.packs - 1)} aria-label="One pack fewer">−</button>
                    {l.packs}
                    <button className="small" onClick={() => setDraftLine(po.siteId, l.supplierItemId, l.packs + 1)} aria-label="One pack more">+</button>
                  </span>
                ) : l.packs}</td>
                <td className="num">{formatGBP(l.unitPricePence)}{it && (it.demo || it.priceSource === 'demo') ? <> <DemoTag /></> : null}</td>
                <td className="num">{formatGBP(l.packs * l.unitPricePence)}</td>
                <td className="num">{l.receivedUnits ? `${l.receivedUnits}/${ordered}` : PO_RECEIVABLE.includes(po.status) ? `0/${ordered}` : ''}</td>
              </tr>
            )
          })}</tbody>
          <tfoot>
            <tr><td className="hide-sm" /><td colSpan={3} className="num muted">Subtotal</td><td className="num">{formatGBP(po.subtotalPence)}</td><td /></tr>
            <tr><td className="hide-sm" /><td colSpan={3} className="num muted">Delivery{supplier.freeDeliveryOverPence && po.deliveryPence ? ` (free over ${formatGBP(supplier.freeDeliveryOverPence)})` : ''}</td><td className="num">{formatGBP(po.deliveryPence)}</td><td /></tr>
            <tr><td className="hide-sm" /><td colSpan={3} className="num muted">VAT</td><td className="num">{formatGBP(po.vatPence)}</td><td /></tr>
            <tr><td className="hide-sm" /><td colSpan={3} className="num"><b>Total</b></td><td className="num"><b>{formatGBP(po.totalPence)}</b></td><td /></tr>
          </tfoot>
        </table>
        {supplier.minOrderPence && po.subtotalPence < supplier.minOrderPence ? <div className="alert warn">Under {supplier.name}'s minimum order of {formatGBP(supplier.minOrderPence)}.</div> : null}
      </div>

      <div className="card">
        <b>Approval</b> <span className={`pill ${po.approvalRoute === 'auto' ? 'ok' : 'warn'}`}>{po.approvalRoute === 'auto' ? 'auto-approve' : `${po.approvalRoute} sign-off`}</span>
        <ul className="muted small-text">{po.approvalReasons.map((r) => <li key={r}>{r}</li>)}</ul>
        {po.approvedBy ? <p className="small-text">Approved by {who(po.approvedBy)} {po.approvedAt ? new Date(po.approvedAt).toLocaleString('en-GB') : ''}</p> : null}
        {po.rejectedReason ? <div className="alert bad">Rejected: {po.rejectedReason}</div> : null}
        <div className="row">
          {po.status === 'draft' && canDraft ? <button className="primary" disabled={busy || !po.lines.length} onClick={() => act(() => submitPO(po.id, po.version), po.approvalRoute === 'auto' ? 'Auto-approved' : 'Sent for sign-off')}>{po.approvalRoute === 'auto' ? 'Submit (auto-approves)' : 'Submit for approval'}</button> : null}
          {po.status === 'pending_approval' && canApprove ? <>
            <button className="primary" disabled={busy} onClick={() => act(() => approvePO(po.id, po.version), 'Approved')}>Approve</button>
            <button disabled={busy} onClick={() => { const r = prompt('Reason for rejecting?'); if (r) act(() => rejectPO(po.id, r), 'Rejected') }}>Reject</button>
          </> : null}
          {po.status === 'rejected' && canDraft ? <button onClick={() => act(() => reopenPO(po.id), 'Back to draft')}>Edit and resubmit</button> : null}
          {can('cancelled') && (canApprove || ['draft', 'pending_approval'].includes(po.status)) ? <button className="small" disabled={busy} onClick={() => { const r = prompt('Reason for cancelling?'); if (r) act(() => cancelPO(po.id, r), 'Cancelled') }}>Cancel order</button> : null}
        </div>
      </div>

      {['approved', 'send_failed'].includes(po.status) && canSend ? (
        <div className="card stack">
          <b>Send to {supplier.name}</b>
          {supplier.orderEmail ? <>
            <p className="muted small-text">The PO is emailed with a PDF attached. {emailAdapter.live ? '' : 'Demo mode: the email is recorded here but not actually sent.'}</p>
            <div className="row">
              <button className="primary" disabled={busy} onClick={async () => {
                setBusy(true)
                try { const r = await sendPO(po.id); if (r.ok) { cue('ok'); toast('Order emailed') } else { cue('error'); toast(`Email failed: ${r.error}. You can retry.`) } }
                catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
              }}>{po.status === 'send_failed' ? 'Retry email' : 'Email the order'}</button>
              <button onClick={async () => setPreview(poEmail(await poContext(po)))}>Preview email</button>
              <button onClick={async () => download(poFileName(po), poPdf(await poContext(po)), 'application/pdf')}>Download PDF</button>
            </div>
          </> : <>
            <p className="muted small-text">{supplier.name} doesn't take emailed orders. Place it on their site or by phone using the links and checklist, then record it here.</p>
            <ul className="small-text">{handoff.lineLinks.map((l) => <li key={l.sku}><a href={l.url} target="_blank" rel="noreferrer">{l.productName}</a> · {l.sku} ×{l.packs}</li>)}</ul>
            <div className="row">
              <button onClick={() => { navigator.clipboard?.writeText(handoff.checklist); toast('Checklist copied') }}>Copy checklist</button>
              <button onClick={() => download(`${po.ref}.csv`, handoff.csv, 'text/csv')}>CSV</button>
              <button onClick={async () => download(poFileName(po), poPdf(await poContext(po)), 'application/pdf')}>Download PDF</button>
              <button className="primary" disabled={busy} onClick={() => { const how = prompt('How was it placed? (e.g. website, phone to area manager)'); if (how) act(() => markPlacedManually(po.id, how), 'Recorded as placed') }}>I've placed it</button>
            </div>
          </>}
          {preview ? <div className="email-preview"><b>{preview.subject}</b><pre>{preview.body}</pre><button className="small" onClick={() => setPreview(undefined)}>Close preview</button></div> : null}
        </div>
      ) : null}

      {PO_RECEIVABLE.includes(po.status) ? (
        <div className="card">
          <b>Tracking</b>
          {data.portal ? <p className="muted small-text">{supplier.name.split(' (')[0]} updates this order from their portal: accepted, dispatched and tracking show up here by themselves.</p> : null}
          <div className="row" style={{ marginTop: 8 }}>
            {data.portal && !byHand && (can('acknowledged') || can('dispatched')) ? <button className="link-btn" onClick={() => setByHand(true)}>Update by hand</button> : null}
            {can('acknowledged') && canSend && (!data.portal || byHand) ? <button disabled={busy} onClick={() => act(() => markAcknowledged(po.id, 'Supplier confirmed'), 'Marked acknowledged')}>Supplier acknowledged</button> : null}
            {can('dispatched') && canReceive && (!data.portal || byHand) ? <button disabled={busy} onClick={() => { const d = prompt('Expected delivery date (YYYY-MM-DD)?', new Date(Date.now() + 86400000).toISOString().slice(0, 10)) ?? undefined; act(() => markDispatched(po.id, d || undefined), 'Marked dispatched') }}>Dispatched</button> : null}
            {canReceive ? <Link className="btn primary" to={`/goods-in?po=${po.id}`}>Book in delivery</Link> : null}
            {po.status === 'part_received' && canApprove ? <button disabled={busy} onClick={() => { const r = prompt('Why close it short? The missing items will be reordered if still needed.'); if (r) act(() => closeShort(po.id, r), 'Closed') }}>Close short</button> : null}
          </div>
        </div>
      ) : null}

      {data.receipts.length ? (
        <div className="card">
          <b>Deliveries</b>
          {data.receipts.map((r) => (
            <div key={r.id} className="small-text" style={{ marginTop: 8 }}>
              {new Date(r.at).toLocaleString('en-GB')} by {who(r.receivedBy)}
              <ul>{r.lines.map((l, i) => <li key={i}>{products.get(l.productId)?.name}: {l.accepted} accepted{l.lot ? ` (lot ${l.lot})` : ''}{l.discrepancy ? <> · <span className="pill warn">{label(l.discrepancy)}</span> {l.note}</> : null}</li>)}</ul>
            </div>
          ))}
        </div>
      ) : null}

      {data.receipts.length || ['received', 'closed'].includes(po.status) ? <ReturnsCard po={po} /> : null}

      {data.invoices.length ? (
        <div className="card">
          <b>Invoices</b>
          {data.invoices.map((i) => <div key={i.id} className="line"><div className="name"><b>{i.number}</b><small className="muted">{formatGBP(i.totalPence)} · due {i.dueAt}</small></div><InvoicePill status={i.status} /><Link to="/finance">Open</Link></div>)}
        </div>
      ) : null}

      {data.emails.length ? (
        <div className="card">
          <b>Email log</b>
          <table className="small-text"><tbody>{data.emails.map((e) => (
            <tr key={e.id}><td>{new Date(e.at).toLocaleString('en-GB')}</td><td>{e.to}</td><td><span className={`pill ${e.status === 'sent' ? 'ok' : 'bad'}`}>{e.status}</span> {e.error}</td><td className="muted">try {e.attempts}</td></tr>
          ))}</tbody></table>
        </div>
      ) : null}

      <details className="card">
        <summary><b>Full history</b></summary>
        <ul className="small-text">{po.history.map((h, i) => <li key={i}>{new Date(h.at).toLocaleString('en-GB')} · {who(h.userId)} · {h.from ? `${label(h.from)} → ` : ''}{label(h.to)}{h.note ? ` · ${h.note}` : ''}</li>)}</ul>
      </details>
      <p className="muted small-text">Signed in as {user?.name}</p>
    </div>
  )
}
