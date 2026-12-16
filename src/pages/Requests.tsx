// Nurse side of chairside requests, built for gloved hands: one job per screen.
// Tap a request (it's yours) → found it in the room? → Done.   Or: → cupboard → scan → tick → Done.

import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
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
import { pickChecks, type PickIssue } from '../lib/stock'
import { Scanner } from '../components/Scanner'
import { locationPath, useCan, useToast, useUser } from '../components/ui'
import { NurseChips, timeAgo, useSite, useTick } from '../components/workflow'
import { BigTick, Empty, Icon, Problem, Title, firstName, plainIssue } from '../simple/kit'
import type { Batch, ChairsideRequest, Location, Product, User } from '../lib/types'
import { equivalentOptions, type EquivalentOption } from '../lib/requests'
import { displayName, Pic, usePictures } from '../ui/catalogue'

const shortPath = (locations: Location[], id: string) => locationPath(locations, id).split(' › ').slice(1).join(' › ')

/** Tapping a request takes it: the nurse goes straight to "is it in the room?". */
export function useTake() {
  const nav = useNavigate()
  const toast = useToast()
  const user = useUser()
  return async (r: ChairsideRequest) => {
    try {
      if (r.status === 'requested') await startRoomCheck(r.id, r.version)
      else if (r.assignedTo && r.assignedTo !== user?.id && r.status !== 'out_of_stock') {
        const who = await db.users.get(r.assignedTo)
        toast(`${firstName(who?.name)} is already on this one`)
      }
      nav(`/requests/${r.id}`)
    } catch (e) {
      cue('error')
      toast(e instanceof ConflictError ? e.message : (e as Error).message)
    }
  }
}

export function RequestCard({ r, product, room, by, onTake }: { r: ChairsideRequest; product?: Product; room: string; by?: User; onTake: () => void }) {
  const status = r.status === 'requested' ? 'New' : r.status === 'out_of_stock' ? 'Out of stock' : r.assignedTo ? `${firstName(by?.name)} is on it` : 'In progress'
  return (
    <button type="button" className={`req-tile${r.urgent ? ' urgent' : ''}`} onClick={onTake}>
      <span className="req-tile-main">
        <b>{r.urgent ? <span className="urgent-tag">Patient waiting</span> : null}{product?.name ?? 'Item'}{r.qty > 1 ? ` ×${r.qty}` : ''}</b>
        <small>{room} · {timeAgo(r.requestedAt)}</small>
      </span>
      <span className={`req-tile-status${r.status === 'requested' ? ' new' : ''}`}>{status}</span>
      <Icon name="chevron" size={24} className="todo-chev" />
    </button>
  )
}

export function useOpenRequests(siteId: string) {
  return useLiveQuery(async () => {
    const [rs, products, locations, users] = await Promise.all([
      db.requests.where('siteId').equals(siteId).toArray(), db.products.toArray(), db.locations.toArray(), db.users.toArray(),
    ])
    const open = rs.filter((r) => REQUEST_OPEN.includes(r.status))
      .sort((a, b) => Number(b.urgent) - Number(a.urgent) || Number(a.status === 'out_of_stock') - Number(b.status === 'out_of_stock') || a.requestedAt.localeCompare(b.requestedAt))
    const done = rs.filter((r) => !REQUEST_OPEN.includes(r.status) && r.status !== 'cancelled')
      .sort((a, b) => (b.fulfilledAt ?? '').localeCompare(a.fulfilledAt ?? '')).slice(0, 4)
    return { open, done, products: new Map(products.map((p) => [p.id, p])), locations, users: new Map(users.map((u) => [u.id, u])) }
  }, [siteId])
}

export function RequestsQueue() {
  useTick()
  const [siteId] = useSite()
  const data = useOpenRequests(siteId)
  const take = useTake()
  if (!data) return null
  const room = (id: string) => data.locations.find((l) => l.id === id)?.name ?? id
  return (
    <div className="screen">
      <Title sub={data.open.length ? 'Tap one to take it.' : undefined}>Requests to fill</Title>
      <NurseChips siteId={siteId} />
      {!data.open.length ? (
        <Empty icon="inbox" title="Nothing waiting">When a dentist asks for something, it appears here and your phone buzzes.</Empty>
      ) : (
        <div className="s-list">
          {data.open.map((r) => <RequestCard key={r.id} r={r} product={data.products.get(r.productId)} room={room(r.roomId)} by={r.assignedTo ? data.users.get(r.assignedTo) : undefined} onTake={() => take(r)} />)}
        </div>
      )}
      {data.done.length ? (
        <>
          <h2 className="s-h2">Done today</h2>
          <div className="s-card quiet">
            {data.done.map((r) => (
              <div className="s-row" key={r.id}>
                <span className="s-row-ico ok"><Icon name="check" size={20} /></span>
                <span className="s-row-text"><b>{data.products.get(r.productId)?.name}</b><small>{room(r.roomId)} · {firstName(data.users.get(r.fulfilledBy ?? '')?.name)} · {timeAgo(r.fulfilledAt ?? r.requestedAt)}</small></span>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  )
}

const OVERRIDE_REASONS = ['needed now', 'older stock is elsewhere']

type Picked = { locationId: string; productId: string; batchId?: string; batch?: Batch; issues: PickIssue[] }

export function RequestFlow() {
  const { id = '' } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const user = useUser()
  const canFulfil = useCan('fulfil_request')
  const req = useLiveQuery(() => db.requests.get(id), [id])
  const ctx = useLiveQuery(async () => {
    if (!req) return undefined
    const [product, locations, requester, all] = await Promise.all([db.products.get(req.productId), db.locations.toArray(), db.users.get(req.requestedBy), db.products.toArray()])
    return { product, locations, requester, byId: new Map(all.map((p) => [p.id, p])) }
  }, [req?.id, req?.productId])
  const [roomAvail, setRoomAvail] = useState<Availability>()
  const [cup, setCup] = useState<Availability & { storeIds: Set<string> }>()
  const [picked, setPicked] = useState<Picked>()
  const [done, setDone] = useState<FulfilResult>()
  const [busy, setBusy] = useState(false)
  const [help, setHelp] = useState(false)
  // v6: what the dentist allows instead (C8), with where each one is
  const [equiv, setEquiv] = useState<EquivalentOption[]>()
  const picture = usePictures()

  useEffect(() => {
    if (!req) return
    if (req.status === 'checking_room') availability(req.roomId, req.productId).then(setRoomAvail)
    if (req.status === 'to_cupboard') cupboardOptions(req).then(setCup)
    if (req.status === 'to_cupboard' && req.substitution && req.substitution !== 'exact') equivalentOptions(req).then(setEquiv)
  }, [req?.status, req?.version])

  if (!req || !ctx) return null
  const { product, locations } = ctx
  const where = (lid: string) => shortPath(locations, lid)
  const back = () => nav('/requests')

  async function run(fn: () => Promise<unknown>, okMsg?: string) {
    setBusy(true)
    try {
      const r = await fn()
      if (r && typeof r === 'object' && 'reorder' in (r as FulfilResult)) { setDone(r as FulfilResult); cue('ok') }
      else if (okMsg) { cue('ok'); toast(okMsg) }
    } catch (e) {
      if (e instanceof PickBlockedError || e instanceof NeedsConfirmError) { cue(e instanceof PickBlockedError ? 'error' : 'warn'); setPicked((p) => p && { ...p, issues: e.issues }) }
      else if (e instanceof ConflictError) { cue('error'); toast(e.message); back() }
      else { cue('error'); toast((e as Error).message) }
    } finally { setBusy(false) }
  }

  // A scan is checked on the phone first, so the nurse sees a tick (or a plain-English problem) before anything is saved.
  async function onScan(code: string) {
    const r = await resolveScan(code)
    if (r.kind !== 'product') { cue('error'); toast(r.kind === 'location' ? 'That is a shelf label. Scan the box.' : 'We don\'t know that barcode. Try the other code on the box.'); return }
    // v6: an equivalent the dentist allowed counts as the requested item; its own shelves are the alternatives
    const eq = equiv?.find((o) => o.productId === r.product.id)
    const pool = eq && r.product.id !== req!.productId ? eq.cupboard : cup
    const spot = pool?.spots.find((s) => s.batch && s.batch.id === r.batch?.id) ?? pool?.spots[0]
    const issues = pickChecks({
      expectedProductId: eq ? r.product.id : req!.productId, productId: r.product.id, batch: r.batch, trackBatch: !!r.product.trackBatch,
      alternatives: (pool?.spots ?? []).map((s) => s.batch).filter((b): b is Batch => !!b),
    })
    setPicked({ locationId: spot?.locationId ?? req!.roomId, productId: r.product.id, batchId: r.batch?.id, batch: r.batch, issues })
    cue(issues.some((i) => i.level === 'block') ? 'error' : issues.length ? 'warn' : 'ok')
  }

  if (done) {
    const r = done.reorder
    const ordered = r.created.length || r.merged.length
    const onOrder = r.positions.find((p) => p.productId === done.request.productId)?.onOrder
    return (
      <div className="screen done-screen">
        <BigTick />
        <h1 className="done-title">{ctx.byId.get(done.request.fulfilledProductId ?? done.request.productId)?.name ?? product?.name}{done.request.qty > 1 ? ` ×${done.request.qty}` : ''}</h1>
        {done.request.fulfilledProductId ? <p className="s-note">Allowed equivalent for {product ? displayName(product) : 'the requested item'}. The dentist sees which one came.</p> : null}
        <p className="done-sub">Taken from {where(done.request.fromLocationId!)} by {firstName(user?.name)}.</p>
        {ordered ? <p className="s-note"><Icon name="cart" size={22} /> We're running low, so more has been added to the next order.</p>
          : onOrder ? <p className="s-note"><Icon name="truck" size={22} /> More is already on its way.</p> : null}
        {r.unsourced.length ? <Problem title="No supplier has this in stock right now.">The practice manager has been told.</Problem> : null}
        <button className="xl primary block" aria-label="Done. Back to requests" onClick={back}>Done</button>
      </div>
    )
  }

  const blocks = picked?.issues.filter((i) => i.level === 'block') ?? []
  const warns = picked?.issues.filter((i) => i.level === 'warn') ?? []
  const open = REQUEST_OPEN.includes(req.status)
  return (
    <div className="screen">
      <Title back="/requests" sub={<>{where(req.roomId)} · {firstName(ctx.requester?.name)} · {timeAgo(req.requestedAt)}</>}>
        {req.urgent ? <span className="urgent-tag">Patient waiting</span> : null}{product?.name}{req.qty > 1 ? ` ×${req.qty}` : ''}
      </Title>
      {!canFulfil && open ? <div className="s-note">Switch to a nurse (tap your initials at the top) to fill requests.</div> : null}

      {canFulfil && req.status === 'requested' ? (
        <button className="xl primary block" disabled={busy} onClick={() => run(() => startRoomCheck(req.id, req.version))}>I'm on it: check the room</button>
      ) : null}

      {canFulfil && req.status === 'checking_room' ? (
        <div className="stack">
          <p className="s-lead">{roomAvail?.total
            ? <>Look in <b>{where(roomAvail.spots[0].locationId)}</b>. There should be {roomAvail.total} there.</>
            : <>We don't think there are any in this room.</>}</p>
          <button className={`xl block ${roomAvail?.total ? 'primary' : ''}`} disabled={busy || !roomAvail?.total} onClick={() => run(() => fulfilFromRoom(req.id, {}, req.version))}>
            <Icon name="check" /> Found it in the room
          </button>
          <button className={`xl block ${roomAvail?.total ? '' : 'primary'}`} disabled={busy} onClick={() => run(() => routeToCupboard(req.id, req.version))}>
            Not in the room: get it from the cupboard
          </button>
        </div>
      ) : null}

      {canFulfil && req.status === 'to_cupboard' ? (
        <div className="stack">
          {picked && !picked.issues.length ? (
            <div className="s-card center">
              <BigTick />
              <h2 className="done-title">{ctx.byId.get(picked.productId)?.name ?? product?.name}</h2>
              <p className="done-sub">{picked.productId !== req.productId ? 'An equivalent the dentist allows. Good to use.' : 'Good to use.'}</p>
              <button className="xl primary block" disabled={busy} onClick={() => run(() => fulfilFromCupboard(req.id, picked, req.version))}>Done</button>
              <button className="link-btn" onClick={() => setPicked(undefined)}>Scan again</button>
            </div>
          ) : picked && blocks.length ? (
            <div className="stack">
              {blocks.map((i) => { const p = plainIssue(i); return <Problem key={i.code} title={p.title}>{p.detail}</Problem> })}
              {picked.batchId && blocks.some((b) => b.code === 'expired' || b.code === 'recalled') ? (
                <button className="xl danger block" onClick={async () => { await setQuarantine(picked.batchId!, true, blocks.map((b) => b.code).join(', ')); cue('ok'); toast('Set aside. Put it in the quarantine box.'); setPicked(undefined) }}>Set this batch aside</button>
              ) : null}
              <button className="xl block" onClick={() => setPicked(undefined)}>Scan a different box</button>
            </div>
          ) : picked && warns.length ? (
            <div className="stack">
              {warns.map((i) => { const p = plainIssue(i); return <Problem key={i.code} title={p.title}>{p.detail}</Problem> })}
              {OVERRIDE_REASONS.map((reason) => (
                <button key={reason} className="xl block" disabled={busy} onClick={() => run(() => fulfilFromCupboard(req.id, { ...picked, confirmed: true, reason }, req.version))}>Use it: {reason}</button>
              ))}
              <button className="xl primary block" onClick={() => setPicked(undefined)}>Scan a different box</button>
            </div>
          ) : (
            <>
              {equiv && equiv.length > 1 ? (
                <div className="stack" data-testid="equivalents">
                  <p className="s-lead">{firstName(ctx.requester?.name)} is happy with {req.substitution === 'any_equivalent' ? 'any equivalent' : 'any of these'}:</p>
                  {equiv.map((o) => {
                    const p = ctx.byId.get(o.productId)
                    if (!p) return null
                    const s0 = o.cupboard.spots[0]
                    return (
                      <div key={o.productId} className={`v-card${o.cupboard.total ? '' : ' tone-wait'}`}>
                        <div className="v-card-head">
                          <Pic product={p} picture={picture(p)} size={56} />
                          <span className="v-card-text"><b>{displayName(p)}{o.productId === req.productId ? ' (asked for)' : ''}</b>
                            <small>{s0 ? `${where(s0.locationId)} · ${o.cupboard.total} there` : 'None on this site'}</small></span>
                        </div>
                      </div>
                    )
                  })}
                  <p className="s-note">Scan whichever you take.</p>
                </div>
              ) : null}
              {equiv && equiv.length > 1 ? null : cup?.spots[0] ? <p className="s-lead">Go to <b>{where(cup.spots[0].locationId)}</b> and scan the box.</p>
                : cup ? <Problem title="We think there are none left on this site.">Check anyway. If there really are none, tap "Can't find it".</Problem> : null}
              <Scanner autoStart compact hint={`Scan the ${product?.name ?? 'box'}`} paused={busy} onScan={onScan} />
            </>
          )}
          {!picked ? (
            help ? (
              <div className="stack">
                {cup?.spots[0] && !product?.trackBatch ? (
                  <button className="xl block" disabled={busy} onClick={() => { const s = cup.spots[0]; run(() => fulfilFromCupboard(req.id, { locationId: s.locationId, productId: req.productId, batchId: s.batch?.id }, req.version)) }}>Took one without scanning</button>
                ) : null}
                <button className="xl bad-outline block" disabled={busy} onClick={() => run(() => markOutOfStock(req.id, req.version), 'The dentist has been told. More is on order.')}>There are none in the cupboard</button>
              </div>
            ) : <button className="link-btn" onClick={() => setHelp(true)}>Can't find it?</button>
          ) : null}
        </div>
      ) : null}

      {canFulfil && req.status === 'out_of_stock' ? (
        <div className="stack">
          <Problem title="Out of stock.">The dentist has been told and more is on order.</Problem>
          <button className="xl block" onClick={() => run(() => retryFromCupboard(req.id), 'OK, scan it from the cupboard')}>Found some after all</button>
        </div>
      ) : null}

      {open && canFulfil ? <button className="link-btn muted" onClick={() => run(() => cancelRequest(req.id, 'Cancelled by nurse'), 'Request cancelled').then(back)}>Cancel this request</button> : null}
    </div>
  )
}

export type { ChairsideRequest }
