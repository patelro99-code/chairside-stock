// v5 milestone 7: kits learn, a person decides (A11).

import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { PermissionError, saveKitTemplate, setCurrentUser } from '../lib/repo'
import {
  acceptKitSuggestion, countResiduals, dismissKitSuggestion, oneSided, perCaseFindings, perCaseSentence, perCaseUsage, recomputeKitSuggestions, rubberStamp, shrink,
} from '../lib/kitLearning'
import { ToastProvider } from '../components/ui'
import { KitLearningCard } from '../simple/Suggestions'
import type { AppointmentLog, KitTemplate, Location, Movement } from '../lib/types'

const kit: KitTemplate = { id: 'k', practiceId: 'x', treatment: 'Molar root canal', discipline: 'endodontic', version: 1, lines: [{ match: 'paper point cell', perCase: 2, mode: 'deduct' }, { match: 'sealer', perCase: 1, mode: 'deduct' }] }
const log = (i: number, delta: number, extra: Partial<AppointmentLog> = {}): AppointmentLog => ({
  id: `l${i}`, appointmentId: `a${i}`, siteId: 's', treatment: 'Molar root canal', kind: 'end_check', at: `2026-06-${String(i + 1).padStart(2, '0')}T10:00:00Z`, by: 'u',
  outcome: delta ? 'changes' : 'no_changes', deltas: delta ? [{ match: 'paper point cell', productId: 'pp', delta }] : [], ...extra,
})

describe('per-case learning (pure)', () => {
  it('shrinks toward the kit: (n × mean + 10 × kit) / (n + 10)', () => {
    expect(shrink(12, 3, 2)).toBeCloseTo(56 / 22)
    expect(shrink(0, 0, 2)).toBe(2)
  })

  it('needs at least 8 cases and a difference of at least 0.5', () => {
    const seven = Array.from({ length: 7 }, (_, i) => log(i, 2))
    expect(perCaseFindings([kit], seven)).toEqual([]) // 7 cases: not yet, however big the difference
    const twelve = Array.from({ length: 12 }, (_, i) => log(i, 1))
    const [f] = perCaseFindings([kit], twelve)
    expect(f).toMatchObject({ n: 12, mean: 3, suggested: 3 })
    expect(f.estimate).toBeCloseTo(2.545, 2)
    expect(perCaseSentence(f)).toBe('Molar root canals use about 3 paper point cells, not 2 (12 cases). Update the kit?')
    // 9 cases at +1: (9 × 3 + 20) / 19 = 2.47, under 0.5 away: no card
    expect(perCaseFindings([kit], Array.from({ length: 9 }, (_, i) => log(i, 1)))).toEqual([])
  })

  it('undone appointments do not count, and an edited kit only learns from end checks after the edit', () => {
    const logs = Array.from({ length: 12 }, (_, i) => log(i, 1, i < 6 ? { undoneAt: '2026-07-01T00:00:00Z' } : {}))
    expect(perCaseUsage(kit, kit.lines[0], logs)).toHaveLength(6)
    const edited = { ...kit, editedAt: '2026-06-10T00:00:00Z', editedBy: 'u-dentist' }
    expect(perCaseUsage(edited, edited.lines[0], Array.from({ length: 12 }, (_, i) => log(i, 1)))).toHaveLength(3)
  })
})

const L = (id: string, parentId: string | null, kind: Location['kind'], extra: Partial<Location> = {}): Location => ({ id, practiceId: 'x', parentId, kind, name: id, code: id, ...extra })
const locs = [L('p', null, 'practice'), L('s', 'p', 'site', { name: 'Northgate' }), L('r', 's', 'room'), L('c', 'r', 'cupboard'), L('tu', 'c', 'shelf', { topUp: true })]
let mid = 0
const mv = (loc: string, type: Movement['type'], qty: number, day: number, extra: Partial<Movement> = {}): Movement =>
  ({ id: `m${mid++}`, practiceId: 'x', locationId: loc, productId: 'pp', type, qty, userId: 'u', at: `2026-06-${String(day).padStart(2, '0')}T09:00:00Z`, ...extra })

describe('reconciliation and rubber-stamping (pure)', () => {
  it('a one-sided residual over three counts is flagged; a mixed one is not; top-up shelves are not reconciled here', () => {
    const short = [mv('c', 'count', 10, 1), mv('c', 'use', -2, 2, { source: 'kit' }), mv('c', 'count', 6, 8), mv('c', 'count', 5, 15), mv('c', 'use', -1, 16, { source: 'kit' }), mv('c', 'count', 2, 22)]
    const [r] = countResiduals(short, locs)
    expect(r.gaps.map((g) => g.gap)).toEqual([2, 1, 2])
    expect(oneSided(r)).toBe(1)
    const mixed = [mv('c', 'count', 10, 1), mv('c', 'count', 8, 8), mv('c', 'count', 9, 15), mv('c', 'count', 7, 22)]
    expect(oneSided(countResiduals(mixed, locs)[0])).toBe(0)
    expect(countResiduals([mv('tu', 'count', 10, 1), mv('tu', 'count', 5, 8)], locs)).toEqual([])
  })

  it('rubber-stamp: over 95% "No changes" while counts drift over 20% of what kits took', () => {
    const now = Date.parse('2026-06-28T12:00:00Z')
    const logs = Array.from({ length: 22 }, (_, i) => log(i % 27, 0, { id: `n${i}`, at: `2026-06-${String((i % 26) + 1).padStart(2, '0')}T10:00:00Z` }))
    const kitUse = Array.from({ length: 20 }, (_, i) => mv('c', 'use', -1, (i % 26) + 1, { source: 'kit' }))
    const moves = [mv('c', 'count', 30, 1, { at: '2026-05-31T08:00:00Z' }), ...kitUse, mv('c', 'count', 2, 27)] // 30 - 20 = 10 expected, 2 found: 8 drift of 20 kit units
    const s = rubberStamp('s', logs, moves, locs, now)
    expect(s.noChangeShare).toBe(1)
    expect(s.residualShare).toBeCloseTo(0.4)
    expect(s.flagged).toBe(true)
    expect(s.drift).toEqual([{ productId: 'pp', units: 8 }])
    expect(rubberStamp('s', logs.slice(0, 10), moves, locs, now).flagged).toBe(false) // too few end checks to judge
  })
})

let n = 0
beforeEach(async () => {
  useDatabase(`v5kl-${n++}`)
  await seedDemo(true)
  await setCurrentUser('u-pm')
})

describe('kit learning (seeded)', () => {
  it('the demo history gives the molar root canal card; Accept updates the kit and is not asked again', async () => {
    const out = await recomputeKitSuggestions(['site-n'])
    const s = out.find((x) => x.kind === 'per_case')!
    expect(s.reason).toBe('Molar root canals use about 3 paper point cells, not 2 (12 cases). Update the kit?')
    await setCurrentUser('u-nurse')
    await expect(acceptKitSuggestion(s.id)).rejects.toBeInstanceOf(PermissionError) // a nurse cannot change a kit
    await setCurrentUser('u-pm')
    await acceptKitSuggestion(s.id)
    const t = (await db.kitTemplates.get(s.kitTemplateId))!
    expect(t.lines.find((l) => l.match === 'paper point cell')!.perCase).toBe(3)
    expect(t.editedBy).toBe('u-pm')
    expect((await recomputeKitSuggestions(['site-n'])).filter((x) => x.kind === 'per_case' && x.status === 'open')).toEqual([])
  })

  it('Not now is remembered; nothing changes the kit without a tap', async () => {
    const [s] = (await recomputeKitSuggestions(['site-n'])).filter((x) => x.kind === 'per_case')
    const before = (await db.kitTemplates.get(s.kitTemplateId))!
    await dismissKitSuggestion(s.id)
    const again = await recomputeKitSuggestions(['site-n'])
    expect(again.find((x) => x.id === s.id)!.status).toBe('dismissed')
    expect(await db.kitTemplates.get(s.kitTemplateId)).toEqual(before)
  })

  it('a kit a person edited stays as they left it: older end checks no longer suggest anything', async () => {
    const t = (await db.kitTemplates.where('treatment').equals('Molar root canal').first())!
    await saveKitTemplate(t.id, t.lines.map((l) => (l.match === 'paper point cell' ? { ...l, perCase: 2 } : l)), t.version) // re-saved as 2 on purpose
    expect((await recomputeKitSuggestions(['site-n'])).filter((x) => x.kind === 'per_case' && x.status === 'open')).toEqual([])
  })

  it('the manager card shows one suggestion with Accept, Change and Not now', async () => {
    render(<ToastProvider><MemoryRouter><KitLearningCard siteIds={['site-n']} /></MemoryRouter></ToastProvider>)
    const card = await screen.findByTestId('kit-learning', {}, { timeout: 3000 })
    expect(card.textContent).toMatch(/Molar root canals use about 3 paper point cells, not 2 \(12 cases\)/)
    expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Accept', 'Change', 'Not now'])
    fireEvent.click(screen.getByText('Accept'))
    await waitFor(async () => expect((await db.kitTemplates.where('treatment').equals('Molar root canal').first())!.lines.find((l) => l.match === 'paper point cell')!.perCase).toBe(3))
  })
})
