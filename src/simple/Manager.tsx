// Manager screens: Approve (orders the system has drafted, and invoices to check), Running low and Spend.
// The price comparison happens in the background; each order shows one suggestion and an Approve button.

import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { ChangesCard, useChanges } from '../components/Changes'
import { approvePO, cancelPO, evaluateReorder, positionsForSite, rejectPO, sendPO, shortName, submitPO } from '../lib/purchasing'
import { approveInvoice, disputeInvoice } from '../lib/finance'
import { PO_OPEN } from '../lib/machine'
import { cue } from '../lib/feedback'
import { can } from '../lib/permissions'
import { useToast, useUser } from '../components/ui'
import { BigTick, Empty, Icon, Problem, Title, arrivalDay, money } from './kit'
import { sitesFor, suggestions, type Suggestion } from './data'
import type { Invoice, User } from '../lib/types'
import { ActionBar, EmptyState } from '../ui/kit'
import { BASKET_LIMIT_PENCE, approveBasket, basketSummary, pounds } from '../lib/feeds'

/** Approve one suggested order and send it the way the supplier takes orders. Shared by the card and the basket. */
export async function approveSuggestion(s: Suggestion): Promise<{ text: string; warning?: string }> {
  const { supplier } = s
  const lead = supplier.leadTimeDays ?? 2
  let cur = s.po
  if (cur.status === 'draft') cur = await submitPO(cur.id, cur.version)
  if (cur.status === 'pending_approval') cur = await approvePO(cur.id, cur.version)
  if (!supplier.orderEmail) return { text: `${supplier.name} takes orders on their website. Open the order for the list.` }
  const r = await sendPO(cur.id)
  if (r.ok && r.channel === 'portal') return { text: `Sent to ${shortName(supplier.name)}'s portal. They confirm a delivery date there.` }
  if (r.ok) return { text: `Sent to ${supplier.name}. Arrives ${arrivalDay(lead)}.` }
  return { text: 'Approved', warning: `The email to ${supplier.name} didn't go. Try again from the order.` }
}

/** Whether this person may sign off this order (over £2,500 goes to the owner). */
const ownerOnly = (s: Suggestion, user?: User) => s.po.approvalRoute === 'owner' && !!user && !can(user.role, 'approve_order_high')

function OrderCard({ s, onDone }: { s: Suggestion; onDone: (text: string) => void }) {
  const toast = useToast()
  const user = useUser()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const { po, supplier } = s
  const needsOwner = ownerOnly(s, user)
  const list = s.items.map((i) => `${i.name}${i.packs > 1 ? ` ×${i.packs}` : ''}`)

  async function approve() {
    setBusy(true)
    try {
      const r = await approveSuggestion(s)
      onDone(r.text)
      if (r.warning) toast(r.warning)
      cue('ok')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  async function decline() {
    try {
      if (po.status === 'draft') await cancelPO(po.id, 'Declined: not needed now')
      else await rejectPO(po.id, 'Not needed now')
      cue('ok'); toast('Declined. Nothing was ordered.')
    } catch (e) { cue('error'); toast((e as Error).message) }
  }

  return (
    <div className="s-card suggest">
      <span className={`tag ${s.label === 'Best price' ? 'teal' : ''}`}><Icon name={s.label === 'Fastest' ? 'bolt' : 'sparkle'} size={18} /> {s.label}</span>
      <p className="suggest-line"><b>{supplier.name}</b>, {money(po.totalPence)}, arrives {arrivalDay(supplier.leadTimeDays ?? 2)}</p>
      <p className="suggest-items">{list.slice(0, 3).join(', ')}{list.length > 3 ? ` and ${list.length - 3} more` : ''} · {s.site}</p>
      {needsOwner ? <Problem title="This one is over £2,500, so the owner signs it off.">It's waiting in their list.</Problem> : (
        <button className="xl primary block" disabled={busy} onClick={approve}>Approve</button>
      )}
      <button className="link-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? 'Hide other options' : 'See other options'}</button>
      {open ? (
        <div className="options">
          {s.others.map((o) => (
            <div key={o.productName} className="opt-group">
              <b>{o.productName}</b>
              {o.options.map((x) => (
                <div key={x.supplier} className={`opt${x.chosen ? ' chosen' : ''}${x.inStock ? '' : ' oos'}`}>
                  <span>{x.supplier}{x.chosen ? ' (suggested)' : ''}</span>
                  <span>{x.inStock ? `${money(x.perUnitPence)} each · ${arrivalDay(x.leadDays)}${x.confirmed ? '' : ' · stock not confirmed'}` : 'Out of stock'}</span>
                </div>
              ))}
            </div>
          ))}
          <div className="row">
            <Link to={`/po/${po.id}`} className="btn">Change this order</Link>
            <button onClick={decline}>Decline</button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function InvoiceCheck({ inv, supplier }: { inv: Invoice; supplier: string }) {
  const toast = useToast()
  const [why, setWhy] = useState(false)
  const act = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); cue('ok'); toast(msg) } catch (e) { cue('error'); toast((e as Error).message) }
  }
  const over = inv.matchNotes.find((n) => /over|more|under|less|differ/i.test(n))
  return (
    <div className="s-card suggest">
      <span className="tag"><Icon name="bill" size={18} /> Invoice</span>
      <p className="suggest-line"><b>{supplier}</b>, {money(inv.totalPence)}</p>
      {inv.status === 'matched' ? (
        <>
          <p className="suggest-items"><Icon name="check" size={18} /> Matches what was delivered.</p>
          <button className="xl primary block" onClick={() => act(() => approveInvoice(inv.id), 'Approved. Finance can pay it now.')}>Approve for payment</button>
        </>
      ) : (
        <>
          <Problem title="This invoice doesn't match what was delivered.">{over?.replace('Invoice net is over what was received by', 'It is') ?? 'Check it before approving.'}{over ? ' more than the delivered goods.' : ''}</Problem>
          <button className="xl primary block" onClick={() => act(() => disputeInvoice(inv.id, 'Does not match what was delivered'), 'Marked as queried. Ask the supplier for a corrected invoice.')}>Query it with the supplier</button>
          {why ? (
            <div className="stack">
              {['Price rise was agreed', 'Extra delivery charge was agreed'].map((r) => (
                <button key={r} className="xl block" onClick={() => act(() => approveInvoice(inv.id, r), 'Approved with your reason noted.')}>{r}</button>
              ))}
            </div>
          ) : <button className="link-btn" onClick={() => setWhy(true)}>Approve anyway</button>}
        </>
      )}
    </div>
  )
}

export function Approve() {
  const user = useUser()
  const [done, setDone] = useState<{ id: string; title: string; text: string }[]>([])
  const changes = useChanges()
  const data = useLiveQuery(async () => {
    const [list, invoices, suppliers] = await Promise.all([suggestions(user), db.invoices.toArray(), db.suppliers.toArray()])
    const sName = new Map(suppliers.map((s) => [s.id, s.name]))
    return { list, checks: invoices.filter((i) => i.status === 'matched' || i.status === 'mismatch').map((i) => ({ inv: i, supplier: sName.get(i.supplierId) ?? '' })) }
  }, [user?.id])
  const [busyAll, setBusyAll] = useState(false)
  const toast = useToast()
  if (!data) return null
  const canInv = !!user && can(user.role, 'approve_invoice')
  const basket = approveBasket(data.list.map((s) => ({ id: s.po.id, totalPence: s.po.totalPence, needsOwner: ownerOnly(s, user), s })))
  async function approveAll() {
    setBusyAll(true)
    try {
      for (const o of basket.under) {
        const r = await approveSuggestion(o.s)
        setDone((d) => [{ id: o.s.po.id, title: `Approved: ${o.s.supplier.name}, ${money(o.s.po.totalPence)}`, text: r.text }, ...d])
        if (r.warning) toast(r.warning)
      }
      cue('ok')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusyAll(false) }
  }
  const n = data.list.length + (canInv ? data.checks.length : 0) + (changes?.length ?? 0)
  return (
    <div className={`screen${basket.under.length ? ' has-action' : ''}`}>
      <Title sub={n ? 'We compared prices for you. Check and approve.' : undefined}>Approve</Title>
      <ChangesCard changes={changes} />
      {!n && !done.length ? (
        <EmptyState art="basket" title="All approved">When stock runs low, we draft the order at the best price and it appears here for you to approve.</EmptyState>
      ) : null}
      {done.length ? (
        <div className="s-list" style={{ marginBottom: 12 }}>
          {done.map((d) => (
            <div key={d.id} className="s-card center pop">
              <BigTick />
              <h2 className="done-title">{d.title}</h2>
              <p className="done-sub">{d.text}</p>
              {/website/.test(d.text) ? <Link to={`/po/${d.id}`} className="btn xl block">Open the order</Link> : null}
            </div>
          ))}
        </div>
      ) : null}
      {data.list.length ? <h2 className="s-h2">Orders</h2> : null}
      <div className="s-list">{data.list.map((s) => <OrderCard key={s.po.id} s={s} onDone={(text) => setDone((d) => [{ id: s.po.id, title: `Approved: ${s.supplier.name}, ${money(s.po.totalPence)}`, text }, ...d])} />)}</div>
      {canInv && data.checks.length ? (
        <>
          <h2 className="s-h2">Invoices to check</h2>
          <div className="s-list">{data.checks.map((c) => <InvoiceCheck key={c.inv.id} inv={c.inv} supplier={c.supplier} />)}</div>
        </>
      ) : null}
      {basket.under.length ? (
        <ActionBar
          label={`Approve all under ${pounds(BASKET_LIMIT_PENCE)}`}
          summary={basketSummary(basket.count, basket.totalPence)}
          busy={busyAll}
          onClick={approveAll}
          secondary={basket.under.length < basket.count ? <p className="action-note" data-testid="basket-note">{basket.under.length} of {basket.count} are under {pounds(BASKET_LIMIT_PENCE)} ({pounds(basket.underPence)}). Check the rest one by one.</p> : null}
        />
      ) : null}
    </div>
  )
}

export function RunningLow() {
  const user = useUser()
  const nav = useNavigate()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const data = useLiveQuery(async () => {
    const sites = await sitesFor(user)
    const [products, locations, pos, suppliers] = await Promise.all([db.products.toArray(), db.locations.toArray(), db.pos.toArray(), db.suppliers.toArray()])
    const pName = new Map(products.map((p) => [p.id, p.name]))
    const rows = []
    for (const site of sites) {
      for (const p of await positionsForSite(site)) {
        if (p.onHand >= p.min) continue
        const open = pos.find((o) => o.siteId === site && PO_OPEN.includes(o.status) && o.lines.some((l) => l.productId === p.productId))
        const sup = open ? suppliers.find((s) => s.id === open.supplierId) : undefined
        rows.push({
          key: `${site}|${p.productId}`, site, siteName: locations.find((l) => l.id === site)?.name ?? site, name: pName.get(p.productId) ?? p.productId,
          left: p.onHand, min: p.min, covered: p.onOrder > 0, needs: p.belowMin,
          status: !open ? 'Not ordered yet' : ['draft', 'pending_approval'].includes(open.status) ? 'Waiting for you to approve' : `On its way from ${sup?.name ?? 'supplier'}`,
        })
      }
    }
    return { rows: rows.sort((a, b) => Number(b.needs) - Number(a.needs) || a.left - b.left), sites }
  }, [user?.id])
  if (!data) return null
  const todo = data.rows.filter((r) => r.needs).length

  async function orderAll() {
    setBusy(true)
    try {
      let n = 0
      for (const s of data!.sites) { const r = await evaluateReorder(s); n += r.created.length + r.merged.length }
      cue('ok'); toast(n ? 'Added to orders at the best price. Approve them next.' : 'Everything is already on order.')
      nav('/approve')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="screen">
      <Title sub={data.rows.length ? `${data.rows.length} items below the level you keep` : undefined}>Running low</Title>
      {!data.rows.length ? <Empty icon="low" title="Nothing is running low">We watch every shelf. When something drops below the level you keep, it shows here.</Empty> : null}
      {todo ? <button className="xl primary block" disabled={busy} onClick={orderAll}>Order {todo === 1 ? 'it' : `all ${todo}`} at the best price</button> : null}
      <div className="s-list">
        {data.rows.map((r) => (
          <div key={r.key} className="s-card low-row">
            <span className="s-row-text"><b>{r.name}</b><small>{r.left} left · keep at least {r.min} · {r.siteName}</small></span>
            <span className={`state ${r.needs ? 'bad' : r.status.startsWith('On its way') ? 'ok' : 'wait'}`}>{r.status}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

export function Spend() {
  const data = useLiveQuery(async () => {
    const [pos, suppliers, invoices] = await Promise.all([db.pos.toArray(), db.suppliers.toArray(), db.invoices.toArray()])
    const sName = new Map(suppliers.map((s) => [s.id, s.name]))
    const now = new Date()
    const month = now.toISOString().slice(0, 7)
    const last = new Date(now.getFullYear(), now.getMonth() - 1, 15).toISOString().slice(0, 7)
    const counted = pos.filter((p) => !['draft', 'pending_approval', 'rejected', 'cancelled'].includes(p.status))
    const inMonth = (m: string) => counted.filter((p) => (p.approvedAt ?? p.createdAt).startsWith(m))
    const by = new Map<string, number>()
    for (const p of inMonth(month)) by.set(p.supplierId, (by.get(p.supplierId) ?? 0) + p.totalPence)
    const bars = [...by].map(([id, v]) => ({ name: sName.get(id) ?? id, v })).sort((a, b) => b.v - a.v)
    const thisMonth = inMonth(month).reduce((s, p) => s + p.totalPence, 0)
    const lastMonth = inMonth(last).reduce((s, p) => s + p.totalPence, 0)
    const paid = invoices.filter((i) => i.status === 'paid').reduce((s, i) => s + i.totalPence, 0)
    const toPay = invoices.filter((i) => !['paid', 'disputed'].includes(i.status)).reduce((s, i) => s + i.totalPence, 0)
    return { thisMonth, lastMonth, bars, paid, toPay, monthName: now.toLocaleDateString('en-GB', { month: 'long' }) }
  }, [])
  if (!data) return null
  const max = Math.max(1, ...data.bars.map((b) => b.v))
  const diff = data.thisMonth - data.lastMonth
  return (
    <div className="screen">
      <Title sub="Orders approved, including VAT and delivery">Spend</Title>
      <div className="s-card hero-num">
        <small>{data.monthName} so far</small>
        <b>{money(data.thisMonth)}</b>
        {data.lastMonth ? <span className={diff > 0 ? 'up' : 'down'}>{diff > 0 ? `${money(diff)} more than last month` : `${money(-diff)} less than last month`}</span> : <span>Nothing last month to compare</span>}
      </div>
      {data.bars.length ? (
        <div className="s-card">
          <h2 className="s-h2 tight">By supplier</h2>
          {data.bars.map((b) => (
            <div key={b.name} className="bar-row">
              <span className="bar-label">{b.name}</span>
              <span className="bar-track"><span className="bar" style={{ width: `${Math.max(4, (b.v / max) * 100)}%` }} /></span>
              <span className="bar-val">{money(b.v)}</span>
            </div>
          ))}
        </div>
      ) : <Empty icon="pound" title="No spend yet this month">Approved orders are added up here.</Empty>}
      <div className="pair">
        <div className="s-card mini-num"><small>Invoices paid</small><b>{money(data.paid)}</b></div>
        <div className="s-card mini-num"><small>Still to pay</small><b>{money(data.toPay)}</b></div>
      </div>
      <p className="s-note">Demo prices. Real prices come from your suppliers' price lists.</p>
    </div>
  )
}

