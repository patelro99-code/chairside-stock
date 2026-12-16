// Booking in from the supplier's shipping notice: lines are pre-filled, but batch items are still scanned.
// One primary button at a time: "Everything matches the box" for plain items, then "Book in".

import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { receiveGoods } from '../lib/purchasing'
import { resolveScan } from '../lib/lookup'
import { cue } from '../lib/feedback'
import {
  applyScan, bookUnits, buildAsnPlan, confirmLot, lotMismatches, markShort, matchEverything, rowReady, scannedUnits, toReceiveInput,
  type AsnRow, type ScanOutcome,
} from '../lib/asnReceive'
import { Scanner } from '../components/Scanner'
import { Counter, useToast } from '../components/ui'
import { BigTick, Icon, Problem, Title } from '../simple/kit'
import type { AdvanceShipNotice, GoodsReceipt, Product, PurchaseOrder } from '../lib/types'

const SAY: Record<ScanOutcome, string> = {
  counted: 'Counted', confirm_count: 'Lot found. Check the count and confirm.', already_scanned: 'That lot is already scanned. Change the count below.',
  lot_not_on_asn: "That lot isn't on the shipping note. It's recorded so the supplier can check.", matched: 'Matches the shipping note',
  not_on_shipment: "That item isn't on this shipment", no_lot: 'No lot on that barcode. Scan the code with the lot (usually the long one).',
}

const nice = (iso?: string) => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '')

export function AsnGoodsIn({ po, asn, supplierName, products, homeOf, pathOf, onBack }: {
  po: PurchaseOrder; asn: AdvanceShipNotice; supplierName: string; products: Map<string, Product>
  homeOf: (productId: string) => string | undefined; pathOf: (locationId?: string) => string; onBack: () => void
}) {
  const toast = useToast()
  const initial = useMemo(() => buildAsnPlan(asn, products), [asn, products])
  const [rows, setRows] = useState<AsnRow[]>(initial)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<GoodsReceipt>()

  async function onScan(code: string) {
    const r = await resolveScan(code)
    if (r.kind !== 'product') { cue('error'); toast('Not a product barcode'); return }
    const { rows: next, outcome } = applyScan(rows, { productId: r.product.id, lot: r.lot, expiry: r.expiry })
    setRows(next)
    cue(outcome === 'counted' || outcome === 'matched' || outcome === 'confirm_count' ? 'ok' : outcome === 'lot_not_on_asn' ? 'warn' : 'error')
    toast(SAY[outcome])
  }

  if (result) {
    const issues = result.lines.filter((l) => l.discrepancy)
    return (
      <div className="screen">
        <BigTick tone={issues.length ? 'bad' : 'ok'} />
        <h1 className="center">Booked in</h1>
        {issues.length ? <Problem title={`${issues.length} thing${issues.length > 1 ? 's' : ''} to check`}>{issues.map((l, i) => <div key={i}>{products.get(l.productId)?.name}: {l.note ?? l.discrepancy}</div>)}</Problem> : null}
        <h2 className="s-h2">Put away</h2>
        <div className="s-list">
          {result.lines.filter((l) => l.accepted > 0).map((l, i) => (
            <div key={i} className="s-card put-row">
              <b>{l.accepted} × {products.get(l.productId)?.name}</b>
              <p className="put-away" data-testid="put-away">{pathOf(homeOf(l.productId))}</p>
            </div>
          ))}
        </div>
        <Link className="btn xl primary block" to={`/po/${po.id}`}>Done</Link>
      </div>
    )
  }

  const unmatched = rows.some((r) => r.mode === 'match' && !r.matched && !r.short)
  const ready = rows.every(rowReady)
  const units = rows.reduce((n, r) => n + bookUnits(r), 0)
  const mismatches = lotMismatches(rows)

  async function book() {
    setBusy(true)
    try {
      const input = toReceiveInput(rows, homeOf)
      const res = await receiveGoods(po.id, input[0]?.locationId ?? homeOf(rows[0].productId) ?? '', input, { asnId: asn.id })
      cue(res.lines.some((l) => l.discrepancy) ? 'warn' : 'ok')
      setResult(res)
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="screen" data-testid="asn-goods-in">
      <Title sub={`${supplierName} · ${po.ref} · ${asn.carrier ?? 'courier'}${asn.trackingRef ? ` ${asn.trackingRef}` : ''}`}>Delivered</Title>
      <button className="link-btn" onClick={onBack}>Pick another delivery</button>
      <Scanner compact hint="Scan each implant, and one box per lot" paused={busy} onScan={onScan} />
      {mismatches.length ? (
        <Problem title="A lot doesn't match the shipping note">
          {mismatches.map((m, i) => <div key={i}>{m.name}: lot {m.lot}. We'll book what you scanned and tell {supplierName}.</div>)}
        </Problem>
      ) : null}
      <div className="s-list">
        {rows.map((r) => {
          const done = rowReady(r)
          const home = pathOf(homeOf(r.productId))
          return (
            <div key={r.productId} className={`s-card asn-row${done ? ' done' : ''}`} data-mode={r.mode}>
              <div className="asn-head">
                <span className={`todo-ico${done ? '' : ' urgent'}`}><Icon name={done ? 'check' : r.mode === 'match' ? 'box' : 'scan'} /></span>
                <div><b>{r.name}</b><small>{r.expected} expected{r.mode !== 'match' && r.asnLots[0]?.lot ? ` · lot ${r.asnLots.map((l) => l.lot).join(', ')} · exp ${nice(r.asnLots[0].expiry)}` : ''}</small></div>
              </div>
              {r.mode === 'each' ? <p className="asn-progress">Scan every one: <b>{scannedUnits(r)} of {r.expected}</b> scanned</p> : null}
              {r.mode === 'lot' && !r.lots.length ? <p className="asn-progress">Scan one box to read the lot, then confirm how many.</p> : null}
              {r.mode === 'lot' ? r.lots.map((l) => (
                <div key={l.lot} className="asn-lot">
                  <span>Lot <b>{l.lot}</b>{l.expiry ? ` · exp ${nice(l.expiry)}` : ''}</span>
                  {l.confirmed ? <b>{l.units} confirmed</b> : (
                    <>
                      <Counter value={l.units} onChange={(n) => setRows((rs) => rs.map((x) => (x.productId !== r.productId ? x : { ...x, lots: x.lots.map((y) => (y.lot === l.lot ? { ...y, units: n } : y)) })))} />
                      <button className="primary" onClick={() => setRows((rs) => confirmLot(rs, r.productId, l.lot, l.units))}>Confirm {l.units}</button>
                    </>
                  )}
                </div>
              )) : null}
              {r.mode === 'match' && r.matched ? <p className="asn-progress">{r.expected} matched</p> : null}
              <p className="put-away" data-testid="put-away"><small>Goes to</small>{home || 'Store room'}</p>
              {!done ? <button className="link-btn" onClick={() => setRows((rs) => markShort(rs, r.productId))}>Fewer arrived</button> : null}
            </div>
          )
        })}
      </div>
      {unmatched ? (
        <button className="xl primary block" onClick={() => { setRows(matchEverything); cue('ok') }}>Everything matches the box</button>
      ) : (
        <button className="xl primary block" disabled={busy || !ready || units === 0} onClick={book}>{ready ? `Book in ${units} units` : 'Scan the rest first'}</button>
      )}
    </div>
  )
}
