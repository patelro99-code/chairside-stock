// v4 milestone 5: the vision layer. (Usage metering first; the adapters follow in milestone 5.)

import { db } from './db'
import { PRACTICE_ID } from './repo'

export const monthOf = (d = new Date()) => d.toISOString().slice(0, 7)

/** Photos checked this calendar month for this practice, and which provider answered. */
export async function monthUsage(month = monthOf()) {
  const rows = (await db.visionUsage.where('month').equals(month).toArray()).filter((r) => r.practiceId === PRACTICE_ID && r.outcome !== 'refused_cap' && r.outcome !== 'off')
  return { photos: rows.reduce((s, r) => s + r.photos, 0), costUnits: rows.reduce((s, r) => s + r.costUnits, 0), provider: rows.at(-1)?.provider ?? 'mock' }
}
