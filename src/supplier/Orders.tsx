// Supplier orders: one card per order, one primary action per state.
// Accept (pick a delivery date) → Dispatch (carrier, tracking, lot + expiry per batch line) → Send invoice.
// "Can't supply something?" offers a swap, a back-order with a date, or a quantity change.

import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import {
  acknowledgeOrder, dispatchWithAsn, invoiceDraft, proposeChanges, submitInvoice,
  type ProposedChange, type SupplierOrderView,
} from '../lib/supplierPortal'
import { parseBarcode, toGtin14 } from '../lib/gs1'
import { cue } from '../lib/feedback'
import { Scanner } from '../components/Scanner'
import { useToast } from '../components/ui'
import { Empty, Icon, Problem, Title } from '../simple/kit'
import { CARRIERS, gbp, isoDay, niceDay, shortItem, useCatalogue, useOrders } from './shared'

const ACTION_LABEL: Record<SupplierOrderView['nextAction'], string> = {
  accept: 'Accept', dispatch: 'Dispatch', invoice: 'Send invoice', waiting: 'Waiting for the practice', done: 'Done', closed: 'Closed',
}

export function SupplierOrders() {
  const orders = useOrders()
  const nav = useNavigate()
  if (!orders) return null
  const open = orders.filter((o) => !['done', 'closed'].includes(o.nextAction))
  const done = orders.filter((o) => ['done', 'closed'].includes(o.nextAction))
  return (
    <div className="screen">
      <Title>Orders</Title>
      {!orders.length ? <Empty icon="inbox" title="No orders yet">Orders from your practices show up here.</Empty> : null}
      <div className="s-list">
        {open.map((o) => (
          <div key={o.id} className={`s-card sup-order${o.urgent ? ' urgent' : ''}`} data-testid="supplier-order-card">
            <div className="sup-order-head">
              <b>{o.ref} · {o.deliverySite}</b>
              {o.urgent ? <span className="tag urgent"><Icon name="bolt" size={16} /> Urgent{o.neededBy ? `, needed ${niceDay(o.neededBy)}` : ''}</span> : null}
            </div>
            <p className="muted">{o.lines.length} line{o.lines.length > 1 ? 's' : ''} · {gbp(o.totalPence)} · {o.statusText}</p>
            {o.nextAction === 'waiting'
              ? <p className="sup-waiting"><Icon name="clock" size={20} /> Waiting for the practice to answer your changes</p>
              : <button className="xl primary block" onClick={() => nav(`/supplier/orders/${o.id}`)}>{ACTION_LABEL[o.nextAction]}</button>}
            <Link className="link-btn" to={`/supplier/orders/${o.id}`}>Open the order</Link>
          </div>
        ))}
      </div>
      {done.length ? (
        <>
          <h2 className="s-h2">Done</h2>
          <div className="s-list">{done.map((o) => (
            <Link key={o.id} to={`/supplier/orders/${o.id}`} className="todo">
              <span className="todo-ico"><Icon name="check" /></span>
              <span className="todo-text"><b>{o.ref} · {o.deliverySite}</b><small>{o.statusText} · {gbp(o.totalPence)}</small></span>
              <Icon name="chevron" size={22} className="todo-chev" />
            </Link>
          ))}</div>
        </>
      ) : null}
    </div>
  )
}

export function SupplierOrder() {
  const { id = '' } = useParams()
  const orders = useOrders()
  const [changing, setChanging] = useState(false)
  const o = orders?.find((x) => x.id === id)
  if (!orders) return null
  if (!o) return <div className="screen"><Title back="/supplier/orders">Order</Title><Problem title="Not found">This order isn't one of yours.</Problem></div>
  return (
    <div className="screen">
      <Title back="/supplier/orders" sub={`${o.practiceName} · ${o.deliverySite}${o.accountNumber ? ` · account ${o.accountNumber}` : ''}`}>{o.ref}</Title>
      {o.urgent ? <Problem title={`Urgent${o.neededBy ? `: needed by ${niceDay(o.neededBy)}` : ''}`}>The practice needs this for a booked treatment.</Problem> : null}
      <div className="s-card">
        {o.lines.map((l) => (
          <div key={l.index} className="sup-line">
            <span><b>{l.packs} × {shortItem(l.name)}</b><small>{l.sku}{l.packQty > 1 ? ` · pack of ${l.packQty}` : ''}{l.batchTracked ? ' · lot and expiry needed' : ''}{l.backorderedUntil ? ` · back-ordered to ${niceDay(l.backorderedUntil)}` : ''}</small></span>
            <span className="num">{gbp(l.packs * l.unitPricePence)}</span>
          </div>
        ))}
        <div className="sup-line total"><span>Total inc VAT and delivery</span><b>{gbp(o.totalPence)}</b></div>
        <p className="muted small-text">Deliver to: {o.deliveryAddress}</p>
      </div>

      {changing ? <ChangesForm o={o} onDone={() => setChanging(false)} />
        : o.nextAction === 'accept' ? <AcceptForm o={o} />
          : o.nextAction === 'dispatch' ? <DispatchForm o={o} />
            : o.nextAction === 'invoice' ? <InvoiceForm o={o} />
              : o.nextAction === 'waiting' ? <p className="sup-waiting"><Icon name="clock" size={20} /> Waiting for the practice to answer your changes. You can dispatch once they have.</p> : null}
      {!changing && ['sent', 'acknowledged'].includes(o.status) ? <button className="link-btn" onClick={() => setChanging(true)}>Can't supply something?</button> : null}

      {o.amendments.length ? (
        <div className="s-card">
          <b>Your changes</b>
          {o.amendments.map((a) => (
            <p key={a.id} className="small-text">{a.kind === 'substitute' ? `Swap ${shortItem(o.lines[a.lineIndex]?.name ?? '')} for ${shortItem(a.proposed.name ?? '')}` : a.kind === 'backorder' ? `Back-order ${shortItem(o.lines[a.lineIndex]?.name ?? '')} to ${niceDay(a.proposed.eta)}` : `${a.kind.replace('_', ' ')}: ${shortItem(o.lines[a.lineIndex]?.name ?? '')}`} · <b>{a.status === 'pending' ? 'waiting' : a.status}</b></p>
          ))}
        </div>
      ) : null}
      {o.shipments.length ? (
        <div className="s-card">
          <b>Shipments</b>
          {o.shipments.map((s) => <p key={s.id} className="small-text">{s.units} items · {s.carrier ?? 'courier'} {s.trackingRef ?? ''} · due {niceDay(s.expectedDate)} · {s.status === 'received' ? 'booked in by the practice' : 'on its way'}</p>)}
        </div>
      ) : null}
      {o.invoices.length ? <div className="s-card"><b>Invoices</b>{o.invoices.map((i) => <p key={i.number} className="small-text">{i.number} · {gbp(i.totalPence)} · {i.status}</p>)}</div> : null}
      <details className="s-card">
        <summary><b>Timeline</b></summary>
        <ul className="small-text">{o.timeline.map((t, i) => <li key={i}>{new Date(t.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {t.text}</li>)}</ul>
      </details>
    </div>
  )
}

function useAct() {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function act(fn: () => Promise<unknown>, ok: string) {
    setBusy(true)
    try { await fn(); cue('ok'); toast(ok); return true } catch (e) { cue('error'); toast((e as Error).message); return false } finally { setBusy(false) }
  }
  return { busy, act }
}

function AcceptForm({ o }: { o: SupplierOrderView }) {
  const [date, setDate] = useState(o.neededBy ?? isoDay(2))
  const { busy, act } = useAct()
  return (
    <div className="s-card">
      <label htmlFor="deliver-by"><b>Delivery date</b></label>
      <input id="deliver-by" type="date" min={isoDay(0)} value={date} onChange={(e) => setDate(e.target.value)} />
      <button className="xl primary block" disabled={busy || !date} onClick={() => act(() => acknowledgeOrder(o.id, date, o.version), `Accepted. The practice sees ${niceDay(date)}.`)}>Accept</button>
    </div>
  )
}

interface DLine { supplierItemId: string; units: number; lot: string; expiry: string }

function DispatchForm({ o }: { o: SupplierOrderView }) {
  const toast = useToast()
  const outstanding = useMemo(() => o.lines.filter((l) => l.units - l.receivedUnits - l.inTransitUnits > 0 && !l.backorderedUntil), [o])
  const [carrier, setCarrier] = useState(CARRIERS[1])
  const [trackingRef, setRef] = useState('')
  const [trackingUrl, setUrl] = useState('')
  const [expectedDate, setDate] = useState(o.expectedBy ?? isoDay(1))
  const [lines, setLines] = useState<DLine[]>(() => outstanding.map((l) => ({ supplierItemId: l.supplierItemId, units: l.units - l.receivedUnits - l.inTransitUnits, lot: '', expiry: '' })))
  const [scan, setScan] = useState(false)
  const { busy, act } = useAct()
  const set = (i: number, patch: Partial<DLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))

  function onScan(code: string) {
    const p = parseBarcode(code)
    const i = outstanding.findIndex((l) => l.gtin && p.gtin && toGtin14(l.gtin) === toGtin14(p.gtin))
    if (i < 0) { cue('error'); toast("That barcode isn't on this order"); return }
    set(i, { lot: p.lot ?? lines[i].lot, expiry: p.expiry ?? lines[i].expiry })
    cue('ok'); toast(`${shortItem(outstanding[i].name)}: lot ${p.lot ?? '?'}${p.expiry ? `, exp ${p.expiry}` : ''}`)
  }

  return (
    <div className="s-card" data-testid="dispatch-form">
      <b>Dispatch</b>
      <div className="form-grid">
        <label>Carrier<select value={carrier} onChange={(e) => setCarrier(e.target.value)}>{CARRIERS.map((c) => <option key={c}>{c}</option>)}</select></label>
        <label>Tracking number<input value={trackingRef} onChange={(e) => setRef(e.target.value)} autoCapitalize="characters" /></label>
        <label>Tracking link<input value={trackingUrl} onChange={(e) => setUrl(e.target.value)} placeholder="https://" inputMode="url" /></label>
        <label>Arrives<input type="date" min={isoDay(0)} value={expectedDate} onChange={(e) => setDate(e.target.value)} /></label>
      </div>
      {outstanding.some((l) => l.batchTracked) ? (
        <>
          <button className="block" onClick={() => setScan((s) => !s)}><Icon name="scan" size={22} /> {scan ? 'Stop scanning' : 'Scan a box to fill lot and expiry'}</button>
          {scan ? <Scanner compact autoStart onScan={onScan} hint="Scan the GS1 code on the box" /> : null}
        </>
      ) : null}
      {outstanding.map((l, i) => (
        <div key={l.supplierItemId} className="dispatch-line">
          <b>{shortItem(l.name)}</b>
          <label>Units<input inputMode="numeric" value={lines[i].units} onChange={(e) => set(i, { units: Number(e.target.value.replace(/\D/g, '')) || 0 })} /></label>
          {l.batchTracked ? (
            <>
              <label>Lot<input value={lines[i].lot} onChange={(e) => set(i, { lot: e.target.value })} autoCapitalize="characters" /></label>
              <label>Expiry<input type="date" value={lines[i].expiry} onChange={(e) => set(i, { expiry: e.target.value })} /></label>
            </>
          ) : null}
        </div>
      ))}
      <button className="xl primary block" disabled={busy} onClick={() => act(() => dispatchWithAsn(o.id, {
        carrier, trackingRef: trackingRef || undefined, trackingUrl: trackingUrl || undefined, expectedDate,
        lines: lines.map((l) => ({ supplierItemId: l.supplierItemId, units: l.units, lot: l.lot || undefined, expiry: l.expiry || undefined, gtin: undefined })),
      }, o.version), 'Dispatched. The practice can see it is on its way.')}>Dispatch</button>
    </div>
  )
}

function InvoiceForm({ o }: { o: SupplierOrderView }) {
  const draft = useMemo(() => invoiceDraft(o, isoDay(0)), [o])
  const [number, setNumber] = useState('')
  const { busy, act } = useAct()
  return (
    <div className="s-card">
      <b>Send invoice</b>
      <p className="muted small-text">Billed for what you shipped, at the order's prices. The practice checks it against what arrived.</p>
      {draft.lines?.map((l) => <div key={l.sku} className="sup-line"><span>{l.packs} × {l.sku}</span><span className="num">{gbp(l.packs * l.unitPricePence)}</span></div>)}
      <div className="sup-line total"><span>Net {gbp(draft.netPence)} + VAT {gbp(draft.vatPence)}</span><b>{gbp(draft.netPence + draft.vatPence)}</b></div>
      <label>Invoice number<input value={number} onChange={(e) => setNumber(e.target.value)} autoCapitalize="characters" /></label>
      <button className="xl primary block" disabled={busy || !number.trim()} onClick={() => act(() => submitInvoice(o.id, { ...draft, number: number.trim() }), 'Invoice sent')}>Send invoice</button>
    </div>
  )
}

function ChangesForm({ o, onDone }: { o: SupplierOrderView; onDone: () => void }) {
  const cat = useCatalogue()
  const [lineIndex, setLine] = useState(0)
  const [kind, setKind] = useState<'substitute' | 'backorder' | 'quantity'>('substitute')
  const [swapTo, setSwapTo] = useState('')
  const [eta, setEta] = useState(isoDay(7))
  const [packs, setPacks] = useState(1)
  const [reason, setReason] = useState('')
  const { busy, act } = useAct()
  const line = o.lines[lineIndex]
  const items = (cat ?? []).flatMap((a) => a.items).filter((i) => i.supplierItemId !== line?.supplierItemId)
  const swap = items.find((i) => i.supplierItemId === swapTo)
  const change: ProposedChange | undefined =
    kind === 'substitute' ? (swap ? { kind, lineIndex, proposed: { supplierItemId: swap.supplierItemId, sku: swap.sku, name: swap.name, unitPricePence: swap.pricePence }, reason } : undefined)
      : kind === 'backorder' ? { kind, lineIndex, proposed: { eta }, reason }
        : { kind, lineIndex, proposed: { packs }, reason }
  return (
    <div className="s-card" data-testid="changes-form">
      <b>Can't supply something?</b>
      <label>Which line<select value={lineIndex} onChange={(e) => setLine(Number(e.target.value))}>{o.lines.map((l) => <option key={l.index} value={l.index}>{shortItem(l.name)}</option>)}</select></label>
      <div className="seg" role="radiogroup" aria-label="What instead">
        {(['substitute', 'backorder', 'quantity'] as const).map((k) => <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k === 'substitute' ? 'Swap' : k === 'backorder' ? 'Back-order' : 'Fewer'}</button>)}
      </div>
      {kind === 'substitute' ? <label>Swap for<select value={swapTo} onChange={(e) => setSwapTo(e.target.value)}><option value="">Choose…</option>{items.map((i) => <option key={i.supplierItemId} value={i.supplierItemId}>{shortItem(i.name)} · {gbp(i.pricePence)}</option>)}</select></label> : null}
      {kind === 'backorder' ? <label>Back in stock<input type="date" min={isoDay(1)} value={eta} onChange={(e) => setEta(e.target.value)} /></label> : null}
      {kind === 'quantity' ? <label>Packs you can send<input inputMode="numeric" value={packs} onChange={(e) => setPacks(Number(e.target.value.replace(/\D/g, '')) || 0)} /></label> : null}
      <label>Reason for the practice<input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. out of stock at the warehouse" /></label>
      <button className="xl primary block" disabled={busy || !change || !reason.trim()} onClick={async () => { if (change && await act(() => proposeChanges(o.id, [change], o.version), 'Sent. The practice decides in their app.')) onDone() }}>Send to the practice</button>
      <button className="link-btn" onClick={onDone}>Never mind</button>
    </div>
  )
}
