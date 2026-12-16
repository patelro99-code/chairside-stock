// v5 milestone 3: the nurse's Today. One card per appointment with a live tracker (Kit ready, In chair, Done,
// Logged) and one action. Done takes the kit off stock (backflushing) and opens the end check: "Anything extra or not
// used?", with "No changes" as the big default. A no-change appointment is two taps: Done, No changes.

import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../lib/db'
import { useCan, useToast } from '../components/ui'
import { useSite } from '../components/workflow'
import { Scanner } from '../components/Scanner'
import { resolveScan } from '../lib/lookup'
import { apptStatus } from '../lib/machine'
import { templateFor, lineLabel, usageModeOf } from '../lib/kits'
import { endCheckRows } from '../lib/backflush'
import { haptic } from '../lib/feedback'
import {
  ConflictError, EndCheckError, ScanLineError, finishEndCheck, markAppointmentDone, scanForAppointment, setAppointmentStatus, undoAppointmentDone,
} from '../lib/repo'
import { isoDay } from '../lib/readiness'
import { getSettings } from '../lib/repo'
import { recordTrayCheck, runTrayCheck, type TrayCheckOutcome } from '../lib/trayCheck'
import { DEMO_NOTE, demoSamples, isSimulated, VisionError } from '../lib/vision'
import { preparePhoto } from '../lib/imagePrep'
import { confidenceWord } from '../lib/visionSchema'
import type { Appointment, AppointmentLog, KitTemplate, Product } from '../lib/types'
import type { PickIssue } from '../lib/stock'
import { ActionBar, BottomSheet, Chip, DISCIPLINE_LABEL, DoneCheck, EmptyState, ProductPic, StatusTracker, Stepper, type TrackStep } from '../ui/kit'

export interface TodayView {
  appts: Appointment[]
  logs: AppointmentLog[]
  rooms: Map<string, string>
  templates: KitTemplate[]
  trayCheck: boolean
}

export function useToday(siteId: string, date = isoDay(0)): TodayView | undefined {
  return useLiveQuery(async () => {
    const [appts, locations, templates, settings] = await Promise.all([
      db.appointments.where('date').equals(date).toArray(), db.locations.toArray(), db.kitTemplates.toArray(), getSettings(),
    ])
    const mine = appts.filter((a) => a.siteId === siteId && a.status !== 'cancelled' && a.status !== 'no_show')
      .sort((a, b) => (a.time ?? '99').localeCompare(b.time ?? '99') || a.id.localeCompare(b.id))
    const ids = new Set(mine.map((a) => a.id))
    const logs = (await db.appointmentLogs.toArray()).filter((l) => ids.has(l.appointmentId) && !l.undoneAt)
    return { appts: mine, logs, rooms: new Map(locations.map((l) => [l.id, l.name])), templates, trayCheck: !!settings.trayCheck }
  }, [siteId, date])
}

/** Where an appointment is in its day, in the four steps the tracker shows. */
export function stageOf(a: Appointment, logs: AppointmentLog[]): 'ready' | 'in_chair' | 'done' | 'logged' {
  const s = apptStatus(a)
  if (s === 'done') return logs.some((l) => l.appointmentId === a.id && l.kind === 'end_check' && !l.undoneAt) ? 'logged' : 'done'
  return s === 'in_chair' ? 'in_chair' : 'ready'
}

const STAGES = ['Kit ready', 'In chair', 'Done', 'Logged'] as const
function steps(stage: ReturnType<typeof stageOf>): TrackStep[] {
  const at = { ready: 0, in_chair: 1, done: 2, logged: 3 }[stage]
  return STAGES.map((label, i) => ({ label, state: i < at || stage === 'logged' ? 'done' : i === at ? 'now' : 'todo' }))
}

function AppointmentCard({ a, view, onDone, onOpen, onTray }: { a: Appointment; view: TodayView; onDone: (a: Appointment) => void; onOpen: (a: Appointment) => void; onTray: (a: Appointment) => void }) {
  const stage = stageOf(a, view.logs)
  const canUndo = useCan('undo_done')
  const toast = useToast()
  const kit = templateFor(view.templates, a.treatment)
  const scans = kit?.lines.filter((l) => l.mode === 'scan').length ?? 0
  const headline = { ready: 'Kit ready', in_chair: 'In chair', done: 'Anything extra or not used?', logged: 'Logged' }[stage]
  return (
    <article className={`v-card appt stage-${stage}`} data-testid="appt-card" data-appt={a.id}>
      <div className="appt-head">
        <ProductPic name={a.treatment} discipline={a.discipline ?? kit?.discipline ?? 'other'} size={56} />
        <div className="appt-title">
          <p className="appt-time">{a.time ?? ''}{a.roomId ? ` · ${view.rooms.get(a.roomId) ?? ''}` : ''}</p>
          <h3>{a.treatment}</h3>
          <p className="muted">{a.discipline ? DISCIPLINE_LABEL[a.discipline] : ''}{scans ? ` · ${scans} to scan` : ''}</p>
        </div>
      </div>
      <StatusTracker steps={steps(stage)} headline={headline} tone={stage === 'logged' ? 'go' : stage === 'done' ? 'wait' : undefined} label={`${a.treatment} progress`} />
      {stage === 'ready' || stage === 'in_chair' ? (
        <div className="appt-actions">
          <button type="button" className="primary block" onClick={() => onDone(a)}>Done</button>
          {stage === 'ready' ? <button type="button" className="ghost small" onClick={() => setAppointmentStatus(a.id, 'in_chair', a.version).catch((e) => toast((e as Error).message))}>Patient in chair</button> : null}
          {view.trayCheck ? <button type="button" className="ghost small" onClick={() => onTray(a)}>Check the tray with a photo</button> : null}
        </div>
      ) : stage === 'done' ? (
        <button type="button" className="primary block" onClick={() => onOpen(a)}>Finish the end check</button>
      ) : (
        <div className="appt-actions">
          <DoneCheck label="Logged" />
          {canUndo ? <button type="button" className="ghost small" onClick={() => undoAppointmentDone(a.id).then(() => toast('Done undone. The kit is back on the shelf.')).catch((e) => toast((e as Error).message))}>Undo done</button> : null}
        </div>
      )}
    </article>
  )
}

/** The nurse's day: every appointment at this site, in time order. */
export function TodayFeed({ siteId, date, limit }: { siteId: string; date?: string; limit?: number }) {
  const view = useToday(siteId, date)
  const toast = useToast()
  const [open, setOpen] = useState<{ id: string; started: number; taps: number }>()
  const [tray, setTray] = useState<string>()
  if (!view) return null
  if (!view.appts.length) return <EmptyState art="calendar" title="No appointments today">When the diary has patients for today, they show here with their kits.</EmptyState>
  const left = view.appts.filter((a) => stageOf(a, view.logs) !== 'logged').length
  const done = async (a: Appointment) => {
    const started = performance.now()
    try {
      await markAppointmentDone(a.id, a.version)
      haptic('tap')
      setOpen({ id: a.id, started, taps: 1 })
    } catch (e) {
      toast(e instanceof ConflictError ? e.message : (e as Error).message)
    }
  }
  return (
    <section className="today" data-testid="today-feed">
      <h2 className="s-h2">Today · {left ? `${left} to go` : 'all logged'}</h2>
      <div className="s-list">
        {(limit ? view.appts.filter((a) => stageOf(a, view.logs) !== 'logged').slice(0, limit) : view.appts).map((a) => <AppointmentCard key={a.id} a={a} view={view} onDone={done} onTray={(x) => setTray(x.id)} onOpen={(x) => setOpen({ id: x.id, started: performance.now(), taps: 0 })} />)}
      </div>
      {limit && view.appts.length > limit ? <Link className="link-btn" to="/today">See all {view.appts.length} for today</Link> : null}
      {tray ? <TraySheet appointmentId={tray} onClose={() => setTray(undefined)} onDone={async (id) => { setTray(undefined); const fresh = await db.appointments.get(id); if (fresh) await done(fresh) }} /> : null}
      {open ? <EndCheckSheet appointmentId={open.id} started={open.started} tapsBefore={open.taps} onClose={() => setOpen(undefined)} /> : null}
    </section>
  )
}

type Traceable = { outcome: 'scanned' | 'not_used'; implantId?: string; name?: string }

/**
 * "Anything extra or not used?" Kit lines start at 0 (no change). Plus means more was used than the kit, minus means
 * some of the kit went back unopened. Traceable lines must be scanned or marked "Not used today".
 */
export function EndCheckSheet({ appointmentId, started, tapsBefore = 0, onClose }: { appointmentId: string; started: number; tapsBefore?: number; onClose: () => void }) {
  const toast = useToast()
  const data = useLiveQuery(async () => {
    const [a, templates, products, preferences] = await Promise.all([db.appointments.get(appointmentId), db.kitTemplates.toArray(), db.products.toArray(), db.clinicianPreferences.toArray()])
    const kitMoves = (await db.movements.toArray()).filter((m) => m.appointmentId === appointmentId && m.source === 'kit')
    const kit = a ? templateFor(templates, a.treatment) : undefined
    const trayLog = (await db.appointmentLogs.where('appointmentId').equals(appointmentId).toArray()).filter((l) => l.kind === 'tray_check' && l.seen?.length).sort((x, y) => y.at.localeCompare(x.at))[0]
    const seenNames = (trayLog?.seen ?? []).map((id) => products.find((p) => p.id === id)?.name ?? id)
    return { a, kit, products, rows: kit ? endCheckRows(kit, kitMoves, products, { preferences, clinicianId: a?.clinicianId }) : [], seenNames }
  }, [appointmentId])
  const taps = useRef(tapsBefore)
  const tap = () => { taps.current++ }
  const [deltas, setDeltas] = useState<Record<string, number>>({})
  const [extras, setExtras] = useState<Record<string, number>>({})
  const [trace, setTrace] = useState<Record<string, Traceable>>({})
  const [scanning, setScanning] = useState<string>()
  const [problem, setProblem] = useState<{ title: string; detail?: string }>()
  const [warn, setWarn] = useState<{ match: string; productId: string; batchId?: string; issues: PickIssue[] }>()
  const [search, setSearch] = useState<string>()
  const [busy, setBusy] = useState(false)
  const extraOptions = useMemo(() => {
    if (!data || !search?.trim()) return []
    const q = search.trim().toLowerCase()
    return data.products.filter((p) => !p.archived && usageModeOf(p) === 'kit' && p.name.toLowerCase().includes(q)).slice(0, 5)
  }, [data, search])
  if (!data?.a) return null
  const { a, kit, rows } = data
  const scanLines = kit?.lines.filter((l) => l.mode === 'scan') ?? []
  const pending = scanLines.filter((l) => !trace[l.match]).length
  const changed = Object.values(deltas).some((d) => d !== 0) || Object.values(extras).some((q) => q > 0)
  const name = (id: string) => data.products.find((p) => p.id === id)?.name ?? id

  async function onScan(match: string, code: string, accept = false, known?: { productId: string; batchId?: string }) {
    setProblem(undefined); setWarn(undefined)
    let productId = known?.productId, batchId = known?.batchId
    if (!productId) {
      const r = await resolveScan(code)
      if (r.kind !== 'product') { setProblem({ title: 'That code is not an item we know', detail: 'Scan the barcode on the box itself.' }); return }
      productId = r.product.id; batchId = r.batch?.id
    }
    try {
      const out = await scanForAppointment(a!.id, match, productId, batchId, { acceptWarnings: accept })
      if (!out.record) { setWarn({ match, productId, batchId, issues: out.warnings }); return }
      haptic('tap')
      setTrace((t) => ({ ...t, [match]: { outcome: 'scanned', implantId: out.record!.id, name: name(productId!) } }))
      setScanning(undefined)
    } catch (e) {
      setProblem({ title: e instanceof ScanLineError ? 'Do not use this one' : 'Could not record it', detail: (e as Error).message })
    }
  }

  async function save() {
    tap()
    setBusy(true)
    try {
      await finishEndCheck(a!.id, {
        deltas: rows.filter((r) => deltas[r.match]).map((r) => ({ match: r.match, productId: r.productId, delta: deltas[r.match] })),
        extras: Object.entries(extras).filter(([, q]) => q > 0).map(([productId, qty]) => ({ productId, qty })),
        traceable: scanLines.map((l) => ({ match: l.match, outcome: trace[l.match].outcome, implantId: trace[l.match].implantId })),
        seconds: (performance.now() - started) / 1000, taps: taps.current,
      })
      haptic('done')
      toast(changed ? 'Logged with your changes' : 'Logged. Nothing to change.')
      onClose()
    } catch (e) {
      setProblem({ title: e instanceof EndCheckError ? 'Not finished yet' : 'Could not save', detail: (e as Error).message })
    } finally { setBusy(false) }
  }

  const label = pending ? `Scan or mark ${pending} item${pending === 1 ? '' : 's'} first` : changed ? 'Save changes' : 'No changes'
  return (
    <BottomSheet open onClose={onClose} title="Anything extra or not used?" testId="end-check"
      footer={<ActionBar label={label} onClick={save} disabled={!!pending} busy={busy} inline />}>
      <p className="muted">{a.treatment}{a.time ? ` · ${a.time}` : ''}. The kit is already taken off stock. Only tell us what was different.</p>
      {problem ? <div className="s-card problem" role="alert"><b>{problem.title}</b>{problem.detail ? <p>{problem.detail}</p> : null}</div> : null}
      {data.seenNames.length ? <div className="s-card warn-card" role="note" data-testid="tray-reminder"><b>The tray photo showed {data.seenNames.join(', ')}</b><p>Scan {data.seenNames.length === 1 ? 'it' : 'them'} so the lot goes on the record. The photo never takes anything off stock.</p></div> : null}
      {scanLines.length ? (
        <div className="end-trace" data-testid="end-trace">
          {scanLines.map((l) => {
            const t = trace[l.match]
            return (
              <div key={l.match} className={`end-row trace${t ? ' ok' : ''}`}>
                <div><b>{lineLabel(l)}</b>{t ? <p className="muted">{t.outcome === 'scanned' ? `Scanned: ${t.name}` : 'Not used today'}</p> : <p className="muted">Lot and expiry go on the patient's record</p>}</div>
                {t ? <button type="button" className="ghost small" onClick={() => { tap(); setTrace((x) => { const n = { ...x }; delete n[l.match]; return n }) }}>Change</button> : (
                  <div className="end-trace-acts">
                    <button type="button" className="primary" onClick={() => { tap(); setScanning(scanning === l.match ? undefined : l.match) }}>Scan</button>
                    <button type="button" className="ghost" onClick={() => { tap(); setTrace((x) => ({ ...x, [l.match]: { outcome: 'not_used' } })) }}>Not used today</button>
                  </div>
                )}
                {scanning === l.match && !t ? <Scanner compact autoStart={false} hint={`Scan the ${l.match} box`} onScan={(code) => onScan(l.match, code)} /> : null}
                {warn?.match === l.match ? (
                  <div className="s-card warn-card" role="alert">
                    {warn.issues.map((i) => <p key={i.code}>{i.message}</p>)}
                    <button type="button" className="ghost" onClick={() => { tap(); onScan(l.match, '', true, { productId: warn.productId, batchId: warn.batchId }) }}>Use it anyway</button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}
      {rows.length ? (
        <div className="end-rows">
          {rows.map((r) => (
            <div key={r.match} className="end-row">
              <div><b>{r.productName}</b><p className="muted">Kit took {r.deducted}</p>{r.instead && <p className="v6-instead">{r.instead}</p>}</div>
              <Stepper label={r.productName} value={deltas[r.match] ?? 0} min={-r.deducted} max={20} onTap={tap} onChange={(n) => setDeltas((d) => ({ ...d, [r.match]: n }))} />
            </div>
          ))}
        </div>
      ) : <p className="muted">This treatment has no kit items to check.</p>}
      {Object.keys(extras).map((id) => (
        <div key={id} className="end-row extra">
          <div><b>{name(id)}</b><p className="muted">Not in the kit</p></div>
          <Stepper label={name(id)} value={extras[id]} min={0} max={20} onTap={tap} onChange={(n) => setExtras((x) => ({ ...x, [id]: n }))} />
        </div>
      ))}
      {search === undefined ? (
        <button type="button" className="ghost block" onClick={() => { tap(); setSearch('') }}>Something else was used</button>
      ) : (
        <div className="end-search">
          <input aria-label="Search for something else" placeholder="Search, e.g. matrix band" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="v-chips">
            {extraOptions.map((p: Product) => <Chip key={p.id} onClick={() => { tap(); setExtras((x) => ({ ...x, [p.id]: (x[p.id] ?? 0) + 1 })); setSearch(undefined) }}>{p.name}</Chip>)}
          </div>
        </div>
      )}
    </BottomSheet>
  )
}

/**
 * The optional tray check (off by default; Settings > Check the tray with a photo). A suggestion only: it never
 * changes stock (A8), and the photo is dropped once the check ends (A10).
 */
export function TraySheet({ appointmentId, onClose, onDone }: { appointmentId: string; onClose: () => void; onDone: (id: string) => void }) {
  const toast = useToast()
  const a = useLiveQuery(() => db.appointments.get(appointmentId), [appointmentId])
  const [state, setState] = useState<{ kind: 'pick' } | { kind: 'busy' } | { kind: 'result'; out: TrayCheckOutcome } | { kind: 'error'; message: string }>({ kind: 'pick' })
  if (!a) return null
  async function check(blob: Blob) {
    setState({ kind: 'busy' })
    try {
      const p = await preparePhoto(blob).catch(async () => {
        const { toBase64, photoHash } = await import('../lib/imagePrep')
        const b64 = toBase64(new Uint8Array(await blob.arrayBuffer())); return { base64: b64, hash: await photoHash(b64) }
      })
      const out = await runTrayCheck(appointmentId, { base64: p.base64, hash: p.hash })
      if (out.decision.kind === 'nothing') { await recordTrayCheck(appointmentId, out); onClose(); return } // not sure either way: show nothing
      setState({ kind: 'result', out })
    } catch (e) { setState({ kind: 'error', message: e instanceof VisionError ? e.message : (e as Error).message }) }
  }
  async function choose(out: TrayCheckOutcome, treatment?: string) {
    try { await recordTrayCheck(appointmentId, out, treatment, a!.version); if (treatment) onDone(appointmentId); else onClose() } catch (e) { toast((e as Error).message) }
  }
  const demo = isSimulated()
  return (
    <BottomSheet open onClose={onClose} title="Check the tray" testId="tray-sheet">
      {state.kind === 'pick' || state.kind === 'error' ? (
        <>
          <p className="muted">Take a photo of the used tray only: no patient, no screen, no notes. The photo is not kept.</p>
          {state.kind === 'error' ? <div className="s-card problem" role="alert">{state.message}</div> : null}
          <label className="btn primary block photo-btn">Take a photo<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) check(f); e.target.value = '' }} /></label>
          {demo ? (
            <div className="stack">
              <p className="muted small">{DEMO_NOTE}</p>
              {demoSamples('tray').map((s) => <button key={s.url} type="button" className="ghost block" onClick={async () => check(await (await fetch(s.url)).blob())}>Use a sample photo: {s.label}</button>)}
            </div>
          ) : null}
        </>
      ) : state.kind === 'busy' ? <p aria-live="polite">Looking at the tray…</p> : (() => {
        const d = state.out.decision
        if (d.kind === 'retake') return <><div className="s-card problem" role="alert"><b>{d.message}</b><p>The photo has not been kept.</p></div><button type="button" className="primary block" onClick={() => setState({ kind: 'pick' })}>Take it again</button></>
        if (d.kind === 'agree') return (
          <div data-testid="tray-agree">
            <p className="tray-q">This looks like a <b>{d.treatment.toLowerCase()}</b> tray <SureWordText p={d.posterior} />.</p>
            {demo ? <p className="muted small">{DEMO_NOTE}</p> : null}
            <ActionBar inline label="Yes, mark it done" onClick={() => choose(state.out, d.treatment)} secondary={<button type="button" className="ghost" onClick={() => choose(state.out)}>Not now</button>} />
          </div>
        )
        if (d.kind === 'which') return (
          <div data-testid="tray-which">
            <p className="tray-q">Which is right?</p>
            <div className="tray-choices">
              <button type="button" className="tray-choice" onClick={() => choose(state.out, d.booked)}><small>Booked</small><b>{d.booked}</b></button>
              <button type="button" className="tray-choice" onClick={() => choose(state.out, d.suggested)}><small>The photo says, <SureWordText p={d.posterior} /></small><b>{d.suggested}</b></button>
            </div>
            {demo ? <p className="muted small">{DEMO_NOTE}</p> : null}
            <p className="muted small">Nothing comes off stock until you choose. You can still change any number in the end check.</p>
          </div>
        )
        return null
      })()}
    </BottomSheet>
  )
}

function SureWordText({ p }: { p: number }) {
  const w = confidenceWord(p)
  return <span className={`sure-word w-${w}`}>{w === 'sure' ? 'sure' : w === 'probably' ? 'probably' : 'check this'}</span>
}

export function TodayPage() {
  const [siteId] = useSite()
  return <div className="screen"><h1>Today</h1><TodayFeed siteId={siteId} /></div>
}
