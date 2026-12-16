// v5 milestone 6: running a tray check for an appointment. The photo goes through the one vision door (cap, schema,
// one retry, metering) and is then dropped: it is never written to the photo store, never becomes a product reference,
// and only the outcome is kept (A10). Nothing here changes stock (A8).

import { db, uid } from './db'
import { audit, getSettings, requireUser, tx, write, ConflictError } from './repo'
import { runVision, type VisionCandidate, type VisionImage } from './vision'
import { lineProducts, templateFor, usageModeOf } from './kits'
import { traceableSeen, trayDecision, type TrayDecision, type TrayResult } from './tray'
import { MAX_CANDIDATES } from './visionSchema'
import type { Appointment, AppointmentLog } from './types'

export interface TrayCheckOutcome { decision: TrayDecision; result: TrayResult; seen: string[]; treatments: string[] }

/** What the photo is compared against: every treatment with a kit, and the products of the booked kit first. */
export async function trayCandidates(a: Appointment): Promise<{ candidates: VisionCandidate[]; treatments: string[] }> {
  const [templates, products] = await Promise.all([db.kitTemplates.toArray(), db.products.toArray()])
  const booked = templateFor(templates, a.treatment)
  const order = [booked, ...templates.filter((t) => t !== booked && t.discipline === booked?.discipline), ...templates.filter((t) => t !== booked && t.discipline !== booked?.discipline)].filter(Boolean)
  const seen = new Set<string>()
  const out: VisionCandidate[] = []
  const full = new Map(products.map((p) => [p.id, p]))
  for (const t of order) for (const l of t!.lines) for (const lite of lineProducts(l, products)) {
    const p = full.get(lite.id)!
    if (seen.has(p.id) || out.length >= MAX_CANDIDATES || usageModeOf(p) === 'top_up') continue
    seen.add(p.id)
    out.push({ productId: p.id, name: p.name, brand: p.brand, unit: p.unit, unitsPerPack: 1, category: p.category, hintPacks: t === booked ? 1 : undefined })
  }
  return { candidates: out, treatments: templates.map((t) => t.treatment) }
}

/** Run the tray check. The image is used for this call only. */
export async function runTrayCheck(appointmentId: string, image: VisionImage): Promise<TrayCheckOutcome> {
  await requireUser('mark_done')
  const s = await getSettings()
  if (!s.trayCheck) throw new Error('Tray photo checks are turned off in Settings')
  const a = await db.appointments.get(appointmentId)
  if (!a) throw new Error('Appointment not found')
  const { candidates, treatments } = await trayCandidates(a)
  const result = await runVision('tray', image, candidates, { treatments, booked: a.treatment })
  const traceable = new Set(candidates.filter((c) => ['implant', 'component', 'biomaterial', 'medicine', 'emergency_drug'].includes(c.category)).map((c) => c.productId))
  const products = new Map((await db.products.toArray()).map((p) => [p.id, p]))
  const tIds = new Set([...traceable].filter((id) => { const p = products.get(id); return p && usageModeOf(p) === 'traceable' }))
  return { decision: trayDecision(a.treatment, treatments, result), result, seen: traceableSeen(result, tIds), treatments }
}

/**
 * Keep the outcome of a tray check: what was suggested, how sure, and what the person chose. If they chose a
 * different treatment from the booking, the appointment's treatment is corrected (audited) so Done deducts the right
 * kit. No photo, no image hash, no boxes are stored.
 */
export async function recordTrayCheck(appointmentId: string, out: Pick<TrayCheckOutcome, 'decision' | 'seen'>, chosen?: string, version?: number): Promise<AppointmentLog> {
  const u = await requireUser('mark_done')
  return tx(async () => {
    const a = await db.appointments.get(appointmentId)
    if (!a) throw new Error('Appointment not found')
    if (version !== undefined && (a.version ?? 1) !== version) throw new ConflictError('This appointment changed on another phone. Have another look.')
    const d = out.decision
    const outcome: AppointmentLog['outcome'] = d.kind === 'retake' ? 'retake' : d.kind === 'agree' ? 'agreed' : d.kind === 'which' ? 'disagreed' : 'nothing'
    const log: AppointmentLog = {
      id: uid(), appointmentId: a.id, siteId: a.siteId, treatment: a.treatment, discipline: a.discipline, kind: 'tray_check', at: new Date().toISOString(), by: u.id,
      outcome, suggestedTreatment: d.kind === 'which' ? d.suggested : d.kind === 'agree' ? d.treatment : null,
      confidence: d.kind === 'which' || d.kind === 'agree' ? Math.round(d.posterior * 100) / 100 : undefined,
      chosenTreatment: chosen, seen: out.seen.length ? out.seen : undefined,
    }
    await write('appointmentLogs', log)
    if (chosen && chosen !== a.treatment) {
      const t = templateFor(await db.kitTemplates.toArray(), chosen)
      await write('appointments', { ...a, treatment: chosen, discipline: t?.discipline ?? a.discipline, version: (a.version ?? 1) + 1 })
      await audit(u, 'appointment_treatment_corrected', 'appointment', a.id, `${a.treatment} → ${chosen} (person chose after a tray check)`)
    }
    return log
  })
}
