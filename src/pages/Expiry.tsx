import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { setQuarantine, setRecall } from '../lib/repo'
import { daysUntil, deriveLevels, expiryBucket, fefo } from '../lib/stock'
import { locationPath, useCan, useToast } from '../components/ui'

const PILL: Record<string, string> = { expired: 'bad', '7': 'bad', '30': 'warn', '90': 'info', ok: 'ok', none: '' }

export function Expiry() {
  const canQ = useCan('quarantine')
  const canRecall = useCan('recall')
  const toast = useToast()
  const data = useLiveQuery(async () => {
    const [batches, movements, products, locations] = await Promise.all([db.batches.toArray(), db.movements.toArray(), db.products.toArray(), db.locations.toArray()])
    const levels = deriveLevels(movements)
    const where = new Map<string, { loc: string; qty: number }[]>()
    for (const [k, v] of levels) {
      const [loc, , batch] = k.split('|')
      if (batch && v > 0) where.set(batch, [...(where.get(batch) ?? []), { loc, qty: v }])
    }
    const rows = [...fefo(batches), ...batches.filter((b) => b.quarantined || b.recalled)]
      .filter((b) => where.has(b.id))
      .map((b) => ({ b, p: products.find((p) => p.id === b.productId)!, where: where.get(b.id)! }))
    return { rows, locations }
  }, [])
  if (!data) return null
  return (
    <div>
      <h1>Expiry, batches &amp; recalls</h1>
      <p className="muted">Earliest expiry first, so the top of each product's list is the one to use. Alerts at 90, 30 and 7 days. Quarantined and recalled batches are excluded from use and from stock counts for reordering. A recalled batch is refused at the cupboard, at goods-in and for implants.</p>
      <div className="card">
        <table>
          <thead><tr><th>Product / lot</th><th>Expiry</th><th>Where</th><th /></tr></thead>
          <tbody>{data.rows.map(({ b, p, where }) => {
            const bucket = expiryBucket(b.expiry)
            return (
              <tr key={b.id} style={b.quarantined ? { opacity: 0.6 } : undefined}>
                <td><b>{p.name}</b><div className="muted">Lot {b.lot}</div></td>
                <td><span className={`pill ${PILL[bucket]}`}>{b.expiry ? `${b.expiry} (${daysUntil(b.expiry)}d)` : 'no expiry'}</span>
                  {b.recalled ? <div><span className="pill bad">Recalled</span> <span className="muted">{b.recallRef}</span></div> : b.quarantined ? <div><span className="pill bad">Quarantined</span> <span className="muted">{b.quarantineReason}</span></div> : null}</td>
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
