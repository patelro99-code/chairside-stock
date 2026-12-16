// v5 demo data (seed 8): products for the five disciplines, top-up shelves with fill-to levels in every surgery,
// kit templates, and today's and tomorrow's appointments. New ids only: nothing seeded before v5 changes.
// All names are invented; prices are illustrative, from the existing demo suppliers.

import { db } from './db'
import { PRACTICE_ID } from './repo'
import { standardKitTemplates } from './kits'
import type { Appointment, AppointmentLog, Batch, Category, Discipline, KitTemplate, Location, Movement, Product, StockLevelRule, UsageMode } from './types'

interface V5P {
  name: string; brand?: string; cat: Category; unit: string; batch?: boolean; coshh?: boolean
  offers: [string, number, number][]; mode?: UsageMode; v5: true; image?: string
}

const k = (name: string, unit: string, offers: [string, number, number][], extra: Partial<V5P> = {}): V5P => ({ name, cat: 'consumable', unit, offers, v5: true, ...extra })
const instrument = (name: string, offers: [string, number, number][]): V5P => ({ name, cat: 'instrument', unit: 'each', offers, v5: true })

/** Appended to the seed's product list, so every older product keeps its id. Pack quantities are units per supplier pack. */
export const V5_PRODUCTS: V5P[] = [
  // anaesthetic: a kit item (the command lists local anaesthetic under kits), counted by the cartridge
  k('Mepivacaine 3% plain cartridge', 'cartridge', [['sup-hs', 3290, 50], ['sup-ds', 3150, 50], ['sup-dd', 3220, 50]], { cat: 'medicine', mode: 'kit', batch: true, image: '/demo/packs/mepivacaine.svg' }),
  // restorative
  k('Composite compule A2', 'compule', [['sup-hs', 4900, 20], ['sup-wr', 4690, 20], ['sup-op', 4590, 20]], { batch: true, image: '/demo/packs/composite.svg' }),
  k('Bond unit-dose', 'unit dose', [['sup-hs', 5900, 50], ['sup-ke', 5750, 50]], { batch: true, coshh: true }),
  k('Etchant mini-syringe 37%', 'syringe', [['sup-hs', 1490, 4], ['sup-ds', 1390, 4]], { batch: true, coshh: true }),
  k('Sectional matrix band', 'band', [['sup-hs', 2890, 50], ['sup-op', 2750, 50]]),
  k('Interdental wedge', 'wedge', [['sup-ke', 590, 100], ['sup-ds', 560, 100]]),
  k('Clear matrix strip', 'strip', [['sup-ke', 390, 100], ['sup-ds', 375, 100]]),
  k('Articulating paper strip', 'strip', [['sup-hs', 690, 144], ['sup-ds', 650, 144], ['sup-nf', 640, 144]]),
  k('Polishing disc', 'disc', [['sup-hs', 2450, 50], ['sup-wr', 2390, 50]]),
  // endodontic
  k('Paper point cell 25/.06', 'cell of 6', [['sup-hs', 1290, 12], ['sup-ds', 1190, 12]]),
  k('Gutta percha cell 25/.06', 'cell of 4', [['sup-hs', 1390, 12], ['sup-ds', 1290, 12]]),
  k('Root canal sealer capsule', 'capsule', [['sup-hs', 4590, 10], ['sup-dsi', 4490, 10]], { batch: true, image: '/demo/packs/sealer.svg' }),
  k('Endo irrigation needle 30G', 'needle', [['sup-hs', 1690, 100], ['sup-ds', 1590, 100]]),
  k('EDTA unit-dose 17%', 'unit dose', [['sup-hs', 1890, 20], ['sup-op', 1790, 20]], { batch: true }),
  k('Temporary filling capsule', 'capsule', [['sup-hs', 2190, 20], ['sup-ds', 2090, 20]], { batch: true }),
  k('NiTi retreatment files', 'pack of 3', [['sup-hs', 3490, 1], ['sup-dsi', 3390, 1]], { batch: true }),
  k('Gutta percha solvent unit-dose', 'unit dose', [['sup-hs', 1590, 10]], { batch: true, coshh: true }),
  // prosthodontic
  k('Retraction cord length, size 0', 'pre-cut length', [['sup-hs', 1990, 40], ['sup-ke', 1890, 40]]),
  k('PVS light body cartridge', 'cartridge', [['sup-hs', 2890, 2], ['sup-wr', 2790, 2]], { batch: true, image: '/demo/packs/pvs.svg' }),
  k('PVS putty scoop pair', 'scoop pair', [['sup-hs', 4690, 8], ['sup-wr', 4590, 8]], { batch: true }),
  k('Disposable impression tray', 'tray', [['sup-ke', 990, 12], ['sup-ds', 940, 12], ['sup-nf', 920, 12]]),
  k('Temporary crown material dose', 'dose', [['sup-hs', 5890, 20], ['sup-op', 5690, 20]], { batch: true }),
  k('Temporary cement capsule', 'capsule', [['sup-hs', 1490, 10], ['sup-ds', 1450, 10]], { batch: true }),
  k('Resin cement capsule', 'capsule', [['sup-hs', 6890, 10], ['sup-wr', 6690, 10]], { batch: true }),
  k('Superfloss strand', 'strand', [['sup-ds', 790, 50], ['sup-ke', 820, 50]]),
  k('Impression compound stick', 'stick', [['sup-ke', 1290, 15], ['sup-wr', 1250, 15]]),
  k('Acrylic trimming bur HP', 'bur', [['sup-hs', 1890, 5], ['sup-ds', 1790, 5]]),
  // periodontal
  k('Subgingival irrigation tip', 'tip', [['sup-hs', 1490, 100], ['sup-ds', 1390, 100]]),
  k('Chlorhexidine gel unit-dose 1%', 'unit dose', [['sup-hs', 1190, 25], ['sup-dd', 1150, 25]], { batch: true }),
  k('Prophy paste unit-dose', 'unit dose', [['sup-hs', 1290, 200], ['sup-ds', 1190, 200], ['sup-nf', 1150, 200]]),
  k('Topical anaesthetic gel unit-dose', 'unit dose', [['sup-hs', 1490, 50], ['sup-dd', 1420, 50]], { batch: true }),
  // oral surgery
  k('Surgical blade No.15', 'blade', [['sup-hs', 1290, 100], ['sup-tc', 1190, 100]]),
  k('Suture pack 4-0 resorbable (single)', 'suture pack', [['sup-hs', 3890, 12], ['sup-wr', 3790, 12]], { batch: true }),
  k('Gelatin haemostatic sponge', 'sponge', [['sup-hs', 2490, 10], ['sup-dd', 2390, 10]], { batch: true }),
  k('Sterile drape set', 'set', [['sup-hs', 2290, 10], ['sup-dk', 2150, 10]]),
  // top-up items: never deducted per appointment; their use comes from the weekly shelf check
  k('Sterile gauze swabs', 'pack of 100', [['sup-hs', 390, 1], ['sup-ds', 350, 1], ['sup-nf', 340, 1]], { mode: 'top_up' }),
  k('3-in-1 syringe tips', 'bag of 250', [['sup-ke', 1490, 1], ['sup-ds', 1390, 1]], { mode: 'top_up' }),
  k('High-volume suction tips', 'bag of 100', [['sup-ke', 890, 1], ['sup-ds', 850, 1], ['sup-nf', 830, 1]], { mode: 'top_up' }),
  // instruments: checked for readiness (sterilised, on the tray), never deducted
  instrument('Endo motor and apex locator', [['sup-dsi', 189000, 1]]),
  instrument('Ultrasonic scaler insert', [['sup-hs', 8900, 1]]),
  instrument('Periodontal hand instrument set', [['sup-hs', 24500, 1]]),
  instrument('Extraction instrument set', [['sup-hs', 32000, 1]]),
  instrument('Surgical drill kit for implants', [['sup-st', 145000, 1]]),
]

/** Fill-to levels for each surgery's top-up shelf (product name → units). */
export const TOP_UP_FILL: Record<string, number> = {
  'Nitrile exam gloves M': 4, 'Nitrile exam gloves S': 2, 'Type IIR face masks': 3, 'Patient bibs': 1, 'Saliva ejectors': 2, 'Cotton rolls No.2': 1,
  'Sterile gauze swabs': 2, '3-in-1 syringe tips': 1, 'High-volume suction tips': 2, 'Rubber dam sheets medium': 1, 'Sodium hypochlorite 3% 500ml': 1,
}
const SURGERY_ONLY = new Set(['Rubber dam sheets medium', 'Sodium hypochlorite 3% 500ml'])

/** How full each top-up shelf is in the demo: Northgate's Surgery 2 and implant suite are below half, to show the restock. */
const SHELF_FILL: Record<string, number> = { 'site-n-surg1': 1, 'site-n-surg2': 0.3, 'site-n-imp': 0.4, 'site-s-surg1': 1, 'site-s-surg2': 0.75, 'site-s-imp': 1 }

/** Store quantities per site for v5 kit items; anything not listed gets 16 at Northgate and 14 at Southbank. */
const STORE_QTY: Record<string, [number, number]> = {
  // the demo shortfall: Northgate is low on sealer capsules for tomorrow's root canals; Southbank has spare
  'Root canal sealer capsule': [1, 9],
  'Surgical drill kit for implants': [0, 0], 'Endo motor and apex locator': [0, 0], 'Ultrasonic scaler insert': [0, 0],
  'Periodontal hand instrument set': [0, 0], 'Extraction instrument set': [0, 0],
}
/** Instruments live in the rooms that use them. */
const INSTRUMENT_ROOMS: Record<string, string[]> = {
  'Surgical drill kit for implants': ['imp'], 'Endo motor and apex locator': ['surg1', 'surg2'], 'Ultrasonic scaler insert': ['surg1', 'surg2'],
  'Periodontal hand instrument set': ['surg1'], 'Extraction instrument set': ['surg1', 'imp'],
}

const isoIn = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10) }

// Written as a table so the day reads like a diary.
const DIARY: { id: string; site: string; day: number; time: string; room: string; treatment: string; discipline: Discipline; clinician: string }[] = [
  // today, Northgate
  { id: 'v5-n-t1', site: 'site-n', day: 0, time: '08:45', room: 'surg1', treatment: 'Composite filling (posterior)', discipline: 'restorative', clinician: 'u-dentist' },
  { id: 'v5-n-t2', site: 'site-n', day: 0, time: '09:30', room: 'surg2', treatment: 'Molar root canal', discipline: 'endodontic', clinician: 'u-dentist' },
  { id: 'v5-n-t3', site: 'site-n', day: 0, time: '10:00', room: 'imp', treatment: 'Implant placement', discipline: 'oral_surgery', clinician: 'u-assoc' },
  { id: 'v5-n-t4', site: 'site-n', day: 0, time: '11:15', room: 'surg1', treatment: 'Simple extraction', discipline: 'oral_surgery', clinician: 'u-dentist' },
  { id: 'v5-n-t5', site: 'site-n', day: 0, time: '13:30', room: 'surg2', treatment: 'Crown fit', discipline: 'prosthodontic', clinician: 'u-dentist' },
  { id: 'v5-n-t6', site: 'site-n', day: 0, time: '14:30', room: 'surg1', treatment: 'Periodontal maintenance', discipline: 'periodontal', clinician: 'u-dentist' },
  { id: 'v5-n-t7', site: 'site-n', day: 0, time: '15:30', room: 'surg2', treatment: 'Anterior root canal', discipline: 'endodontic', clinician: 'u-dentist' },
  // today, Southbank
  { id: 'v5-s-t1', site: 'site-s', day: 0, time: '09:00', room: 'surg1', treatment: 'Composite filling (anterior)', discipline: 'restorative', clinician: 'u-dentist' },
  { id: 'v5-s-t2', site: 'site-s', day: 0, time: '10:30', room: 'surg2', treatment: 'Root surface debridement', discipline: 'periodontal', clinician: 'u-dentist' },
  { id: 'v5-s-t3', site: 'site-s', day: 0, time: '14:00', room: 'surg1', treatment: 'Denture fit', discipline: 'prosthodontic', clinician: 'u-dentist' },
  // tomorrow, Northgate (the surgical list a1, a2, a3, a6, a7 is already booked for tomorrow too)
  { id: 'v5-n-m1', site: 'site-n', day: 1, time: '08:45', room: 'surg1', treatment: 'Molar root canal', discipline: 'endodontic', clinician: 'u-dentist' },
  { id: 'v5-n-m2', site: 'site-n', day: 1, time: '09:45', room: 'surg2', treatment: 'Composite filling (posterior)', discipline: 'restorative', clinician: 'u-dentist' },
  { id: 'v5-n-m3', site: 'site-n', day: 1, time: '11:00', room: 'surg1', treatment: 'Crown preparation and impression', discipline: 'prosthodontic', clinician: 'u-dentist' },
  { id: 'v5-n-m4', site: 'site-n', day: 1, time: '13:30', room: 'surg2', treatment: 'Molar root canal', discipline: 'endodontic', clinician: 'u-dentist' },
  { id: 'v5-n-m5', site: 'site-n', day: 1, time: '14:30', room: 'surg1', treatment: 'Root surface debridement', discipline: 'periodontal', clinician: 'u-dentist' },
  { id: 'v5-n-m6', site: 'site-n', day: 1, time: '15:30', room: 'surg2', treatment: 'Anterior root canal', discipline: 'endodontic', clinician: 'u-dentist' },
  { id: 'v5-n-m7', site: 'site-n', day: 1, time: '16:15', room: 'surg1', treatment: 'Denture impressions', discipline: 'prosthodontic', clinician: 'u-dentist' },
  // tomorrow, Southbank
  { id: 'v5-s-m1', site: 'site-s', day: 1, time: '09:00', room: 'surg1', treatment: 'Bridge fit', discipline: 'prosthodontic', clinician: 'u-dentist' },
  { id: 'v5-s-m2', site: 'site-s', day: 1, time: '10:00', room: 'surg2', treatment: 'Root canal re-treatment', discipline: 'endodontic', clinician: 'u-dentist' },
  { id: 'v5-s-m3', site: 'site-s', day: 1, time: '11:30', room: 'imp', treatment: 'Implant second stage', discipline: 'oral_surgery', clinician: 'u-assoc' },
]

export const V5_APPOINTMENTS = (): Appointment[] => DIARY.map((d) => ({
  id: d.id, siteId: d.site, date: isoIn(d.day), time: d.time, roomId: `${d.site}-${d.room}`, treatment: d.treatment, discipline: d.discipline,
  clinicianId: d.clinician, status: 'booked', version: 1,
}))

/**
 * Demo history for kit learning: the last 12 molar root canals at Northgate each used one more cell of paper points
 * than the kit says, so the manager sees "Molar root canals use about 3 … not 2 (12 cases)". Logs only: these past
 * appointments are history, written before backflushing existed, so they carry no stock movements.
 */
function pastMolarLogs(): { appts: Appointment[]; logs: AppointmentLog[] } {
  const appts: Appointment[] = []
  const logs: AppointmentLog[] = []
  for (let i = 0; i < 12; i++) {
    const day = -2 - i * 2
    const id = `v5-hist-${i + 1}`
    const at = `${isoIn(day)}T11:${String(10 + i).padStart(2, '0')}:00.000Z`
    appts.push({ id, siteId: 'site-n', date: isoIn(day), time: '10:00', roomId: i % 2 ? 'site-n-surg2' : 'site-n-surg1', treatment: 'Molar root canal', discipline: 'endodontic', clinicianId: 'u-dentist', status: 'done', doneAt: at, doneBy: 'u-nurse', version: 2 })
    logs.push({
      id: `v5-log-${i + 1}`, appointmentId: id, siteId: 'site-n', treatment: 'Molar root canal', discipline: 'endodontic', kind: 'end_check', at, by: 'u-nurse',
      seconds: 9 + (i % 4) * 2, taps: 3, outcome: 'changes', deltas: [{ match: 'paper point cell', productId: '', delta: 1 }],
    })
  }
  return { appts, logs }
}

export async function seedChairside(args: { products: Product[]; batches: Batch[] }) {
  const byName = new Map(args.products.map((p) => [p.name, p]))
  const pid = (name: string) => { const p = byName.get(name); if (!p) throw new Error(`seed: no product ${name}`); return p.id }
  const lotsOf = (productId: string) => args.batches.filter((b) => b.productId === productId)
  const at = new Date(Date.now() - 3 * 86400000).toISOString()
  const locations: Location[] = []
  const rules: StockLevelRule[] = []
  const movements: Movement[] = []
  let n = 0
  const put = (locationId: string, productId: string, qty: number) => {
    if (qty <= 0) return
    const lots = lotsOf(productId)
    if (lots.length) {
      const a = Math.min(qty, 2)
      movements.push({ id: `m5-${n++}`, practiceId: PRACTICE_ID, locationId, productId, batchId: lots[0].id, type: 'count', qty: a, userId: 'u-nurse', at })
      if (qty - a > 0) movements.push({ id: `m5-${n++}`, practiceId: PRACTICE_ID, locationId, productId, batchId: lots[1].id, type: 'count', qty: qty - a, userId: 'u-nurse', at })
    } else movements.push({ id: `m5-${n++}`, practiceId: PRACTICE_ID, locationId, productId, type: 'count', qty, userId: 'u-nurse', at })
  }

  for (const site of ['site-n', 'site-s']) {
    const code = site === 'site-n' ? 'N' : 'S'
    // top-up shelves, one per surgery
    for (const room of ['surg1', 'surg2', 'imp']) {
      const shelf = `${site}-${room}-tu`
      locations.push({ id: shelf, practiceId: PRACTICE_ID, parentId: `${site}-${room}-c1`, kind: 'shelf', name: 'Top-up shelf', code: `${code}-${room.toUpperCase()}-TU`, topUp: true })
      for (const [name, fill] of Object.entries(TOP_UP_FILL)) {
        if (room === 'imp' && SURGERY_ONLY.has(name)) continue
        const productId = pid(name)
        rules.push({ id: `r5-tu-${productId}-${shelf}`, locationId: shelf, productId, min: Math.floor(fill / 2), max: fill, source: 'practice' })
        put(shelf, productId, Math.round(fill * (SHELF_FILL[`${site}-${room}`] ?? 1)))
      }
    }
    // v5 products: store levels and stock, kit items by the chair, instruments in their rooms
    V5_PRODUCTS.forEach((p, i) => {
      const productId = pid(p.name)
      const [qn, qs] = STORE_QTY[p.name] ?? [16, 14]
      const q = site === 'site-n' ? qn : qs
      if (p.cat === 'instrument') {
        for (const room of INSTRUMENT_ROOMS[p.name] ?? []) put(`${site}-${room}-c1-sh1`, productId, 1)
        return
      }
      const shelf = `${site}-stock-c1-sh${(i % 3) + 1}`
      rules.push({ id: `r5-${productId}-${site}`, locationId: shelf, productId, min: p.name === 'Root canal sealer capsule' ? 4 : 6, max: p.name === 'Root canal sealer capsule' ? 10 : 24, source: 'practice' })
      put(shelf, productId, q)
      if (p.mode !== 'top_up' && p.name !== 'Root canal sealer capsule') for (const room of ['surg1', 'surg2']) put(`${site}-${room}-c1-sh2`, productId, 4)
    })
  }

  const { templates, unmatched } = standardKitTemplates(args.products, PRACTICE_ID)
  if (unmatched.length) throw new Error(`seed: kit lines with no product: ${unmatched.map((u) => `${u.treatment}: ${u.match}`).join(', ')}`)
  const hist = pastMolarLogs()
  for (const l of hist.logs) l.deltas = l.deltas!.map((d) => ({ ...d, productId: pid('Paper point cell 25/.06') }))

  await db.locations.bulkAdd(locations)
  await db.rules.bulkAdd(rules)
  await db.movements.bulkAdd(movements)
  await db.kitTemplates.bulkAdd(templates satisfies KitTemplate[])
  await db.appointments.bulkAdd([...V5_APPOINTMENTS(), ...hist.appts])
  await db.appointmentLogs.bulkAdd(hist.logs)
}
