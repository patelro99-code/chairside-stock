// v5 milestone 4: top-up shelves. Each surgery's shelf of gloves, bibs, cotton rolls and the like, with fill-to levels.
// Two jobs only: top it up from the store, and the weekly 30-second check ("Looks right" when nothing changed).

import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { deriveLevels } from '../lib/stock'
import { checkDue, DAY_NAMES, restockPlan, shelfStatus, topUpShelves, type ShelfStatus } from '../lib/topup'
import { getSettings, restockShelf, saveShelfCheck } from '../lib/repo'
import { useSite } from '../components/workflow'
import { useCan, useToast } from '../components/ui'
import { confidenceWord, DEMO_NOTE, isSimulated, prefillUnits, RETAKE_MESSAGE, runVision, VisionError, type VisionCandidate } from '../lib/vision'
import { preparePhoto } from '../lib/imagePrep'
import { haptic } from '../lib/feedback'
import { ActionBar, BottomSheet, EmptyState, ProductPic, Rail, RailItem, Stepper, SureWord } from '../ui/kit'
import type { Location, Product } from '../lib/types'

export interface ShelvesView { shelves: (ShelfStatus & { room: string; due: boolean })[]; products: Map<string, Product>; day: number }

export async function loadShelves(siteId: string, now = new Date()): Promise<ShelvesView> {
  const [locations, rules, movements, checks, products, settings] = await Promise.all([
    db.locations.toArray(), db.rules.toArray(), db.movements.toArray(), db.shelfChecks.toArray(), db.products.toArray(), getSettings(),
  ])
  const levels = deriveLevels(movements)
  const byId = new Map(locations.map((l) => [l.id, l]))
  const roomOf = (l: Location) => { let c: Location | undefined = l; while (c && c.kind !== 'room') c = c.parentId ? byId.get(c.parentId) : undefined; return c?.name ?? l.name }
  const day = settings.shelfCheckDay ?? 1
  const shelves = topUpShelves(locations, siteId).map((s) => ({ ...shelfStatus(s, rules, levels), room: roomOf(s), due: checkDue(s.id, checks, day, now) }))
    .sort((a, b) => a.room.localeCompare(b.room))
  return { shelves, products: new Map(products.map((p) => [p.id, p])), day }
}

export function useShelves(siteId: string) { return useLiveQuery(() => loadShelves(siteId), [siteId]) }

function Fullness({ fraction }: { fraction: number }) {
  const pct = Math.round(fraction * 100)
  return (
    <div className={`fill-bar${fraction < 0.5 ? ' low' : ''}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={`${pct}% full`}>
      <span style={{ transform: `scaleX(${Math.max(0.02, fraction)})` }} />
    </div>
  )
}

export function ShelvesPage() {
  const [siteId] = useSite()
  const v = useShelves(siteId)
  const [restock, setRestock] = useState<string>()
  if (!v) return null
  if (!v.shelves.length) return <div className="screen"><h1>Top-up shelves</h1><EmptyState art="shelf" title="No top-up shelves here">A manager can mark a shelf in each surgery as its top-up shelf in Locations.</EmptyState></div>
  const due = v.shelves.filter((s) => s.due).length
  return (
    <div className="screen" data-testid="shelves">
      <h1>Top-up shelves</h1>
      <p className="muted">{due ? `${due} weekly check${due === 1 ? '' : 's'} due. Checks are on ${DAY_NAMES[v.day]}s.` : `All checked this week. Next checks on ${DAY_NAMES[v.day]}.`}</p>
      <div className="s-list">
        {v.shelves.map((s) => (
          <article key={s.shelf.id} className={`v-card shelf-card${s.belowHalf ? ' low' : ''}`} data-testid="shelf-card">
            <div className="appt-head">
              <div className="appt-title"><h3>{s.room}</h3><p className="muted">{s.lines.length} items · {Math.round(s.fraction * 100)}% full{s.due ? ' · check due' : ''}</p></div>
            </div>
            <Fullness fraction={s.fraction} />
            <div className="appt-actions">
              {s.due ? <Link className="btn primary block" to={`/shelves/${s.shelf.id}/check`}>Weekly check</Link> : null}
              <button type="button" className={s.due ? 'ghost' : 'primary block'} onClick={() => setRestock(s.shelf.id)}>Top up from the store</button>
            </div>
          </article>
        ))}
      </div>
      {restock ? <RestockSheet shelfId={restock} onClose={() => setRestock(undefined)} /> : null}
    </div>
  )
}

function RestockSheet({ shelfId, onClose }: { shelfId: string; onClose: () => void }) {
  const toast = useToast()
  const plan = useLiveQuery(async () => {
    const [locations, rules, movements, batches, products] = await Promise.all([db.locations.toArray(), db.rules.toArray(), db.movements.toArray(), db.batches.toArray(), db.products.toArray()])
    const shelf = locations.find((l) => l.id === shelfId)!
    const r = restockPlan(shelf, shelfStatus(shelf, rules, deriveLevels(movements)), locations, movements, batches)
    const name = new Map(products.map((p) => [p.id, p.name]))
    const per = new Map<string, number>()
    for (const m of r.moves) per.set(m.productId, (per.get(m.productId) ?? 0) + m.qty)
    return { lines: [...per].map(([id, qty]) => ({ id, qty, name: name.get(id) ?? id })), short: r.short.map((s) => ({ ...s, name: name.get(s.productId) ?? s.productId })) }
  }, [shelfId])
  if (!plan) return null
  const n = plan.lines.length
  return (
    <BottomSheet open onClose={onClose} title="Top up from the store" testId="restock"
      footer={<ActionBar inline label={n ? `Top up ${n} item${n === 1 ? '' : 's'}` : 'Nothing to top up'} disabled={!n} onClick={async () => {
        try { const r = await restockShelf(shelfId); haptic('done'); toast(r.short.length ? `Topped up. The store is short of ${r.short.length} item${r.short.length === 1 ? '' : 's'}.` : 'Topped up to the fill line'); onClose() } catch (e) { toast((e as Error).message) }
      }} />}>
      {n ? <p className="muted">Bring these from the store. Oldest dates first.</p> : <p>This shelf is full.</p>}
      <div className="end-rows">{plan.lines.map((l) => <div key={l.id} className="end-row"><b>{l.name}</b><span className="v-pill">{l.qty}</span></div>)}</div>
      {plan.short.length ? <div className="s-card warn-card" role="note"><b>The store can't cover everything</b>{plan.short.map((s) => <p key={s.productId}>{s.name}: {s.qty} short</p>)}</div> : null}
    </BottomSheet>
  )
}

type Row = { productId: string; name: string; shown: number; qty: number; word?: 'sure' | 'probably' | 'check' }

/** The weekly check of one shelf: the numbers it should hold now, "Looks right", or change what is different. */
export function ShelfCheckPage() {
  const { id = '' } = useParams()
  const [siteId] = useSite()
  const v = useShelves(siteId)
  const nav = useNavigate()
  const toast = useToast()
  const canCount = useCan('stocktake')
  const started = useRef(performance.now())
  const [rows, setRows] = useState<Row[]>()
  const [method, setMethod] = useState<'count' | 'photo'>('count')
  const [note, setNote] = useState<string>()
  const [busy, setBusy] = useState(false)
  const s = v?.shelves.find((x) => x.shelf.id === id)
  useEffect(() => {
    if (s && !rows) setRows(s.lines.map((l) => ({ productId: l.productId, name: v!.products.get(l.productId)?.name ?? l.productId, shown: l.onShelf, qty: l.onShelf })))
  }, [s, rows, v])
  const changed = useMemo(() => (rows ?? []).filter((r) => r.qty !== r.shown).length, [rows])
  if (!v) return null
  if (!s) return <div className="screen"><EmptyState art="shelf" title="Shelf not found" /></div>
  if (!canCount) return <div className="screen"><p>Your role doesn't do shelf checks.</p></div>

  async function photo(file: Blob) {
    setNote(undefined)
    try {
      const prepared = await preparePhoto(file)
      const candidates: VisionCandidate[] = (rows ?? []).map((r) => { const p = v!.products.get(r.productId); return { productId: r.productId, name: r.name, brand: p?.brand, unit: p?.unit ?? 'each', unitsPerPack: 1, category: p?.category ?? 'consumable', hintPacks: r.shown } })
      const res = await runVision('shelf', { base64: prepared.base64, hash: prepared.hash }, candidates)
      // the photo itself is never kept: only the numbers a person confirms are saved
      if (res.personalData) { setNote(RETAKE_MESSAGE); return }
      setMethod('photo')
      setRows((rs) => rs?.map((r) => {
        const item = res.items.find((i) => i.productId === r.productId)
        const n = item ? prefillUnits(item, 1) : null
        return n === null ? { ...r, word: 'check' } : { ...r, qty: n, word: confidenceWord(item!.confidence) }
      }))
      setNote(`Numbers from the photo are suggestions: change any that are wrong, then save.${isSimulated() ? ` ${DEMO_NOTE}` : ''}`)
    } catch (e) {
      setNote(e instanceof VisionError ? e.message : 'The photo check is not available. Count by hand.')
    }
  }

  async function save() {
    if (!rows) return
    setBusy(true)
    try {
      await saveShelfCheck(id, rows.map((r) => ({ productId: r.productId, qty: r.qty, shown: r.shown })), { method, seconds: (performance.now() - started.current) / 1000 })
      haptic('done')
      toast(changed ? `Saved. ${changed} item${changed === 1 ? '' : 's'} updated.` : 'Thanks. Shelf checked.')
      nav('/shelves')
    } catch (e) { toast((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="screen" data-testid="shelf-check">
      <h1>Weekly check · {s.room}</h1>
      <p className="muted">Does the shelf hold about this much? Change only what is different.</p>
      <label className="btn ghost block photo-btn">
        Check with a photo
        <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) photo(f); e.target.value = '' }} />
      </label>
      {note ? <div className="s-card note-card" role="status">{note}</div> : null}
      <div className="end-rows">
        {(rows ?? []).map((r) => (
          <div key={r.productId} className="end-row">
            <ProductPic name={r.name} image={v.products.get(r.productId)?.image} size={48} />
            <div className="grow"><b>{r.name}</b>{r.word ? <p><SureWord word={r.word} /></p> : r.qty !== r.shown ? <p className="muted">Was {r.shown}</p> : null}</div>
            <Stepper label={r.name} value={r.qty} min={0} max={999} onChange={(q) => setRows((rs) => rs?.map((x) => (x.productId === r.productId ? { ...x, qty: q, word: undefined } : x)))} />
          </div>
        ))}
      </div>
      <ActionBar label={changed ? 'Save count' : 'Looks right'} summary={changed ? `${changed} changed` : undefined} onClick={save} busy={busy} />
    </div>
  )
}

/** Nurse home rail: each surgery's top-up shelf and how full it is, swipe sideways. Lowest first. */
export function ShelvesRail({ siteId }: { siteId: string }) {
  const v = useShelves(siteId)
  if (!v?.shelves.length) return null
  const list = [...v.shelves].sort((a, b) => a.fraction - b.fraction)
  return (
    <Rail title="Top-up shelves" action={<Link to="/shelves" className="link-btn">See all</Link>}>
      {list.map((s) => (
        <RailItem key={s.shelf.id}>
          <Link to={s.due ? `/shelves/${s.shelf.id}/check` : '/shelves'} className={`v-card shelf-mini${s.belowHalf ? ' low' : ''}`} data-testid="shelf-mini">
            <b>{s.room}</b>
            <small>{Math.round(s.fraction * 100)}% full{s.due ? ' · check due' : ''}</small>
            <Fullness fraction={s.fraction} />
          </Link>
        </RailItem>
      ))}
    </Rail>
  )
}
