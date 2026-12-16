// Dentist side: "Request item" (one tap per item: recent, search or scan the empty box) and "My requests".

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { cancelRequest, createRequest, recentForRoom } from '../lib/requests'
import { resolveScan } from '../lib/lookup'
import { REQUEST_OPEN } from '../lib/machine'
import { Scanner } from '../components/Scanner'
import { useCan, useToast, useUser } from '../components/ui'
import { timeAgo, useTick } from '../components/workflow'
import { Empty, Icon, Title, firstName } from '../simple/kit'
import { ActionBar, Chip, ChipRow, DISCIPLINE_LABEL, EmptyState, ProductPic, StatusTracker } from '../ui/kit'
import { cue, haptic } from '../lib/feedback'
import { usageModeOf } from '../lib/kits'
import { CHIP_ORDER, addToBasket, basketLabel, productDisciplines, requestTrack, type BasketLine, type DisciplineChip } from '../lib/feeds'
import type { Product, Substitution, User } from '../lib/types'
import { alwaysExact, searchProducts } from '../lib/catalogue'
import { VariantPicker, type PickedVariant } from '../ui/VariantPicker'
import { displayName } from '../ui/catalogue'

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
  const templates = useLiveQuery(() => db.kitTemplates.toArray(), [])
  const [roomId, setRoomId] = useRoom(user)
  const [q, setQ] = useState('')
  const [scan, setScan] = useState(false)
  const [urgent, setUrgent] = useState(false)
  const [sent, setSent] = useState<string>()
  const [chip, setChip] = useState<DisciplineChip>()
  const [basket, setBasket] = useState<BasketLine[]>([])
  const [busy, setBusy] = useState(false)
  // v6: which product of a generic item, and whether any equivalent will do (per basket line)
  const [picker, setPicker] = useState<{ genericId: string; productId: string }>()
  const [policy, setPolicy] = useState<Record<string, { genericId: string; substitution: Substitution }>>({})
  const items = useLiveQuery(() => db.supplierItems.toArray(), [])
  const rooms = (locations ?? []).filter((l) => l.kind === 'room' && !l.store)
  const siteName = (id: string) => locations?.find((l) => l.id === locations.find((x) => x.id === id)?.parentId)?.name ?? ''

  const recent = useLiveQuery(async () => (roomId && user ? recentForRoom(roomId, user.id, 6) : []), [roomId, user?.id])
  const byId = useMemo(() => new Map((products ?? []).map((p) => [p.id, p])), [products])
  const disciplines = useMemo(() => productDisciplines(templates ?? [], products ?? []), [templates, products])
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (s.length < 2) return []
    // v6: brand, product line, REF, GTIN, a supplier's code or plain words
    return searchProducts(s, (products ?? []).filter((p) => !p.mergedInto), items ?? []).slice(0, 6)
  }, [q, products, items])
  const siblings = useMemo(() => {
    const n = new Map<string, number>()
    for (const p of products ?? []) if (p.genericId && !p.mergedInto) n.set(p.genericId, (n.get(p.genericId) ?? 0) + 1)
    return n
  }, [products])
  const browse = useMemo(() => {
    if (!chip) return []
    return (products ?? []).filter((p) => disciplines.get(p.id)?.includes(chip) && usageModeOf(p) !== 'instrument').slice(0, 12)
  }, [chip, products, disciplines])
  const qtyOf = (id: string) => basket.find((b) => b.productId === id)?.qty ?? 0

  function add(p: Product) {
    // v6: a product with brothers and sisters (other brands or shades of the same need) asks "Which one?" first
    // Implants, components, biomaterials and medicines are always exactly the one tapped (C8): no sheet for them.
    if (p.genericId && !alwaysExact(p.category) && (siblings.get(p.genericId) ?? 0) > 1 && !qtyOf(p.id)) { setPicker({ genericId: p.genericId, productId: p.id }); return }
    haptic('tap')
    setBasket((b) => addToBasket(b, p.id))
    setQ(''); setScan(false)
  }

  function picked(v: PickedVariant) {
    haptic('tap')
    setBasket((b) => addToBasket(b, v.productId))
    setPolicy((m) => ({ ...m, [v.productId]: { genericId: v.genericId, substitution: v.substitution } }))
    setPicker(undefined); setQ(''); setScan(false)
  }

  async function send() {
    if (!roomId) { toast('Choose your surgery first'); cue('warn'); return }
    setBusy(true)
    try {
      for (const line of basket) await createRequest({ roomId, productId: line.productId, qty: line.qty, urgent, ...(policy[line.productId] ?? {}) })
      cue('ok')
      const names = basket.map((l) => `${byId.get(l.productId)?.name ?? ''}${l.qty > 1 ? ` ×${l.qty}` : ''}`)
      setSent(names.join(', '))
      setTimeout(() => setSent(undefined), 2600)
      setBasket([]); setUrgent(false); setPolicy({})
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  if (!allowed) return <div className="screen"><Empty icon="tooth" title="Requests are for dentists">Switch person (tap your initials at the top) to make a request.</Empty></div>

  const tile = (p: Product) => {
    const n = qtyOf(p.id)
    const d = disciplines.get(p.id)?.[0]
    return (
      <button key={p.id} type="button" className={`pick-tile${n ? ' in' : ''}`} onClick={() => add(p)} aria-label={`Add ${p.name}${n ? ` (${n} in your list)` : ''}`}>
        <ProductPic name={p.name} image={p.image} discipline={d === 'everyday' ? 'other' : d} size={72} />
        <b>{p.name}</b>
        <small>{p.unit}</small>
        {n ? <span className="tile-qty" aria-hidden="true">{n}</span> : <span className="tile-add" aria-hidden="true"><Icon name="plus" size={20} /></span>}
      </button>
    )
  }

  return (
    <div className={`screen${basket.length ? ' has-action' : ''}`}>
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

      <div className="search-box">
        <Icon name="search" size={24} />
        <input placeholder="Search, e.g. bur, Venus Diamond, REF" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search items" />
      </div>
      {matches.length ? (
        <div className="s-list">
          {matches.map((p) => (
            <button key={p.id} className="pick-row" onClick={() => add(p)}>
              <ProductPic name={p.name} image={p.image} size={48} />
              <span><b>{displayName(p)}</b><small>{[p.brand, p.unit].filter(Boolean).join(' · ')}</small></span><Icon name="plus" />
            </button>
          ))}
        </div>
      ) : q.trim().length >= 2 ? <p className="s-note">Nothing called "{q}". Try a shorter word, or scan the box.</p> : null}

      {!q ? (
        <ChipRow label="Browse by discipline">
          {CHIP_ORDER.map((c) => <Chip key={c} on={chip === c} onClick={() => setChip(chip === c ? undefined : c)}>{c === 'everyday' ? 'Everyday' : DISCIPLINE_LABEL[c]}</Chip>)}
        </ChipRow>
      ) : null}

      {!q && chip ? (
        browse.length ? <div className="tile-grid" data-testid="browse-grid">{browse.map(tile)}</div>
          : <EmptyState art="shelf" title="Nothing here yet">Items show here once a kit for this discipline names them.</EmptyState>
      ) : null}

      {!q && !chip && recent?.length ? (
        <>
          <h2 className="s-h2">Asked for recently</h2>
          <div className="tile-grid">{recent.map((id) => byId.get(id)).filter((p): p is Product => !!p).map(tile)}</div>
        </>
      ) : null}

      {scan ? (
        <Scanner autoStart compact hint="Scan the empty box" onScan={async (code) => {
          const r = await resolveScan(code)
          if (r.kind === 'product') add(r.product)
          else { cue('error'); toast('We don\'t know that box. Search by name instead.') }
        }} />
      ) : null}
      <button className="xl block" onClick={() => setScan((s) => !s)}><Icon name="scan" /> {scan ? 'Close camera' : 'Scan the box instead'}</button>
      <Link to="/my-requests" className="link-btn">See my requests</Link>
      <VariantPicker open={!!picker} genericId={picker?.genericId} startProductId={picker?.productId} userId={user?.id} onClose={() => setPicker(undefined)} onPick={picked} />

      {basket.length ? (
        <ActionBar
          label={basketLabel(basket)}
          summary={urgent ? 'Patient in the chair' : undefined}
          busy={busy}
          onClick={send}
          secondary={(
            <div className="basket-strip" data-testid="basket">
              <button type="button" className={`switch-row compact${urgent ? ' on' : ''}`} aria-pressed={urgent} onClick={() => setUrgent((u) => !u)}>
                <span><b>Patient in the chair</b></span>
                <span className="switch" aria-hidden="true"><span /></span>
              </button>
              <div className="basket-items">
                {basket.map((l) => (
                  <span key={l.productId} className="basket-item">
                    {byId.get(l.productId)?.name}{l.qty > 1 ? ` ×${l.qty}` : ''}{policy[l.productId]?.substitution === 'any_equivalent' ? ' (or equivalent)' : ''}
                    <button type="button" aria-label={`Remove one ${byId.get(l.productId)?.name}`} onClick={() => setBasket((b) => addToBasket(b, l.productId, -1))}>−</button>
                  </span>
                ))}
              </div>
            </div>
          )}
        />
      ) : (
        <button type="button" className={`switch-row${urgent ? ' on' : ''}`} aria-pressed={urgent} onClick={() => setUrgent((u) => !u)}>
          <span><b>Patient in the chair</b><small>Puts it at the top of the nurses' list</small></span>
          <span className="switch" aria-hidden="true"><span /></span>
        </button>
      )}
    </div>
  )
}

export function MyRequests() {
  return (
    <div className="screen">
      <Title>My requests</Title>
      <RequestTrackList />
    </div>
  )
}

/** The dentist's requests with a live tracker each. On the dentist's home it shows only the open ones ("My list"). */
export function RequestTrackList({ openOnly, limit }: { openOnly?: boolean; limit?: number } = {}) {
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
  const list = (openOnly ? data.list.filter((r) => REQUEST_OPEN.includes(r.status)) : data.list).slice(0, limit ?? 99)
  if (openOnly && !list.length) return null
  return (
    <>
      {!list.length ? (
        <EmptyState art="basket" title="No requests today" action={<Link to="/request" className="btn xl primary">Request item</Link>}>
          Anything you ask for shows here, so you can see when a nurse is bringing it.
        </EmptyState>
      ) : (
        <div className="s-list" data-testid="my-requests">
          {list.map((r) => {
            const nurse = firstName(data.users.get(r.assignedTo ?? r.fulfilledBy ?? '')?.name) || undefined
            const t = requestTrack(r, nurse)
            const p = data.products.get(r.productId)
            return (
              <div key={r.id} className={`v-card track-card tone-${t.tone}`}>
                <div className="v-card-head">
                  <ProductPic name={p?.name ?? ''} image={p?.image} size={48} />
                  <span className="v-card-text"><b>{p?.name}{r.qty > 1 ? ` ×${r.qty}` : ''}</b><small>{timeAgo(r.fulfilledAt ?? r.requestedAt)}{r.urgent ? ' · patient in the chair' : ''}{r.fulfilledProductId ? ` · ${data.products.get(r.fulfilledProductId)?.name ?? 'an equivalent'} came instead` : ''}</small></span>
                  {r.status === 'requested' ? <button className="small" onClick={() => cancelRequest(r.id, 'No longer needed')}>Cancel</button> : null}
                </div>
                <StatusTracker steps={t.steps} headline={t.headline} tone={t.tone} label={`${p?.name} status`} />
              </div>
            )
          })}
        </div>
      )}
    </>
  )
}
