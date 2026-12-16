// Finance: "Invoices to pay". One card per invoice the manager has approved, one Pay button.
// Payments go through the mock adapter in this build: no money moves.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { markPaidOffline, owedAfterCredits, payInvoice } from '../lib/finance'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'
import { BigTick, Icon, Problem, Title, money } from './kit'
import type { Invoice } from '../lib/types'
import { ActionBar, EmptyState } from '../ui/kit'
import { pounds } from '../lib/feeds'

const due = (iso: string) => {
  const days = Math.round((Date.parse(iso + 'T12:00:00') - Date.now()) / 86400000)
  const d = new Date(iso + 'T12:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  return days < 0 ? `overdue since ${d}` : days === 0 ? 'due today' : `due ${d}`
}

function PayCard({ inv, supplier, onPaid, owed, credit }: { inv: Invoice; supplier: string; onPaid: () => void; owed: number; credit: number }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [card, setCard] = useState(false)
  const [offline, setOffline] = useState(false)
  async function pay(method: 'bank_transfer' | 'card') {
    setBusy(true)
    try {
      const r = await payInvoice(inv.id, method)
      if (r.ok) { cue('ok'); onPaid() } else { cue('error'); toast(`The payment didn't go through: ${r.error ?? 'try again'}`) }
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }
  if (inv.status === 'paid') return <div className="s-card center pop"><BigTick /><h2 className="done-title">Paid {supplier}</h2><p className="done-sub">{money(inv.totalPence)} · invoice {inv.number}</p></div>
  return (
    <div className="s-card suggest">
      <span className="tag"><Icon name="bill" size={18} /> Invoice {inv.number}</span>
      <p className="suggest-line"><b>{supplier}</b>, {money(owed)}</p>
      <p className="suggest-items">{due(inv.dueAt)} · checked by the practice manager{credit ? ` · ${money(inv.totalPence)} less ${money(credit)} credit` : ''}</p>
      {inv.status === 'payment_failed' ? <Problem title="The last payment didn't go through.">You can try again. It will never pay twice.</Problem> : null}
      <button className="xl primary block" disabled={busy} onClick={() => pay(card ? 'card' : 'bank_transfer')}>Pay {money(owed)}{card ? ' by card' : ''}</button>
      <button className="link-btn" onClick={() => setCard((c) => !c)}>{card ? 'Pay by bank transfer instead' : 'Pay by card instead'}</button>
      {inv.status === 'approved' && !offline ? <button className="link-btn" onClick={() => setOffline(true)}>Paid by Direct Debit or on account</button> : null}
      {offline ? (
        <div className="row" style={{ marginTop: 8 }}>
          {(['direct_debit', 'on_account'] as const).map((m) => (
            <button key={m} className="xl block" style={{ flex: 1 }} disabled={busy} onClick={async () => {
              setBusy(true)
              try { await markPaidOffline(inv.id, m); cue('ok'); onPaid() } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
            }}>{m === 'direct_debit' ? 'Direct Debit' : 'On account'}</button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function InvoicesToPay() {
  const [justPaid, setJustPaid] = useState<string[]>([])
  const data = useLiveQuery(async () => {
    const [invoices, suppliers, credits] = await Promise.all([db.invoices.toArray(), db.suppliers.toArray(), db.creditNotes.toArray()])
    const owed = owedAfterCredits(invoices, credits)
    const name = new Map(suppliers.map((s) => [s.id, s.name]))
    const pay = invoices.filter((i) => i.status === 'approved' || i.status === 'payment_failed' || justPaid.includes(i.id)).sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    const waiting = invoices.filter((i) => ['received', 'matched', 'mismatch', 'disputed'].includes(i.status))
    const paid = invoices.filter((i) => i.status === 'paid' && !justPaid.includes(i.id)).slice(-3).reverse()
    return { pay, waiting, paid, name, owed }
  }, [justPaid.join()])
  const toast = useToast()
  const [busyAll, setBusyAll] = useState(false)
  if (!data) return null
  const ready = data.pay.filter((i) => i.status === 'approved')
  const readyPence = ready.reduce((s, i) => s + (data.owed.get(i.id)?.owedPence ?? i.totalPence), 0)
  async function payAll() {
    setBusyAll(true)
    try {
      let failed = 0
      for (const i of ready) {
        const r = await payInvoice(i.id, 'bank_transfer')
        if (r.ok) setJustPaid((j) => [...j, i.id]); else failed++
      }
      if (failed) { cue('error'); toast(`${failed} payment${failed === 1 ? '' : 's'} didn't go through. Try those again one by one.`) } else cue('ok')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusyAll(false) }
  }
  return (
    <div className={`screen${ready.length > 1 ? ' has-action' : ''}`}>
      <Title sub="Payments are simulated in this demo. No money moves.">Invoices to pay</Title>
      {!data.pay.some((i) => i.status !== 'paid') && !justPaid.length ? <EmptyState art="calendar" title="Nothing to pay">Invoices appear here once the practice manager has checked them against what was delivered.</EmptyState> : null}
      <div className="s-list">{data.pay.map((i) => <PayCard key={i.id} inv={i} owed={data.owed.get(i.id)?.owedPence ?? i.totalPence} credit={data.owed.get(i.id)?.creditPence ?? 0} supplier={data.name.get(i.supplierId) ?? ''} onPaid={() => setJustPaid((j) => [...j, i.id])} />)}</div>
      {data.waiting.length ? (
        <>
          <h2 className="s-h2">Waiting for the manager</h2>
          <div className="s-card quiet">
            {data.waiting.map((i) => (
              <div className="s-row" key={i.id}>
                <span className="s-row-ico wait"><Icon name="clock" size={20} /></span>
                <span className="s-row-text"><b>{data.name.get(i.supplierId)}, {money(i.totalPence)}</b><small>{i.status === 'disputed' ? 'Queried with the supplier' : i.status === 'mismatch' ? "Doesn't match the delivery" : 'Being checked'}</small></span>
              </div>
            ))}
          </div>
        </>
      ) : null}
      {data.paid.length ? (
        <>
          <h2 className="s-h2">Paid recently</h2>
          <div className="s-card quiet">
            {data.paid.map((i) => (
              <div className="s-row" key={i.id}>
                <span className="s-row-ico ok"><Icon name="check" size={20} /></span>
                <span className="s-row-text"><b>{data.name.get(i.supplierId)}, {money(i.totalPence)}</b><small>Invoice {i.number}</small></span>
              </div>
            ))}
          </div>
        </>
      ) : null}
      <Link to="/finance" className="link-btn">Add an invoice or see the full ledger</Link>
      {ready.length > 1 ? (
        <ActionBar label={`Pay ${ready.length} matched invoices`} summary={pounds(readyPence)} busy={busyAll} onClick={payAll}
          secondary={<p className="action-note">Each one matched its order and delivery, and the manager approved it. By bank transfer.</p>} />
      ) : null}
    </div>
  )
}
