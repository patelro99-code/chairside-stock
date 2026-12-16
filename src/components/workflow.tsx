import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { supabase } from '../lib/supabase'
import { INVOICE_TONE, label, PO_TONE, PO_TRACK } from '../lib/machine'
import { setCurrentUser } from '../lib/repo'
import { useUser } from './ui'
import type { InvoiceStatus, POStatus, RequestStatus } from '../lib/types'

export function timeAgo(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}

/** Re-render every 30s so "2 min ago" stays true on a screen left open. */
export function useTick(ms = 30000) {
  const [, set] = useState(0)
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t) }, [ms])
}

const REQ_LABEL: Record<RequestStatus, [string, string]> = {
  requested: ['Waiting for a nurse', 'warn'],
  checking_room: ['Nurse checking room', 'info'],
  to_cupboard: ['Fetching from cupboard', 'info'],
  fulfilled_from_room: ['Done (from room)', 'ok'],
  fulfilled_from_cupboard: ['Done (from cupboard)', 'ok'],
  out_of_stock: ['Out of stock: on order', 'bad'],
  cancelled: ['Cancelled', ''],
}

export function RequestStatusPill({ status }: { status: RequestStatus }) {
  const [text, tone] = REQ_LABEL[status]
  return <span className={`pill ${tone}`}>{text}</span>
}

export function POStatusPill({ status }: { status: POStatus }) {
  return <span className={`pill ${PO_TONE[status]}`}>{label(status)}</span>
}

export function InvoicePill({ status }: { status: InvoiceStatus }) {
  return <span className={`pill ${INVOICE_TONE[status]}`}>{label(status)}</span>
}

/** Draft → Approved → Sent → Acknowledged → Dispatched → Received */
export function POTrack({ status }: { status: POStatus }) {
  const off = status === 'cancelled' || status === 'rejected'
  return (
    <ol className={`track${off ? ' off' : ''}`} aria-label="Order progress">
      {PO_TRACK.filter((s) => !s.only || s.only(status)).map((s) => <li key={s.key} className={!off && s.reached(status) ? 'done' : ''}>{s.label}</li>)}
    </ol>
  )
}

const SITE_KEY = 'cs.site'

/** The site this phone is working at, remembered per device. */
export function useSite(): [string, (id: string) => void] {
  const user = useUser()
  const [site, setSite] = useState<string>(() => { try { return localStorage.getItem(SITE_KEY) ?? '' } catch { return '' } })
  useEffect(() => { if (!site && user) setSite(user.siteIds[0] ?? 'site-n') }, [user, site])
  return [site || 'site-n', (id) => { setSite(id); try { localStorage.setItem(SITE_KEY, id) } catch { /* ignore */ } }]
}

export function SiteSelect({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const sites = useLiveQuery(() => db.locations.where('kind').equals('site').toArray(), [])
  return (
    <select aria-label="Site" value={value} onChange={(e) => onChange(e.target.value)} style={{ width: 'auto' }}>
      {(sites ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>
  )
}

/** One-tap "who's doing this" for a shared phone in the surgery. */
export function NurseChips({ siteId }: { siteId: string }) {
  const user = useUser()
  const staff = useLiveQuery(() => db.users.filter((u) => (u.role === 'nurse' || u.role === 'dentist') && u.siteIds.includes(siteId)).toArray(), [siteId])
  if (!staff?.length) return null
  return (
    <div className="chips" role="group" aria-label="Who is taking this">
      <span className="muted">Taking as</span>
      {staff.map((u) => (
        <button key={u.id} className={`chip${u.id === user?.id ? ' on' : ''}`} aria-pressed={u.id === user?.id} onClick={() => setCurrentUser(u.id)}>
          {u.name.split(' (')[0]}
        </button>
      ))}
    </div>
  )
}

export function OnlineBadge() {
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)
  const queued = useLiveQuery(() => db.outbox.count(), [])
  useEffect(() => {
    const on = () => setOnline(true), off = () => setOnline(false)
    window.addEventListener('online', on); window.addEventListener('offline', off)
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off) }
  }, [])
  // In demo mode there is no cloud to sync to, so the queue only matters when the phone is offline.
  if (online && (!queued || !supabase)) return null
  return <span className={`pill ${online ? 'info' : 'warn'}`} title="Changes are saved on this phone and sync when the cloud is connected">{online ? '' : 'Offline · '}{queued ?? 0} queued</span>
}
