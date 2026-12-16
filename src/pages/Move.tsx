import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { resolveScan } from '../lib/lookup'
import { saveTransfer } from '../lib/repo'
import { Scanner } from '../components/Scanner'
import { Counter, locationPath, LocationPicker, PhotoButton, useCan, useToast } from '../components/ui'

interface Line { key: string; productId: string; batchId?: string; name: string; lot?: string; qty: number }

/** Room-to-room transfer: scan where it's from, scan or photograph what's moving, scan where it's going. */
export function Move() {
  const allowed = useCan('transfer')
  const toast = useToast()
  const locations = useLiveQuery(() => db.locations.toArray(), [])
  const products = useLiveQuery(() => db.products.toArray(), [])
  const [from, setFrom] = useState<string>()
  const [to, setTo] = useState<string>()
  const [lines, setLines] = useState<Line[]>([])
  const [photo, setPhoto] = useState<{ id: string; url: string }>()
  const [note, setNote] = useState('')
  const [pick, setPick] = useState('')

  const step = !from ? 'from' : !to ? 'items' : 'confirm'

  async function onScan(code: string) {
    const r = await resolveScan(code)
    if (r.kind === 'location') {
      if (!from) { setFrom(r.location.id); toast(`From ${r.location.name}`) }
      else if (r.location.id !== from) { setTo(r.location.id); toast(`To ${r.location.name}`) }
      return
    }
    if (!from) { toast('Scan where the stock is coming from first'); return }
    if (r.kind === 'product') {
      const key = `${r.product.id}|${r.batch?.id ?? ''}`
      setLines((ls) => ls.some((l) => l.key === key)
        ? ls.map((l) => (l.key === key ? { ...l, qty: l.qty + 1 } : l))
        : [{ key, productId: r.product.id, batchId: r.batch?.id, name: r.product.name, lot: r.batch?.lot, qty: 1 }, ...ls])
      toast(`+1 ${r.product.name}`)
    } else toast('Not a known product or location')
  }

  async function save() {
    if (!from || !to) return
    await saveTransfer(from, to, lines, photo?.id, note || undefined)
    toast(`Moved ${lines.reduce((s, l) => s + l.qty, 0)} items`)
    setFrom(undefined); setTo(undefined); setLines([]); setPhoto(undefined); setNote('')
  }

  if (!allowed) return <div className="banner">Your role can't move stock.</div>

  return (
    <div>
      <h1>Move stock</h1>
      <div className="card">
        <div className="row"><span className="pill info">From</span> {from ? <b>{locationPath(locations, from)}</b> : <span className="muted">scan the source shelf or room</span>}
          {from ? <button className="small" onClick={() => { setFrom(undefined); setTo(undefined) }}>Change</button> : null}</div>
        <div className="row" style={{ marginTop: 8 }}><span className="pill ok">To</span> {to ? <b>{locationPath(locations, to)}</b> : <span className="muted">scan the destination when done adding items</span>}
          {to ? <button className="small" onClick={() => setTo(undefined)}>Change</button> : null}</div>
      </div>
      <Scanner onScan={onScan} hint={step === 'from' ? 'Scan source shelf QR' : 'Scan products, then destination QR'} />
      {step === 'from' ? <div className="card"><LocationPicker label="Or pick source" kinds={['shelf', 'drawer', 'cupboard', 'room']} onChange={setFrom} /></div> : null}
      {from ? (
        <div className="card stack">
          {lines.length ? null : <p className="muted">Scan each item you are moving. Scan a box twice for two.</p>}
          {lines.map((l) => (
            <div className="line" key={l.key}>
              <div className="name"><b>{l.name}</b><span className="muted">{l.lot ? `Lot ${l.lot}` : ''}</span></div>
              <Counter value={l.qty} onChange={(n) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, qty: n } : x)).filter((x) => x.qty > 0))} />
            </div>
          ))}
          <div className="row">
            <select value={pick} onChange={(e) => setPick(e.target.value)} style={{ flex: 1 }} aria-label="Add product by name">
              <option value="">Add item by name…</option>
              {(products ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <button className="small" disabled={!pick} onClick={() => {
              const p = products?.find((x) => x.id === pick); if (!p) return
              setLines((ls) => ls.some((l) => l.key === p.id) ? ls : [{ key: p.id, productId: p.id, name: p.name, qty: 1 }, ...ls]); setPick('')
            }}>Add</button>
          </div>
          <div className="row">
            <PhotoButton label="📸 Photo of items moved" onPhoto={(id, url) => setPhoto({ id, url })} />
            {photo ? <span className="muted">Photo attached as evidence</span> : null}
          </div>
          {photo ? <img src={photo.url} alt="Items moved" style={{ maxWidth: 240, borderRadius: 10 }} /> : null}
          {!to ? <LocationPicker label="Or pick destination" kinds={['shelf', 'drawer', 'cupboard', 'room']} onChange={setTo} /> : null}
          <input placeholder="Note (optional), e.g. for Thursday's implant list" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="primary" disabled={!to || !lines.length} onClick={save}>Confirm move</button>
        </div>
      ) : null}
    </div>
  )
}
