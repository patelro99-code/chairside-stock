// Sync confidence: a change that has failed to send for over 10 minutes is shown in plain words with Retry.
// A manager may discard it only when it isn't part of the practice's records (stock, history, payments, orders).

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { stuckRow, syncNow } from '../lib/sync'
import { discardOutboxRow } from '../lib/repo'
import { supabase } from '../lib/supabase'
import { can } from '../lib/permissions'
import { useTick } from './workflow'
import { useToast, useUser } from './ui'

export function SyncCard() {
  useTick(60000)
  const toast = useToast()
  const user = useUser()
  const stuck = useLiveQuery(() => stuckRow(), [])
  const [recount, setRecount] = useState<string>()
  if (recount) return <div className="s-problem" role="alert"><div><b>Discarded. Please recount.</b><div>{recount} was thrown away, so count that shelf again to put the numbers right.</div><button className="link-btn" onClick={() => setRecount(undefined)}>OK</button></div></div>
  if (!stuck) return null
  return (
    <div className="s-problem" role="alert" data-testid="sync-stuck">
      <div style={{ flex: 1 }}>
        <b>{stuck.what} hasn't reached the cloud for {stuck.minutes} minutes.</b>
        <div>{stuck.entry.lastError ? `The last try said: ${stuck.entry.lastError}. ` : ''}{stuck.waitingBehind ? `${stuck.waitingBehind} later change${stuck.waitingBehind === 1 ? ' is' : 's are'} waiting behind it, in order. ` : ''}Nothing is lost: it is saved on this phone.</div>
        <button className="xl primary block" style={{ marginTop: 12 }} onClick={async () => {
          if (!supabase) { toast('Demo mode: there is no cloud to send to yet'); return }
          const r = await syncNow(supabase); toast(r.failed ? 'Still not going through. We will keep trying.' : 'Sent')
        }}>Retry</button>
        {user && can(user.role, 'discard_sync') && !stuck.ledger ? (
          <button className="link-btn" onClick={async () => {
            if (!confirm(`Throw away "${stuck.what}"? It will not reach the cloud.`)) return
            try { const r = await discardOutboxRow(stuck.entry.seq!); setRecount(r.what) } catch (e) { toast((e as Error).message) }
          }}>Discard this change</button>
        ) : null}
      </div>
    </div>
  )
}
