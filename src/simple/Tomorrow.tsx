// Tomorrow's list: a red card on Home only when tomorrow's surgery is short of something,
// a quiet to-do row to lay out the kit, and the /tomorrow pick sheet.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { describeAppointments, isoDay, pickSheet, shortfallSentence, treatmentReadiness, type Readiness, type SheetRoom } from '../lib/readiness'
import { loadShelves } from './Shelves'
import { Link } from 'react-router-dom'
import { orderFastest, positionsForSite } from '../lib/purchasing'
import { reportShortfall } from '../lib/repo'
import { can } from '../lib/permissions'
import { PO_OPEN } from '../lib/machine'
import { cue } from '../lib/feedback'
import { useToast, useUser } from '../components/ui'
import { useSite } from '../components/workflow'
import { BigTick, Empty, Icon, Title, Todo } from './kit'
import type { Role } from '../lib/types'

export const READINESS_ROLES: Role[] = ['nurse', 'dentist', 'associate', 'manager', 'owner']

export interface ReadinessView {
  r: Readiness
  /** "Southbank has 2 spare" lines, per short item. */
  spare: string[]
  /** Short items already on an urgent open order. */
  ordered: { label: string; supplier: string }[]
  /** v5: tomorrow's kit by surgery and time. */
  sheet: SheetRoom[]
  /** v5: top-up shelves at this site below half full. */
  shelvesLow: number
}

export async function loadReadiness(siteId: string, date = isoDay(1)): Promise<ReadinessView> {
  // v5: every treatment with a kit, not only surgery (surgicalReadiness stays for v3 callers)
  const r = await treatmentReadiness(siteId, date)
  const [templates, products, locations, shelves] = await Promise.all([db.kitTemplates.toArray(), db.products.toArray(), db.locations.toArray(), loadShelves(siteId)])
  const sheet = pickSheet(r, templates, products, locations)
  const shelvesLow = shelves.shelves.filter((x) => x.belowHalf).length
  const spare: string[] = []
  const ordered: ReadinessView['ordered'] = []
  if (r.shortfalls.length) {
    const [sites, pos, suppliers] = await Promise.all([db.locations.where('kind').equals('site').toArray(), db.pos.toArray(), db.suppliers.toArray()])
    const here = sites.find((s) => s.id === siteId)
    for (const other of sites.filter((s) => s.id !== siteId && s.practiceId === here?.practiceId)) {
      const positions = await positionsForSite(other.id)
      for (const s of r.shortfalls) {
        const extra = positions.filter((p) => s.productIds.includes(p.productId)).reduce((a, p) => a + Math.max(0, p.onHand - p.min), 0)
        if (extra > 0) spare.push(`${other.name} has ${extra} spare ${s.label}${extra === 1 || s.label.endsWith('s') ? '' : 's'}`)
      }
    }
    for (const s of r.shortfalls) {
      const po = pos.find((p) => p.siteId === siteId && p.urgent && PO_OPEN.includes(p.status) && p.lines.some((l) => s.productIds.includes(l.productId)))
      if (po) ordered.push({ label: s.label, supplier: suppliers.find((x) => x.id === po.supplierId)?.name ?? '' })
    }
  }
  return { r, spare, ordered, sheet, shelvesLow }
}

export function useReadiness(siteId: string) {
  return useLiveQuery(() => loadReadiness(siteId), [siteId])
}

/** The red card. Only renders when something for tomorrow is short. */
export function ReadinessCard({ view, role }: { view?: ReadinessView; role: Role }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string>()
  if (!view || !view.r.shortfalls.length || !READINESS_ROLES.includes(role)) return null
  const { r } = view
  const allOrdered = r.shortfalls.every((s) => view.ordered.some((o) => o.label === s.label))
  const canOrder = can(role, 'draft_order')
  async function order() {
    setBusy(true)
    try {
      const res = await orderFastest(r.siteId, r.shortfalls.map((s) => ({ productIds: s.productIds, units: s.short })), r.date)
      cue('ok')
      setDone(res.orders.length ? 'Added to an urgent order. It needs approving before it goes.' : 'No supplier has it in stock. Call round or borrow from the other site.')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }
  async function tell() {
    setBusy(true)
    try { await reportShortfall(r.siteId, r.date, shortfallSentence(r)); cue('ok'); setDone('The practice manager has been told.') }
    catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="s-card alarm" role="alert" data-testid="readiness-card">
      <div className="alarm-head"><Icon name="alert" size={30} /><b>{shortfallSentence(r)}</b></div>
      {view.spare.map((s) => <p key={s} className="alarm-line">{s}</p>)}
      {view.shelvesLow ? <p className="alarm-line"><Link to="/shelves">{view.shelvesLow} top-up shel{view.shelvesLow === 1 ? 'f is' : 'ves are'} below half</Link></p> : null}
      {allOrdered ? <p className="alarm-line">Ordered urgently from {[...new Set(view.ordered.map((o) => o.supplier))].join(' and ')}.</p>
        : done ? <p className="alarm-line"><Icon name="check" size={20} /> {done}</p>
          : canOrder ? <button className="xl primary block" disabled={busy} onClick={order}>Order now, fastest</button>
            : <button className="xl primary block" disabled={busy} onClick={tell}>Tell the practice manager</button>}
    </div>
  )
}

/** After 4 pm: tonight's card. All set in mint, or the red card with what to do about it. */
export const TONIGHT_FROM_HOUR = 16
export function TonightCard({ view, role, now = new Date() }: { view?: ReadinessView; role: Role; now?: Date }) {
  if (!view || !READINESS_ROLES.includes(role) || now.getHours() < TONIGHT_FROM_HOUR || !view.r.appointments.length) return null
  if (view.r.shortfalls.length) return <ReadinessCard view={view} role={role} />
  const n = view.r.appointments.length
  return (
    <div className="s-card allset" role="status" data-testid="tonight-card">
      <div className="alarm-head"><Icon name="check" size={30} /><b>Tomorrow is all set</b></div>
      <p className="alarm-line">{n} appointment{n === 1 ? '' : 's'}, every kit item is on the shelves.{view.shelvesLow ? '' : ' Top-up shelves are fine.'}</p>
      {view.shelvesLow ? <p className="alarm-line"><Link to="/shelves">{view.shelvesLow} top-up shel{view.shelvesLow === 1 ? 'f is' : 'ves are'} below half</Link></p> : null}
      <Link className="link-btn" to="/tomorrow">See the pick sheet</Link>
    </div>
  )
}

/** Quiet to-do row; nothing when there is no surgery tomorrow. */
export function TomorrowRow({ view }: { view?: ReadinessView }) {
  if (!view || !view.r.appointments.length) return null
  const n = view.r.appointments.length
  return <Todo to="/tomorrow" icon="calendar" title={`Tomorrow: ${n} appointment${n === 1 ? '' : 's'}`} sub={`Lay out the kit: ${describeAppointments(view.r.byTreatment)}`} />
}

export function TomorrowPage() {
  const user = useUser()
  const [siteId] = useSite()
  const view = useReadiness(siteId)
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  if (!view || !user) return null
  const { r } = view
  const all = view.sheet.flatMap((room) => room.appts.flatMap((a) => a.lines))
  return (
    <div className="screen" data-testid="pick-sheet">
      <Title back="/" sub={r.appointments.length ? `${r.appointments.length} appointments · ${describeAppointments(r.byTreatment)}` : undefined}>Tomorrow's kit</Title>
      <ReadinessCard view={view} role={user.role} />
      {!r.appointments.length ? <Empty icon="calendar" title="Nothing booked tomorrow">When appointments with a kit are booked, the pick sheet shows here the day before.</Empty> : null}
      {r.unmatched.length ? (
        <div className="s-problem" role="alert"><Icon name="alert" size={30} /><div><b>Some kit items aren't in your catalogue.</b><div>{r.unmatched.map((u) => `${u.match} (${u.treatment.toLowerCase()})`).join(', ')}. Add them in Items and prices.</div></div></div>
      ) : null}
      {view.sheet.map((room) => (
        <section key={room.roomId} data-testid="sheet-room">
          <h2 className="s-h2">{room.room}</h2>
          {room.appts.map((a) => (
            <div key={a.appointmentId} className="sheet-appt">
              <p className="appt-time">{a.time ?? ''} · {a.treatment}</p>
              <div className="s-list">
                {a.lines.map((l) => {
                  const on = ticked.has(l.key)
                  return (
                    <button key={l.key} type="button" className={`pick-row${on ? ' picked' : ''}${l.short ? ' short' : ''}`} aria-pressed={on} onClick={() => setTicked((t) => { const n = new Set(t); if (on) n.delete(l.key); else n.add(l.key); return n })}>
                      <span><b>{l.kind === 'check' ? l.label : `${l.qty} × ${l.label}`}</b>
                        <small>{l.kind === 'check' ? 'Check it is there and sterilised' : l.short ? 'Short: see above' : l.kind === 'scan' ? `Scan it at the chair${l.where ? ` · ${l.where}` : ''}` : l.where ?? ''}</small></span>
                      <Icon name={on ? 'check' : 'chevron'} size={26} />
                    </button>
                  )
                })}
              </div>
            </div>
          ))}
        </section>
      ))}
      {all.length && ticked.size === all.length ? <div className="s-card center pop"><BigTick /><h2 className="done-title">Kit laid out</h2></div> : null}
    </div>
  )
}
