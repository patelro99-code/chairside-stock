// v4: what the app assumes about an item before it has watched the practice use it, in one editable table.
// These are cautious starting points, not facts about any practice: every number is replaced by the practice's own
// usage as days of data build up (see forecast.ts, blend()). Edit them here.

import type { Category } from './types'

export interface CategoryPrior {
  /** Units used per day at one site, before any data. */
  perDay: number
  /** Day-to-day variability (standard deviation of daily use). */
  sdPerDay: number
  /** Typical shelf life when there are no batches with expiry dates to go on. */
  shelfLifeDays: number
}

export const CATEGORY_PRIORS: Record<Category, CategoryPrior> = {
  consumable: { perDay: 0.3, sdPerDay: 0.6, shelfLifeDays: 730 },
  medicine: { perDay: 0.2, sdPerDay: 0.5, shelfLifeDays: 540 },
  implant: { perDay: 0.05, sdPerDay: 0.25, shelfLifeDays: 1825 },
  component: { perDay: 0.05, sdPerDay: 0.25, shelfLifeDays: 1825 },
  biomaterial: { perDay: 0.05, sdPerDay: 0.25, shelfLifeDays: 730 },
  emergency_drug: { perDay: 0.01, sdPerDay: 0.1, shelfLifeDays: 365 },
  emergency_kit: { perDay: 0.005, sdPerDay: 0.07, shelfLifeDays: 1825 },
  instrument: { perDay: 0.01, sdPerDay: 0.1, shelfLifeDays: 3650 },
}

/** Chance of not running out between deliveries. 99% for clinical items, 95% for consumables. Settings can override per category. */
export const DEFAULT_SERVICE_LEVEL: Record<Category, number> = {
  implant: 0.99, component: 0.99, biomaterial: 0.99, medicine: 0.99, emergency_drug: 0.99, emergency_kit: 0.99,
  consumable: 0.95, instrument: 0.95,
}

/** Days of data at which the practice's own rate and the prior count equally. Smaller = trust data sooner. */
export const PRIOR_WEIGHT_DAYS = 30

/** Categories that learning and "change small amounts automatically" never lower or touch on their own (rules A1, A4). */
export const PROTECTED: ReadonlySet<Category> = new Set(['emergency_drug', 'emergency_kit', 'implant', 'component', 'biomaterial', 'medicine'])
export const EMERGENCY: ReadonlySet<Category> = new Set(['emergency_drug', 'emergency_kit'])
/** Emergency drugs and kit with no rule yet keep at least this many (they are rarely used, so data would drive them to zero). */
export const EMERGENCY_FLOOR = { min: 1, max: 2 }

/** z for a one-sided service level (inverse standard normal), Acklam's approximation; good to about 1e-9. */
export function zFor(p: number): number {
  const q = Math.min(0.999999, Math.max(0.5, p))
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239]
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572]
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783]
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416]
  const plow = 0.02425
  if (q > 1 - plow) {
    const r = Math.sqrt(-2 * Math.log(1 - q))
    return -(((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1)
  }
  const r = q - 0.5, s = r * r
  return (((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1)
}

export interface LevelMaths {
  /** Reorder point: demand over lead time + review period, plus safety stock. */
  keepAtLeast: number
  /** Order up to this. */
  topUpTo: number
  safetyStock: number
}

/**
 * keep at least = demand over (lead + review) + safety stock; safety stock = z x daily sd x sqrt(lead + review);
 * top up to = keep at least + demand over the review period (at least one more than keep at least).
 * Whole units. Booked kit for the window is added on top by the caller.
 */
export function levelsFromRate(args: { perDay: number; sdPerDay: number; leadDays: number; reviewDays: number; z: number; extraUnits?: number }): LevelMaths {
  const window = Math.max(0, args.leadDays) + Math.max(0, args.reviewDays)
  const safetyStock = args.z * args.sdPerDay * Math.sqrt(window)
  const keepAtLeast = Math.max(1, Math.ceil(args.perDay * window + safetyStock + (args.extraUnits ?? 0) - 1e-9))
  const topUpTo = Math.max(keepAtLeast + 1, keepAtLeast + Math.ceil(args.perDay * Math.max(0, args.reviewDays) - 1e-9))
  return { keepAtLeast, topUpTo, safetyStock }
}

export const serviceLevelFor = (category: Category, overrides: Partial<Record<Category, number>> = {}) => overrides[category] ?? DEFAULT_SERVICE_LEVEL[category]

/** The cautious first suggestion for an item with no history: the category prior through the same maths. */
export function priorLevels(category: Category, leadDays: number, reviewDays: number, overrides?: Partial<Record<Category, number>>): LevelMaths {
  const p = CATEGORY_PRIORS[category]
  const m = levelsFromRate({ perDay: p.perDay, sdPerDay: p.sdPerDay, leadDays, reviewDays, z: zFor(serviceLevelFor(category, overrides)) })
  if (EMERGENCY.has(category)) return { ...m, keepAtLeast: Math.max(m.keepAtLeast, EMERGENCY_FLOOR.min), topUpTo: Math.max(m.topUpTo, EMERGENCY_FLOOR.max) }
  return m
}
