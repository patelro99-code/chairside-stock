import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { setQuarantine, setRecall } from '../lib/repo'
import { Link } from 'react-router-dom'
import { cheapestOffer, daysUntil, deriveLevels, expiryBucket, fefo, formatGBP } from '../lib/stock'
import { reallocations } from '../lib/reallocate'
import { recallReach } from '../lib/recallReach'
import { locationPath, useCan, useToast } from '../components/ui'

const PILL: Record<string, string> = { expired: 'bad', '7': 'bad', '30': 'warn', '90': 'info', ok: 'ok', none: '' }

export function Expiry() {
  const canQ = useCan('quarantine')
  const canRecall = useCan('recall')
  const toast = useToast()
  const data = useLiveQuery(async () => {
    const [batches, movements, products, locations, items, implants] = await Promise.all([db.batches.toArray(), db.movements.toArray(), db.products.toArray(), db.locations.toArray(), db.supplierItems.toArray(), db.implants.toArray()])
    const unitCost = (pid: string) => { const o = cheapestOffer(pid, items); return o ? Math.round(o.pricePence / Math.max(1, o.packQty)) : 0 }
    const moves = reallocations({ batches, movements, locations, unitCost }).slice(0, 8)
    const levels = deriveLevels(movements)
    const where = new Map<string, { loc: string; qty: number }[]>()
    for (const [k, v] of levels) {
      const [loc, , batch] = k.split('|')
      if (batch && v > 0) where.set(batch, [...(where.get(batch) ?? []), { loc, qty: v }])
    }
    const rows = [...fefo(batches), ...batches.filter((b) => b.quarantined || b.recalled)]
      .filter((b) => where.has(b.id))
      .map((b) => ({ b, p: products.find((p) => p.id === b.productId)!, where: where.get(b.id)!, reach: b.recalled ? recallReach(b, { movements, implants, locations }) : undefined }))
    return { rows, locations, moves, products }
  }, [])
  if (!data) return null
  return (
    <div>
      <h1>Expiry, batches &amp; recalls</h1>
      <p className="muted">Earliest expiry first, so the top of each product's list is the one to use. Alerts at 90, 30 and 7 days. Quarantined and recalled batches are excluded from use and from stock counts for reordering. A recalled batch is refused at the cupboard, at goods-in and for implants.</p>
      {data.moves.length ? (
        <div className="card stack" data-testid="use-it-first">
          <b>Use it before it expires</b>
          <p className="muted">Based on what each site used in the last 60 days. These are suggestions: a person decides and moves the stock.</p>
          {data.moves.map((m) => {
            const site = (id?: string) => data.locations.find((l) => l.id === id)?.name ?? ''
            const name = data.products.find((p) => p.id === m.productId)?.name ?? m.productId
            return (
              <div key={`${m.batchId}-${m.fromSiteId}`} className="row" style={{ justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
                <span>
                  <b>{name}</b> <span className="muted">lot {m.lot} · {m.daysLeft} day{m.daysLeft === 1 ? '' : 's'} left</span>
                  <div>{m.moveQty ? `Move ${m.moveQty} from ${site(m.fromSiteId)} to ${site(m.toSiteId)}: they will use it in time.` : `${site(m.fromSiteId)} has ${m.surplus} more than it will use in time.`}
                    {m.likelyWaste ? ` ${m.likelyWaste} likely to expire unused: use first, or ask the supplier about a return.` : ''}</div>
                  <small className="muted">{locationPath(data.locations, m.fromLocations[0]?.locationId ?? m.fromSiteId)}{m.valueAtRiskPence ? ` · ${formatGBP(m.valueAtRiskPence)} at risk` : ''}</small>
                </span>
                {m.moveQty ? <Link className="button small" to="/move">Move</Link> : null}
              </div>
            )
          })}
        </div>
      ) : null}
      <div className="card">
        <table>
          <thead><tr><th>Product / lot</th><th>Expiry</th><th>Where</th><th /></tr></thead>
          <tbody>{data.rows.map(({ b, p, where, reach }) => {
            const bucket = expiryBucket(b.expiry)
            return (
              <tr key={b.id} style={b.quarantined ? { opacity: 0.6 } : undefined}>
                <td><b>{p.name}</b><div className="muted">Lot {b.lot}</div></td>
                <td><span className={`pill ${PILL[bucket]}`}>{b.expiry ? `${b.expiry} (${daysUntil(b.expiry)}d)` : 'no expiry'}</span>
                  {b.recalled ? <div><span className="pill bad">Recalled</span> <span className="muted">{b.recallRef}</span>
                    {reach ? <div className="muted" data-testid="recall-reach" style={{ fontSize: '0.8rem' }}>{reach.unitsOnShelf} still on shelves to pull · placed in {reach.cases.length} case{reach.cases.length === 1 ? '' : 's'}{reach.cases.length ? `: ${reach.cases.slice(0, 6).map((c) => c.caseRef).join(', ')}${reach.cases.length > 6 ? '…' : ''}` : ''}{reach.usedWithoutCase ? ` · ${reach.usedWithoutCase} used with no case recorded` : ''}</div> : null}</div> : b.quarantined ? <div><span className="pill bad">Quarantined</span> <span className="muted">{b.quarantineReason}</span></div> : null}</td>
                <td className="muted" style={{ fontSize: '0.8rem' }}>{where.map((w) => `${locationPath(data.locations, w.loc)} (${w.qty})`).join('; ')}</td>
                <td>{canQ ? (b.recalled ? null : b.quarantined
                  ? <button className="small" onClick={() => setQuarantine(b.id, false)}>Release</button>
                  : <button className="small danger" onClick={async () => { const r = prompt('Reason (e.g. damaged, temperature excursion)?'); if (r) { await setQuarantine(b.id, true, r); toast('Batch quarantined') } }}>Quarantine</button>) : null}
                  {canRecall && !b.recalled ? <button className="small danger" style={{ marginTop: 4 }} onClick={async () => { const r = prompt('Recall reference (manufacturer FSN or MHRA alert)?'); if (r) { await setRecall(b.id, true, r); toast('Batch recalled and quarantined') } }}>Recall</button> : null}</td>
              </tr>
            )
          })}</tbody>
        </table>
      </div>
    </div>
  )
}
