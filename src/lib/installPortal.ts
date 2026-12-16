// v4: the only data module the install screens (src/install/) use, for installers and for practice staff doing a
// self-install. Every read is checked against the install gate and returns no prices, orders, invoices, payments,
// requests, implant records, staff details or audit entries. A test checks src/install/ never imports src/lib/db.

import { db } from './db'
import { currentPrincipal } from './repo'
import { currentInstall, requireInstallActor, roomProgress } from './install'
import { descendants } from './stock'
import type { InstallSession, Location, Product } from './types'

export type InstallProduct = Pick<Product, 'id' | 'name' | 'brand' | 'category' | 'unit' | 'gtin' | 'trackBatch'>

/** What the person on this device is, for the install screens. */
export async function whoAmI() {
  const p = await currentPrincipal()
  if (!p) return undefined
  return { id: p.user.id, name: p.user.name, kind: p.kind, role: p.kind === 'practice' ? p.user.role : undefined }
}

export interface InstallView {
  session: InstallSession
  site: Location
  locations: Location[]
  rooms: ReturnType<typeof roomProgress>
  confirmed: string[]
  /** Names only, for "who has this room": installers and the practice user who created the install. */
  people: { id: string; name: string }[]
  photoCounts: Record<string, number>
  draftCounts: Record<string, number>
}

/** The install for this device's site (or the newest one). */
export async function installView(siteId?: string): Promise<InstallView | undefined> {
  const session = await currentInstall(siteId)
  if (!session) return undefined
  const me = await requireInstallActor('capture', session.siteId).catch(() => requireInstallActor('locations', session.siteId))
  const all = await db.locations.toArray()
  const ids = descendants(all, session.siteId)
  const locations = all.filter((l) => ids.has(l.id))
  const [photos, detections, installers] = await Promise.all([
    db.capturePhotos.where('sessionId').equals(session.id).toArray(), db.detections.where('sessionId').equals(session.id).toArray(), db.installerUsers.toArray(),
  ])
  const confirmed = new Set(detections.filter((d) => d.status !== 'draft').map((d) => d.locationId))
  for (const m of await db.movements.where('groupId').equals(session.id).toArray()) confirmed.add(m.locationId)
  const people = [...installers.map((i) => ({ id: i.id, name: i.name })), ...(await db.users.toArray()).filter((u) => u.siteIds.includes(session.siteId) && ['nurse', 'manager', 'owner'].includes(u.role)).map((u) => ({ id: u.id, name: u.name }))]
  const photoCounts: Record<string, number> = {}, draftCounts: Record<string, number> = {}
  for (const p of photos) if (p.status !== 'excluded') photoCounts[p.locationId] = (photoCounts[p.locationId] ?? 0) + 1
  for (const d of detections) if (d.status === 'draft') draftCounts[d.locationId] = (draftCounts[d.locationId] ?? 0) + 1
  return {
    session, site: all.find((l) => l.id === session.siteId)!, locations, confirmed: [...confirmed], people, photoCounts, draftCounts,
    rooms: roomProgress({ session, locations, confirmedLocationIds: confirmed, me: me.user.id }),
  }
}

/** Catalogue for "Something else": names and pack details, never prices. */
export async function searchCatalogue(q: string, limit = 12): Promise<InstallProduct[]> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  return (await db.products.toArray()).filter((p) => !p.archived && words.every((w) => `${p.name} ${p.brand ?? ''}`.toLowerCase().includes(w))).slice(0, limit)
    .map(({ id, name, brand, category, unit, gtin, trackBatch }) => ({ id, name, brand, category, unit, gtin, trackBatch }))
}

export async function productsById(ids: string[]): Promise<Map<string, InstallProduct>> {
  const rows = await db.products.bulkGet(ids)
  return new Map(rows.filter((p): p is Product => !!p).map(({ id, name, brand, category, unit, gtin, trackBatch }) => [id, { id, name, brand, category, unit, gtin, trackBatch }]))
}

export async function locationById(id: string) { return db.locations.get(id) }
