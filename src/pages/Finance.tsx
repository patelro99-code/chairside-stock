// Invoices and payments: record an invoice against a PO, see the three-way match,
// approve (manager), pay (finance lead or owner, never the approver), and the ledger.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { approveInvoice, disputeInvoice, markPaidOffline, payInvoice, recordInvoice, rematch } from '../lib/finance'
import { loadFinanceExtras, parseStatementCsv, reconcileStatement, type Reconciliation } from '../lib/financeReports'
import { paymentAdapter } from '../lib/integrations'
import { formatGBP } from '../lib/stock'
import { cue } from '../lib/feedback'
import { useCan, useToast, useUser } from '../components/ui'
import { InvoicePill } from '../components/workflow'
import type { Invoice } from '../lib/types'

const pounds = (s: string) => Math.round(Number(s.replace(/[£,\s]/g, '')) * 100)

export function Finance() {
  const toast = useToast()
  const user = useUser()
  const canRecord = useCan('record_invoice'), canApprove = useCan('approve_invoice'), canPay = useCan('pay_invoice'), canView = useCan('view_spend')
  const [busy, setBusy] = useState(false)
  const [stmt, setStmt] = useState({ supplierId: '', text: '' })
  const [recon, setRecon] = useState<Reconciliation>()
  const extras = useLiveQuery(() => loadFinanceExtras(), [])
  const [form, setForm] = useState({ poId: '', number: '', net: '', vat: '', due: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10) })
  const data = useLiveQuery(async () => {
    const [invoices, payments, pos, suppliers, users] = await Promise.all([db.invoices.toArray(), db.payments.orderBy('at').reverse().toArray(), db.pos.toArray(), db.suppliers.toArray(), db.users.toArray()])
    const invoicedPo = new Set(invoices.map((i) => i.poId))
    return {
      invoices: invoices.sort((a, b) => a.dueAt.localeCompare(b.dueAt)), payments,
      pos: new Map(pos.map((p) => [p.id, p])), suppliers: new Map(suppliers.map((s) => [s.id, s])), users: new Map(users.map((u) => [u.id, u])),
      awaitingInvoice: pos.filter((p) => ['part_received', 'received', 'closed'].includes(p.status) && !invoicedPo.has(p.id)),
    }
  }, [])
  if (!canView && !canRecord) return <div className="banner">Finance is for the practice manager, finance lead and owner.</div>
  if (!data) return null

  async function act(fn: () => Promise<unknown>, msg?: string) {
    setBusy(true)
    try { await fn(); if (msg) { cue('ok'); toast(msg) } } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }
  const who = (id?: string) => (id ? data.users.get(id)?.name.split(' (')[0] ?? id : '')
  const open = data.invoices.filter((i) => i.status !== 'paid')
  const outstanding = open.reduce((s, i) => s + i.totalPence, 0)
  const overdue = open.filter((i) => i.dueAt < new Date().toISOString().slice(0, 10))
  const paidMonth = data.payments.filter((p) => p.status === 'succeeded' && p.at.slice(0, 7) === new Date().toISOString().slice(0, 7)).reduce((s, p) => s + p.amountPence, 0)

  const Row = ({ inv }: { inv: Invoice }) => {
    const po = data.pos.get(inv.poId)
    return (
      <div className="inv">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div><b>{inv.number}</b> · {data.suppliers.get(inv.supplierId)?.name} · <Link to={`/po/${inv.poId}`}>{po?.ref}</Link></div>
          <InvoicePill status={inv.status} />
        </div>
        <div className="muted small-text">{formatGBP(inv.netPence)} + VAT {formatGBP(inv.vatPence)} = <b>{formatGBP(inv.totalPence)}</b> · PO total {po ? formatGBP(po.totalPence) : '?'} · due {inv.dueAt}{inv.approvedBy ? ` · approved by ${who(inv.approvedBy)}` : ''}</div>
        {inv.matchNotes.length ? <ul className="small-text">{inv.matchNotes.map((n) => <li key={n}>{n}</li>)}</ul> : inv.status === 'matched' ? <p className="small-text">✓ Matches the order and what was received.</p> : null}
        <div className="row">
          {inv.status === 'mismatch' && canRecord ? <button className="small" disabled={busy} onClick={() => act(() => rematch(inv.id), 'Re-checked')}>Re-check</button> : null}
          {inv.status === 'matched' && canApprove ? <button className="small primary" disabled={busy} onClick={() => act(() => approveInvoice(inv.id), 'Approved for payment')}>Approve for payment</button> : null}
          {inv.status === 'mismatch' && canApprove ? <>
            <button className="small" disabled={busy} onClick={() => { const r = prompt('Reason to approve despite the mismatch?'); if (r) act(() => approveInvoice(inv.id, r), 'Approved with override') }}>Approve anyway</button>
            <button className="small" disabled={busy} onClick={() => { const r = prompt('What are you disputing with the supplier?'); if (r) act(() => disputeInvoice(inv.id, r), 'Marked disputed') }}>Dispute</button>
          </> : null}
          {['approved', 'payment_failed'].includes(inv.status) && canPay ? <>
            <button className="small primary" disabled={busy || inv.approvedBy === user?.id} title={inv.approvedBy === user?.id ? 'You approved it, so someone else pays it' : ''} onClick={() => act(async () => {
              const r = await payInvoice(inv.id, 'bank_transfer')
              if (r.ok) { cue('ok'); toast(`Paid ${formatGBP(inv.totalPence)} (demo)`) } else { cue('error'); toast(`Payment failed: ${r.error}`) }
            })}>{inv.status === 'payment_failed' ? 'Retry payment' : 'Pay by bank transfer'}</button>
            <button className="small" disabled={busy || inv.approvedBy === user?.id} onClick={() => act(async () => {
              const r = await payInvoice(inv.id, 'card')
              if (r.ok) { cue('ok'); toast(`Paid ${formatGBP(inv.totalPence)} by card (demo)`) } else { cue('error'); toast(`Payment failed: ${r.error}`) }
            })}>Pay by card</button>
            <button className="small" disabled={busy || inv.approvedBy === user?.id} onClick={() => {
              const how = prompt('Paid by Direct Debit (type DD) or on account (type A)? Add a reference after a space if you have one.', 'DD')
              if (!how) return
              const [kind, ...ref] = how.trim().split(/\s+/)
              act(() => markPaidOffline(inv.id, /^a/i.test(kind) ? 'on_account' : 'direct_debit', ref.join(' ')), 'Closed as paid. Nothing was paid from the app.')
            }}>Paid by Direct Debit or on account</button>
          </> : null}
          {inv.settledOffline ? <span className="muted small-text">Settled {inv.settledOffline.method === 'direct_debit' ? 'by Direct Debit' : 'on account'}{inv.settledOffline.ref ? ` · ${inv.settledOffline.ref}` : ''}</span> : null}
        </div>
      </div>
    )
  }

  return (
    <div>
      <h1>Finance</h1>
      <div className="kpis">
        <div><small>Outstanding</small><b>{formatGBP(outstanding)}</b></div>
        <div className={overdue.length ? 'bad' : ''}><small>Overdue</small><b>{overdue.length}</b></div>
        <div><small>Paid this month</small><b>{formatGBP(paidMonth)}</b></div>
      </div>
      {!paymentAdapter.live ? <div className="banner">Demo payments: nothing is charged and no money moves. A real provider plugs in behind the same screen once the practice chooses one.</div> : null}

      {canRecord && data.awaitingInvoice.length ? (
        <div className="card stack">
          <b>Record an invoice</b>
          <select value={form.poId} onChange={(e) => {
            const po = data.pos.get(e.target.value)
            setForm({ ...form, poId: e.target.value, net: po ? ((po.subtotalPence + po.deliveryPence) / 100).toFixed(2) : '', vat: po ? (po.vatPence / 100).toFixed(2) : '' })
          }}>
            <option value="">Which order is it for?</option>
            {data.awaitingInvoice.map((p) => <option key={p.id} value={p.id}>{p.ref} · {data.suppliers.get(p.supplierId)?.name} · {formatGBP(p.totalPence)}</option>)}
          </select>
          <div className="row">
            <div style={{ flex: 2, minWidth: 140 }}><label>Invoice number</label><input value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} /></div>
            <div style={{ flex: 1, minWidth: 100 }}><label>Net £</label><input inputMode="decimal" value={form.net} onChange={(e) => setForm({ ...form, net: e.target.value })} /></div>
            <div style={{ flex: 1, minWidth: 100 }}><label>VAT £</label><input inputMode="decimal" value={form.vat} onChange={(e) => setForm({ ...form, vat: e.target.value })} /></div>
            <div style={{ flex: 1, minWidth: 140 }}><label>Due</label><input type="date" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} /></div>
          </div>
          <button className="primary" disabled={busy || !form.poId || !form.number} onClick={() => act(async () => {
            const inv = await recordInvoice(form.poId, { number: form.number, netPence: pounds(form.net), vatPence: pounds(form.vat), issuedAt: new Date().toISOString().slice(0, 10), dueAt: form.due })
            cue(inv.status === 'matched' ? 'ok' : 'warn'); toast(inv.status === 'matched' ? 'Recorded and matched' : 'Recorded: does not match, see notes')
            setForm({ ...form, poId: '', number: '', net: '', vat: '' })
          })}>Record and match</button>
        </div>
      ) : null}

      <h2>Invoices</h2>
      <div className="card">{data.invoices.length ? data.invoices.map((i) => <Row key={i.id} inv={i} />) : <p className="muted">No invoices yet.</p>}</div>

      {extras ? (
        <>
          <h2>Received, not invoiced</h2>
          <div className="card" data-testid="grni">
            {extras.grni.length ? (
              <table className="small-text">
                <thead><tr><th>Order</th><th>Supplier</th><th>Site</th><th>Delivered</th><th className="num">Value (ex VAT)</th></tr></thead>
                <tbody>{extras.grni.map((g) => <tr key={g.poId}><td><Link to={`/po/${g.poId}`}>{g.ref}</Link></td><td>{data.suppliers.get(g.supplierId)?.name}</td><td>{extras.sites.get(g.siteId)?.name}</td><td>{g.receivedAt.slice(0, 10)}</td><td className="num">{formatGBP(g.valuePence)}</td></tr>)}</tbody>
                <tfoot><tr><td colSpan={4} className="num"><b>Total</b></td><td className="num"><b>{formatGBP(extras.grni.reduce((s2, g) => s2 + g.valuePence, 0))}</b></td></tr></tfoot>
              </table>
            ) : <p className="muted">Every delivery has an invoice.</p>}
          </div>

          <h2>Check a supplier statement</h2>
          <div className="card stack">
            <select value={stmt.supplierId} onChange={(e) => { setStmt({ ...stmt, supplierId: e.target.value }); setRecon(undefined) }}>
              <option value="">Which supplier?</option>
              {[...data.suppliers.values()].filter((s2) => data.invoices.some((i) => i.supplierId === s2.id)).map((s2) => <option key={s2.id} value={s2.id}>{s2.name}</option>)}
            </select>
            <textarea rows={5} placeholder={'reference,amount\nNF-INV-1,267.98\nCN-1,-23.94'} value={stmt.text} onChange={(e) => setStmt({ ...stmt, text: e.target.value })} aria-label="Statement CSV" />
            <button className="primary" disabled={!stmt.supplierId || !stmt.text.trim()} onClick={() => {
              const { rows, errors } = parseStatementCsv(stmt.text)
              if (errors.length && !rows.length) { cue('error'); toast(errors[0]); return }
              setRecon(reconcileStatement(rows, extras.invoices.filter((i) => i.supplierId === stmt.supplierId), extras.credits.filter((c) => c.supplierId === stmt.supplierId)))
            }}>Check the statement</button>
            {recon ? (
              <div className="small-text" data-testid="reconciliation">
                <p><b>{recon.matched.length} match</b> · statement {formatGBP(recon.statementTotalPence)} · our books {formatGBP(recon.oursTotalPence)}</p>
                {recon.amountDiffers.map((d) => <div key={d.ref} className="alert warn">{d.ref}: statement says {formatGBP(d.statementPence)}, we have {formatGBP(d.oursPence)}</div>)}
                {recon.notInOurBooks.map((d) => <div key={d.ref} className="alert bad">{d.ref} ({formatGBP(d.amountPence)}) is on the statement but not in the app. Ask the supplier for a copy.</div>)}
                {recon.notOnStatement.map((d) => <div key={d.ref} className="alert warn">{d.ref} ({formatGBP(d.amountPence)}) is in the app but not on the statement.</div>)}
              </div>
            ) : null}
          </div>

          <button onClick={() => {
            const blob = new Blob([extras.csv()], { type: 'text/csv' })
            const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `bills-and-credits-${new Date().toISOString().slice(0, 10)}.csv`; a.click()
            setTimeout(() => URL.revokeObjectURL(a.href), 2000)
          }}>Export bills and credit notes (CSV, cost centre per site)</button>
        </>
      ) : null}

      <h2>Payments ledger</h2>
      <div className="card">
        <table className="small-text">
          <thead><tr><th>When</th><th>Invoice</th><th>Supplier</th><th className="num">Amount</th><th>Method</th><th>Status</th><th>By</th><th>Ref</th></tr></thead>
          <tbody>{data.payments.map((p) => {
            const inv = data.invoices.find((i) => i.id === p.invoiceId)
            return <tr key={p.id}><td>{new Date(p.at).toLocaleString('en-GB')}</td><td>{inv?.number}</td><td>{inv ? data.suppliers.get(inv.supplierId)?.name : ''}</td><td className="num">{formatGBP(p.amountPence)}</td><td>{p.method === 'card' ? 'Card' : 'Bank'}</td><td><span className={`pill ${p.status === 'succeeded' ? 'ok' : p.status === 'failed' ? 'bad' : 'info'}`}>{p.status}</span>{p.error ? ` ${p.error}` : ''}</td><td>{who(p.by)}</td><td className="muted">{p.providerRef}</td></tr>
          })}</tbody>
        </table>
        {!data.payments.length ? <p className="muted">No payments yet.</p> : null}
      </div>
    </div>
  )
}
