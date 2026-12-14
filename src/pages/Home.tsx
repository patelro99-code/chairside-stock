import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { deriveLevels, expiryBucket, levelAt, levelByBatch, reorderNeeds, siteOf } from '../lib/stock'
import { KIT_BY_TREATMENT } from '../lib/seed'
import { useUser } from '../components/ui'

export function Home() {
  const user = useUser()
  const data = useLiveQuery(async () => {
    const [movements, rules, batches, pos, appts, products, locations, requests, invoices] = await Promise.all([
      db.movements.toArray(), db.rules.toArray(), db.batches.toArray(), db.pos.toArray(),
      db.appointments.toArray(), db.products.toArray(), db.locations.toArray(), db.requests.toArray(), db.invoices.toArray(),
    ])
    const levels = deriveLevels(movements)
    const quarantined = new Set(batches.filter((b) => b.quarantined).map((b) => b.id))
    const low = reorderNeeds(rules, levels, quarantined)
    // batches with stock on hand, by expiry bucket
    const onHand = new Map<string, number>()
    for (const r of rules) for (const b of levelByBatch(levels, r.locationId, r.productId)) {
      if (b.batchId) onHand.set(b.batchId, (onHand.get(b.batchId) ?? 0) + b.qty)
    }
    const expiring = { expired: 0, '7': 0, '30': 0, '90': 0 }
    for (const b of batches) {
      if (!onHand.get(b.id)) continue
      const k = expiryBucket(b.expiry)
      if (k in expiring) expiring[k as keyof typeof expiring]++
    }
    const awaiting = pos.filter((o) => o.status === 'pending_approval').length
    const drafts = pos.filter((o) => o.status === 'draft' && o.lines.length).length
    const inbound = pos.filter((o) => ['sent', 'acknowledged', 'dispatched', 'part_received'].includes(o.status)).length
    const openReq = requests.filter((r) => ['requested', 'checking_room', 'to_cupboard'].includes(r.status)).length
    const invoicesToAct = invoices.filter((i) => ['matched', 'mismatch', 'approved', 'payment_failed'].includes(i.status)).length
    // Tomorrow's surgical kit check
    const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1)
    const tIso = tomorrow.toISOString().slice(0, 10)
    const kit: { site: string; item: string; need: number; have: number }[] = []
    const bySite = new Map<string, string[]>()
    for (const a of appts.filter((a) => a.date === tIso)) bySite.set(a.siteId, [...(bySite.get(a.siteId) ?? []), a.treatment])
    for (const [siteId, treatments] of bySite) {
      const need = new Map<string, number>()
      for (const t of treatments) for (const k of KIT_BY_TREATMENT[t] ?? []) need.set(k.match, (need.get(k.match) ?? 0) + k.perCase)
      for (const [match, n] of need) {
        const prods = products.filter((p) => p.name.toLowerCase().includes(match))
        let have = 0
        for (const r of rules) {
          if (!prods.some((p) => p.id === r.productId) || siteOf(locations, r.locationId) !== siteId) continue
          have += levelAt(levels, r.locationId, r.productId)
        }
        kit.push({ site: locations.find((l) => l.id === siteId)?.name ?? siteId, item: prods[0]?.name ?? match, need: n, have })
      }
    }
    const surgical = [...bySite.entries()].map(([s, t]) => `${locations.find((l) => l.id === s)?.name}: ${t.join(', ')}`)
    return { low: low.length, expiring, awaiting, drafts, inbound, openReq, invoicesToAct, quarantined: quarantined.size, kit, surgical }
  }, [])

  return (
    <div>
      <h1>Hello{user ? `, ${user.name.split(' ')[0]}` : ''}</h1>
      <div className="grid">
        {user?.role === 'dentist' || user?.role === 'associate'
          ? <Link className="tile primary" to="/request">Chairside request<small>Ask for an item in one tap</small></Link> : null}
        {user?.role !== 'finance' ? <Link className="tile primary" to="/requests">Requests<small>{data ? `${data.openReq} waiting` : '…'}</small></Link> : null}
        {user?.role === 'manager' || user?.role === 'owner' || user?.role === 'finance'
          ? <Link className="tile primary" to="/command">Command view<small>Requests, stock, POs, money</small></Link> : null}
        <Link className="tile primary" to="/stocktake">Stock-take<small>Scan a shelf, count, done</small></Link>
        <Link className="tile" to="/move">Move stock<small>Room to room by scan or photo</small></Link>
        <Link className="tile" to="/orders">Orders<small>{data ? `${data.drafts} drafts` : '…'}{data?.awaiting ? ` · ${data.awaiting} to approve` : ''}</small></Link>
        <Link className="tile" to="/goods-in">Goods in<small>{data ? `${data.inbound} on the way` : '…'}</small></Link>
        {user?.role === 'manager' || user?.role === 'owner' || user?.role === 'finance'
          ? <Link className="tile" to="/finance">Invoices &amp; payments<small>{data ? `${data.invoicesToAct} need action` : '…'}</small></Link> : null}
        <Link className="tile" to="/expiry">Expiry &amp; batches<small>{data ? `${data.expiring['7'] + data.expiring.expired} urgent · ${data.expiring['30']} in 30 days` : '…'}</small></Link>
        <Link className="tile" to="/implants">Implants<small>Record and trace lots</small></Link>
        <Link className="tile" to="/emergency">Emergency kit<small>Weekly drugs &amp; kit check</small></Link>
      </div>

      {data?.kit.length ? (
        <div className="card">
          <b>Tomorrow's surgical kit check</b>
          <div className="muted" style={{ fontSize: '0.85rem', margin: '4px 0 8px' }}>{data.surgical.join(' · ')} (treatment types only)</div>
          <table>
            <thead><tr><th>Site</th><th>Item</th><th className="num">Need</th><th className="num">On shelf</th><th /></tr></thead>
            <tbody>{data.kit.map((k, i) => (
              <tr key={i}><td>{k.site}</td><td>{k.item}</td><td className="num">{k.need}</td><td className="num">{k.have}</td>
                <td>{k.have >= k.need ? <span className="pill ok">OK</span> : <span className="pill bad">Short</span>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : null}

      {data ? (
        <div className="card">
          <b>Alerts</b>
          <div className="row" style={{ marginTop: 8 }}>
            <span className="pill bad">{data.expiring.expired} expired</span>
            <span className="pill bad">{data.expiring['7']} expire ≤7 days</span>
            <span className="pill warn">{data.expiring['30']} ≤30 days</span>
            <span className="pill info">{data.expiring['90']} ≤90 days</span>
            <span className="pill">{data.quarantined} quarantined batches</span>
          </div>
        </div>
      ) : null}
    </div>
  )
}
