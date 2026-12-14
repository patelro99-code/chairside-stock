// Dentist side: "Request item" (one tap per item: recent, search or scan the empty box) and "My requests".

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { cancelRequest, createRequest, recentForRoom } from '../lib/requests'
import { resolveScan } from '../lib/lookup'
import { REQUEST_OPEN } from '../lib/machine'
import { cue } from '../lib/feedback'
import { Scanner } from '../components/Scanner'
import { useCan, useToast, useUser } from '../components/ui'
import { timeAgo, useTick } from '../components/workflow'
import { Empty, Icon, Title, firstName } from '../simple/kit'
import type { ChairsideRequest, Product, User } from '../lib/types'

const ROOM_KEY = 'cs.room'

function useRoom(user?: User): [string, (id: string) => void] {
  const [roomId, setRoomId] = useState<string>(() => { try { return localStorage.getItem(ROOM_KEY) ?? '' } catch { return '' } })
  useEffect(() => { if (!roomId && user?.homeRoomId) setRoomId(user.homeRoomId) }, [user, roomId])
  return [roomId, (id) => { setRoomId(id); try { localStorage.setItem(ROOM_KEY, id) } catch { /* ignore */ } }]
}

export function RequestPage() {
  const user = useUser()
  const toast = useToast()
  const allowed = useCan('request_item')
  const locations = useLiveQuery(() => db.locations.toArray(), [])
  const products = useLiveQuery(() => db.products.filter((p) => !p.archived).toArray(), [])
  const [roomId, setRoomId] = useRoom(user)
  const [q, setQ] = useState('')
  const [scan, setScan] = useState(false)
  const [urgent, setUrgent] = useState(false)
  const [sent, setSent] = useState<string>()
  const rooms = (locations ?? []).filter((l) => l.kind === 'room' && !l.store)
  const siteName = (id: string) => locations?.find((l) => l.id === locations.find((x) => x.id === id)?.parentId)?.name ?? ''

  const recent = useLiveQuery(async () => (roomId && user ? recentForRoom(roomId, user.id, 6) : []), [roomId, user?.id])
  const byId = useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products])
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (s.length < 2) return []
    return (products ?? []).filter((p) => `${p.name} ${p.brand ?? ''}`.toLowerCase().includes(s)).slice(0, 6)
  }, [q, products])

  async function ask(p: Product) {
    if (!roomId) { toast('Choose your surgery first'); cue('warn'); return }
    try {
      const r = await createRequest({ roomId, productId: p.id, urgent })
      cue('ok')
      setSent(r.qty > 1 ? `${p.name}: ${r.qty} asked for` : `${p.name}`)
      setTimeout(() => setSent(undefined), 2600)
      setQ(''); setUrgent(false); setScan(false)
    } catch (e) { cue('error'); toast((e as Error).message) }
  }

  if (!allowed) return <div className="screen"><Empty icon="tooth" title="Requests are for dentists">Switch person (tap your initials at the top) to make a request.</Empty></div>

  return (
    <div className="screen">
      <Title>Request item</Title>
      <label className="room-chip">
        <Icon name="tooth" size={22} />
        <select aria-label="Surgery" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
          <option value="">Choose your surgery…</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.name} · {siteName(r.id)}</option>)}
        </select>
      </label>

      {sent ? (
        <div className="sent-banner" role="status"><span className="sent-tick"><Icon name="check" size={30} /></span><span><b>Sent to the nurses</b><small>{sent}</small></span></div>
      ) : null}

      <button type="button" className={`switch-row${urgent ? ' on' : ''}`} aria-pressed={urgent} onClick={() => setUrgent((u) => !u)}>
        <span><b>Patient in the chair</b><small>Puts it at the top of the nurses' list</small></span>
        <span className="switch" aria-hidden="true"><span /></span>
      </button>

      <div className="search-box">
        <Icon name="search" size={24} />
        <input placeholder="Search, e.g. bur, articaine" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search items" />
      </div>
      {matches.length ? (
        <div className="s-list">
          {matches.map((p) => (
            <button key={p.id} className="pick-row" onClick={() => ask(p)}><span><b>{p.name}</b><small>{p.unit}</small></span><Icon name="plus" /></button>
          ))}
        </div>
      ) : q.trim().length >= 2 ? <p className="s-note">Nothing called "{q}". Try a shorter word, or scan the box.</p> : null}

      {!q && recent?.length ? (
        <>
          <h2 className="s-h2">Asked for recently</h2>
          <div className="quick-grid">
            {recent.map((id) => byId.get(id)).filter(Boolean).map((p) => (
              <button key={p!.id} className="quick" onClick={() => ask(p!)}>{p!.name}</button>
            ))}
          </div>
        </>
      ) : null}

      {scan ? (
        <Scanner autoStart compact hint="Scan the empty box" onScan={async (code) => {
          const r = await resolveScan(code)
          if (r.kind === 'product') await ask(r.product)
          else { cue('error'); toast('We don\'t know that box. Search by name instead.') }
        }} />
      ) : null}
      <button className="xl block" onClick={() => setScan((s) => !s)}><Icon name="scan" /> {scan ? 'Close camera' : 'Scan the box instead'}</button>
      <Link to="/my-requests" className="link-btn">See my requests</Link>
    </div>
  )
}

function plainStatus(r: ChairsideRequest, nurse?: string): { text: string; tone: 'wait' | 'busy' | 'done' | 'bad' } {
  switch (r.status) {
    case 'requested': return { text: 'Sent to the nurses', tone: 'wait' }
    case 'checking_room': return { text: `${nurse ?? 'A nurse'} is looking in your room`, tone: 'busy' }
    case 'to_cupboard': return { text: `${nurse ?? 'A nurse'} is getting it from the cupboard`, tone: 'busy' }
    case 'fulfilled_from_room': case 'fulfilled_from_cupboard': return { text: 'Done', tone: 'done' }
    case 'out_of_stock': return { text: 'Out of stock. More is on order.', tone: 'bad' }
    default: return { text: 'Cancelled', tone: 'wait' }
  }
}

export function MyRequests() {
  useTick()
  const user = useUser()
  const data = useLiveQuery(async () => {
    if (!user) return undefined
    const [rs, products, users, locations] = await Promise.all([db.requests.where('requestedBy').equals(user.id).toArray(), db.products.toArray(), db.users.toArray(), db.locations.toArray()])
    const cutoff = Date.now() - 12 * 3600 * 1000
    const list = rs.filter((r) => REQUEST_OPEN.includes(r.status) || Date.parse(r.fulfilledAt ?? r.requestedAt) > cutoff)
      .filter((r) => r.status !== 'cancelled')
      .sort((a, b) => Number(REQUEST_OPEN.includes(b.status)) - Number(REQUEST_OPEN.includes(a.status)) || b.requestedAt.localeCompare(a.requestedAt))
    return { list, products: new Map(products.map((p) => [p.id, p])), users: new Map(users.map((u) => [u.id, u])), locations }
  }, [user?.id])
  if (!data) return null
  return (
    <div className="screen">
      <Title>My requests</Title>
      {!data.list.length ? (
        <Empty icon="list" title="No requests today" action={<Link to="/request" className="btn xl primary">Request item</Link>}>
          Anything you ask for shows here, so you can see when a nurse is bringing it.
        </Empty>
      ) : (
        <div className="s-list">
          {data.list.map((r) => {
            const s = plainStatus(r, firstName(data.users.get(r.assignedTo ?? r.fulfilledBy ?? '')?.name) || undefined)
            return (
              <div key={r.id} className={`s-card my-req ${s.tone}`}>
                <span className={`s-row-ico ${s.tone}`}><Icon name={s.tone === 'done' ? 'check' : s.tone === 'bad' ? 'alert' : s.tone === 'busy' ? 'move' : 'clock'} size={22} /></span>
                <span className="s-row-text">
                  <b>{data.products.get(r.productId)?.name}{r.qty > 1 ? ` ×${r.qty}` : ''}</b>
                  <small>{s.text} · {timeAgo(r.fulfilledAt ?? r.requestedAt)}</small>
                </span>
                {r.status === 'requested' ? <button className="small" onClick={() => cancelRequest(r.id, 'No longer needed')}>Cancel</button> : null}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
