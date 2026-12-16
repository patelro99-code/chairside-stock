// v5 milestone 6: the tray check. Schema (presence only), the 0.9 booking prior, what is shown, A8 and A10.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { markAppointmentDone, saveSettings, setCurrentUser } from '../lib/repo'
import { parseTray, traceableSeen, trayDecision, trayPosterior, TRAY_PRIOR, TRAY_RETAKE, type TrayResult } from '../lib/tray'
import { recordTrayCheck, runTrayCheck, trayCandidates } from '../lib/trayCheck'
import { HttpVisionAdapter, MockVisionAdapter, setVisionAdapter, VisionError } from '../lib/vision'
import { photoHash, toBase64 } from '../lib/imagePrep'

const T = ['Molar root canal', 'Anterior root canal', 'Simple extraction', 'Composite filling (posterior)']
const res = (treatments: { treatment: string; confidence: number }[], extra: Partial<TrayResult> = {}): TrayResult => ({ treatments, items: [], personalDataSuspected: false, quality: 'ok', ...extra })

describe('tray schema and the prior (pure)', () => {
  it('presence only: counts, unknown treatments or products, and over-confident sums are refused', () => {
    const ok = { treatments: [{ treatment: 'Molar root canal', confidence: 0.7 }], items: [{ productId: 'p1', name: 'Paper points', present: true, confidence: 0.8 }], personalDataSuspected: false, quality: 'ok' }
    expect(parseTray(ok, new Set(T), new Set(['p1'])).ok).toBe(true)
    expect(parseTray({ ...ok, items: [{ ...ok.items[0], packs: 3 }] }, new Set(T), new Set(['p1']))).toMatchObject({ ok: false, error: /presence only/ })
    expect(parseTray({ ...ok, treatments: [{ treatment: 'Facelift', confidence: 0.9 }] }, new Set(T), new Set(['p1'])).ok).toBe(false)
    expect(parseTray({ ...ok, items: [{ ...ok.items[0], productId: 'p9' }] }, new Set(T), new Set(['p1'])).ok).toBe(false)
    expect(parseTray({ ...ok, treatments: [{ treatment: T[0], confidence: 0.8 }, { treatment: T[1], confidence: 0.6 }] }, new Set(T), new Set(['p1'])).ok).toBe(false)
  })

  it('the booking is a 0.9 prior: with no evidence the booked treatment stays at 0.9', () => {
    const post = trayPosterior('Molar root canal', T, [])
    expect(post.get('Molar root canal')).toBeCloseTo(TRAY_PRIOR)
    expect(post.get('Simple extraction')).toBeCloseTo(0.1 / 3)
  })

  it('agree → a confirm prompt; a sure, specific disagreement → "which is right"; anything else → nothing', () => {
    expect(trayDecision('Molar root canal', T, res([{ treatment: 'Molar root canal', confidence: 0.8 }])).kind).toBe('agree')
    expect(trayDecision('Molar root canal', T, res([{ treatment: 'Molar root canal', confidence: 0.4 }])).kind).toBe('nothing') // too weak to bother anyone
    const which = trayDecision('Molar root canal', T, res([{ treatment: 'Simple extraction', confidence: 0.95 }]))
    expect(which).toMatchObject({ kind: 'which', booked: 'Molar root canal', suggested: 'Simple extraction' })
    expect((which as { posterior: number }).posterior).toBeGreaterThanOrEqual(0.8)
    // the photo prefers another treatment but also gives the booked one weight: the prior wins, nothing is shown
    expect(trayDecision('Molar root canal', T, res([{ treatment: 'Anterior root canal', confidence: 0.6 }, { treatment: 'Molar root canal', confidence: 0.3 }])).kind).toBe('nothing')
  })

  it('a person, face, screen or paperwork in view → "Retake without the patient or screen in view"', () => {
    expect(trayDecision('Molar root canal', T, res([{ treatment: 'Molar root canal', confidence: 0.9 }], { personalDataSuspected: true }))).toEqual({ kind: 'retake', message: TRAY_RETAKE })
    expect(TRAY_RETAKE).toBe('Retake without the patient or screen in view')
  })

  it('traceable items seen on the tray become a reminder, only when present and at least probably', () => {
    const r = res([], { items: [{ productId: 'imp', name: 'Implant', present: true, confidence: 0.7 }, { productId: 'mem', name: 'Membrane', present: true, confidence: 0.4 }, { productId: 'cmp', name: 'Compule', present: true, confidence: 0.9 }] })
    expect(traceableSeen(r, new Set(['imp', 'mem']))).toEqual(['imp'])
  })
})

let n = 0
beforeEach(async () => {
  useDatabase(`v5tray-${n++}`)
  await seedDemo(true)
  await setCurrentUser('u-pm')
  await saveSettings({ trayCheck: true })
  await setCurrentUser('u-nurse')
})
afterEach(() => setVisionAdapter(undefined))

const demoPhoto = (file: string) => { const b64 = toBase64(new Uint8Array(readFileSync(resolve(__dirname, '../../public/demo', file)))); return { base64: b64, hash: photoHash(b64) } }

describe('tray check (seeded, demo stand-in)', () => {
  it('is off by default', async () => {
    await setCurrentUser('u-pm')
    await saveSettings({ trayCheck: false })
    await setCurrentUser('u-nurse')
    await expect(runTrayCheck('v5-n-t1', demoPhoto('tray-1.jpg'))).rejects.toThrow(/turned off/)
  })

  it('candidates: the booked kit first, never a top-up item, at most 60; every treatment with a kit', async () => {
    const a = (await db.appointments.get('v5-n-t1'))!
    const { candidates, treatments } = await trayCandidates(a)
    expect(treatments).toHaveLength(17)
    expect(candidates.length).toBeLessThanOrEqual(60)
    const modes = new Map((await db.products.toArray()).map((p) => [p.id, p.usageMode]))
    expect(candidates.every((c) => modes.get(c.productId) !== 'top_up')).toBe(true)
    expect(candidates[0].hintPacks).toBe(1)
  })

  it('A8 and A10: the check writes no stock, keeps no photo and no reference, only the outcome', async () => {
    const before = { movements: await db.movements.count(), photos: await db.photos.count(), refs: await db.productReferences.count() }
    const out = await runTrayCheck('v5-n-t1', demoPhoto('tray-1.jpg'))
    expect(out.decision.kind).toBe('agree')
    const log = await recordTrayCheck('v5-n-t1', out)
    expect(await db.movements.count()).toBe(before.movements)
    expect(await db.photos.count()).toBe(before.photos)
    expect(await db.productReferences.count()).toBe(before.refs)
    expect(Object.keys(log).filter((k) => /photo|image|hash|box|base64/i.test(k))).toEqual([])
    expect(log).toMatchObject({ kind: 'tray_check', outcome: 'agreed', suggestedTreatment: 'Composite filling (posterior)' })
    expect((await db.appointments.get('v5-n-t1'))!.status).toBe('booked') // still a person's Done
    expect(db.tables.map((t) => t.name).some((t) => /tray/i.test(t))).toBe(false)
  })

  it('"which is right": the person picks the photo\'s answer, the treatment is corrected (audited), and Done deducts that kit', async () => {
    const out = await runTrayCheck('v5-n-t1', demoPhoto('tray-2.jpg')) // an extraction tray, booked as a filling
    expect(out.decision).toMatchObject({ kind: 'which', booked: 'Composite filling (posterior)', suggested: 'Simple extraction' })
    const a = (await db.appointments.get('v5-n-t1'))!
    await recordTrayCheck(a.id, out, 'Simple extraction', a.version)
    const fixed = (await db.appointments.get(a.id))!
    expect(fixed).toMatchObject({ treatment: 'Simple extraction', discipline: 'oral_surgery' })
    expect((await db.audit.toArray()).some((x) => x.action === 'appointment_treatment_corrected')).toBe(true)
    const done = await markAppointmentDone(a.id, fixed.version)
    const names = new Map((await db.products.toArray()).map((p) => [p.id, p.name]))
    expect(done.moves.some((m) => /composite/i.test(names.get(m.productId)!))).toBe(false)
  })

  it('personal data suspected: retake, nothing kept', async () => {
    const img = demoPhoto('tray-1.jpg')
    setVisionAdapter(new MockVisionAdapter({ [img.hash]: { items: [], personalData: true, treatment: 'Composite filling (posterior)' } }))
    const out = await runTrayCheck('v5-n-t1', img)
    expect(out.decision).toEqual({ kind: 'retake', message: 'Retake without the patient or screen in view' })
    expect((await recordTrayCheck('v5-n-t1', out)).outcome).toBe('retake')
  })

  it('no provider gets tray photos until one is chosen and passes the gate', async () => {
    await expect(new HttpVisionAdapter().call('tray', { base64: 'x', hash: 'y' }, [])).rejects.toBeInstanceOf(VisionError)
  })

  it('a traceable item seen on the tray is stored as a reminder for the end check, never a deduction', async () => {
    const img = demoPhoto('tray-1.jpg')
    const a = (await db.appointments.get('v5-n-t3'))! // implant placement
    const { candidates } = await trayCandidates(a)
    const implant = candidates.find((c) => c.category === 'implant')!
    setVisionAdapter(new MockVisionAdapter({ [img.hash]: { items: [{ productId: implant.productId, packs: 1 }], treatment: 'Implant placement', difficulty: 0 } }))
    const out = await runTrayCheck(a.id, img)
    expect(out.seen).toEqual([implant.productId])
    const log = await recordTrayCheck(a.id, out)
    expect(log.seen).toEqual([implant.productId])
    expect((await db.movements.toArray()).some((m) => m.appointmentId === a.id)).toBe(false)
  })
})
