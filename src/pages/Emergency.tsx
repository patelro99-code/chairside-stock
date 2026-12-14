import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { logEmergencyCheck, saveStocktake } from '../lib/repo'
import { daysUntil, deriveLevels, descendants, levelByBatch } from '../lib/stock'
import { useCan, useToast } from '../components/ui'

// Weekly emergency drugs and kit check. RCUK Quality Standards for primary dental care expect
// resuscitation equipment checks at least weekly; the drug list should match the current RCUK
// primary dental care equipment list, which the practice confirms.

export function Emergency() {
  const toast = useToast()
  const canCheck = useCan('stocktake')
  const [siteId, setSiteId] = useState('site-n')
  const [ok, setOk] = useState<Record<string, boolean>>({})
  const data = useLiveQuery(async () => {
    const [products, rules, movements, batches, locations, audit] = await Promise.all([
      db.products.toArray(), db.rules.toArray(), db.movements.toArray(), db.batches.toArray(), db.locations.toArray(),
      db.audit.where('entity').equals('emergency_check').toArray(),
    ])
    const inSite = descendants(locations, siteId)
    const levels = deriveLevels(movements)
    const items = products.filter((p) => p.category === 'emergency_drug' || p.category === 'emergency_kit').map((p) => {
      const rule = rules.find((r) => r.productId === p.id && inSite.has(r.locationId))
      const lots = rule ? levelByBatch(levels, rule.locationId, p.id).map((x) => ({ ...x, batch: batches.find((b) => b.id === x.batchId) })) : []
      const soonest = lots.map((l) => l.batch?.expiry).filter(Boolean).sort()[0]
      return { p, rule, qty: lots.reduce((s, l) => s + l.qty, 0), soonest }
    })
    const last = audit.filter((a) => a.entityId === siteId).sort((a, b) => b.at.localeCompare(a.at))[0]
    return { items, last, sites: locations.filter((l) => l.kind === 'site') }
  }, [siteId])
  if (!data) return null
  const allTicked = data.items.every((i) => ok[i.p.id])
  const daysSince = data.last ? Math.floor((Date.now() - new Date(data.last.at).getTime()) / 86400000) : undefined

  async function sign() {
    // Record as a stock-take of each item's shelf, plus a dedicated audit entry for the CQC log.
    for (const i of data!.items) if (i.rule) await saveStocktake(i.rule.locationId, [{ productId: i.p.id, qty: i.qty }])
    await logEmergencyCheck(siteId, data!.items.length)
    setOk({}); toast('Weekly check signed and logged')
  }

  return (
    <div>
      <h1>Emergency drugs &amp; kit</h1>
      <div className="row"><select value={siteId} onChange={(e) => setSiteId(e.target.value)} style={{ maxWidth: 240 }}>{data.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
        {daysSince === undefined ? <span className="pill bad">No check recorded</span> : daysSince > 7 ? <span className="pill bad">Last check {daysSince} days ago</span> : <span className="pill ok">Checked {daysSince} days ago</span>}</div>
      <p className="muted">Weekly minimum (Resuscitation Council UK, primary dental care). Confirm the list against the current RCUK equipment list for your practice.</p>
      <div className="card">
        {data.items.map((i) => (
          <label key={i.p.id} className="line" style={{ color: 'var(--ink)', margin: 0 }}>
            <input type="checkbox" checked={!!ok[i.p.id]} onChange={(e) => setOk({ ...ok, [i.p.id]: e.target.checked })} />
            <div className="name"><b>{i.p.name}</b><span className="muted">On hand {i.qty}{i.soonest ? ` · soonest expiry ${i.soonest} (${daysUntil(i.soonest)}d)` : ''}</span></div>
            {i.qty === 0 ? <span className="pill bad">Missing</span> : i.soonest && daysUntil(i.soonest) <= 30 ? <span className="pill warn">Expiring</span> : <span className="pill ok">OK</span>}
          </label>
        ))}
      </div>
      {canCheck ? <button className="primary" style={{ width: '100%' }} disabled={!allTicked} onClick={sign}>Sign off weekly check</button> : null}
    </div>
  )
}
