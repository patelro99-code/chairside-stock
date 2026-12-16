// v6 (C2): where catalogue data comes from. Every file, feed and image licence has a source recorded here: who owns
// the data, how permission was given, what it may be used for, attribution and end date. Only owners approve.
// Real suppliers' and public registries' sources say "Waiting for Rohit": nothing in this build approves them.

import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { approveDataSource, createDataSource } from '../lib/catalogueRepo'
import { useCan, useToast } from '../components/ui'
import { Title } from '../simple/kit'
import { ActionBar, BottomSheet, Card } from '../ui/kit'
import { SOURCE_STATUS_WORD } from './ImportWizard'
import { cue } from '../lib/feedback'
import type { DataSource } from '../lib/types'

const GROUPS: { title: string; test: (s: DataSource) => boolean }[] = [
  { title: 'Waiting for Rohit', test: (s) => s.status === 'waiting_for_rohit' },
  { title: 'Waiting for approval', test: (s) => s.status === 'waiting_approval' },
  { title: 'Approved', test: (s) => s.status === 'approved' },
  { title: 'Withdrawn or ended', test: (s) => s.status === 'withdrawn' || s.status === 'expired' },
]

export function DataSourcesPage() {
  const toast = useToast()
  const canSee = useCan('edit_catalogue')
  const canApprove = useCan('approve_source')
  const [adding, setAdding] = useState(false)
  const [form, setForm] = useState({ name: '', owner: '', permission: '', uses: '' })
  const sources = useLiveQuery(() => db.dataSources.toArray(), [])
  if (!canSee) return <div className="screen"><Title back="/catalogue">Data sources</Title><p className="s-note">Managers and owners see where catalogue data comes from.</p></div>
  if (!sources) return null

  async function approve(id: string) {
    try { await approveDataSource(id); cue('ok'); toast('Approved') } catch (e) { cue('error'); toast((e as Error).message) }
  }
  async function add() {
    try {
      await createDataSource({ kind: 'supplier_file', name: form.name.trim(), owner: form.owner.trim(), permission: form.permission.trim(), permittedUses: form.uses.split(',').map((x) => x.trim()).filter(Boolean) })
      cue('ok'); toast('Recorded. It waits for an owner to approve it.'); setAdding(false); setForm({ name: '', owner: '', permission: '', uses: '' })
    } catch (e) { cue('error'); toast((e as Error).message) }
  }

  return (
    <div className="screen has-action" data-testid="data-sources">
      <Title back="/catalogue" sub="Nothing from a source is used until it is approved">Data sources</Title>
      {GROUPS.map((g) => {
        const list = sources.filter(g.test).sort((a, b) => a.name.localeCompare(b.name))
        if (!list.length) return null
        return (
          <section key={g.title}>
            <h2 className="s-h2">{g.title} <span className="count">{list.length}</span></h2>
            <div className="s-list">
              {list.map((s) => (
                <Card key={s.id} tone={s.status === 'approved' ? 'go' : s.status === 'withdrawn' || s.status === 'expired' ? undefined : 'wait'} title={s.name}
                  sub={[SOURCE_STATUS_WORD[s.status], s.permission || 'No permission recorded', s.permittedUses.length ? `Uses: ${s.permittedUses.join(', ')}` : undefined, s.attribution, s.expiresAt ? `Ends ${s.expiresAt.slice(0, 10)}` : undefined].filter(Boolean).join(' · ')}
                  right={canApprove && s.status === 'waiting_approval' ? <button type="button" className="small" onClick={() => approve(s.id)}>Approve</button> : undefined}>
                  {s.notes ? <p className="s-note left">{s.notes}</p> : null}
                </Card>
              ))}
            </div>
          </section>
        )
      })}
      {!canApprove ? <p className="s-note">Only an owner can approve a source.</p> : null}
      <ActionBar label="Record a new source" onClick={() => setAdding(true)} />
      <BottomSheet open={adding} onClose={() => setAdding(false)} title="Record a source" footer={<ActionBar inline label="Save, waiting for approval" disabled={!form.name.trim() || !form.owner.trim()} onClick={add} />}>
        <label className="field">Name<input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Northfield price file, January" /></label>
        <label className="field">Who owns the data<input value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} /></label>
        <label className="field">How permission was given<input value={form.permission} onChange={(e) => setForm({ ...form, permission: e.target.value })} placeholder="e.g. Email from account manager, 3 Jan" /></label>
        <label className="field">What it may be used for (commas)<input value={form.uses} onChange={(e) => setForm({ ...form, uses: e.target.value })} placeholder="Load into our stock software" /></label>
      </BottomSheet>
    </div>
  )
}
