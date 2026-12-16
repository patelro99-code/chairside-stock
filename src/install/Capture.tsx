// v4 milestone 6: guided camera for one place. One job: take the photo. Overview of a cupboard first, then each
// shelf or drawer. Photos are shrunk and stripped on the phone, wait in a queue without signal, and are checked when online.

import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { installView } from '../lib/installPortal'
import { lockLocation, LockedError, unlockLocation } from '../lib/install'
import { addCapturePhoto, analysePending, placePhotos, qualityOf, QUALITY_TEXT } from '../lib/capture'
import { preparePhoto } from '../lib/imagePrep'
import { DEMO_NOTE, demoSamples, isSimulated } from '../lib/vision'
import { cue } from '../lib/feedback'
import { useToast } from '../components/ui'
import { Icon, Title, Todo } from '../simple/kit'
import type { Location, PhotoQuality } from '../lib/types'

const GUIDE: Record<string, string> = {
  cupboard: 'Open the doors. Stand back so the whole cupboard is in the picture.',
  shelf: 'Fill the picture with this one shelf. Labels facing you if you can.',
  drawer: 'Open the drawer fully. Take the photo from straight above.',
  room: 'Photograph each cupboard instead: scan its label first.',
}

export function CapturePage() {
  const { id } = useParams()
  const nav = useNavigate()
  const toast = useToast()
  const v = useLiveQuery(async () => (await installView().catch(() => undefined)) ?? null, [])
  const photos = useLiveQuery(() => (id ? placePhotos(id) : Promise.resolve([])), [id])
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<{ blob: Blob; url: string; quality: PhotoQuality; w: number; h: number }>()
  const [locked, setLocked] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const sessionId = v?.session.id

  useEffect(() => {
    if (!id || !sessionId) return
    lockLocation(sessionId, id).then(() => setLocked(undefined)).catch((e) => setLocked(e instanceof LockedError ? e.message : undefined))
    return () => { unlockLocation(sessionId, id).catch(() => undefined) }
  }, [id, sessionId])

  if (!v || !id) return null
  const place = v.locations.find((l) => l.id === id)
  if (!place) return <div className="screen"><Title back="/install">Photo</Title></div>
  const kids = v.locations.filter((l) => l.parentId === place.id && (l.kind === 'shelf' || l.kind === 'drawer')).sort((a, b) => a.name.localeCompare(b.name))
  const parent = v.locations.find((l) => l.id === place.parentId)
  const roomId = place.kind === 'room' ? place.id : place.kind === 'cupboard' ? place.parentId : v.locations.find((l) => l.id === parent?.parentId)?.id ?? parent?.parentId
  const queued = photos?.filter((p) => p.status === 'queued').length ?? 0
  const kind = place.kind === 'cupboard' ? 'overview' : 'shelf'

  async function onFile(f: File) {
    setBusy(true)
    try {
      const prepared = await preparePhoto(f)
      const quality = await qualityOf(prepared.blob)
      setPending({ blob: prepared.blob, url: URL.createObjectURL(prepared.blob), quality, w: prepared.width, h: prepared.height })
      if (quality !== 'ok') cue('warn')
    } catch { toast('Could not read that photo. Try again.') } finally { setBusy(false) }
  }

  /** Demo only: a sample photo, already small and without metadata, sent as it is so the stand-in recognises it. */
  async function useSample(url: string) {
    setBusy(true)
    try {
      const blob = await (await fetch(url)).blob()
      setPending({ blob, url: URL.createObjectURL(blob), quality: 'ok', w: 1280, h: 640 })
    } catch { toast('Could not load the sample photo.') } finally { setBusy(false) }
  }

  async function keep() {
    if (!pending || !sessionId || !id) return
    setBusy(true)
    try {
      const p = await addCapturePhoto({ locationId: id, sessionId, blob: pending.blob, kind, quality: pending.quality, width: pending.w, height: pending.h })
      URL.revokeObjectURL(pending.url)
      setPending(undefined)
      cue('ok')
      if (kind === 'overview') { toast('Cupboard photo kept. Now each shelf.'); return }
      const [r] = await analysePending({ photoIds: [p.id] })
      if (!r) { toast('Saved. It will be checked when there is signal.'); return }
      if (r.retake) { cue('warn'); toast(r.retake); return }
      if (r.message) { toast(r.message); nav(`/install/review/${id}`); return }
      nav(`/install/review/${id}`)
    } catch (e) { cue('error'); toast((e as Error).message) } finally { setBusy(false) }
  }

  const next = (l: Location) => nav(`/install/capture/${l.id}`)
  return (
    <div className="screen">
      <Title back={roomId ? `/install/room/${roomId}` : '/install'} sub={GUIDE[place.kind] ?? GUIDE.shelf}>{parent && place.kind !== 'cupboard' ? `${parent.name}, ${place.name}` : place.name}</Title>
      {locked ? <div className="s-card warn-card"><b>{locked}</b><p className="small-text">You can still look, but wait before taking photos here.</p></div> : null}
      {isSimulated() ? <p className="s-note">{DEMO_NOTE}</p> : null}
      <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = '' }} />
      {pending ? (
        <div className="stack">
          <div className="photo-wrap"><img src={pending.url} alt="The photo you just took" /></div>
          <p className={pending.quality === 'ok' ? 'ok-text' : 'warn-text'}><b>{QUALITY_TEXT[pending.quality]}</b></p>
          {pending.quality === 'ok'
            ? <button className="xl primary block" disabled={busy} onClick={keep}>Use this photo</button>
            : <button className="xl primary block" disabled={busy} onClick={() => { URL.revokeObjectURL(pending.url); setPending(undefined); input.current?.click() }}>Take it again</button>}
          {pending.quality === 'ok'
            ? <button className="link-btn block" onClick={() => { URL.revokeObjectURL(pending.url); setPending(undefined) }}>Take it again</button>
            : <button className="link-btn block" disabled={busy} onClick={keep}>Use it anyway</button>}
        </div>
      ) : (
        <button className="primary shutter block" disabled={busy || !!locked} onClick={() => input.current?.click()}><Icon name="scan" size={32} /> {kind === 'overview' ? 'Photograph the cupboard' : `Photograph ${place.kind === 'drawer' ? 'the drawer' : 'the shelf'}`}</button>
      )}
      {!pending && isSimulated() && kind === 'shelf' ? (
        <div className="row" style={{ marginTop: 8 }}>{demoSamples('shelf').map((d) => <button key={d.url} className="small" disabled={busy} onClick={() => useSample(d.url)}>Sample: {d.label}</button>)}</div>
      ) : null}
      <p className="small-text muted">{photos?.length ? `${photos.length} photo${photos.length === 1 ? '' : 's'} here.` : 'No photos here yet.'}{queued ? ` ${queued} waiting for signal.` : ''} Photos with people or patient paperwork are deleted and you will be asked to take them again.</p>
      {kids.length ? (
        <>
          <h2 className="s-h2">Then each shelf and drawer</h2>
          <div className="s-list">{kids.map((k) => <Todo key={k.id} onClick={() => next(k)} icon={k.kind === 'drawer' ? 'box' : 'list'} title={k.name} sub={v.confirmed.includes(k.id) ? 'Confirmed' : v.draftCounts[k.id] ? `${v.draftCounts[k.id]} to check` : v.photoCounts[k.id] ? 'Photographed' : 'Not photographed'} />)}</div>
        </>
      ) : null}
      {photos?.some((p) => p.status === 'analysed' || p.status === 'uploaded') && kind === 'shelf' ? <button className="xl block" onClick={() => nav(`/install/review/${id}`)}>Check the lines</button> : null}
    </div>
  )
}
