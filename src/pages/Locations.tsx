import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import QRCode from 'qrcode'
import { db, uid } from '../lib/db'
import { locationQrPayload } from '../lib/gs1'
import { PRACTICE_ID, upsertLocation } from '../lib/repo'
import { descendants } from '../lib/stock'
import { locationPath, useCan, useToast } from '../components/ui'
import type { Location } from '../lib/types'

const CHILD: Record<Location['kind'], Location['kind'] | undefined> = { practice: 'site', site: 'room', room: 'cupboard', cupboard: 'shelf', shelf: undefined }

export function Locations() {
  const canEdit = useCan('edit_locations')
  const toast = useToast()
  const locations = useLiveQuery(() => db.locations.toArray(), [])
  const [printRoot, setPrintRoot] = useState<string>()
  if (!locations) return null
  const root = locations.find((l) => l.kind === 'practice')!

  async function add(parent: Location) {
    const kind = CHILD[parent.kind]!
    const name = prompt(`Name of new ${kind}?`)
    if (!name) return
    const siblings = locations!.filter((l) => l.parentId === parent.id).length
    const code = `${parent.code}-${kind === 'shelf' ? 'SH' : kind === 'cupboard' ? 'C' : ''}${kind === 'room' || kind === 'site' ? name.replace(/\W/g, '').slice(0, 5).toUpperCase() : siblings + 1}`
    await upsertLocation({ id: uid(), practiceId: PRACTICE_ID, parentId: parent.id, kind, name, code })
    toast(`Added ${name}`)
  }

  const renderNode = (l: Location) => {
    const kids = locations!.filter((x) => x.parentId === l.id).sort((a, b) => a.name.localeCompare(b.name))
    return (
      <div key={l.id} className={l.kind === 'practice' ? '' : 'tree'}>
        <div className="row" style={{ padding: '6px 0' }}>
          <b style={{ flex: 1 }}>{l.name} <span className="pill">{l.kind}</span> <span className="muted" style={{ fontSize: '0.75rem' }}>{l.code}</span></b>
          {l.kind !== 'shelf' ? <button className="small noprint" onClick={() => setPrintRoot(l.id)}>Labels</button> : null}
          {canEdit && CHILD[l.kind] ? <button className="small noprint" onClick={() => add(l)}>+ {CHILD[l.kind]}</button> : null}
        </div>
        {l.kind === 'practice' || l.kind === 'site' || l.kind === 'room' ? kids.map((k) => renderNode(k)) : (
          kids.length ? <div className="tree muted" style={{ fontSize: '0.85rem' }}>{kids.map((k) => k.name).join(' · ')}</div> : null
        )}
      </div>
    )
  }

  return (
    <div>
      {printRoot ? (
        <Labels locations={locations} rootId={printRoot} onClose={() => setPrintRoot(undefined)} />
      ) : (
        <>
          <h1>Locations</h1>
          <p className="muted">Practice › Site › Room › Cupboard › Shelf. Print QR labels and stick them on each shelf edge and cupboard door.</p>
          <div className="card">{renderNode(root)}</div>
        </>
      )}
    </div>
  )
}

function Labels({ locations, rootId, onClose }: { locations: Location[]; rootId: string; onClose: () => void }) {
  const [imgs, setImgs] = useState<Record<string, string>>({})
  const ids = descendants(locations, rootId)
  const targets = locations.filter((l) => ids.has(l.id) && (l.kind === 'shelf' || l.kind === 'cupboard' || l.kind === 'room'))
    .sort((a, b) => a.code.localeCompare(b.code))
  useEffect(() => {
    let live = true
    Promise.all(targets.map(async (t) => [t.id, await QRCode.toDataURL(locationQrPayload(t.code), { margin: 1, width: 280 })] as const))
      .then((pairs) => live && setImgs(Object.fromEntries(pairs)))
    return () => { live = false }
  }, [rootId])
  return (
    <div>
      <div className="row noprint" style={{ margin: '12px 0' }}>
        <button onClick={onClose}>← Back</button><button className="primary" onClick={() => window.print()}>Print {targets.length} labels</button>
      </div>
      <div className="labels">
        {targets.map((t) => (
          <div className="label" key={t.id}>
            {imgs[t.id] ? <img src={imgs[t.id]} alt={t.code} /> : null}
            <div><b>{locationPath(locations, t.id)}</b></div>
            <div className="muted">{t.code}</div>
          </div>
        ))}
      </div>
    </div>
  )
}
