// v5 M8: order tracking for the manager, like a delivery app: one card per order on its way, with a live tracker.
// The full table of every order stays at /orders (More → All orders and prices).

import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { useUser } from '../components/ui'
import { orderTrack } from '../lib/feeds'
import { shipmentState, type ShipmentState } from '../lib/shipments'
import { EmptyState, Rail, RailItem, StatusTracker } from '../ui/kit'
import { Title, money } from './kit'
import { sitesFor } from './data'
import type { POStatus, PurchaseOrder, User } from '../lib/types'

const TRACKED: POStatus[] = ['approved', 'sending', 'send_failed', 'sent', 'acknowledged', 'changes_proposed', 'dispatched', 'part_received', 'received']
const RECENT_MS = 3 * 86_400_000

export interface TrackRow { po: PurchaseOrder; supplier: string; site: string; items: string; when?: string; ship?: ShipmentState }

const day = (iso?: string) => (iso ? new Date(iso.length === 10 ? `${iso}T12:00:00` : iso).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' }) : undefined)

export async function loadTracking(user?: User): Promise<TrackRow[]> {
  const sites = await sitesFor(user)
  const [pos, suppliers, products, locations, asns, events] = await Promise.all([db.pos.toArray(), db.suppliers.toArray(), db.products.toArray(), db.locations.toArray(), db.asns.toArray(), db.shipmentEvents.toArray()])
  const now = Date.now()
  const rows = pos
    .filter((p) => sites.includes(p.siteId) && TRACKED.includes(p.status))
    .filter((p) => p.status !== 'received' || now - Date.parse(p.receivedAt ?? p.createdAt) < RECENT_MS)
    .map((po) => {
      const names = po.lines.map((l) => products.find((x) => x.id === l.productId)?.name ?? l.productId)
      const when = po.status === 'received' ? `Delivered ${day(po.receivedAt)}` : po.expectedBy ? `Due ${day(po.expectedBy)}` : undefined
      return {
        po, supplier: suppliers.find((s) => s.id === po.supplierId)?.name ?? po.supplierId,
        site: locations.find((l) => l.id === po.siteId)?.name ?? po.siteId,
        items: `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` and ${names.length - 2} more` : ''}`, when,
        // v8: the newest shipment still on the road drives the live headline.
        ship: (() => {
          const a = asns.filter((x) => x.poId === po.id && x.status === 'in_transit').sort((x, y) => y.sentAt.localeCompare(x.sentAt))[0]
          return a ? shipmentState(a, events.filter((e) => e.asnId === a.id)) : undefined
        })(),
      }
    })
  const rank = (s: POStatus) => (s === 'send_failed' || s === 'changes_proposed' ? 0 : s === 'received' ? 2 : 1)
  return rows.sort((a, b) => rank(a.po.status) - rank(b.po.status) || (a.po.expectedBy ?? '').localeCompare(b.po.expectedBy ?? ''))
}

export function TrackCard({ row, compact }: { row: TrackRow; compact?: boolean }) {
  const t = orderTrack(row.po.status, row.ship)
  return (
    <Link to={`/po/${row.po.id}`} className={`v-card track-card tone-${t.tone}${compact ? ' compact' : ''}`} data-testid="track-card">
      <span className="v-card-head">
        <span className="pic mono d-other" style={{ width: 48, height: 48 }} aria-hidden="true">{row.supplier.replace(/\(.*?\)/, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span>
        <span className="v-card-text"><b>{row.supplier}</b><small>{money(row.po.totalPence)} · {row.site}{row.when ? ` · ${row.when}` : ''}</small></span>
      </span>
      {compact ? null : <span className="track-items">{row.items}</span>}
      <StatusTracker steps={t.steps} headline={t.headline} tone={t.tone} label={`${row.supplier} order status`} />
    </Link>
  )
}

export function useTracking() {
  const user = useUser()
  return useLiveQuery(() => loadTracking(user), [user?.id])
}

/** Manager home rail: the orders on their way, swipe sideways. */
export function OrdersRail() {
  const rows = useTracking()
  const moving = (rows ?? []).filter((r) => r.po.status !== 'received')
  if (!moving.length) return null
  return (
    <Rail title="On its way" action={<Link to="/track" className="link-btn">See all</Link>}>
      {moving.slice(0, 6).map((r) => <RailItem key={r.po.id}><TrackCard row={r} compact /></RailItem>)}
    </Rail>
  )
}

export function TrackPage() {
  const rows = useTracking()
  if (!rows) return null
  const moving = rows.filter((r) => r.po.status !== 'received')
  const arrived = rows.filter((r) => r.po.status === 'received')
  return (
    <div className="screen" data-testid="track-page">
      <Title sub={moving.length ? `${moving.length} on the way` : undefined}>Orders</Title>
      {!rows.length ? <EmptyState art="truck" title="Nothing on its way">Approved orders show here until they are delivered, so you can see where each one is.</EmptyState> : null}
      <div className="s-list">{moving.map((r) => <TrackCard key={r.po.id} row={r} />)}</div>
      {arrived.length ? (
        <>
          <h2 className="s-h2">Delivered in the last 3 days</h2>
          <div className="s-list">{arrived.map((r) => <TrackCard key={r.po.id} row={r} compact />)}</div>
        </>
      ) : null}
      <Link to="/orders" className="link-btn">All orders and prices</Link>
    </div>
  )
}
