// v8: leaving a shared device clean. A surgery tablet is used by many people, so signing out must not leave
// stock, prices, orders or implant records behind in the browser. Unsent work is the one thing worth stopping for.

import Dexie from 'dexie'
import { db } from './db'

export interface WipeCheck { unsent: number; ledgerUnsent: number }

/** How much on this device has not reached the server yet. */
export async function unsentWork(): Promise<WipeCheck> {
  const rows = await db.outbox.toArray()
  return { unsent: rows.length, ledgerUnsent: rows.filter((r) => ['movements', 'audit_log', 'implant_records', 'goods_receipts'].includes(r.table)).length }
}

export class UnsentWorkError extends Error {
  check: WipeCheck
  constructor(check: WipeCheck) {
    super(`${check.unsent} change${check.unsent === 1 ? '' : 's'} on this device ${check.unsent === 1 ? 'has' : 'have'} not been sent yet. Go online and sync first, or they will be lost.`)
    this.check = check
  }
}

/**
 * Sign out and delete everything this app stored on the device: the IndexedDB database, the service worker's
 * caches, and session/local storage. Refuses while work is unsent unless discardUnsent is true (the caller must
 * have shown the count and had a manager confirm: stock movements and implant records are ledgers).
 * In cloud mode the caller also ends the Supabase session; nothing here talks to the network.
 */
export async function signOutAndWipe(opts: { discardUnsent?: boolean; cloud?: boolean } = {}): Promise<{ wiped: true; discarded: number }> {
  const check = await unsentWork()
  // In demo mode nothing ever syncs, so the outbox is not real unsent work.
  if (opts.cloud && check.unsent > 0 && !opts.discardUnsent) throw new UnsentWorkError(check)
  const name = db.name
  db.close()
  await Dexie.delete(name)
  try {
    if (typeof caches !== 'undefined') for (const k of await caches.keys()) await caches.delete(k)
  } catch { /* cache storage can be unavailable (private mode); the database is what matters */ }
  try { globalThis.sessionStorage?.clear(); globalThis.localStorage?.clear() } catch { /* storage blocked */ }
  return { wiped: true, discarded: opts.cloud ? check.unsent : 0 }
}
