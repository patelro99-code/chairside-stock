// "Changes to check": one supplier change at a time, one decision, two buttons.

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { changesFor, type ChangeToCheck } from '../lib/changes'
import { respondToChanges } from '../lib/purchasing'
import { cue } from '../lib/feedback'
import { useToast, useUser } from './ui'

export function useChanges(opts: { clinicalOnly?: boolean; poId?: string } = {}) {
  const user = useUser()
  return useLiveQuery(async () => {
    const all = await changesFor(user, { clinicalOnly: opts.clinicalOnly })
    return opts.poId ? all.filter((c) => c.po.id === opts.poId) : all
  }, [user?.id, opts.clinicalOnly, opts.poId])
}

export function ChangesCard({ changes, title = 'Changes to check' }: { changes?: ChangeToCheck[]; title?: string }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  if (!changes?.length) return null
  const c = changes[0]
  async function decide(accept: boolean) {
    setBusy(true)
    try {
      const next = await respondToChanges(c.po.id, [{ amendmentId: c.amendment.id, accept }], c.po.version)
      cue('ok')
      const still = (next.amendments ?? []).some((a) => a.status === 'pending')
      toast(accept ? (still ? 'Accepted. Waiting for one more sign-off.' : 'Accepted. The supplier can send it now.') : 'Kept as ordered. The supplier has been told.')
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }
  return (
    <div className="s-card alarm changes" data-testid="changes-card">
      <div className="alarm-head"><b>{title}</b>{changes.length > 1 ? <span className="muted"> · 1 of {changes.length}</span> : null}</div>
      <p className="change-line">{c.sentence}</p>
      <p className="muted">{c.po.ref}: “{c.reason}”{c.clinical ? ' · You sign this off as the clinician.' : ''}</p>
      <button className="xl primary block" disabled={busy} onClick={() => decide(true)}>Accept</button>
      <button className="xl block" disabled={busy} onClick={() => decide(false)}>Keep original</button>
      <Link className="link-btn" to={`/po/${c.po.id}`}>Open the order</Link>
    </div>
  )
}
