import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { resolveScan } from '../lib/lookup'
import { saveStocktake, type CountLine } from '../lib/repo'
import { CONFIDENCE_TEXT, confidenceWord, DEMO_NOTE, isSimulated, prefillUnits, RETAKE_MESSAGE, runVision, VisionError } from '../lib/vision'
import { photoHash, preparePhoto, toBase64 } from '../lib/imagePrep'
import { recomputeSuggestions } from '../lib/learning'
import { siteOfLocation } from '../lib/levels'
import { deriveLevels, levelByBatch } from '../lib/stock'
import { Scanner } from '../components/Scanner'
import { Counter, locationPath, LocationPicker, PhotoButton, useCan, useToast, VoiceButton } from '../components/ui'
import type { Location } from '../lib/types'

interface Line extends CountLine { name: string; lot?: string; expiry?: string; key: string; touched: boolean }

export function Stocktake() {
  const allowed = useCan('stocktake')
  const toast = useToast()
  const locations = useLiveQuery(() => db.locations.toArray(), [])
  const [shelf, setShelf] = useState<Location>()
  const [pulse, setPulse] = useState(0)
  const [lines, setLines] = useState<Line[]>([])
  const [active, setActive] = useState<string>()
  const [photo, setPhoto] = useState<{ id: string; url: string }>()
  const [ai, setAi] = useState<{ state: 'idle' | 'busy' | 'done' | 'off'; count?: number; note?: string }>({ state: 'idle' })
  const [started, setStarted] = useState<number>()
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (!started) return
    const t = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(t)
  }, [started])

  // Pre-fill the shelf's expected products with their current levels.
  async function openShelf(loc: Location) {
    setShelf(loc)
    setStarted(Date.now())
    const [rules, movements, products, batches] = await Promise.all([
      db.rules.where('locationId').equals(loc.id).toArray(), db.movements.where('locationId').equals(loc.id).toArray(),
      db.products.toArray(), db.batches.toArray(),
    ])
    const levels = deriveLevels(movements)
    const pIds = new Set([...rules.map((r) => r.productId), ...movements.map((m) => m.productId)])
    const out: Line[] = []
    for (const pid of pIds) {
      const p = products.find((x) => x.id === pid)
      if (!p) continue
      const byBatch = levelByBatch(levels, loc.id, pid)
      if (!byBatch.length) out.push({ key: pid, productId: pid, name: p.name, qty: 0, touched: false })
      for (const b of byBatch) {
        const bt = batches.find((x) => x.id === b.batchId)
        out.push({ key: `${pid}|${b.batchId ?? ''}`, productId: pid, batchId: b.batchId, name: p.name, lot: bt?.lot, expiry: bt?.expiry, qty: b.qty, touched: false })
      }
    }
    setLines(out.sort((a, b) => a.name.localeCompare(b.name)))
  }

  async function onScan(code: string) {
    const r = await resolveScan(code)
    if (r.kind === 'location') {
      if (r.location.kind !== 'shelf' && r.location.kind !== 'drawer' && r.location.kind !== 'cupboard') { toast('Scan a shelf, drawer or cupboard label'); return }
      await openShelf(r.location); toast(`Counting ${r.location.name}`); return
    }
    if (!shelf) { toast('Scan the shelf label first'); return }
    if (r.kind === 'product') {
      const key = `${r.product.id}|${r.batch?.id ?? ''}`
      setLines((ls) => {
        const hit = ls.find((l) => l.key === key) ?? (!r.batch ? ls.find((l) => l.productId === r.product.id) : undefined)
        // The scanned line jumps to the top, just under the camera, so the nurse sees the count change.
        if (hit) return [{ ...hit, qty: hit.touched ? hit.qty + 1 : 1, touched: true }, ...ls.filter((l) => l !== hit)]
        return [{ key, productId: r.product.id, batchId: r.batch?.id, name: r.product.name, lot: r.batch?.lot, expiry: r.batch?.expiry, qty: 1, touched: true }, ...ls]
      })
      setActive(key)
      setPulse((n) => n + 1)
      toast(`+1 ${r.product.name}${r.lot ? ` · lot ${r.lot}` : ''}`)
    } else if (r.kind === 'unknown_product') {
      toast(`Barcode ${r.gtin} isn't in the catalogue yet. Ask the practice manager to add it.`)
    } else toast(`Unrecognised code: ${code.slice(0, 30)}`)
  }

  /** v4: "AI count selected line" through the vision layer. The count is a suggestion; Confirm count is still a tap (A1). */
  async function aiCount() {
    if (!photo || !active) return
    setAi({ state: 'busy' })
    try {
      const raw = (await db.photos.get(photo.id))?.blob
      if (!raw) throw new Error('missing')
      const prepared = await preparePhoto(raw).catch(async () => { const b64 = toBase64(new Uint8Array(await raw.arrayBuffer())); return { base64: b64, hash: photoHash(b64) } })
      const line = lines.find((l) => l.key === active)!
      const products = new Map((await db.products.toArray()).map((p) => [p.id, p]))
      const ids = [...new Set([line.productId, ...lines.map((l) => l.productId)])]
      const candidates = ids.map((id) => products.get(id)).filter((p) => !!p).map((p) => ({ productId: p!.id, name: p!.name, brand: p!.brand, unit: p!.unit, unitsPerPack: 1, category: p!.category }))
      const r = await runVision('shelf', { base64: prepared.base64, hash: prepared.hash }, candidates)
      if (r.personalData) { setAi({ state: 'off', note: RETAKE_MESSAGE }); return }
      const item = r.items.find((i) => i.productId === line.productId)
      if (!item) { setAi({ state: 'off', note: `Can't see ${line.name} in the photo. Count by hand and confirm.` }); return }
      const n = prefillUnits(item, 1)
      const word = confidenceWord(item.confidence)
      if (n === null) { setAi({ state: 'off', note: `The photo isn't sure about ${line.name} (check this). Count by hand.` }); return }
      setAi({ state: 'done', count: n, note: `${CONFIDENCE_TEXT[word]}${item.hidden ? ', some packs hidden: an estimate' : ''}.${isSimulated() ? ` ${DEMO_NOTE}` : ''}` })
    } catch (e) {
      setAi({ state: 'off', note: e instanceof VisionError ? e.message : 'Offline or AI unavailable. Count by hand and confirm.' })
    }
  }

  async function save() {
    if (!shelf) return
    await saveStocktake(shelf.id, lines.map(({ productId, batchId, qty }) => ({ productId, batchId, qty })), photo?.id, started ? (Date.now() - started) / 1000 : undefined)
    // v4: recompute level suggestions for what was just counted (never changes a level without a person, A1)
    siteOfLocation(shelf.id).then((site) => (site ? recomputeSuggestions(site, { force: true, productIds: lines.map((l) => l.productId) }) : undefined)).catch(() => undefined)
    toast(`Saved ${lines.length} lines in ${elapsed}s. It will sync when online.`)
    setShelf(undefined); setLines([]); setPhoto(undefined); setAi({ state: 'idle' }); setStarted(undefined); setElapsed(0)
  }

  if (!allowed) return <div className="banner">Your role can't do stock-takes.</div>

  return (
    <div>
      <h1>Stock-take</h1>
      {!shelf ? (
        <div className="stack">
          <p className="muted">1. Scan the QR label on the shelf. 2. Scan each product, or adjust the counts. 3. Save.</p>
          <Scanner onScan={onScan} hint="Scan shelf QR (or type CSLOC:code)" />
          <div className="card">
            <LocationPicker label="Or pick the shelf" kinds={['shelf', 'drawer', 'cupboard']} onChange={(id) => { const l = locations?.find((x) => x.id === id); if (l) openShelf(l) }} />
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="card row">
            <div style={{ flex: 1 }}><b>{locationPath(locations, shelf.id)}</b><div className="muted">{lines.length} lines · {elapsed}s</div></div>
            <button className="small" onClick={() => { setShelf(undefined); setLines([]) }}>Change shelf</button>
          </div>
          <Scanner onScan={onScan} hint="Scan product barcode" />
          <div className="card">
            {lines.length === 0 ? <p className="muted">Nothing expected on this shelf. Scan products to add them.</p> : null}
            {lines.map((l) => (
              <div className={`line${l.key === active && pulse ? ' flash' : ''}`} key={l.key === active ? `${l.key}#${pulse}` : l.key} style={l.key === active ? { background: '#eef7f6' } : undefined} onClick={() => setActive(l.key)}>
                <div className="name"><b>{l.name}</b>
                  <span className="muted" style={{ fontSize: '0.8rem' }}>{l.lot ? `Lot ${l.lot}` : ''}{l.expiry ? ` · exp ${l.expiry}` : ''}{l.touched ? ' · checked' : ''}</span>
                </div>
                <VoiceButton onNumber={(n) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, qty: n, touched: true } : x)))} />
                <Counter value={l.qty} onChange={(n) => setLines((ls) => ls.map((x) => (x.key === l.key ? { ...x, qty: n, touched: true } : x)))} />
              </div>
            ))}
          </div>
          <div className="card stack">
            <div className="row">
              <PhotoButton onPhoto={(id, url) => { setPhoto({ id, url }); setAi({ state: 'idle' }) }} />
              {photo ? <button className="small" disabled={ai.state === 'busy' || !active} onClick={aiCount}>{ai.state === 'busy' ? 'Counting…' : 'AI count selected line'}</button> : null}
            </div>
            {photo ? <img src={photo.url} alt="Shelf" style={{ maxWidth: '100%', borderRadius: 10 }} /> : null}
            {ai.state === 'done' && ai.count !== undefined ? (
              <div className="banner">
                The photo suggests <b>{ai.count}</b> ({ai.note})
                <div className="row" style={{ marginTop: 8 }}>
                  <button className="small primary" onClick={() => { setLines((ls) => ls.map((x) => (x.key === active ? { ...x, qty: ai.count!, touched: true } : x))); setAi({ state: 'idle' }) }}>Confirm count</button>
                  <button className="small" onClick={() => setAi({ state: 'idle' })}>Reject</button>
                </div>
              </div>
            ) : null}
            {ai.state === 'off' ? <div className="banner">{ai.note}</div> : null}
          </div>
          <button className="primary" style={{ width: '100%' }} onClick={save}>Save stock-take ({lines.filter((l) => l.touched).length}/{lines.length} checked)</button>
        </div>
      )}
    </div>
  )
}
