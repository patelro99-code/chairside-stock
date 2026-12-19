import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { getSettings, saveSettings } from '../lib/repo'
import { verifyChain } from '../lib/hash'
import { emailAdapter, paymentAdapter } from '../lib/integrations'
import type { Settings as S } from '../lib/types'
import { seedDemo } from '../lib/seed'
import { lastSynced, pendingCount, syncNow } from '../lib/sync'
import { SyncCard } from '../components/SyncCard'
import { supabase } from '../lib/supabase'
import { signOutAndWipe, UnsentWorkError } from '../lib/device'
import { ROLE_LABEL } from '../lib/permissions'
import { useCan, useToast, useUser } from '../components/ui'
import { SetupSettings } from '../simple/SetupSettings'
import { ChairsideSettings } from '../simple/Kits'

export function Audit() {
  const allowed = useCan('view_audit')
  const rows = useLiveQuery(async () => {
    const [a, users] = await Promise.all([db.audit.orderBy('at').reverse().limit(300).toArray(), db.users.toArray()])
    return a.map((x) => ({ ...x, who: users.find((u) => u.id === x.userId)?.name ?? x.userId }))
  }, [])
  if (!allowed) return <div className="banner">Only practice managers and owners can view the audit log.</div>
  return (
    <div>
      <h1>Audit log</h1>
      <p className="muted">Every change, who made it and when. Entries are hash-chained: each one seals the one before, so editing or deleting any past entry shows up here.</p>
      <ChainCheck />
      <div className="card"><table>
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Detail</th></tr></thead>
        <tbody>{(rows ?? []).map((r) => (
          <tr key={r.id}><td style={{ whiteSpace: 'nowrap' }}>{new Date(r.at).toLocaleString('en-GB')}</td><td>{r.who}</td><td>{r.action.replace(/_/g, ' ')} <span className="muted">{r.entity}</span></td><td className="muted">{r.detail}</td></tr>
        ))}</tbody>
      </table>{!rows?.length ? <p className="muted">Nothing yet.</p> : null}</div>
    </div>
  )
}

function ChainCheck() {
  const broken = useLiveQuery(async () => verifyChain(await db.audit.toArray()), [])
  if (broken === undefined) return null
  return broken === null
    ? <div className="alert ok">✓ Audit chain intact on this device.</div>
    : <div className="alert bad">Audit chain broken at entry {broken}: the log has been altered.</div>
}

const pounds = (p: number) => (p / 100).toFixed(0)

function WorkflowSettings() {
  const toast = useToast()
  const canEdit = useCan('edit_settings')
  const s = useLiveQuery(() => getSettings(), [])
  const conflicts = useLiveQuery(() => db.conflicts.toArray(), [])
  if (!s) return null
  const field = (k: keyof S, labelText: string, money = true) => (
    <div style={{ flex: 1, minWidth: 150 }}>
      <label>{labelText}</label>
      <input inputMode="numeric" disabled={!canEdit} defaultValue={money ? pounds(s[k] as number) : String(s[k])}
        onBlur={async (e) => { const v = Number(e.target.value.replace(/[^\d.]/g, '')); if (!Number.isFinite(v)) return; await saveSettings({ [k]: money ? Math.round(v * 100) : Math.round(v) } as Partial<S>); toast('Saved') }} />
    </div>
  )
  return (
    <>
      <div className="card stack">
        <b>Ordering and payment rules</b>
        <div className="row">
          {field('autoApproveUnderPence', 'Approve orders automatically up to £ (on-contract suppliers)')}
          {field('ownerApprovalOverPence', 'Owner must approve orders over £')}
          {field('ownerPaymentOverPence', 'Owner must pay invoices over £')}
        </div>
        <div className="row">
          {field('defaultMin', 'Running low below (units)', false)}
          {field('defaultMax', 'Default top-up level (units)', false)}
          {field('matchTolerancePence', 'Invoice match tolerance £')}
        </div>
        {!canEdit ? <p className="muted small-text">Only the practice manager or owner can change these.</p> : null}
      </div>
      <div className="card stack">
        <b>Email and payments</b>
        <p className="small-text">Email: {emailAdapter.name}. Payments: {paymentAdapter.name}. A real mail provider and payment provider plug in behind these, from a server function that holds the keys.</p>
        {canEdit ? <div className="row">
          <button className="small" onClick={async () => { await saveSettings({ simulateEmailFailure: true }); toast('The next order email will fail') }}>Make the next order email fail</button>
          <button className="small" onClick={async () => { await saveSettings({ simulatePaymentFailure: true }); toast('The next payment will fail') }}>Make the next payment fail</button>
        </div> : null}
      </div>
      <div className="card stack">
        <b>Sync clashes</b>
        {conflicts?.filter((c) => !c.resolved).length ? conflicts.filter((c) => !c.resolved).map((c) => (
          <div key={c.id} className="line"><div className="name"><b>{c.entity.replace(/_/g, ' ')}</b><small className="muted">{c.summary}</small></div>
            <button className="small" onClick={() => db.conflicts.put({ ...c, resolved: true })}>Sorted</button></div>
        )) : <p className="muted small-text">None. When two phones change the same request or order while offline, it shows here for someone to check.</p>}
      </div>
    </>
  )
}

export function Settings() {
  const toast = useToast()
  const user = useUser()
  const users = useLiveQuery(() => db.users.toArray(), [])
  const pending = useLiveQuery(() => pendingCount(), [])
  const synced = useLiveQuery(() => lastSynced(), [])
  const [busy, setBusy] = useState(false)
  const canDiscard = useCan('discard_sync')
  return (
    <div>
      <h1>Settings</h1>
      <SyncCard />
      <div className="card stack">
        <b>Data and sync</b>
        <p>Last synced: {synced ? new Date(synced).toLocaleString('en-GB') : supabase ? 'not yet on this phone' : 'never (demo mode, no cloud yet)'}</p>
        {supabase ? <p>Cloud sync is on (UK region). {pending} changes waiting to sync.</p>
          : <p><span className="pill warn">Demo mode</span> Data is stored on this device only. {pending} changes are queued and will sync once the practice's cloud database is switched on.</p>}
        <div className="row">
          <button className="small" disabled={busy || !supabase} onClick={async () => { setBusy(true); try { const r = await syncNow(supabase); toast(`Pushed ${r.pushed}, pulled ${r.pulled}`) } catch (e) { toast((e as Error).message) } finally { setBusy(false) } }}>Sync now</button>
          <button className="small danger" onClick={async () => { if (confirm('Reset all demo data on this device?')) { await seedDemo(true); toast('Demo data reset') } }}>Reset demo data</button>
        </div>
      </div>
      <div className="card stack" data-testid="sign-out-card">
        <b>Shared device</b>
        <p className="muted">Signing out clears everything this app stored on this device: stock, prices, orders and implant records. Use it before handing a tablet on.{supabase ? '' : ' In demo mode the demo data comes back when the app reopens.'}</p>
        <button className="small danger" disabled={busy} onClick={async () => {
          if (!confirm('Sign out and clear this device?')) return
          setBusy(true)
          try {
            try { await signOutAndWipe({ cloud: !!supabase }) }
            catch (e) {
              if (!(e instanceof UnsentWorkError) || !canDiscard || !confirm(`${e.message}\n\nClear the device anyway and lose them?`)) throw e
              await signOutAndWipe({ cloud: true, discardUnsent: true })
            }
            await supabase?.auth.signOut()
            location.reload()
          } catch (e) { toast((e as Error).message); setBusy(false) }
        }}>Sign out and clear this device</button>
      </div>
      <WorkflowSettings />
      <SetupSettings />
      <ChairsideSettings />
      <div className="card stack">
        <b>Demo users</b>
        <p className="muted">Switch role from the bar at the top to see what each role can do. Signed in as {user?.name} ({user ? ROLE_LABEL[user.role] : ''}).</p>
        <table><tbody>{(users ?? []).map((u) => <tr key={u.id}><td>{u.name}</td><td className="muted">{ROLE_LABEL[u.role]}</td></tr>)}</tbody></table>
      </div>
      <div className="card stack">
        <b>Privacy</b>
        <p className="muted" style={{ fontSize: '0.9rem' }}>Chairside Stock stores stock, supplier and price data. Implant records hold a pseudonymised case reference, never a patient's name, date of birth or NHS number. Appointment data, when connected, is limited to date, site and treatment type. Cloud data is hosted in the UK and encrypted in transit and at rest. See the privacy notice and DPIA in the project documents.</p>
      </div>
      <p className="muted" style={{ fontSize: '0.8rem' }}>Chairside Stock MVP · demo build · all names, prices and barcodes in the demo are invented.</p>
    </div>
  )
}
