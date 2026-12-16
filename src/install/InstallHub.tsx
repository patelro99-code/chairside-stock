// v4 milestone 4: install day. The room list with progress (each person's rooms first), the before-the-day checklist,
// pre-printed labels, and scanning an unassigned label to create a place in one step.
// Used by Chairside Stock installers (assisted) and by practice staff (self-install). Data only via installPortal.ts.

import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import QRCode from 'qrcode'
import { installView, whoAmI } from '../lib/installPortal'
import { addPlace, assignRoom, bindLabel, issueLabels, nextName, setChecklist, setInstallStatus, startInstall } from '../lib/install'
import { resolveScan } from '../lib/lookup'
import { locationQrPayload } from '../lib/gs1'
import { cue } from '../lib/feedback'
import { Scanner } from '../components/Scanner'
import { useToast } from '../components/ui'
import { Empty, Icon, Title, Todo } from '../simple/kit'
import type { InstallChecklist, Location } from '../lib/types'

const CHECKS: { key: keyof InstallChecklist; title: string; sub: string }[] = [
  { key: 'access', title: 'Access granted', sub: 'The practice manager has given the install team access for the day' },
  { key: 'dpa', title: 'Data processing agreement in place', sub: 'Signed before any photo is taken' },
  { key: 'paperwork', title: 'Patient paperwork out of cupboards', sub: 'No notes, forms or labels with patient details where photos will be taken' },
  { key: 'labels', title: 'Label sheets printed', sub: 'One label per cupboard, shelf and drawer, plus spares' },
  { key: 'wifi', title: 'Wi-Fi checked, or offline noted', sub: 'Photos wait on the phone and upload when there is signal' },
]

const placeName = (locs: Location[], id: string) => {
  const byId = new Map(locs.map((l) => [l.id, l]))
  const parts: string[] = []
  let cur = byId.get(id)
  while (cur && cur.kind !== 'site' && cur.kind !== 'practice') { parts.unshift(cur.name); cur = cur.parentId ? byId.get(cur.parentId) : undefined }
  return parts.join(', ')
}

export function InstallHub() {
  const toast = useToast()
  const nav = useNavigate()
  const me = useLiveQuery(() => whoAmI(), [])
  const v = useLiveQuery(async () => (await installView().catch(() => undefined)) ?? null, [])
  const [scan, setScan] = useState(false)
  const [bind, setBind] = useState<string>()
  if (v === undefined || !me) return null
  const boss = me.role === 'manager' || me.role === 'owner'
  if (!v) {
    return (
      <div className="screen">
        <Title back="/">Install</Title>
        <Empty icon="box" title="No install booked">{boss ? 'Book an install day, or photograph the cupboards yourselves. Confirmed counts simply become new counts.' : 'Your access to this practice has ended, or no install is planned.'}</Empty>
        {boss ? <>
          <button className="xl primary block" onClick={async () => { await startInstall('assisted'); cue('ok') }}>Book an install day</button>
          <button className="xl block" onClick={async () => { await startInstall('self'); cue('ok') }}>Do it ourselves with the camera</button>
        </> : null}
      </div>
    )
  }
  const { session } = v
  const checksDone = CHECKS.filter((c) => session.checklist[c.key]).length
  async function onScan(code: string) {
    const r = await resolveScan(code)
    if (r.kind === 'unassigned_label') { cue('ok'); setScan(false); setBind(r.code); return }
    if (r.kind === 'location') { cue('ok'); setScan(false); nav(`/install/capture/${r.location.id}`); return }
    cue('warn'); toast('That is not a cupboard, shelf or drawer label')
  }
  return (
    <div className="screen">
      <Title back="/" sub={`${v.site.name} · ${session.mode === 'assisted' ? 'install day with our team' : 'doing it yourselves'} · ${session.status}`}>Install</Title>
      {bind ? <BindSheet code={bind} sessionId={session.id} locations={v.locations} siteId={session.siteId} onDone={(id) => { setBind(undefined); if (id) nav(`/install/capture/${id}`) }} /> : null}
      {scan ? (
        <div className="stack">
          <Scanner autoStart compact hint="Scan the label on the cupboard, shelf or drawer" onScan={onScan} />
          <button className="xl block" onClick={() => setScan(false)}>Close the camera</button>
        </div>
      ) : (
        <button className="xl primary block hero-btn" onClick={() => setScan(true)}><Icon name="scan" size={30} /> Scan a label</button>
      )}
      <h2 className="s-h2">Rooms</h2>
      {v.rooms.length ? (
        <div className="s-list">
          {v.rooms.map((r) => (
            <Todo key={r.room.id} to={`/install/room/${r.room.id}`} icon="home" title={`${r.room.name}: ${r.done} of ${r.cupboards} cupboard${r.cupboards === 1 ? '' : 's'} done`}
              sub={r.assignee ? `${r.mine ? 'Yours' : v.people.find((p) => p.id === r.assignee)?.name.split(' (')[0] ?? 'Assigned'}` : 'Not assigned yet'} tone={r.mine ? 'urgent' : undefined} />
          ))}
        </div>
      ) : <Empty icon="home" title="No rooms yet">Add each room, then scan a label on each cupboard.</Empty>}
      <button className="xl block" onClick={async () => { const room = await addPlace(session.id, session.siteId, 'room', prompt('Room name?', `Surgery ${v.rooms.length + 1}`) ?? undefined); cue('ok'); toast(`Added ${room.name}`) }}>Add a room</button>
      <h2 className="s-h2">Before the day ({checksDone} of {CHECKS.length})</h2>
      {CHECKS.map((c) => (
        <button key={c.key} type="button" className={`switch-row${session.checklist[c.key] ? ' on' : ''}`} aria-pressed={session.checklist[c.key]}
          onClick={() => setChecklist(session.id, { [c.key]: !session.checklist[c.key] })}>
          <span><b>{c.title}</b><small>{c.sub}</small></span><span className="switch" aria-hidden="true"><span /></span>
        </button>
      ))}
      <div className="s-list" style={{ marginTop: 14 }}>
        <Todo to="/install/labels" icon="label" title="Print labels" sub={`${session.labels.length} printed so far`} />
        <Todo to="/levels/start" icon="low" title="Set levels" sub="Cupboard by cupboard" />
        <Todo to="/install/report" icon="list" title="Install report" sub="What was found, and opening stock" />
      </div>
      {boss && session.status === 'reviewing' ? <button className="xl block" onClick={async () => { await setInstallStatus(session.id, 'complete'); cue('ok'); toast('Install complete. You are live.') }}>Finish the install</button> : null}
      {session.status === 'capturing' ? <button className="link-btn block" onClick={() => setInstallStatus(session.id, 'reviewing')}>All photos taken: move to reviewing</button> : null}
    </div>
  )
}

/** Scanned an unassigned label: say what it is on, and the place is created and named in one step. */
function BindSheet({ code, sessionId, locations, siteId, onDone }: { code: string; sessionId: string; locations: Location[]; siteId: string; onDone: (id?: string) => void }) {
  const toast = useToast()
  const [kind, setKind] = useState<'cupboard' | 'shelf' | 'drawer'>('cupboard')
  const parents = locations.filter((l) => (kind === 'cupboard' ? l.kind === 'room' && l.parentId === siteId : l.kind === 'cupboard'))
  const [parentId, setParentId] = useState<string>()
  const parent = parents.find((p) => p.id === parentId) ?? parents[0]
  const name = parent ? nextName(locations, parent.id, kind) : ''
  return (
    <div className="sheet-backdrop" role="dialog" aria-modal="true" aria-label="New label">
      <div className="sheet">
        <h2>What is this label on?</h2>
        <div className="row" style={{ gap: 8, margin: '8px 0 12px' }}>
          {(['cupboard', 'shelf', 'drawer'] as const).map((k) => <button key={k} className={kind === k ? 'primary' : ''} onClick={() => { setKind(k); setParentId(undefined) }}>{k[0].toUpperCase() + k.slice(1)}</button>)}
        </div>
        <label>{kind === 'cupboard' ? 'In which room?' : 'In which cupboard?'}</label>
        <select className="xl-input" value={parent?.id ?? ''} onChange={(e) => setParentId(e.target.value)}>
          {parents.map((p) => <option key={p.id} value={p.id}>{placeName(locations, p.id)}</option>)}
        </select>
        {parent ? <p style={{ fontSize: '1.1rem' }}>This will be <b>{placeName(locations, parent.id)}, {name}</b></p> : <p className="muted">Add a room first.</p>}
        <button className="xl primary block" disabled={!parent} onClick={async () => {
          try { const loc = await bindLabel(sessionId, code, parent!.id, kind); cue('ok'); toast(`Label set: ${loc.name}`); onDone(loc.id) } catch (e) { cue('error'); toast((e as Error).message); onDone() }
        }}>Save</button>
        <button className="link-btn block" onClick={() => onDone()}>Cancel</button>
      </div>
    </div>
  )
}

/** One room: its cupboards with their shelves and drawers, each to photograph or review. Who has the room. */
export function InstallRoom() {
  const { id } = useParams()
  const toast = useToast()
  const v = useLiveQuery(async () => (await installView().catch(() => undefined)) ?? null, [])
  if (!v || !id) return null
  const room = v.locations.find((l) => l.id === id)
  if (!room) return <div className="screen"><Title back="/install">Room</Title></div>
  const cups = v.locations.filter((l) => l.parentId === room.id).sort((a, b) => a.name.localeCompare(b.name))
  const status = (l: Location) => v.confirmed.includes(l.id) ? 'Confirmed' : v.draftCounts[l.id] ? `${v.draftCounts[l.id]} to check` : v.photoCounts[l.id] ? `${v.photoCounts[l.id]} photo${v.photoCounts[l.id] === 1 ? '' : 's'}` : 'Not photographed'
  return (
    <div className="screen">
      <Title back="/install" sub={`${cups.length} cupboard${cups.length === 1 ? '' : 's'}`}>{room.name}</Title>
      <label>Who is doing this room?</label>
      <select className="xl-input" value={v.session.assignments[room.id] ?? ''} onChange={async (e) => { await assignRoom(v.session.id, room.id, e.target.value); toast('Assigned') }}>
        <option value="">Nobody yet</option>
        {v.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      {cups.map((c) => {
        const kids = v.locations.filter((l) => l.parentId === c.id).sort((a, b) => a.name.localeCompare(b.name))
        const lock = v.session.locks[c.id]
        return (
          <div key={c.id} className="s-card" style={{ marginTop: 14 }}>
            <b style={{ fontSize: '1.1rem' }}>{c.name}</b>{lock ? <span className="pill" style={{ marginLeft: 8 }}>{v.people.find((p) => p.id === lock.by)?.name.split(' (')[0]} has it</span> : null}
            <div className="s-list" style={{ marginTop: 8 }}>
              <Todo to={`/install/capture/${c.id}`} icon="scan" title="Photograph this cupboard" sub={status(c)} />
              {kids.map((k) => <Todo key={k.id} to={v.draftCounts[k.id] ? `/install/review/${k.id}` : `/install/capture/${k.id}`} icon={k.kind === 'drawer' ? 'box' : 'list'} title={k.name} sub={status(k)} />)}
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="small" onClick={() => addPlace(v.session.id, c.id, 'shelf')}>+ shelf</button>
              <button className="small" onClick={() => addPlace(v.session.id, c.id, 'drawer')}>+ drawer</button>
            </div>
          </div>
        )
      })}
      <button className="xl block" style={{ marginTop: 14 }} onClick={() => addPlace(v.session.id, room.id, 'cupboard')}>Add a cupboard</button>
    </div>
  )
}

/** A printable sheet of unassigned labels (CSLOC: plus a 6-character code), drawn like the shelf labels. */
export function InstallLabels() {
  const v = useLiveQuery(async () => (await installView().catch(() => undefined)) ?? null, [])
  const [imgs, setImgs] = useState<Record<string, string>>({})
  const codes = v?.session.labels ?? []
  useEffect(() => {
    let live = true
    Promise.all(codes.map(async (c) => [c, await QRCode.toDataURL(locationQrPayload(c), { margin: 1, width: 240 })] as const)).then((p) => live && setImgs(Object.fromEntries(p)))
    return () => { live = false }
  }, [codes.join()])
  if (!v) return null
  return (
    <div>
      <div className="noprint screen" style={{ paddingBottom: 0 }}>
        <Title back="/install" sub="Stick one on each cupboard door, shelf edge and drawer front. Scanning it names the place.">Install labels</Title>
        <button className="xl primary block" onClick={() => issueLabels(v.session.id, 24)}>Make 24 new labels</button>
        {codes.length ? <button className="xl block" onClick={() => window.print()}>Print {codes.length} labels</button> : null}
      </div>
      <div className="labels">
        {codes.map((c) => (
          <div className="label" key={c}>
            {imgs[c] ? <img src={imgs[c]} alt={c} /> : null}
            <div><b>Chairside Stock</b></div>
            <div className="muted">{c}</div>
          </div>
        ))}
      </div>
      <p className="noprint s-note">Labels already used show the place's name when scanned. <Link to="/install">Back to the install</Link></p>
    </div>
  )
}
