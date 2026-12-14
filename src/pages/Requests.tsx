// Nurse side of chairside requests, built for gloved hands: one big decision per screen.
// Queue → "I'm on it" → in the room? → yes: use it / no: cupboard → scan → checks → done.

import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import {
  availability, cupboardOptions, fulfilFromCupboard, fulfilFromRoom, markOutOfStock, NeedsConfirmError, PickBlockedError,
  retryFromCupboard, routeToCupboard, startRoomCheck, cancelRequest, type Availability, type FulfilResult,
} from '../lib/requests'
import { ConflictError } from '../lib/purchasing'
import { resolveScan } from '../lib/lookup'
import { setQuarantine } from '../lib/repo'
import { REQUEST_OPEN } from '../lib/machine'
import { cue } from '../lib/feedback'
import type { PickIssue } from '../lib/stock'
import { Scanner } from '../components/Scanner'
import { locationPath, useCan, useToast, useUser } from '../components/ui'
import { NurseChips, RequestStatusPill, SiteSelect, timeAgo, useSite, useTick } from '../components/workflow'
import type { Batch, ChairsideRequest } from '../lib/types'

export function RequestsQueue() {
  useTick()
  const [siteId, setSiteId] = useSite()
  const data = useLiveQuery(async () => {
    const [rs, products, locations, users] = await Promise.all([
      db.requests.where('siteId').equals(siteId).toArray(), db.products.toArray(), db.locations.toArray(), db.users.toArray(),
    ])
    const open = rs.filter((r) => REQUEST_OPEN.includes(r.status))
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.requestedAt.localeCompare(b.requestedAt))
    const done = rs.filter((r) => !REQUEST_OPEN.includes(r.status) && r.status !== 'cancelled')
      .sort((a, b) => (b.fulfilledAt ?? '').localeCompare(a.fulfilledAt ?? '')).slice(0, 5)
    return { open, done, products: new Map(products.map((p) => [p.id, p])), locations, users: new Map(users.map((u) => [u.id, u])) }
  }, [siteId])
  if (!data) return null
  const room = (id: string) => data.locations.find((l) => l.id === id)?.name ?? id
  return (
    <div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h1 style={{ margin: 0 }}>Requests</h1>
        <SiteSelect value={siteId} onChange={setSiteId} />
      </div>
      <NurseChips siteId={siteId} />
      {!data.open.length ? <div className="card empty">No requests waiting. 👍</div> : null}
      <div className="stack">
        {data.open.map((r) => (
          <Link key={r.id} to={`/requests/${r.id}`} className={`req-card${r.urgent ? ' urgent' : ''}`}>
            <div className="req-main">
              <b>{r.urgent ? '⚡ ' : ''}{data.products.get(r.productId)?.name}{r.qty > 1 ? ` ×${r.qty}` : ''}</b>
              <span>{room(r.roomId)} · {data.users.get(r.requestedBy)?.name.split(' (')[0]} · {timeAgo(r.requestedAt)}</span>
            </div>
            <RequestStatusPill status={r.status} />
            {r.assignedTo ? <span className="muted small-text">{data.users.get(r.assignedTo)?.name.split(' (')[0]}</span> : null}
          </Link>
        ))}
      </div>
      {data.done.length ? (
        <>
          <h2>Just done</h2>
          <div className="card">
            {data.done.map((r) => (
              <div className="line" key={r.id}>
                <div className="name"><b>{data.products.get(r.productId)?.name}</b><small className="muted">{room(r.roomId)} · {r.fulfilledBy ? data.users.get(r.fulfilledBy)?.name.split(' (')[0] : ''} · {timeAgo(r.fulfilledAt ?? r.requestedAt)}</small></div>
                <RequestStatusPill status={r.status} />
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}

function BatchLine({ b }: { b?: Batch }) {
  if (!b) return null
  return <span className="muted"> · lot {b.lot}{b.expiry ? `, exp ${b.expiry}` : ''}</span>
}

function IssuePanel({ issues, tone, children }: { issues: PickIssue[]; tone: 'bad' | 'warn'; children?: React.ReactNode }) {
  return (
    <div className={`alert ${tone}`} role="alert">
      <b>{tone === 'bad' ? 'Do not use this item' : 'Check before using'}</b>
      <ul>{issues.map((i) => <li key={i.code}>{i.message}</li>)}</ul>
      {children}
    </div>
  )
}

const OVERRIDE_REASONS = ['needed now', 'older stock is elsewhere']

export function RequestFlow() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const user = useUser()
  const canFulfil = useCan('fulfil_request')
  const req = useLiveQuery(() => db.requests.get(id), [id])
  const ctx = useLiveQuery(async () => {
    if (!req) return undefined
    const [product, locations, requester] = await Promise.all([db.products.get(req.productId), db.locations.toArray(), db.users.get(req.requestedBy)])
    return { product, locations, requester }
  }, [req?.id, req?.productId])
  const [roomAvail, setRoomAvail] = useState<Availability>()
  const [cup, setCup] = useState<Availability & { storeIds: Set<string> }>()
  const [picked, setPicked] = useState<{ locationId: string; productId: string; batchId?: string }>()
  const [blocked, setBlocked] = useState<PickIssue[]>()
  const [confirm, setConfirm] = useState<PickIssue[]>()
  const [done, setDone] = useState<FulfilResult>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!req) return
    if (req.status === 'checking_room') availability(req.roomId, req.productId).then(setRoomAvail)
    if (req.status === 'to_cupboard') cupboardOptions(req).then(setCup)
  }, [req?.status, req?.version])

  if (!req || !ctx) return null
  const { product, locations } = ctx
  const path = (lid: string) => locationPath(locations, lid)

  async function run(fn: () => Promise<unknown>, okMsg?: string) {
    setBusy(true)
    try {
      const r = await fn()
      if (r && typeof r === 'object' && 'reorder' in (r as FulfilResult)) { setDone(r as FulfilResult); cue('ok') }
      else if (okMsg) { cue('ok'); toast(okMsg) }
    } catch (e) {
      if (e instanceof PickBlockedError) { setBlocked(e.issues); cue('error') }
      else if (e instanceof NeedsConfirmError) { setConfirm(e.issues); cue('warn') }
      else if (e instanceof ConflictError) { cue('error'); toast(e.message); nav('/requests') }
      else { cue('error'); toast((e as Error).message) }
    } finally { setBusy(false) }
  }

  async function onScan(code: string) {
    setBlocked(undefined); setConfirm(undefined)
    const r = await resolveScan(code)
    if (r.kind !== 'product') { cue('error'); toast(r.kind === 'location' ? 'That is a shelf label. Scan the item.' : 'Not in the catalogue'); return }
    // where is it being taken from? the cupboard spot holding that batch, else the first spot
    const spot = cup?.spots.find((s) => s.batch && s.batch.id === r.batch?.id) ?? cup?.spots[0]
    const pick = { locationId: spot?.locationId ?? req!.roomId, productId: r.product.id, batchId: r.batch?.id }
    setPicked(pick)
    await run(() => fulfilFromCupboard(req!.id, pick, req!.version))
  }

  if (done) {
    const r = done.reorder
    return (
      <div className="done-screen">
        <div className="done-tick" aria-hidden>✓</div>
        <h1>Done</h1>
        <p><b>{product?.name}</b> ×{done.request.qty} taken from {path(done.request.fromLocationId!)} by {user?.name.split(' (')[0]}.</p>
        {r.created.length || r.merged.length ? <div className="alert info">Stock is below its reorder point, so it has been added to a draft order. <Link to="/orders">View orders</Link></div>
          : r.positions.find((p) => p.productId === done.request.productId)?.onOrder ? <p className="muted">Already on order, so nothing extra was ordered.</p> : null}
        {r.unsourced.length ? <div className="alert warn">No ticked supplier has this in stock. The practice manager needs to source it.</div> : null}
        <button className="xl primary" onClick={() => nav('/requests')}>Back to requests</button>
      </div>
    )
  }

  const open = REQUEST_OPEN.includes(req.status)
  return (
    <div>
      <Link to="/requests" className="muted">← Requests</Link>
      <div className={`card req-head${req.urgent ? ' urgent' : ''}`}>
        <div className="req-title">{req.urgent ? '⚡ ' : ''}{product?.name}{req.qty > 1 ? ` ×${req.qty}` : ''}</div>
        <div className="muted">{path(req.roomId)} · {ctx.requester?.name.split(' (')[0]} · {timeAgo(req.requestedAt)}</div>
        <div style={{ marginTop: 6 }}><RequestStatusPill status={req.status} /></div>
      </div>
      {!canFulfil && open ? <div className="banner">Switch to a nurse at the top to fulfil requests.</div> : null}
      <NurseChips siteId={req.siteId} />

      {canFulfil && req.status === 'requested' ? (
        <button className="xl primary block" disabled={busy} onClick={() => run(() => startRoomCheck(req.id, req.version))}>I'm on it: check the room</button>
      ) : null}

      {canFulfil && req.status === 'checking_room' ? (
        <div className="stack">
          <p className="hint">{roomAvail?.total ? <>The system shows <b>{roomAvail.total}</b> in this room: {roomAvail.spots.map((s) => <span key={s.locationId}>{path(s.locationId)} ({s.qty})<BatchLine b={s.batch} /> </span>)}</> : <>The system shows <b>none</b> in this room.</>}</p>
          <button className="xl ok block" disabled={busy || !roomAvail?.total} onClick={() => run(() => fulfilFromRoom(req.id, {}, req.version))}>✓ Found it in the room: use {req.qty}</button>
          <button className="xl block" disabled={busy} onClick={() => run(() => routeToCupboard(req.id, req.version))}>✗ Not in the room: go to the cupboard</button>
        </div>
      ) : null}

      {canFulfil && req.status === 'to_cupboard' ? (
        <div className="stack">
          {cup ? (cup.total ? (
            <div className="card">
              <b>Take it from</b>
              {cup.spots.slice(0, 4).map((s, i) => (
                <div key={s.locationId} className={`spot${i === 0 ? ' first' : ''}`}>
                  <span>{i === 0 ? '→ ' : ''}{path(s.locationId)}</span><span className="muted"> · {s.qty} left<BatchLine b={s.batch} /></span>
                </div>
              ))}
              <p className="muted small-text">First-expiry batch shown first.</p>
            </div>
          ) : <div className="alert bad">None left anywhere on this site, according to the system.</div>) : null}
          {blocked ? (
            <IssuePanel issues={blocked} tone="bad">
              {picked?.batchId && blocked.some((b) => b.code === 'expired' || b.code === 'recalled') ? (
                <button className="xl danger block" onClick={async () => { await setQuarantine(picked.batchId!, true, blocked.map((b) => b.code).join(', ')); cue('ok'); toast('Batch quarantined. Put it in the quarantine box.'); setBlocked(undefined) }}>Quarantine this batch</button>
              ) : null}
              <button className="xl block" onClick={() => setBlocked(undefined)}>Scan another</button>
            </IssuePanel>
          ) : null}
          {confirm && picked ? (
            <IssuePanel issues={confirm} tone="warn">
              {OVERRIDE_REASONS.map((reason) => (
                <button key={reason} className="xl ok block" disabled={busy} onClick={() => { setConfirm(undefined); run(() => fulfilFromCupboard(req.id, { ...picked, confirmed: true, reason }, req.version)) }}>Use it: {reason}</button>
              ))}
              <button className="xl block" onClick={() => setConfirm(undefined)}>Scan a different one</button>
            </IssuePanel>
          ) : null}
          {!blocked && !confirm ? <Scanner hint={`Scan the ${product?.name ?? 'item'} you are taking`} paused={busy} onScan={onScan} /> : null}
          {cup?.spots[0] && !product?.trackBatch ? (
            <button className="xl block" disabled={busy} onClick={() => { const s = cup.spots[0]; const pick = { locationId: s.locationId, productId: req.productId, batchId: s.batch?.id }; setPicked(pick); run(() => fulfilFromCupboard(req.id, pick, req.version)) }}>Took one without scanning</button>
          ) : null}
          <button className="xl bad-outline block" disabled={busy} onClick={() => run(() => markOutOfStock(req.id, req.version), 'Dentist told: out of stock. It is on order.')}>None in the cupboard either</button>
        </div>
      ) : null}

      {canFulfil && req.status === 'out_of_stock' ? (
        <div className="stack">
          <div className="alert bad">Out of stock. The item has been checked against open orders and added to a draft if needed.</div>
          <button className="xl block" onClick={() => run(() => retryFromCupboard(req.id), 'Back to the cupboard step')}>Found some: try again</button>
        </div>
      ) : null}

      {open ? <button className="small" style={{ marginTop: 16 }} onClick={() => run(() => cancelRequest(req.id, 'Cancelled by nurse'), 'Request cancelled').then(() => nav('/requests'))}>Cancel request</button> : null}
    </div>
  )
}

export type { ChairsideRequest }
