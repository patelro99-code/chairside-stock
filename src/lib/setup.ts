// v4 milestone 1: how a practice starts (install day with our team, do it yourselves, or start as you go),
// and who sets minimum levels at the start. Both answers can be changed later in Settings. Every change is audited.

import { db, nowIso, uid } from './db'
import { audit, PRACTICE_ID, requireUser, tx, write } from './repo'
import type { LevelsAtStart, PracticeSetup, SetupMode } from './types'

export const SETUP_ID = 'setup'

export const MODE_LABEL: Record<SetupMode, string> = {
  install_assisted: 'Install day with our team',
  install_self: 'Doing it ourselves with the camera',
  as_you_go: 'Setting levels as we go',
}

export const LEVELS_LABEL: Record<LevelsAtStart, string> = {
  installers: 'Our installers set them',
  practice: 'We set them',
  learn: 'The app learns them',
}

/** A practice with no setup row (any device seeded before v4) is treated as already live. */
export async function getPracticeSetup(): Promise<PracticeSetup> {
  return (await db.practiceSetup.get(SETUP_ID)) ?? { id: SETUP_ID, practiceId: PRACTICE_ID, mode: 'install_self', levelsAtStart: 'practice', status: 'live' }
}

/**
 * Save the start choice. A manager or owner only. Choosing a mode on a practice that has not started moves it to
 * 'in_progress' (install modes) or straight to 'live' (as you go: nothing to install). Changing it later keeps the status.
 */
export async function choosePracticeSetup(patch: { mode?: SetupMode; levelsAtStart?: LevelsAtStart }) {
  const u = await requireUser('edit_settings')
  return tx(async () => {
    const cur = await getPracticeSetup()
    const next: PracticeSetup = { ...cur, ...patch, updatedBy: u.id }
    const at = nowIso()
    if (cur.status === 'not_started' && patch.mode) {
      next.status = patch.mode === 'as_you_go' ? 'live' : 'in_progress'
      next.startedAt = at
      if (next.status === 'live') next.liveAt = at
      // As you go with no places yet: give each of the user's sites a store room, so the first scan has somewhere to land.
      if (patch.mode === 'as_you_go') {
        const all = await db.locations.toArray()
        for (const site of all.filter((l) => l.kind === 'site' && u.siteIds.includes(l.id) && !all.some((c) => c.parentId === l.id))) {
          await write('locations', { id: uid(), practiceId: PRACTICE_ID, parentId: site.id, kind: 'room', name: 'Store room', code: `${site.code}-STORE`, store: true })
        }
      }
    }
    await write('practiceSetup', next)
    await audit(u, 'setup_chosen', 'practice_setup', SETUP_ID, Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(', '))
    return next
  })
}

/** The install is finished (or the practice decides it is good enough): the practice goes live. */
export async function markPracticeLive() {
  const u = await requireUser('edit_settings')
  return tx(async () => {
    const cur = await getPracticeSetup()
    const next: PracticeSetup = { ...cur, status: 'live', liveAt: nowIso(), updatedBy: u.id }
    await write('practiceSetup', next)
    await audit(u, 'setup_live', 'practice_setup', SETUP_ID)
    return next
  })
}
