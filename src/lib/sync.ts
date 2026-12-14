// Offline sync: drain the outbox to Supabase in order when online and configured.
// Movements are append-only, so replaying them is idempotent (upsert on id).
// Pulls bring other devices' rows down since the last pull.

import type { SupabaseClient } from '@supabase/supabase-js'
import { db } from './db'

export interface SyncResult { pushed: number; failed: number; pulled: number; mode: 'demo' | 'cloud' }

export const SYNCED_TABLES = [
  'locations', 'products', 'suppliers', 'supplier_items', 'stock_level_rules', 'batches',
  'movements', 'purchase_orders', 'email_dispatches', 'goods_receipts', 'invoices', 'payments',
  'chairside_requests', 'implant_records', 'audit_log',
] as const

const LOCAL: Record<string, keyof typeof db & string> = {
  locations: 'locations', products: 'products', suppliers: 'suppliers', supplier_items: 'supplierItems',
  stock_level_rules: 'rules', batches: 'batches', movements: 'movements', purchase_orders: 'pos',
  email_dispatches: 'emails', goods_receipts: 'receipts', invoices: 'invoices', payments: 'payments',
  chairside_requests: 'requests', implant_records: 'implants', audit_log: 'audit',
}

/** Tables whose rows carry a version and can clash when two phones edit the same row offline. */
const VERSIONED = new Set(['purchase_orders', 'invoices', 'chairside_requests'])

type Versioned = { id: string; version: number; status?: string; fulfilledBy?: string; fulfilledAt?: string }

/**
 * Decide what to keep when a row arrives from the server while this phone has its own unsent
 * change to the same row. Stock movements are never lost (they're an append-only ledger);
 * this only decides the row's status and whether a person needs to look.
 */
export function resolveConflict<T extends Versioned>(local: T | undefined, remote: T, localPending: boolean): { keep: T; conflict?: string } {
  if (!local || !localPending) return { keep: remote }
  // Two nurses both completed the same chairside request offline: the earlier one stands,
  // and the second unit taken is flagged so it can go back on the shelf or be counted.
  if (local.fulfilledBy && remote.fulfilledBy && local.fulfilledBy !== remote.fulfilledBy) {
    const first = (local.fulfilledAt ?? '') <= (remote.fulfilledAt ?? '') ? local : remote
    return { keep: first, conflict: 'Two people completed the same request while offline, so two units were taken. Put one back or recount the shelf.' }
  }
  if (local.status === remote.status && local.version === remote.version) return { keep: remote }
  // Otherwise the higher version wins; on a tie the server's copy wins. Either way it is logged.
  const keep = local.version > remote.version ? local : remote
  return { keep, conflict: `Changed on two phones at once (this phone: ${local.status ?? 'edited'}, other: ${remote.status ?? 'edited'}). Kept: ${keep.status ?? 'latest'}.` }
}

const camelToSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
const snakeToCamel = (s: string) => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase())

export function toRemote(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) out[camelToSnake(k)] = v
  return out
}
export function fromRemote(row: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row)) if (v !== null) out[snakeToCamel(k)] = v
  return out
}

export async function pendingCount() {
  return db.outbox.count()
}

/** Push queued writes in order. Stops at the first failure so ordering is kept. */
export async function push(client: SupabaseClient, batchSize = 200): Promise<{ pushed: number; failed: number }> {
  let pushed = 0
  for (;;) {
    const batch = await db.outbox.orderBy('seq').limit(batchSize).toArray()
    if (!batch.length) return { pushed, failed: 0 }
    for (const e of batch) {
      const res = e.op === 'upsert'
        ? await client.from(e.table).upsert(toRemote(e.row))
        : await client.from(e.table).delete().eq('id', e.row.id as string)
      if (res.error) return { pushed, failed: 1 }
      await db.outbox.delete(e.seq!)
      pushed++
    }
  }
}

// Each table keeps its own cursor taken from the server's updated_at values (never this
// device's clock), re-reading a short overlap so rows committed out of order are not missed.
// Re-reading is safe because bulkPut is idempotent by id.
const OVERLAP_MS = 5000

export function nextCursor(prev: string, rows: { updated_at?: string }[]): string {
  let max = prev
  for (const r of rows) if (r.updated_at && r.updated_at > max) max = r.updated_at
  return max
}

export function cursorWithOverlap(cursor: string): string {
  const t = Date.parse(cursor)
  return Number.isNaN(t) ? cursor : new Date(Math.max(0, t - OVERLAP_MS)).toISOString()
}

export async function pull(client: SupabaseClient): Promise<number> {
  let pulled = 0
  for (const t of SYNCED_TABLES) {
    const key = `lastPull:${t}`
    const since = ((await db.meta.get(key))?.value as string) ?? '1970-01-01T00:00:00.000Z'
    const { data, error } = await client.from(t).select('*').gt('updated_at', cursorWithOverlap(since))
      .order('updated_at', { ascending: true }).limit(5000)
    if (error) throw error
    if (data?.length) {
      const rows = data.map((r: Record<string, unknown>) => {
        const { updatedAt: _u, receivedAt: _r, ...rest } = fromRemote(r) as Record<string, unknown>
        return rest
      })
      if (VERSIONED.has(t)) {
        const pending = new Set((await db.outbox.where('table').equals(t).toArray()).map((e) => e.row.id as string))
        for (const row of rows as unknown as Versioned[]) {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const local = await (db as any)[LOCAL[t]].get(row.id) as Versioned | undefined
          const r = resolveConflict(local, row, pending.has(row.id))
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          await (db as any)[LOCAL[t]].put(r.keep)
          if (r.conflict) await db.conflicts.put({ id: `${t}:${row.id}:${row.version}`, entity: t, entityId: row.id, summary: r.conflict, local, remote: row, at: new Date().toISOString() })
        }
      } else {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (db as any)[LOCAL[t]].bulkPut(rows)
      }
      pulled += data.length
      await db.meta.put({ key, value: nextCursor(since, data as { updated_at?: string }[]) })
    }
  }
  return pulled
}

export async function syncNow(client: SupabaseClient | null): Promise<SyncResult> {
  if (!client || (typeof navigator !== 'undefined' && navigator.onLine === false)) {
    return { pushed: 0, failed: 0, pulled: 0, mode: client ? 'cloud' : 'demo' }
  }
  const p = await push(client)
  const pulled = p.failed ? 0 : await pull(client)
  return { ...p, pulled, mode: 'cloud' }
}
