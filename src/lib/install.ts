// v4 milestone 4: install day. Grants for Chairside Stock installers, install sessions, the before-the-day checklist,
// pre-printed unassigned labels, room assignments and soft locks so two people never capture the same place.
//
// Who may do what during an install:
//  - an installer, only through an active, unrevoked InstallGrant that covers the site and carries the scope;
//  - practice staff in a self-install, through their normal permissions (managers create places, nurses capture and count).

import { db, nowIso, uid } from './db'
import { assertTransition, INSTALL_FLOW } from './machine'
import { audit, currentPrincipal, grantActive, PermissionError, PRACTICE_ID, requireInstaller, requireUser, tx, write } from './repo'
import { can, type Action } from './permissions'
import type { InstallerUser, InstallGrant, InstallScope, InstallSession, InstallStatus, Location, User } from './types'

export const GRANT_DAYS = 7
export const LOCK_MINUTES = 15
export const ALL_SCOPES: InstallScope[] = ['locations', 'capture', 'opening_counts', 'levels']

/** The practice permission that stands in for each install scope when practice staff do a self-install. */
const SCOPE_ACTION: Record<InstallScope, Action> = { locations: 'edit_locations', capture: 'stocktake', opening_counts: 'stocktake', levels: 'edit_levels' }

export type InstallActor = { kind: 'installer'; user: InstallerUser; grant: InstallGrant } | { kind: 'practice'; user: User }

/** The install gate: an installer with the right grant, or a practice user whose role covers the scope. */
export async function requireInstallActor(scope: InstallScope, siteId: string, now = Date.now()): Promise<InstallActor> {
  const p = await currentPrincipal()
  if (p?.kind === 'installer') return { kind: 'installer', ...(await requireInstaller(scope, siteId, now)) }
  if (p?.kind === 'practice') {
    if (!can(p.user.role, SCOPE_ACTION[scope])) throw new PermissionError(`${p.user.role} cannot ${SCOPE_ACTION[scope].replace('_', ' ')}`)
    return { kind: 'practice', user: p.user }
  }
  throw new PermissionError('Not signed in')
}

// ---------- grants ----------

export async function createInstallGrant(args: { siteIds: string[]; installerIds: string[]; scopes?: InstallScope[]; days?: number; startsAt?: string }) {
  const u = await requireUser('manage_users')
  if (!args.installerIds.length || !args.siteIds.length) throw new Error('Choose who and which sites')
  const start = args.startsAt ? Date.parse(args.startsAt) : Date.now()
  const g: InstallGrant = {
    id: uid(), practiceId: PRACTICE_ID, siteIds: args.siteIds, installerIds: args.installerIds, grantedBy: u.id,
    startsAt: new Date(start).toISOString(), expiresAt: new Date(start + (args.days ?? GRANT_DAYS) * 86400000).toISOString(),
    scopes: args.scopes ?? ALL_SCOPES,
  }
  await tx(async () => {
    await write('installGrants', g)
    await audit(u, 'install_grant_created', 'install_grant', g.id, `${g.installerIds.length} installer(s), ${g.scopes.join('+')}, until ${g.expiresAt.slice(0, 10)}`)
  })
  return g
}

export async function revokeInstallGrant(id: string) {
  const u = await requireUser('manage_users')
  return tx(async () => {
    const g = await db.installGrants.get(id)
    if (!g) throw new Error('Grant not found')
    const next = { ...g, revokedAt: nowIso(), revokedBy: u.id }
    await write('installGrants', next)
    await audit(u, 'install_grant_revoked', 'install_grant', id)
    return next
  })
}

export async function activeGrants(now = Date.now()) {
  return (await db.installGrants.toArray()).filter((g) => grantActive(g, now))
}

// ---------- sessions ----------

function moveSession(s: InstallSession, to: InstallStatus): InstallSession {
  assertTransition(INSTALL_FLOW, s.status, to, 'install')
  const at = nowIso()
  return { ...s, status: to, version: s.version + 1, ...(to === 'capturing' && !s.startedAt ? { startedAt: at } : {}), ...(to === 'complete' ? { completedAt: at } : {}) }
}

/**
 * The manager's tap on the start screen. Assisted: a 7-day grant for the two demo installers over every site, all scopes.
 * Self: no grant, practice staff use their own permissions. One planned session for the manager's first site.
 */
export async function startInstall(mode: 'assisted' | 'self', siteId?: string) {
  const u = await requireUser('edit_settings')
  const sites = (await db.locations.where('kind').equals('site').toArray()).filter((s) => u.siteIds.includes(s.id))
  const site = siteId ?? sites[0]?.id
  if (!site) throw new Error('No site to install')
  let grantId: string | undefined
  if (mode === 'assisted') {
    const installers = await db.installerUsers.toArray()
    grantId = (await createInstallGrant({ siteIds: sites.map((s) => s.id), installerIds: installers.map((i) => i.id) })).id
  }
  const s: InstallSession = {
    id: uid(), practiceId: PRACTICE_ID, siteId: site, mode, status: 'planned', assignments: {}, locks: {},
    checklist: { access: mode === 'self', dpa: false, paperwork: false, labels: false, wifi: false }, labels: [], grantId,
    createdBy: u.id, createdAt: nowIso(), version: 1,
  }
  await tx(async () => {
    await write('installSessions', s)
    await audit(u, 'install_planned', 'install_session', s.id, `${mode} at ${site}`)
  })
  return s
}

export async function currentInstall(siteId?: string): Promise<InstallSession | undefined> {
  const all = (await db.installSessions.toArray()).filter((s) => s.status !== 'complete' && (!siteId || s.siteId === siteId))
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
}

async function loadSession(id: string) {
  const s = await db.installSessions.get(id)
  if (!s) throw new Error('Install not found')
  return s
}

async function actorFor(scope: InstallScope, s: InstallSession) {
  const a = await requireInstallActor(scope, s.siteId)
  if (a.kind === 'installer' && s.grantId && a.grant.id !== s.grantId && !a.grant.siteIds.includes(s.siteId)) throw new PermissionError('Not found')
  return a
}

export async function setChecklist(sessionId: string, patch: Partial<InstallSession['checklist']>) {
  const s = await loadSession(sessionId)
  const a = await actorFor('locations', s)
  return tx(async () => {
    const next = { ...s, checklist: { ...s.checklist, ...patch }, version: s.version + 1 }
    await write('installSessions', next)
    await audit(a.user, 'install_checklist', 'install_session', s.id, Object.entries(patch).map(([k, v]) => `${k}=${v}`).join(', '))
    return next
  })
}

export async function assignRoom(sessionId: string, roomId: string, personId: string) {
  const s = await loadSession(sessionId)
  const a = await actorFor('locations', s)
  return tx(async () => {
    const next = { ...s, assignments: { ...s.assignments, [roomId]: personId }, version: s.version + 1 }
    await write('installSessions', next)
    await audit(a.user, 'install_assign', 'install_session', s.id, `${roomId} -> ${personId}`)
    return next
  })
}

export async function setInstallStatus(sessionId: string, to: InstallStatus) {
  const s = await loadSession(sessionId)
  const a = await actorFor(to === 'complete' ? 'opening_counts' : 'capture', s)
  return tx(async () => {
    const next = moveSession(s, to)
    await write('installSessions', next)
    await audit(a.user, `install_${to}`, 'install_session', s.id)
    return next
  })
}

/**
 * Soft lock: take a location to capture it. Refused while someone else holds a fresh lock on it.
 * The lock lapses after LOCK_MINUTES so a dropped phone never blocks a cupboard for good.
 */
export async function lockLocation(sessionId: string, locationId: string, now = Date.now()) {
  const s = await loadSession(sessionId)
  const a = await actorFor('capture', s)
  return tx(async () => {
    const fresh = await loadSession(sessionId)
    const held = fresh.locks[locationId]
    if (held && held.by !== a.user.id && now - Date.parse(held.at) < LOCK_MINUTES * 60000) {
      const who = (await db.installerUsers.get(held.by)) ?? (await db.users.get(held.by))
      throw new LockedError(`${who?.name.split(' (')[0] ?? 'Someone'} is photographing this now`)
    }
    const locks = { ...fresh.locks, [locationId]: { by: a.user.id, at: new Date(now).toISOString() } }
    const next = fresh.status === 'planned' ? { ...moveSession(fresh, 'capturing'), locks } : { ...fresh, locks, version: fresh.version + 1 }
    await write('installSessions', next)
    return next
  })
}

export async function unlockLocation(sessionId: string, locationId: string) {
  const s = await loadSession(sessionId)
  const a = await actorFor('capture', s)
  if (s.locks[locationId]?.by !== a.user.id) return s
  const locks = { ...s.locks }
  delete locks[locationId]
  const next = { ...s, locks, version: s.version + 1 }
  await tx(() => write('installSessions', next))
  return next
}

export class LockedError extends Error {}

// ---------- pre-printed unassigned labels ----------

/** No 0/O, 1/I/L: easy to read aloud and type. */
const LABEL_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const UNASSIGNED_RE = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/

export function randomLabelCode(rand: () => number = () => (globalThis.crypto?.getRandomValues?.(new Uint32Array(1))[0] ?? Math.floor(Math.random() * 2 ** 32)) / 2 ** 32) {
  let c = ''
  for (let i = 0; i < 6; i++) c += LABEL_CHARS[Math.floor(rand() * LABEL_CHARS.length)]
  return c
}

/** A sheet of labels not yet tied to any place. Scanning one in install mode creates the place in one step. */
export async function issueLabels(sessionId: string, n: number) {
  const s = await loadSession(sessionId)
  const a = await actorFor('locations', s)
  const used = new Set([...(await db.locations.toArray()).map((l) => l.code), ...s.labels])
  const codes: string[] = []
  while (codes.length < n) { const c = randomLabelCode(); if (!used.has(c)) { used.add(c); codes.push(c) } }
  return tx(async () => {
    const next = { ...s, labels: [...s.labels, ...codes], version: s.version + 1 }
    await write('installSessions', next)
    await audit(a.user, 'install_labels', 'install_session', s.id, `${n} labels`)
    return { session: next, codes }
  })
}

/** Next name for a new place under a parent: "Cupboard 2", "Drawer 3". */
export function nextName(locations: Location[], parentId: string, kind: Location['kind']) {
  const n = locations.filter((l) => l.parentId === parentId && l.kind === kind).length + 1
  return `${kind[0].toUpperCase()}${kind.slice(1)} ${n}`
}

/**
 * Bind a pre-printed label to a new place under parentId. The label's code becomes the place's code, so the
 * label works everywhere afterwards. A code binds once: a second attempt finds it taken and is refused.
 */
export async function bindLabel(sessionId: string, code: string, parentId: string, kind: 'room' | 'cupboard' | 'shelf' | 'drawer', name?: string) {
  const s = await loadSession(sessionId)
  const a = await actorFor('locations', s)
  if (!UNASSIGNED_RE.test(code)) throw new Error('That is not an install label')
  return tx(async () => {
    if (await db.locations.where('code').equals(code).first()) throw new Error('This label is already on another place')
    const locations = await db.locations.toArray()
    const parent = locations.find((l) => l.id === parentId)
    if (!parent) throw new Error('Choose where it is')
    const loc: Location = { id: uid(), practiceId: PRACTICE_ID, parentId, kind, name: name?.trim() || nextName(locations, parentId, kind), code }
    await write('locations', loc)
    await audit(a.user, 'label_bound', 'location', loc.id, `${code} = ${loc.name}`)
    return loc
  })
}

/** Add a room or place without a pre-printed label (code from the parent). */
export async function addPlace(sessionId: string, parentId: string, kind: Location['kind'], name?: string) {
  const s = await loadSession(sessionId)
  const a = await actorFor('locations', s)
  return tx(async () => {
    const locations = await db.locations.toArray()
    const parent = locations.find((l) => l.id === parentId)
    if (!parent) throw new Error('Choose where it is')
    const nm = name?.trim() || nextName(locations, parentId, kind)
    const siblings = locations.filter((l) => l.parentId === parentId && l.kind === kind).length
    const part = kind === 'shelf' ? `SH${siblings + 1}` : kind === 'drawer' ? `D${siblings + 1}` : kind === 'cupboard' ? `C${siblings + 1}` : nm.replace(/\W/g, '').slice(0, 5).toUpperCase()
    let code = `${parent.code}-${part}`
    while (locations.some((l) => l.code === code)) code += 'X'
    const loc: Location = { id: uid(), practiceId: PRACTICE_ID, parentId, kind, name: nm, code }
    await write('locations', loc)
    await audit(a.user, 'location_added', 'location', loc.id, `${loc.name} (${code})`)
    return loc
  })
}

// ---------- progress ----------

export interface RoomProgress { room: Location; cupboards: number; done: number; assignee?: string; mine: boolean }

/** Per room: how many of its cupboards have every shelf or drawer confirmed. Each person's rooms come first. */
export function roomProgress(args: { session: InstallSession; locations: Location[]; confirmedLocationIds: Set<string>; me?: string }): RoomProgress[] {
  const rooms = args.locations.filter((l) => l.parentId === args.session.siteId && l.kind === 'room')
  const out = rooms.map((room) => {
    const cups = args.locations.filter((l) => l.parentId === room.id && l.kind === 'cupboard')
    const done = cups.filter((c) => {
      const kids = args.locations.filter((l) => l.parentId === c.id)
      return kids.length ? kids.every((k) => args.confirmedLocationIds.has(k.id)) : args.confirmedLocationIds.has(c.id)
    }).length
    const assignee = args.session.assignments[room.id]
    return { room, cupboards: cups.length, done, assignee, mine: !!args.me && assignee === args.me }
  })
  return out.sort((a, b) => Number(b.mine) - Number(a.mine) || a.room.name.localeCompare(b.room.name))
}
