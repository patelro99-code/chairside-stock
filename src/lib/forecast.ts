// v4 milestone 3: learning how much a practice uses, per product and site, from the stock ledger.
// Pure functions: no database. learning.ts feeds them and acts on the answers (always as suggestions, rule A1).
//
// Demand = scanned 'use' movements + use revealed by counts (the level the ledger expected just before a count,
// after receipts and transfers, minus what was counted: a positive gap is use nobody scanned).
// Waste, returns, transfers and adjustments are not demand; they are reported separately.

import { CATEGORY_PRIORS, EMERGENCY, levelsFromRate, PRIOR_WEIGHT_DAYS, serviceLevelFor, zFor, type CategoryPrior } from './priors'
import type { Category, Movement } from './types'

const DAY = 86400000
const dayIndex = (iso: string, start: number) => Math.floor((Date.parse(iso) - start) / DAY)

export interface CountGap { at: string; units: number; days: number; movementId: string }

export interface DemandSeries {
  /** Units used per day, oldest first; the last entry is today. */
  daily: number[]
  start: string
  /** Days of data: from the first movement to today. */
  days: number
  /** Demand events seen: scanned uses plus counts that revealed unscanned use. */
  observations: number
  scanned: number
  unrecorded: number
  /** Not demand. found = counts above what the ledger expected. */
  excluded: { waste: number; returned: number; transferred: number; adjusted: number; found: number }
  gaps: CountGap[]
}

/**
 * Daily demand from one product's movements at one site (pass only those). Unscanned use revealed by a count is
 * spread evenly over the days since the previous count of the same shelf and batch, because it happened somewhere
 * in that week, not on the day of the count. A count on a shelf with no earlier movement is an opening count: no gap.
 */
export function demandSeries(movements: Movement[], now = Date.now(), maxDays = 180): DemandSeries {
  const sorted = [...movements].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  const today = new Date(now); today.setHours(0, 0, 0, 0)
  const end = today.getTime() + DAY
  const earliest = end - maxDays * DAY
  const first = sorted.find((m) => Date.parse(m.at) >= earliest)
  const startDay = first ? new Date(first.at) : new Date(now)
  startDay.setHours(0, 0, 0, 0)
  const start = startDay.getTime()
  const days = Math.max(1, Math.round((end - start) / DAY))
  const daily = new Array<number>(days).fill(0)
  const s: DemandSeries = { daily, start: startDay.toISOString(), days, observations: 0, scanned: 0, unrecorded: 0, excluded: { waste: 0, returned: 0, transferred: 0, adjusted: 0, found: 0 }, gaps: [] }
  const level = new Map<string, number>()
  const lastCount = new Map<string, string>()
  const add = (i: number, u: number) => { if (i >= 0 && i < days) daily[i] += u }
  for (const m of sorted) {
    const k = `${m.locationId}|${m.batchId ?? ''}`
    const inWindow = Date.parse(m.at) >= start
    switch (m.type) {
      case 'count': {
        if (level.has(k)) {
          const gap = (level.get(k) ?? 0) - m.qty
          if (gap > 0 && inWindow) {
            const from = lastCount.get(k) ?? m.at
            const i0 = Math.max(0, dayIndex(from, start) + 1), i1 = dayIndex(m.at, start)
            const span = Math.max(1, i1 - i0 + 1)
            for (let i = i1 - span + 1; i <= i1; i++) add(i, gap / span)
            s.unrecorded += gap
            s.observations++
            s.gaps.push({ at: m.at, units: gap, days: span, movementId: m.id })
          } else if (gap < 0 && inWindow) s.excluded.found += -gap
        }
        level.set(k, m.qty)
        lastCount.set(k, m.at)
        continue
      }
      case 'use':
        if (m.qty < 0 && inWindow) { add(dayIndex(m.at, start), -m.qty); s.scanned += -m.qty; s.observations++ }
        break
      case 'waste': if (inWindow) s.excluded.waste += Math.abs(m.qty); break
      case 'return_out': if (inWindow) s.excluded.returned += Math.abs(m.qty); break
      case 'transfer_in': case 'transfer_out': if (inWindow) s.excluded.transferred += Math.abs(m.qty); break
      case 'adjust':
        // v5: kit not used (end check) or an undone Done hands the kit's use back, so it nets out of demand.
        if ((m.source === 'kit' || m.source === 'end_check') && m.appointmentId) { if (inWindow) { add(dayIndex(m.at, start), -m.qty); s.scanned -= m.qty } }
        else if (inWindow) s.excluded.adjusted += Math.abs(m.qty)
        break
    }
    level.set(k, (level.get(k) ?? 0) + m.qty)
  }
  return s
}

export type Confidence = 'sure' | 'probably' | 'check'
export const CONFIDENCE_WORD: Record<Confidence, string> = { sure: 'sure', probably: 'probably', check: 'check this' }

export interface Forecast {
  perDay: number
  sdPerDay: number
  method: 'ewma' | 'croston' | 'prior'
  /** Average days between uses. Above 1.32 the demand is intermittent and Croston's method is used. */
  adi: number
  days: number
  observations: number
  /** How much the practice's own data counts against the category prior (0 to 1). */
  dataWeight: number
  confidence: Confidence
  /** The rate from the data alone, before blending. */
  observedPerDay: number
}

export const ADI_CUTOFF = 1.32
export const ALPHA = 0.1

function mean(xs: number[]) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0 }

/** Exponentially weighted average and variance for smooth demand. */
export function ewma(daily: number[], alpha = ALPHA) {
  if (!daily.length) return { rate: 0, sd: 0 }
  let rate = mean(daily.slice(0, Math.min(7, daily.length)))
  let v = mean(daily.slice(0, Math.min(7, daily.length)).map((d) => (d - rate) ** 2))
  for (const d of daily) { const e = d - rate; rate += alpha * e; v = (1 - alpha) * (v + alpha * e * e) }
  return { rate, sd: Math.sqrt(v) }
}

/** Croston's method with the Syntetos-Boylan correction, for items used now and then (implants, membranes). */
export function crostonSBA(daily: number[], alpha = ALPHA) {
  const idx = daily.map((d, i) => (d > 0 ? i : -1)).filter((i) => i >= 0)
  if (!idx.length) return { rate: 0, sd: 0 }
  let z = daily[idx[0]]
  let p = idx.length > 1 ? (idx[idx.length - 1] - idx[0]) / (idx.length - 1) : daily.length
  let last = idx[0]
  for (const i of idx.slice(1)) { z += alpha * (daily[i] - z); p += alpha * (i - last - p); last = i }
  const rate = (1 - alpha / 2) * (z / Math.max(1, p))
  const sd = Math.sqrt(mean(daily.map((d) => (d - rate) ** 2)))
  return { rate, sd }
}

export function confidenceFor(days: number, observations: number): Confidence {
  if (days >= 56 && observations >= 8) return 'sure'
  if (days >= 21 && observations >= 3) return 'probably'
  return 'check'
}

/**
 * Pick the method by pattern, then blend with the category prior weighted by days of data, so early suggestions
 * lean on the prior and are cautious: weight = days / (days + PRIOR_WEIGHT_DAYS).
 */
export function forecast(series: DemandSeries, prior: CategoryPrior): Forecast {
  const nz = series.daily.filter((d) => d > 0).length
  const adi = nz ? series.days / nz : Infinity
  const hasData = series.observations > 0
  const method: Forecast['method'] = !hasData ? 'prior' : adi > ADI_CUTOFF ? 'croston' : 'ewma'
  const obs = method === 'croston' ? crostonSBA(series.daily) : method === 'ewma' ? ewma(series.daily) : { rate: 0, sd: 0 }
  const w = series.days / (series.days + PRIOR_WEIGHT_DAYS)
  const perDay = w * obs.rate + (1 - w) * prior.perDay
  const sdPerDay = Math.sqrt(w * obs.sd ** 2 + (1 - w) * prior.sdPerDay ** 2)
  return { perDay, sdPerDay, method, adi, days: series.days, observations: series.observations, dataWeight: w, confidence: confidenceFor(series.days, series.observations), observedPerDay: obs.rate }
}

// ---------- suggested levels ----------

export interface SuggestInput {
  forecast: Forecast
  category: Category
  leadDays: number
  reviewDays: number
  serviceLevels?: Partial<Record<Category, number>>
  /** Kit for booked appointments falling inside lead + review (surgical items), added on top of the baseline. */
  bookedUnits?: number
  /** Kit for booked cases in the next 14 days: implants and components never drop below this (rule A4). */
  booked14?: number
  /** Median days of shelf life left on this item's batches; else the category default is used. */
  shelfLifeDays?: number
  /** The level in force now, if any. */
  current?: { min: number; max: number }
}

export interface SuggestedLevels {
  keepAtLeast: number
  topUpTo: number
  safetyStock: number
  cappedByExpiry: boolean
  floors: string[]
  reason: string
}

export function usageWords(perDay: number): string {
  if (perDay * 7 >= 0.75) return `You use about ${Math.max(1, Math.round(perDay * 7))} a week`
  if (perDay * 30 >= 0.75) return `You use about ${Math.max(1, Math.round(perDay * 30))} a month`
  return 'You use fewer than 1 a month'
}

/**
 * keep at least = demand over (lead + review) + safety stock (+ booked kit); top up to = keep at least + demand over
 * the review period, capped so stock does not expire before it is used. Then the floors that learning never crosses:
 * emergency drugs and kit keep at least their current level; implants and components cover booked cases (A4).
 */
export function suggestLevels(i: SuggestInput): SuggestedLevels {
  const z = zFor(serviceLevelFor(i.category, i.serviceLevels))
  const m = levelsFromRate({ perDay: i.forecast.perDay, sdPerDay: i.forecast.sdPerDay, leadDays: i.leadDays, reviewDays: i.reviewDays, z, extraUnits: i.bookedUnits })
  let { keepAtLeast, topUpTo } = m
  const floors: string[] = []
  const shelf = i.shelfLifeDays ?? CATEGORY_PRIORS[i.category].shelfLifeDays
  const usableBeforeExpiry = Math.floor(i.forecast.perDay * shelf)
  let cappedByExpiry = false
  if (topUpTo > Math.max(keepAtLeast, usableBeforeExpiry)) { topUpTo = Math.max(keepAtLeast, usableBeforeExpiry); cappedByExpiry = true }
  if (EMERGENCY.has(i.category)) {
    const minFloor = Math.max(1, i.current?.min ?? 1), maxFloor = Math.max(2, i.current?.max ?? 2)
    if (keepAtLeast < minFloor) { keepAtLeast = minFloor; floors.push('emergency') }
    if (topUpTo < maxFloor) topUpTo = maxFloor
  }
  if ((i.category === 'implant' || i.category === 'component') && (i.booked14 ?? 0) > keepAtLeast) { keepAtLeast = i.booked14!; floors.push('booked cases') }
  topUpTo = Math.max(topUpTo, keepAtLeast)
  let reason = `${usageWords(i.forecast.perDay)} and delivery takes ${i.leadDays} day${i.leadDays === 1 ? '' : 's'}.`
  // Say where a bigger number comes from, so a person can judge it (A2: a plain reason with every suggestion).
  if (floors.includes('booked cases')) reason += ` ${i.booked14} booked for surgery in the next 2 weeks.`
  else if ((i.bookedUnits ?? 0) > 0) reason += ` Plus ${i.bookedUnits} for booked surgery.`
  if (floors.includes('emergency')) reason += ' Emergency stock never goes below its current level.'
  return { keepAtLeast, topUpTo, safetyStock: m.safetyStock, cappedByExpiry, floors, reason }
}

/** Propose a change only when it is at least 1 unit and at least 15% of the current level. */
export function worthSuggesting(current: { min: number } | undefined, next: { keepAtLeast: number }): boolean {
  if (!current) return next.keepAtLeast >= 1
  const diff = Math.abs(next.keepAtLeast - current.min)
  return diff >= 1 && diff >= 0.15 * Math.max(1, current.min)
}

// ---------- forecast-driven orders ----------

export interface ForecastOrder { units: number; reason: string; projected: number }

/**
 * Order when the stock projected at the earliest possible delivery (on hand + on order - use over the lead time -
 * booked kit) falls below the safety stock. Order up to the top-up level. The reason is plain words.
 */
export function forecastOrder(a: { onHand: number; onOrder: number; perDay: number; leadDays: number; safetyStock: number; topUpTo: number; bookedInLead?: number }): ForecastOrder | null {
  const projected = a.onHand + a.onOrder - a.perDay * a.leadDays - (a.bookedInLead ?? 0)
  if (projected >= a.safetyStock) return null
  const units = Math.max(1, Math.ceil(a.topUpTo - (a.onHand + a.onOrder)))
  const daysLeft = a.perDay > 0 ? Math.max(0, Math.floor(a.onHand / a.perDay)) : undefined
  const reason = daysLeft === undefined ? `Booked cases need it; delivery takes ${a.leadDays}`
    : daysLeft === 0 ? `Runs out now; delivery takes ${a.leadDays}` : `Runs out in about ${daysLeft} day${daysLeft === 1 ? '' : 's'}; delivery takes ${a.leadDays}`
  return { units, reason, projected }
}

// ---------- unusual drops ----------

/**
 * A count gap is unusual when the use it reveals is more than 3 standard deviations above what normal use over the
 * same days would be. Judged against a forecast made without that gap. Neutral wording, no names (A-rules, privacy).
 */
export function isUnusualGap(gap: CountGap, baseline: Pick<Forecast, 'perDay' | 'sdPerDay'>): boolean {
  const expected = baseline.perDay * gap.days
  const sd = baseline.sdPerDay * Math.sqrt(gap.days)
  return gap.units >= 2 && gap.units > expected + 3 * Math.max(sd, 0.5)
}

export const plainName = (name: string) => {
  const words = name.split(' (')[0].split(' ')
  const cut = words.findIndex((w, i) => i > 0 && /\d/.test(w))
  return (cut > 0 ? words.slice(0, cut) : words).join(' ')
}

export function unusualDropText(productName: string, siteName: string) {
  const n = plainName(productName)
  const plural = /s$/i.test(n) ? n : `${n}s`
  return `${plural.charAt(0).toUpperCase()}${plural.slice(1)} went down faster than usual at ${siteName}. Recount?`
}
