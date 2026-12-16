// v4 milestone 4: installers and install day.

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { db, useDatabase } from '../lib/db'
import { seedDemo, seedEmptyPractice } from '../lib/seed'
import { PermissionError, setCurrentUser } from '../lib/repo'
import { addPlace, assignRoom, bindLabel, createInstallGrant, issueLabels, lockLocation, LockedError, revokeInstallGrant, setChecklist, startInstall, unlockLocation } from '../lib/install'
import { installView, searchCatalogue } from '../lib/installPortal'
import { resolveScan } from '../lib/lookup'
import { approvePO } from '../lib/purchasing'
import { listAudit, listImplantRecords, listInvoices } from '../lib/reads'
import { locationQrPayload } from '../lib/gs1'
import { choosePracticeSetup } from '../lib/setup'
import { saveStartLevel } from '../lib/levels'

let n = 0
let sessionId = ''
beforeEach(async () => {
  useDatabase(`v4install-${n++}`)
  await seedEmptyPractice()
  await setCurrentUser('u-pm')
  await choosePracticeSetup({ mode: 'install_assisted', levelsAtStart: 'installers' })
  sessionId = (await startInstall('assisted', 'site-n')).id
})

describe('install grants', () => {
  it('an active grant lets an installer work; an expired or revoked grant blocks every installer action', async () => {
    await setCurrentUser('inst-robin')
    const room = await addPlace(sessionId, 'site-n', 'room', 'Surgery 1')
    const cup = await addPlace(sessionId, room.id, 'cupboard')
    const actions: [string, () => Promise<unknown>][] = [
      ['view', () => installView('site-n')],
      ['checklist', () => setChecklist(sessionId, { labels: true })],
      ['assign', () => assignRoom(sessionId, room.id, 'inst-robin')],
      ['add place', () => addPlace(sessionId, room.id, 'cupboard')],
      ['labels', () => issueLabels(sessionId, 2)],
      ['bind', () => bindLabel(sessionId, 'ABCDEF', cup.id, 'shelf')],
      ['lock', () => lockLocation(sessionId, cup.id)],
      ['levels', () => saveStartLevel(cup.id, 'prod-1', 2, 4)],
    ]
    for (const [, run] of actions) await run() // all fine while the grant is live
    await setCurrentUser('u-pm')
    const [grant] = await db.installGrants.toArray()
    await revokeInstallGrant(grant.id)
    await setCurrentUser('inst-robin')
    for (const [what, run] of actions) await expect(run(), what).rejects.toBeInstanceOf(PermissionError)
    // and an expired one: a new grant that started 8 days ago
    await setCurrentUser('u-pm')
    await createInstallGrant({ siteIds: ['site-n'], installerIds: ['inst-robin'], startsAt: new Date(Date.now() - 8 * 86400000).toISOString() })
    await setCurrentUser('inst-robin')
    for (const [what, run] of actions) await expect(run(), what).rejects.toBeInstanceOf(PermissionError)
  })

  it('a grant for another site does not reach this one; one without the scope is refused', async () => {
    await setCurrentUser('u-pm')
    for (const g of await db.installGrants.toArray()) await revokeInstallGrant(g.id)
    await createInstallGrant({ siteIds: ['site-s'], installerIds: ['inst-casey'] })
    await createInstallGrant({ siteIds: ['site-n'], installerIds: ['inst-robin'], scopes: ['capture'] })
    await setCurrentUser('inst-casey')
    await expect(addPlace(sessionId, 'site-n', 'room')).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('inst-robin')
    await expect(addPlace(sessionId, 'site-n', 'room')).rejects.toBeInstanceOf(PermissionError) // capture only
  })

  it('only a manager or owner can grant or revoke access', async () => {
    await setCurrentUser('u-nurse')
    await expect(createInstallGrant({ siteIds: ['site-n'], installerIds: ['inst-robin'] })).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('inst-robin')
    await expect(createInstallGrant({ siteIds: ['site-n'], installerIds: ['inst-robin'] })).rejects.toBeInstanceOf(PermissionError)
  })
})

describe('what an installer never sees', () => {
  it('cannot approve orders, read invoices, implant records or the audit log', async () => {
    useDatabase(`v4install-full-${n++}`)
    await seedDemo(true)
    await setCurrentUser('u-pm')
    await createInstallGrant({ siteIds: ['site-n', 'site-s'], installerIds: ['inst-robin'] })
    await setCurrentUser('inst-robin')
    await expect(approvePO('po-4')).rejects.toBeInstanceOf(PermissionError)
    await expect(listInvoices()).rejects.toBeInstanceOf(PermissionError)
    await expect(listImplantRecords()).rejects.toBeInstanceOf(PermissionError)
    await expect(listAudit()).rejects.toBeInstanceOf(PermissionError)
  })

  it('install reads carry no prices or staff details', async () => {
    await setCurrentUser('inst-robin')
    await addPlace(sessionId, 'site-n', 'room', 'Surgery 1')
    const view = JSON.stringify(await installView('site-n'))
    const cat = JSON.stringify(await searchCatalogue('gloves'))
    for (const s of [view, cat]) expect(s).not.toMatch(/pricePence|totalPence|subtotal|invoice|caseRef|siteIds|"role"/)
    expect(cat).toMatch(/Nitrile exam gloves/)
  })

  it('no file under src/install/ imports src/lib/db', () => {
    const dir = resolve(process.cwd(), 'src/install')
    for (const f of readdirSync(dir)) expect(readFileSync(resolve(dir, f), 'utf8'), f).not.toMatch(/from ['"]\.\.\/lib\/db['"]/)
  })
})

describe('labels and rooms', () => {
  it('an unassigned label resolves as such, binds once, then is the place everywhere', async () => {
    await setCurrentUser('inst-robin')
    const room = await addPlace(sessionId, 'site-n', 'room', 'Surgery 2')
    const { codes } = await issueLabels(sessionId, 3)
    expect(codes.every((c) => /^[A-Z2-9]{6}$/.test(c))).toBe(true)
    const r = await resolveScan(locationQrPayload(codes[0]))
    expect(r).toMatchObject({ kind: 'unassigned_label', code: codes[0] })
    const cup = await bindLabel(sessionId, codes[0], room.id, 'cupboard')
    expect(cup.name).toBe('Cupboard 1')
    const drawerCode = codes[1]
    await bindLabel(sessionId, codes[2], cup.id, 'drawer')
    await bindLabel(sessionId, codes[1], cup.id, 'drawer')
    await expect(bindLabel(sessionId, drawerCode, cup.id, 'drawer')).rejects.toThrow(/already on another place/)
    await expect(bindLabel(sessionId, codes[0], room.id, 'cupboard')).rejects.toThrow(/already on another place/)
    const again = await resolveScan(locationQrPayload(codes[0]))
    expect(again).toMatchObject({ kind: 'location', location: { id: cup.id } })
    expect((await db.locations.where('parentId').equals(cup.id).toArray()).map((l) => l.name).sort()).toEqual(['Drawer 1', 'Drawer 2'])
    // a random code nobody printed still resolves as a label (it could be a spare); an odd code is unknown
    expect((await resolveScan('CSLOC:not-a-label')).kind).toBe('unknown')
  })

  it('two installers working on different rooms produce one consistent location tree', async () => {
    await setCurrentUser('inst-robin')
    const a = await addPlace(sessionId, 'site-n', 'room', 'Surgery 1')
    const b = await addPlace(sessionId, 'site-n', 'room', 'Implant suite')
    await assignRoom(sessionId, a.id, 'inst-robin')
    await assignRoom(sessionId, b.id, 'inst-casey')
    const { codes } = await issueLabels(sessionId, 8)
    // interleave the two people's scans, as two phones would
    for (let i = 0; i < 4; i++) {
      await setCurrentUser('inst-robin'); await bindLabel(sessionId, codes[i], a.id, 'cupboard')
      await setCurrentUser('inst-casey'); await bindLabel(sessionId, codes[4 + i], b.id, 'cupboard')
    }
    const locs = await db.locations.toArray()
    const ids = new Set(locs.map((l) => l.id))
    expect(locs.every((l) => !l.parentId || ids.has(l.parentId))).toBe(true)
    expect(new Set(locs.map((l) => l.code)).size).toBe(locs.length)
    for (const room of [a, b]) expect(locs.filter((l) => l.parentId === room.id).map((l) => l.name).sort()).toEqual(['Cupboard 1', 'Cupboard 2', 'Cupboard 3', 'Cupboard 4'])
    await setCurrentUser('inst-robin')
    const v = (await installView('site-n'))!
    expect(v.rooms[0].room.id).toBe(a.id) // my rooms first
    expect(v.rooms[0].mine).toBe(true)
    expect(v.rooms.find((r) => r.room.id === b.id)!.cupboards).toBe(4)
  })

  it('two people never capture the same place at once: a soft lock that lapses', async () => {
    await setCurrentUser('inst-robin')
    const room = await addPlace(sessionId, 'site-n', 'room', 'Surgery 1')
    const cup = await addPlace(sessionId, room.id, 'cupboard')
    const t0 = Date.now()
    await lockLocation(sessionId, cup.id, t0)
    expect((await db.installSessions.get(sessionId))!.status).toBe('capturing')
    await setCurrentUser('inst-casey')
    await expect(lockLocation(sessionId, cup.id, t0 + 60000)).rejects.toBeInstanceOf(LockedError)
    await expect(lockLocation(sessionId, cup.id, t0 + 60000)).rejects.toThrow(/Robin is photographing this now/)
    await lockLocation(sessionId, cup.id, t0 + 16 * 60000) // lapsed
    await setCurrentUser('inst-robin')
    await unlockLocation(sessionId, cup.id) // not Robin's any more: no change
    expect((await db.installSessions.get(sessionId))!.locks[cup.id].by).toBe('inst-casey')
  })

  it('a self-install uses the same session with practice users: managers create places, nurses capture', async () => {
    const self = await startInstall('self', 'site-s')
    await setCurrentUser('u-nurse2')
    await expect(addPlace(self.id, 'site-s', 'room')).rejects.toBeInstanceOf(PermissionError)
    await setCurrentUser('u-pm')
    const room = await addPlace(self.id, 'site-s', 'room', 'Surgery 1')
    const cup = await addPlace(self.id, room.id, 'cupboard')
    await setCurrentUser('u-nurse2')
    await lockLocation(self.id, cup.id)
  })
})
