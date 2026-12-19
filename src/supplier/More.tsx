// Supplier "More": returns to authorise, credit notes, and who is signed in.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { authoriseReturn, listTeam, portalUser, rejectReturn, setTeamRole, submitCreditNote, type SupplierReturnView } from '../lib/supplierPortal'
import { canSupplier, SUPPLIER_ROLE_LABEL, SUPPLIER_ROLES } from '../lib/permissions'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'
import { Empty, Title } from '../simple/kit'
import { niceDay, useReturns } from './shared'
import type { SupplierRole } from '../lib/types'

export function SupplierMore() {
  const me = useLiveQuery(() => portalUser(), [])
  const returns = useReturns()
  const role = me?.role as SupplierRole | undefined
  const toast = useToast()
  const team = useLiveQuery(async () => { try { return await listTeam() } catch { return undefined } }, [me?.id])
  // v8: each role sees only the jobs it can do.
  const open = role && canSupplier(role, 'authorise_return') ? (returns ?? []).filter((r) => r.status === 'requested') : []
  const toCredit = role && canSupplier(role, 'submit_credit_note') ? (returns ?? []).filter((r) => r.status === 'authorised' || r.status === 'collected') : []
  const showReturns = !!role && canSupplier(role, 'authorise_return')
  return (
    <div className="screen">
      <Title>More</Title>
      {showReturns ? (
        <>
          <h2 className="s-h2">Returns to authorise</h2>
          {open.length ? <div className="s-list">{open.map((r) => <ReturnCard key={r.id} r={r} />)}</div> : <Empty icon="check" title="No returns waiting" />}
        </>
      ) : null}
      {toCredit.length ? (
        <>
          <h2 className="s-h2">Credit notes to send</h2>
          <div className="s-list">{toCredit.map((r) => <CreditCard key={r.id} r={r} />)}</div>
        </>
      ) : null}
      <h2 className="s-h2">You</h2>
      <div className="s-card">
        <b>{me?.name.split(' (')[0]}</b>
        <p className="muted">{me?.orgName} · {me ? SUPPLIER_ROLE_LABEL[me.role as SupplierRole] : ''}</p>
      </div>
      {team ? (
        <>
          <h2 className="s-h2">Your team</h2>
          <div className="s-card" data-testid="supplier-team">
            {team.map((m) => (
              <label key={m.id}>{m.name.split(' (')[0]}{m.you ? ' (you)' : ''}
                <select value={m.role} onChange={async (e) => { try { await setTeamRole(m.id, e.target.value as SupplierRole); cue('ok'); toast('Role changed') } catch (err) { cue('error'); toast((err as Error).message) } }}>
                  {SUPPLIER_ROLES.map((r) => <option key={r} value={r}>{SUPPLIER_ROLE_LABEL[r]}</option>)}
                </select>
              </label>
            ))}
            <p className="muted small-text">Order desk accepts and amends orders. Warehouse packs, ships and tracks, without seeing prices. Billing sends invoices and credit notes.</p>
          </div>
        </>
      ) : null}
      <p className="s-note">Demo: in real use each supplier signs in to their own portal with their own account. Nothing here is emailed or charged.</p>
    </div>
  )
}

function ReturnCard({ r }: { r: SupplierReturnView }) {
  const toast = useToast()
  const [rma, setRma] = useState('')
  const [no, setNo] = useState<string>()
  async function run(fn: () => Promise<unknown>, ok: string) {
    try { await fn(); cue('ok'); toast(ok) } catch (e) { cue('error'); toast((e as Error).message) }
  }
  return (
    <div className="s-card" data-testid="supplier-return">
      <b>{r.poRef} · asked {niceDay(r.requestedAt.slice(0, 10))}</b>
      <ul className="small-text">{r.lines.map((l, i) => <li key={i}>{l.units} × {l.name.replace(/ \(demo\)$/, '')}: {l.reason}</li>)}</ul>
      {no === undefined ? (
        <>
          <label>Your returns number<input value={rma} onChange={(e) => setRma(e.target.value)} autoCapitalize="characters" /></label>
          <button className="xl primary block" disabled={!rma.trim()} onClick={() => run(() => authoriseReturn(r.id, rma), 'Return agreed. The practice packs it for collection.')}>Authorise</button>
          <button className="link-btn" onClick={() => setNo('')}>Say no</button>
        </>
      ) : (
        <>
          <label>Why not? (the practice sees this)<input value={no} onChange={(e) => setNo(e.target.value)} /></label>
          <button className="xl block" disabled={!no.trim()} onClick={() => run(() => rejectReturn(r.id, no), 'The practice has been told')}>Send</button>
          <button className="link-btn" onClick={() => setNo(undefined)}>Never mind</button>
        </>
      )}
    </div>
  )
}

function CreditCard({ r }: { r: SupplierReturnView }) {
  const toast = useToast()
  const [number, setNumber] = useState('')
  const [net, setNet] = useState('')
  const pence = Math.round(Number(net) * 100) || 0
  return (
    <div className="s-card">
      <b>{r.poRef} · return {r.rmaRef}</b>
      <label>Credit note number<input value={number} onChange={(e) => setNumber(e.target.value)} autoCapitalize="characters" /></label>
      <label>Amount before VAT (£)<input inputMode="decimal" value={net} onChange={(e) => setNet(e.target.value.replace(/[^\d.]/g, ''))} /></label>
      <button className="xl primary block" disabled={!number.trim() || !pence} onClick={async () => {
        try { await submitCreditNote({ poId: r.poId, returnId: r.id, number: number.trim(), netPence: pence, vatPence: Math.round(pence * 0.2) }); cue('ok'); toast('Credit note sent') }
        catch (e) { cue('error'); toast((e as Error).message) }
      }}>Send credit note</button>
    </div>
  )
}
