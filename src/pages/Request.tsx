// Chairside fast-request for dentists: pick the surgery once, then one tap per item
// (recent items, search, or scan the empty box). Live status of each request shows underneath.

import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { cancelRequest, createRequest, recentForRoom } from '../lib/requests'
import { resolveScan } from '../lib/lookup'
import { REQUEST_OPEN } from '../lib/machine'
import { cue } from '../lib/feedback'
import { Scanner } from '../components/Scanner'
import { useCan, useToast, useUser } from '../components/ui'
import { RequestStatusPill, timeAgo } from '../components/workflow'
import type { Product } from '../lib/types'

const ROOM_KEY = 'cs.room'

export function RequestPage() {
  const user = useUser()
  const toast = useToast()
  const allowed = useCan('request_item')
  const locations = useLiveQuery(() => db.locations.toArray(), [])
  const products = useLiveQuery(() => db.products.filter((p) => !p.archived).toArray(), [])
  const [roomId, setRoomId] = useState<string>(() => { try { return localStorage.getItem(ROOM_KEY) ?? '' } catch { return '' } })
  const [q, setQ] = useState('')
  const [scan, setScan] = useState(false)
  const [urgent, setUrgent] = useState(false)
  const rooms = (locations ?? []).filter((l) => l.kind === 'room' && !l.store)
  const siteName = (id: string) => locations?.find((l) => l.id === locations.find((x) => x.id === id)?.parentId)?.name ?? ''

  useEffect(() => {
    if (!roomId && user?.homeRoomId) setRoomId(user.homeRoomId)
  }, [user, roomId])
  useEffect(() => { try { if (roomId) localStorage.setItem(ROOM_KEY, roomId) } catch { /* ignore */ } }, [roomId])

  const recent = useLiveQuery(async () => (roomId && user ? recentForRoom(roomId, user.id) : []), [roomId, user?.id])
  const mine = useLiveQuery(async () => {
    if (!roomId) return []
    const rs = await db.requests.where('roomId').equals(roomId).toArray()
    const cutoff = Date.now() - 6 * 3600 * 1000
    return rs.filter((r) => REQUEST_OPEN.includes(r.status) || Date.parse(r.fulfilledAt ?? r.requestedAt) > cutoff)
      .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt)).slice(0, 12)
  }, [roomId])

  const byId = useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products])
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (s.length < 2) return []
    return (products ?? []).filter((p) => `${p.name} ${p.brand ?? ''}`.toLowerCase().includes(s)).slice(0, 8)
  }, [q, products])

  async function ask(p: Product) {
    if (!roomId) { toast('Choose your surgery first'); cue('warn'); return }
    try {
      const r = await createRequest({ roomId, productId: p.id, urgent })
      cue('ok')
      toast(r.qty > 1 ? `${p.name}: now ${r.qty} requested` : `Requested ${p.name}`)
      setQ(''); setUrgent(false)
    } catch (e) { cue('error'); toast((e as Error).message) }
  }

  if (!allowed) return <div className="banner">Your role can't make chairside requests.</div>

  return (
    <div>
      <h1>Chairside request</h1>
      <div className="card stack">
        <div>
          <label htmlFor="room">Surgery</label>
          <select id="room" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
            <option value="">Choose your surgery…</option>
            {rooms.map((r) => <option key={r.id} value={r.id}>{siteName(r.id)} · {r.name}</option>)}
          </select>
        </div>
        <label className="row" style={{ fontSize: '1rem', color: 'var(--ink)', gap: 10 }}>
          <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /> Urgent (patient in the chair)
        </label>
      </div>

      {recent?.length ? (
        <>
          <h2>Recent in this room</h2>
          <div className="quick-grid">
            {recent.map((id) => byId.get(id)).filter(Boolean).map((p) => (
              <button key={p!.id} className="xl" onClick={() => ask(p!)}>{p!.name}</button>
            ))}
          </div>
        </>
      ) : null}

      <h2>Find an item</h2>
      <input className="xl-input" placeholder="Type 2+ letters, e.g. bur, artic, suture" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search items" />
      <div className="stack" style={{ marginTop: 10 }}>
        {matches.map((p) => (
          <button key={p.id} className="xl left" onClick={() => ask(p)}>
            <span>{p.name}<small className="muted"> · {p.unit}</small></span>
          </button>
        ))}
      </div>

      <div style={{ marginTop: 14 }}>
        {scan ? (
          <Scanner hint="Scan the empty box or its label" onScan={async (code) => {
            const r = await resolveScan(code)
            if (r.kind === 'product') await ask(r.product)
            else { cue('error'); toast('Not in the catalogue. Search by name instead.') }
          }} />
        ) : null}
        <button className="xl" style={{ width: '100%', marginTop: 8 }} onClick={() => setScan((s) => !s)}>{scan ? 'Close scanner' : '📷 Scan a box to request it'}</button>
      </div>

      <h2>Requests from this room</h2>
      {!mine?.length ? <p className="muted">Nothing yet.</p> : (
        <div className="card">
          {mine.map((r) => (
            <div className="line" key={r.id}>
              <div className="name"><b>{r.urgent ? '⚡ ' : ''}{byId.get(r.productId)?.name ?? r.productId}{r.qty > 1 ? ` ×${r.qty}` : ''}</b>
                <small className="muted">{timeAgo(r.requestedAt)}</small></div>
              <RequestStatusPill status={r.status} />
              {r.status === 'requested' ? <button className="small" onClick={() => cancelRequest(r.id, 'No longer needed')}>Cancel</button> : null}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
