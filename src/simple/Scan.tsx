// The nurse's Scan button: the camera opens straight away. Scan a box and you get a big green tick
// and one Done button. Batch, expiry and recall only come up when something is wrong, in red.
// If a dentist has asked for that item, Done fills their request; otherwise Done logs one used.

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { resolveScan } from '../lib/lookup'
import { availability, fulfilFromCupboard, routeToCupboard, startRoomCheck } from '../lib/requests'
import { evaluateReorder } from '../lib/purchasing'
import { recordMovement, setQuarantine } from '../lib/repo'
import { REQUEST_OPEN } from '../lib/machine'
import { cue } from '../lib/feedback'
import { pickChecks, type PickIssue } from '../lib/stock'
import { Scanner } from '../components/Scanner'
import { locationPath, useToast } from '../components/ui'
import { useSite } from '../components/workflow'
import { BigTick, Icon, Problem, Title, firstName, plainIssue } from './kit'
import type { Batch, ChairsideRequest, Product } from '../lib/types'
import { needsLevelPrompt } from '../lib/levels'
import { LevelPromptSheet } from './Levels'

interface Result {
  product: Product
  batch?: Batch
  locationId?: string
  where: string
  issues: PickIssue[]
  request?: ChairsideRequest
  forWhom?: string
}

const OVERRIDE_REASONS = ['needed now', 'older stock is elsewhere']

export function ScanPage() {
  const [siteId] = useSite()
  const toast = useToast()
  const nav = useNavigate()
  const [res, setRes] = useState<Result>()
  const [unknown, setUnknown] = useState(false)
  const [busy, setBusy] = useState(false)
  const [count, setCount] = useState(0)
  const [ask, setAsk] = useState<{ productId: string; name: string; locationId?: string }>()
  const site = useLiveQuery(() => db.locations.get(siteId), [siteId])

  async function onScan(code: string) {
    setUnknown(false)
    const r = await resolveScan(code)
    if (r.kind === 'location') { cue('warn'); toast(`That's the label for ${r.location.name}. Scan a box.`); return }
    if (r.kind !== 'product') { cue('error'); setUnknown(true); return }
    const [avail, locations, requests, users] = await Promise.all([
      availability(siteId, r.product.id), db.locations.toArray(), db.requests.where('siteId').equals(siteId).toArray(), db.users.toArray(),
    ])
    const spot = avail.spots.find((s) => s.batch && s.batch.id === r.batch?.id) ?? avail.spots[0]
    const fallback = locations.find((l) => l.store && l.parentId === siteId) ?? locations.find((l) => l.kind === 'room' && l.parentId === siteId)
    const locationId = spot?.locationId ?? fallback?.id
    const issues = pickChecks({
      expectedProductId: r.product.id, productId: r.product.id, batch: r.batch, trackBatch: !!r.product.trackBatch,
      alternatives: avail.spots.map((s) => s.batch).filter((b): b is Batch => !!b),
    })
    const request = requests.filter((q) => q.productId === r.product.id && REQUEST_OPEN.includes(q.status) && q.status !== 'out_of_stock')
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.requestedAt.localeCompare(b.requestedAt))[0]
    const room = request ? locations.find((l) => l.id === request.roomId)?.name : undefined
    setRes({
      product: r.product, batch: r.batch, locationId, issues, request,
      where: locationId ? locationPath(locations, locationId).split(' › ').slice(1).join(' › ') : '',
      forWhom: request ? `${firstName(users.find((u) => u.id === request.requestedBy)?.name)} in ${room}` : undefined,
    })
    cue(issues.some((i) => i.level === 'block') ? 'error' : issues.length ? 'warn' : 'ok')
  }

  async function done(reason?: string) {
    if (!res?.locationId) return
    setBusy(true)
    try {
      const pick = { locationId: res.locationId, productId: res.product.id, batchId: res.batch?.id, confirmed: !!reason, reason }
      if (res.request) {
        let r = res.request
        if (r.status === 'requested') r = await startRoomCheck(r.id, r.version)
        if (r.status === 'checking_room') r = await routeToCupboard(r.id, r.version)
        await fulfilFromCupboard(r.id, pick, r.version)
        toast(`Done. ${res.forWhom?.split(' in ')[0]}'s request is filled.`)
      } else {
        await recordMovement({ type: 'use', locationId: res.locationId, productId: res.product.id, batchId: res.batch?.id, qty: -1, note: `Scanned out${reason ? ` (${reason})` : ''}` })
        await evaluateReorder(siteId, [res.product.id])
        toast('Logged 1 used. Scan the next one.')
      }
      cue('ok')
      setCount((c) => c + 1)
      // v4 as you go: the first time an item with no level is used here, ask once how many to keep.
      if (await needsLevelPrompt(siteId, res.product.id)) setAsk({ productId: res.product.id, name: res.product.name, locationId: res.locationId })
      setRes(undefined)
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  const blocks = res?.issues.filter((i) => i.level === 'block') ?? []
  const warns = res?.issues.filter((i) => i.level === 'warn') ?? []

  return (
    <div className="screen">
      <Title sub={count ? `${count} scanned at ${site?.name ?? 'this site'}` : `Point the camera at the box. ${site?.name ?? ''}`}>Scan</Title>
      {!res ? (
        <>
          {unknown ? <Problem title="We don't know that barcode.">Try the other code on the box, or ask your manager to add it to the list.</Problem> : null}
          <Scanner autoStart compact hint="Point at the barcode" paused={busy} onScan={onScan} />
        </>
      ) : blocks.length ? (
        <div className="stack">
          <div className="s-card center"><BigTick tone="bad" /><h2 className="done-title">{res.product.name}</h2></div>
          {blocks.map((i) => { const p = plainIssue(i); return <Problem key={i.code} title={p.title}>{p.detail}</Problem> })}
          {res.batch ? <button className="xl danger block" onClick={async () => { await setQuarantine(res.batch!.id, true, blocks.map((b) => b.code).join(', ')); cue('ok'); toast('Set aside. Put it in the quarantine box.'); setRes(undefined) }}>Set this batch aside</button> : null}
          <button className="xl block" onClick={() => setRes(undefined)}>Scan another box</button>
        </div>
      ) : warns.length ? (
        <div className="stack">
          <div className="s-card center"><h2 className="done-title">{res.product.name}</h2>{res.forWhom ? <p className="done-sub">For {res.forWhom}</p> : null}</div>
          {warns.map((i) => { const p = plainIssue(i); return <Problem key={i.code} title={p.title}>{p.detail}</Problem> })}
          {OVERRIDE_REASONS.map((r) => <button key={r} className="xl block" disabled={busy} onClick={() => done(r)}>Use it: {r}</button>)}
          <button className="xl primary block" onClick={() => setRes(undefined)}>Scan a different box</button>
        </div>
      ) : (
        <div className="s-card center pop">
          <BigTick />
          <h2 className="done-title">{res.product.name}</h2>
          <p className="done-sub">{res.forWhom ? <>For <b>{res.forWhom}</b></> : <>Good to use{res.where ? ` · from ${res.where}` : ''}</>}</p>
          <button className="xl primary block" disabled={busy || !res.locationId} onClick={() => done()}>Done</button>
          <button className="link-btn" onClick={() => setRes(undefined)}>Not using it</button>
        </div>
      )}
      {ask ? <LevelPromptSheet siteId={siteId} productId={ask.productId} productName={ask.name} locationId={ask.locationId} onDone={() => setAsk(undefined)} /> : null}
      <div className="scan-more">
        <button className="link-btn" onClick={() => nav('/move')}><Icon name="move" size={22} /> Moving it to another room?</button>
      </div>
    </div>
  )
}
