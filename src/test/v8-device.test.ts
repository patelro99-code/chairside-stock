// v8: signing out of a shared device leaves nothing behind, and never silently drops unsent work.

import { beforeEach, describe, expect, it } from 'vitest'
import Dexie from 'dexie'
import { db, useDatabase } from '../lib/db'
import { seedDemo } from '../lib/seed'
import { signOutAndWipe, unsentWork, UnsentWorkError } from '../lib/device'

let n = 0
let name = ''
beforeEach(async () => { name = `v8d-${n++}`; useDatabase(name); await seedDemo(true) })

describe('sign out and clear this device', () => {
  it('deletes the whole local database, and local and session storage', async () => {
    localStorage.setItem('cs-test', '1'); sessionStorage.setItem('cs-test', '1')
    expect(await db.products.count()).toBeGreaterThan(0)
    expect(await signOutAndWipe()).toEqual({ wiped: true, discarded: 0 })
    expect(await Dexie.exists(name)).toBe(false)
    expect(localStorage.getItem('cs-test')).toBeNull()
    expect(sessionStorage.getItem('cs-test')).toBeNull()
  })

  it('in cloud mode it stops while anything is unsent, and says how much', async () => {
    await db.outbox.clear()
    await db.outbox.bulkAdd([
      { table: 'movements', op: 'upsert', row: { id: 'm1' }, at: new Date().toISOString() },
      { table: 'purchase_orders', op: 'upsert', row: { id: 'p1' }, at: new Date().toISOString() },
    ])
    expect(await unsentWork()).toEqual({ unsent: 2, ledgerUnsent: 1 })
    const err = await signOutAndWipe({ cloud: true }).catch((e) => e)
    expect(err).toBeInstanceOf(UnsentWorkError)
    expect(err.message).toMatch(/2 changes on this device have not been sent yet/)
    expect(await Dexie.exists(name)).toBe(true)
    expect(await db.products.count()).toBeGreaterThan(0) // nothing was touched
    // only an explicit, confirmed discard goes ahead
    expect(await signOutAndWipe({ cloud: true, discardUnsent: true })).toEqual({ wiped: true, discarded: 2 })
    expect(await Dexie.exists(name)).toBe(false)
  })

  it('in cloud mode with everything sent, it just clears', async () => {
    await db.outbox.clear()
    expect(await signOutAndWipe({ cloud: true })).toEqual({ wiped: true, discarded: 0 })
    expect(await Dexie.exists(name)).toBe(false)
  })
})
