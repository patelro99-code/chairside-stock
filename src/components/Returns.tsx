// Returns and credit notes on the order page: send something back, record the supplier's OK,
// confirm it has left the building, and record the credit note.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { confirmReturnCollected, createReturn, recordReturnAuthorised, RETURN_REASON_LABEL, RETURN_STATUS_LABEL } from '../lib/returns'
import { recordCreditNote } from '../lib/finance'
import { cue } from '../lib/feedback'
import { formatGBP } from '../lib/stock'
import { useCan, useToast } from './ui'
import type { PurchaseOrder, ReturnReason } from '../lib/types'

export function ReturnsCard({ po, portalActive }: { po: PurchaseOrder; portalActive?: boolean }) {
  const toast = useToast()
  const canReceive = useCan('receive'), canApprove = useCan('approve_order'), canCredit = useCan('record_invoice')
  const [form, setForm] = useState<{ productId: string; units: number; reason: ReturnReason }>()
  const [credit, setCredit] = useState<{ number: string; net: string; returnId: string }>()
  const data = useLiveQuery(async () => {
    const [returns, credits, products] = await Promise.all([db.returns.where('poId').equals(po.id).toArray(), db.creditNotes.where('poId').equals(po.id).toArray(), db.products.toArray()])
    return { returns, credits, name: new Map(products.map((p) => [p.id, p.name])) }
  }, [po.id])
  if (!data) return null
  const act = async (fn: () => Promise<unknown>, msg: string) => { try { await fn(); cue('ok'); toast(msg) } catch (e) { cue('error'); toast((e as Error).message) } }
  const received = po.lines.filter((l) => (l.receivedUnits ?? 0) > 0)
  return (
    <div className="card stack" data-testid="returns-card">
      <b>Returns and credits</b>
      {data.returns.map((r) => (
        <div key={r.id} className="line">
          <div className="name"><b>{r.lines.map((l) => `${l.units} × ${data.name.get(l.productId)} (${RETURN_REASON_LABEL[l.reason].toLowerCase()})`).join(', ')}</b>
            <small className="muted">{RETURN_STATUS_LABEL[r.status]}{r.rmaRef ? ` · returns no. ${r.rmaRef}` : ''}{r.rejectedReason ? ` · ${r.rejectedReason}` : ''}</small></div>
          {r.status === 'requested' && canApprove && !portalActive ? <button className="small" onClick={() => { const ref = prompt("Supplier's returns number (RMA)?"); if (ref) act(() => recordReturnAuthorised(r.id, ref), 'Recorded') }}>Supplier agreed</button> : null}
          {r.status === 'authorised' && canReceive ? <button className="small primary" onClick={() => act(() => confirmReturnCollected(r.id), 'Marked as gone')}>It has left the building</button> : null}
        </div>
      ))}
      {data.credits.map((c) => <div key={c.id} className="line"><div className="name"><b>Credit note {c.number}</b><small className="muted">{formatGBP(c.totalPence)} · {c.status === 'applied' ? 'used against a payment' : 'taken off what is owed'}</small></div></div>)}
      {!data.returns.length && !data.credits.length ? <p className="muted small-text">Nothing sent back on this order.</p> : null}
      <div className="row">
        {canReceive && received.length && !form ? <button onClick={() => setForm({ productId: received[0].productId, units: 1, reason: 'damaged' })}>Send back</button> : null}
        {canCredit && !credit ? <button onClick={() => setCredit({ number: '', net: '', returnId: data.returns.find((r) => r.status === 'authorised' || r.status === 'collected')?.id ?? '' })}>Record a credit note</button> : null}
      </div>
      {form ? (
        <div className="stack">
          <select aria-label="Item" value={form.productId} onChange={(e) => setForm({ ...form, productId: e.target.value })}>{received.map((l) => <option key={l.productId} value={l.productId}>{data.name.get(l.productId)}</option>)}</select>
          <input aria-label="How many" inputMode="numeric" value={form.units} onChange={(e) => setForm({ ...form, units: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
          <select aria-label="Why" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value as ReturnReason })}>{Object.entries(RETURN_REASON_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <button className="xl primary block" onClick={async () => {
            const store = await db.locations.filter((l) => !!l.store && l.parentId === po.siteId).first()
            const shelf = (await db.rules.where('productId').equals(form.productId).toArray()).find((r) => r.locationId.startsWith(po.siteId))?.locationId ?? store?.id
            await act(() => createReturn(po.id, [{ productId: form.productId, units: form.units, reason: form.reason, fromLocationId: shelf }]), 'Return requested')
            setForm(undefined)
          }}>Send back {form.units}</button>
        </div>
      ) : null}
      {credit ? (
        <div className="stack">
          <input aria-label="Credit note number" placeholder="Credit note number" value={credit.number} onChange={(e) => setCredit({ ...credit, number: e.target.value })} />
          <input aria-label="Amount before VAT (£)" placeholder="Amount before VAT (£)" inputMode="decimal" value={credit.net} onChange={(e) => setCredit({ ...credit, net: e.target.value })} />
          {data.returns.length ? <select aria-label="For which return" value={credit.returnId} onChange={(e) => setCredit({ ...credit, returnId: e.target.value })}><option value="">Not for a return</option>{data.returns.filter((r) => r.status === 'authorised' || r.status === 'collected').map((r) => <option key={r.id} value={r.id}>{r.lines.map((l) => data.name.get(l.productId)).join(', ')}</option>)}</select> : null}
          <button className="xl primary block" onClick={async () => {
            const net = Math.round(Number(credit.net.replace(/[^\d.]/g, '')) * 100)
            await act(() => recordCreditNote({ poId: po.id, number: credit.number, netPence: net, vatPence: Math.round(net * 0.2), returnId: credit.returnId || undefined }), 'Credit note recorded')
            setCredit(undefined)
          }}>Record credit note</button>
        </div>
      ) : null}
    </div>
  )
}
