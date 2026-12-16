// v4 milestone 6: review one place per screen. The photo with boxes, one card per line with + and -,
// "Not this", "Something else", a "New item" for things the catalogue lacks, lot and expiry confirmed or scanned,
// then one primary button: Confirm shelf. "Check this" lines start empty and need a tap (A1).

import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { installView, searchCatalogue, type InstallProduct } from '../lib/installPortal'
import { addDraftProduct, confirmShelf, photoUrl, placePhotos, ReviewError, reviewLines, type ReviewDecision, type ReviewLine } from '../lib/capture'
import { CONFIDENCE_TEXT, DEMO_NOTE, isSimulated } from '../lib/vision'
import { parseBarcode } from '../lib/gs1'
import { cue } from '../lib/feedback'
import { Scanner } from '../components/Scanner'
import { useToast } from '../components/ui'
import { Stepper } from '../simple/Levels'
import { Title } from '../simple/kit'
import type { Category } from '../lib/types'

interface Row extends ReviewLine { qty: number | null; tapped: boolean; rejected: boolean; lot?: string; expiry?: string; lotSource?: ReviewDecision['lotSource'] }

const CATS: [Category, string][] = [['consumable', 'Everyday item'], ['medicine', 'Medicine'], ['implant', 'Implant'], ['component', 'Implant part'], ['biomaterial', 'Bone or membrane'], ['instrument', 'Instrument']]

export function ReviewPage() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const v = useLiveQuery(async () => (await installView().catch(() => undefined)) ?? null, [])
  const sessionId = v?.session.id
  const lines = useLiveQuery(() => (id && sessionId ? reviewLines(id, sessionId) : Promise.resolve(undefined)), [id, sessionId])
  const photo = useLiveQuery(() => (id ? placePhotos(id, sessionId).then((p) => p.find((x) => x.status === 'analysed') ?? p[0]) : Promise.resolve(undefined)), [id, sessionId])
  const [url, setUrl] = useState<string>()
  const [rows, setRows] = useState<Row[]>()
  const [pick, setPick] = useState<{ key?: string }>()
  const [scanFor, setScanFor] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [started] = useState(() => Date.now())

  useEffect(() => {
    let live = true, made: string | undefined
    if (photo) photoUrl(photo.id).then((u) => { made = u; if (live) setUrl(u) })
    return () => { live = false; if (made) URL.revokeObjectURL(made) }
  }, [photo?.id])
  useEffect(() => {
    if (lines && !rows) setRows(lines.map((l) => ({ ...l, qty: l.suggested, tapped: false, rejected: false })))
  }, [lines, rows])

  const place = useMemo(() => v?.locations.find((l) => l.id === id), [v, id])
  if (!v || !id || !rows || !place) return null
  const parent = v.locations.find((l) => l.id === place.parentId)
  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs!.map((r) => (r.key === key ? { ...r, ...patch } : r)))
  const open = rows.filter((r) => !r.rejected)
  const unchecked = open.filter((r) => r.word === 'check' && !r.tapped).length

  async function confirm() {
    setBusy(true)
    try {
      const decisions: ReviewDecision[] = rows!.map((r) => ({
        detectionId: r.detectionId, productId: r.productId, qty: r.qty ?? 0, tapped: r.tapped, rejected: r.rejected,
        lot: r.lot, expiry: r.expiry, lotSource: r.lotSource,
      }))
      const res = await confirmShelf({ locationId: id!, sessionId, decisions, seconds: (Date.now() - started) / 1000 })
      cue(res.quarantined.length ? 'warn' : 'ok')
      toast(res.quarantined.length ? `Saved. ${res.quarantined.length} expired or recalled lot${res.quarantined.length === 1 ? '' : 's'} put in quarantine: take ${res.quarantined.length === 1 ? 'it' : 'them'} off the shelf.` : `Saved ${res.lines} line${res.lines === 1 ? '' : 's'}.`)
      nav(parent ? `/install/capture/${parent.id}` : '/install')
    } catch (e) {
      cue('error')
      toast(e instanceof ReviewError ? e.message : (e as Error).message)
    } finally { setBusy(false) }
  }

  async function onLotScan(code: string) {
    const b = parseBarcode(code)
    if (!scanFor) return
    if (!b.lot) { cue('warn'); toast('No lot number in that barcode. Type it from the label.'); return }
    cue('ok')
    set(scanFor, { lot: b.lot, expiry: b.expiry ?? undefined, lotSource: 'scan', tapped: true })
    setScanFor(undefined)
  }

  return (
    <div className="screen">
      <Title back={parent ? `/install/capture/${parent.id}` : '/install'} sub="Check each line, then confirm. Nothing is saved until you do.">{parent ? `${parent.name}, ${place.name}` : place.name}</Title>
      {isSimulated() ? <p className="s-note">{DEMO_NOTE}</p> : null}
      {url ? (
        <div className="photo-wrap">
          <img src={url} alt={`Photo of ${place.name}`} />
          {open.filter((r) => r.box).map((r) => <span key={r.key} className={`box${r.word === 'check' ? ' check' : ''}`} style={{ left: `${r.box!.x * 100}%`, top: `${r.box!.y * 100}%`, width: `${r.box!.w * 100}%`, height: `${r.box!.h * 100}%` }} />)}
        </div>
      ) : <p className="s-note">No photo on this device. You can still count by hand.</p>}

      {scanFor ? (
        <div className="stack" style={{ marginTop: 12 }}>
          <Scanner autoStart compact hint="Scan the barcode on the pack for its lot and expiry" onScan={onLotScan} />
          <button className="xl block" onClick={() => setScanFor(undefined)}>Close the camera</button>
        </div>
      ) : null}

      <div className="stack" style={{ marginTop: 12 }}>
        {rows.map((r) => (
          <div key={r.key} className={`s-card line-card${r.rejected ? ' rejected' : ''}`}>
            <div className="line-head">
              <b>{r.name}</b>
              <span className={`conf ${r.word}`}>{CONFIDENCE_TEXT[r.word]}</span>
            </div>
            {r.rejected ? <button className="link-btn" onClick={() => set(r.key, { rejected: false })}>Undo "Not this"</button> : (
              <>
                {r.word === 'check' && !r.tapped ? <p className="small-text warn-text">The photo isn't sure. Count these yourself.</p> : null}
                {r.estimate ? <p className="small-text muted">Some packs are hidden, so this is an estimate.</p> : null}
                <Stepper value={r.qty ?? 0} label={r.name} onChange={(n) => set(r.key, { qty: n, tapped: true })} />
                {r.word !== 'check' && !r.tapped ? <button className="link-btn" onClick={() => set(r.key, { tapped: true })}>Looks right</button> : null}
                {r.word === 'check' && !r.tapped ? <button className="link-btn" onClick={() => set(r.key, { tapped: true, qty: r.qty ?? 0 })}>I've counted: {r.qty ?? 0} is right</button> : null}
                {r.trackBatch ? (
                  <div className="lot-box">
                    {r.lot && r.lotSource && r.lotSource !== 'label_unconfirmed'
                      ? <span>Lot <b>{r.lot}</b>{r.expiry ? `, use by ${r.expiry}` : ''} <span className="muted small-text">({r.lotSource === 'scan' ? 'scanned' : 'checked by you'})</span></span>
                      : r.labelLot
                        ? <>
                            <span>The label seems to say lot <b>{r.labelLot}</b>{r.labelExpiry ? `, use by ${r.labelExpiry}` : ''}. Is that right?</span>
                            <button className="small" onClick={() => set(r.key, { lot: r.labelLot, expiry: r.labelExpiry, lotSource: 'label_confirmed', tapped: true })}>Yes, that's what the label says</button>
                          </>
                        : <span className="warn-text">Needs its lot number before it can be saved.</span>}
                    <div className="line-actions">
                      <button className="small" onClick={() => setScanFor(r.key)}>Scan the barcode</button>
                      <button className="small" onClick={() => {
                        const lot = prompt('Lot number from the label')?.trim()
                        if (!lot) return
                        const expiry = prompt('Use-by date (YYYY-MM or YYYY-MM-DD), if printed')?.trim() || undefined
                        set(r.key, { lot, expiry, lotSource: 'typed', tapped: true })
                      }}>Type it</button>
                    </div>
                  </div>
                ) : null}
                <div className="line-actions">
                  <button className="small" onClick={() => set(r.key, { rejected: true })}>Not this</button>
                  <button className="small" onClick={() => setPick({ key: r.key })}>Something else</button>
                </div>
              </>
            )}
          </div>
        ))}
        {!rows.length ? <p className="s-note">No lines yet. Add what is on this shelf.</p> : null}
        <button className="xl block" onClick={() => setPick({})}>Add a line</button>
      </div>

      <div className="sticky-bottom">
        {unchecked ? <p className="small-text warn-text">{unchecked} line{unchecked === 1 ? '' : 's'} marked "check this" still to count.</p> : null}
        <button className="xl primary block" disabled={busy} onClick={confirm}>Confirm shelf</button>
      </div>

      {pick ? <PickProduct siteId={v.session.siteId} onClose={() => setPick(undefined)} onPick={(p) => {
        if (pick.key) set(pick.key, { productId: p.id, name: p.name, trackBatch: p.trackBatch, category: p.category, tapped: true, word: 'sure', lot: undefined, lotSource: undefined, labelLot: undefined, labelExpiry: undefined })
        else setRows((rs) => [...rs!, { key: `new-${Date.now()}`, productId: p.id, name: p.name, trackBatch: p.trackBatch, category: p.category, suggested: null, word: 'sure', estimate: false, qty: 1, tapped: true, rejected: false }])
        setPick(undefined)
      }} /> : null}
    </div>
  )
}

/** "Something else" and "Add a line": search the catalogue by name, or add a new item for the manager to check. */
function PickProduct({ siteId, onPick, onClose }: { siteId: string; onPick: (p: InstallProduct) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState<InstallProduct[]>([])
  const [making, setMaking] = useState(false)
  const [unit, setUnit] = useState('each')
  const [cat, setCat] = useState<Category>('consumable')
  const toast = useToast()
  useEffect(() => { let live = true; searchCatalogue(q).then((r) => live && setResults(q.trim() ? r : [])); return () => { live = false } }, [q])
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-label="Choose the product" onClick={(e) => e.stopPropagation()}>
        <h2>{making ? 'New item' : 'What is it?'}</h2>
        <input className="xl-input" autoFocus placeholder="Name on the box" value={q} onChange={(e) => setQ(e.target.value)} />
        {making ? (
          <div className="stack" style={{ marginTop: 10 }}>
            <label>How it comes</label>
            <input className="xl-input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="e.g. box of 50" />
            <label>What kind of thing</label>
            <select className="xl-input" value={cat} onChange={(e) => setCat(e.target.value as Category)}>{CATS.map(([c, t]) => <option key={c} value={c}>{t}</option>)}</select>
            <button className="xl primary block" onClick={async () => {
              try { onPick(await addDraftProduct({ siteId, name: q, unit, category: cat })); toast('Added. The practice manager will check its details.') } catch (e) { toast((e as Error).message) }
            }}>Add this item</button>
          </div>
        ) : (
          <>
            <div className="match-grid" style={{ marginTop: 10 }}>
              {results.map((p) => <button key={p.id} className="match" onClick={() => onPick(p)}><span className="thumb">{p.name.slice(0, 1)}</span><span><b>{p.name}</b><br /><small className="muted">{p.brand ? `${p.brand} · ` : ''}{p.unit}</small></span></button>)}
            </div>
            {q.trim().length > 1 ? <button className="link-btn block" onClick={() => setMaking(true)}>Not in the list? Add "{q.trim()}" as a new item</button> : null}
          </>
        )}
        <button className="link-btn block" onClick={onClose}>Close</button>
      </div>
    </div>
  )
}
