// @vitest-environment node
// v5 milestone 9: migration 0006 against real Postgres (PGlite), applied after 0001-0005 unchanged.
// Every check runs as a non-superuser so row-level security applies.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { as, freshDb } from './harness'
import { APPOINTMENT_FLOW } from '../../lib/machine'

const U = {
  pm: '00000000-0000-0000-0000-00000000000b', nurse: '00000000-0000-0000-0000-00000000000a', dentist: '00000000-0000-0000-0000-00000000000c',
  finance: '00000000-0000-0000-0000-00000000000f', robin: '00000000-0000-0000-0000-0000000000b1', holly: '00000000-0000-0000-0000-0000000000c1',
}

let db: PGlite
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows
const fails = async (sql: string, params: unknown[] = []) => {
  try { await db.query(sql, params) } catch (e) { return (e as Error).message }
  throw new Error(`expected this to fail: ${sql}`)
}
const level = async (loc: string, prod: string) => {
  await as(db, null)
  const r = await rows<{ type: string; qty: number }>(`select type, qty from movements where location_id = $1 and product_id = $2 order by at, id`, [loc, prod])
  let q = 0
  for (const m of r) q = m.type === 'count' ? m.qty : q + m.qty
  return q
}

beforeAll(async () => {
  db = await freshDb()
  await db.exec(readFileSync(resolve(process.cwd(), 'supabase/migrations/0006_chairside_flow.sql'), 'utf8'))
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated, service_role;`)
  await db.exec(`
    insert into auth.users (id) values ${Object.values(U).map((u) => `('${u}')`).join(', ')};
    insert into practices (id, name) values ('p1', 'Riverside Dental Group (demo)');
    insert into memberships (practice_id, user_id, role) values ('p1', '${U.pm}', 'manager'), ('p1', '${U.nurse}', 'nurse'), ('p1', '${U.dentist}', 'dentist'), ('p1', '${U.finance}', 'finance');
    insert into locations (id, practice_id, parent_id, kind, name, code, store) values
      ('site-n', 'p1', null, 'site', 'Northgate', 'N', false), ('surg1', 'p1', 'site-n', 'room', 'Surgery 1', 'N-S1', false),
      ('c1', 'p1', 'surg1', 'cupboard', 'Cupboard 1', 'N-S1-C1', false), ('st', 'p1', 'site-n', 'room', 'Store', 'N-ST', true),
      ('st1', 'p1', 'st', 'shelf', 'Store shelf', 'N-ST-1', false), ('surg2', 'p1', 'site-n', 'room', 'Surgery 2', 'N-S2', false);
    insert into locations (id, practice_id, parent_id, kind, name, code, top_up) values ('tu1', 'p1', 'c1', 'shelf', 'Top-up shelf', 'N-S1-TU', true);
    insert into products (id, practice_id, name, category, unit, track_batch, usage_mode) values
      ('cmp', 'p1', 'Composite compule A2', 'consumable', 'compule', true, 'kit'),
      ('glv', 'p1', 'Nitrile gloves M', 'consumable', 'box', false, 'top_up'),
      ('imp', 'p1', 'Fixture implant (demo)', 'implant', 'each', true, 'traceable');
    insert into batches (id, practice_id, product_id, lot, expiry) values
      ('b-old', 'p1', 'cmp', 'OLD', current_date - 10), ('b-soon', 'p1', 'cmp', 'SOON', current_date + 30), ('b-late', 'p1', 'cmp', 'LATE', current_date + 300);
    insert into movements (id, practice_id, location_id, product_id, batch_id, type, qty, user_id, at) values
      ('m1', 'p1', 'c1', 'cmp', 'b-old', 'count', 5, 'seed', now() - interval '2 days'),
      ('m2', 'p1', 'c1', 'cmp', 'b-late', 'count', 1, 'seed', now() - interval '2 days'),
      ('m3', 'p1', 'st1', 'cmp', 'b-soon', 'count', 10, 'seed', now() - interval '2 days'),
      ('m4', 'p1', 'surg2', 'cmp', 'b-soon', 'count', 50, 'seed', now() - interval '2 days'),
      ('m5', 'p1', 'tu1', 'glv', null, 'count', 20, 'seed', now() - interval '2 days');
    insert into kit_templates (id, practice_id, treatment, discipline, lines) values
      ('kit-fill', 'p1', 'Composite filling (posterior)', 'restorative',
       '[{"match":"composite compule","perCase":3,"mode":"deduct"},{"match":"nitrile gloves","perCase":2,"mode":"deduct"},{"match":"implant","perCase":1,"mode":"scan"}]');
    insert into appointments (id, practice_id, site_id, date, time, room_id, treatment, discipline) values
      ('a1', 'p1', 'site-n', current_date, '09:00', 'surg1', 'Composite filling (posterior)', 'restorative'),
      ('a2', 'p1', 'site-n', current_date, '10:00', 'surg1', 'Composite filling (posterior)', 'restorative');
  `)
}, 60_000)

describe('0006 chairside flow', () => {
  it('a nurse can mark done; the kit comes off from the surgery first, then the store, first-expiry-first, never expired', async () => {
    await as(db, U.nurse)
    const moves = await rows<{ id: string; location_id: string; batch_id: string; qty: number; source: string; appointment_id: string }>(`select * from mark_appointment_done('a1', 1)`)
    expect(moves.map((m) => [m.location_id, m.batch_id, m.qty])).toEqual([['c1', 'b-late', -1], ['st1', 'b-soon', -2]])
    expect(moves.every((m) => m.source === 'kit' && m.appointment_id === 'a1' && m.id.startsWith('kit:a1:'))).toBe(true)
    expect(await one(`select status, done_by from appointments where id = 'a1'`)).toEqual({ status: 'done', done_by: U.nurse })
    expect(await level('tu1', 'glv')).toBe(20) // A9: top-up items are never deducted per appointment
    expect(await level('surg2', 'cmp')).toBe(50) // another surgery's stock is not this one's
  })

  it('done twice deducts once: the second call is refused', async () => {
    await as(db, U.nurse)
    expect(await fails(`select * from mark_appointment_done('a1', 2)`)).toMatch(/already done/)
    await as(db, null)
    expect((await one<{ n: number }>(`select count(*)::int as n from movements where appointment_id = 'a1'`))!.n).toBe(2)
  })

  it('done only through the function, never by a plain update; a stale version is refused', async () => {
    await as(db, U.nurse)
    expect(await fails(`update appointments set status = 'done', version = 2 where id = 'a2'`)).toMatch(/mark_appointment_done/)
    expect(await fails(`select * from mark_appointment_done('a2', 7)`)).toMatch(/Stale write/)
  })

  it('a nurse cannot edit kits; a dentist can, and the edit records who and when', async () => {
    await as(db, U.nurse)
    await db.query(`update kit_templates set lines = '[]', version = 2 where id = 'kit-fill'`) // RLS: silently no rows
    await as(db, null)
    expect((await one<{ version: number }>(`select version from kit_templates where id = 'kit-fill'`))!.version).toBe(1)
    await as(db, U.dentist)
    await db.query(`update kit_templates set lines = '[{"match":"composite compule","perCase":2,"mode":"deduct"}]', version = 2 where id = 'kit-fill'`)
    const k = await one<{ edited_by: string; edited_at: string | null; version: number }>(`select edited_by, edited_at, version from kit_templates where id = 'kit-fill'`)
    expect(k).toMatchObject({ edited_by: U.dentist, version: 2 })
    expect(k!.edited_at).not.toBeNull()
  })

  it('finance, installers and supplier users cannot mark done or read appointments', async () => {
    await as(db, U.finance)
    expect(await fails(`select * from mark_appointment_done('a2', 1)`)).toMatch(/Only practice staff/)
    for (const who of [U.robin, U.holly]) {
      await as(db, who)
      expect(await rows(`select id from appointments`)).toEqual([])
      expect(await fails(`select * from mark_appointment_done('a2', 1)`)).toMatch(/not found|Only practice staff/)
    }
  })

  it('kit movements carry the appointment id; undo is a manager move and back to booked', async () => {
    await as(db, U.nurse)
    expect(await fails(`update appointments set status = 'booked', version = 3 where id = 'a1'`)).toMatch(/Only a practice manager/)
    await as(db, U.pm)
    await db.query(`update appointments set status = 'booked', done_at = null, done_by = null, version = 3 where id = 'a1'`)
    expect((await one(`select status from appointments where id = 'a1'`))!.status).toBe('booked')
    await as(db, null)
    expect((await rows<{ appointment_id: string }>(`select appointment_id from movements where source = 'kit'`)).every((m) => m.appointment_id === 'a1')).toBe(true)
  })

  it('the appointment state machine matches APPOINTMENT_FLOW in src/lib/machine.ts', async () => {
    await as(db, null)
    const states = Object.keys(APPOINTMENT_FLOW)
    for (const f of states) for (const t of states) {
      const r = await one<{ ok: boolean }>(`select appointment_transition_ok($1, $2) as ok`, [f, t])
      expect(r!.ok, `${f} -> ${t}`).toBe((APPOINTMENT_FLOW as Record<string, readonly string[]>)[f].includes(t))
    }
  })

  it('every new function sets its search_path, and there is no tray photo table', async () => {
    await as(db, null)
    const fns = await rows<{ proname: string; config: string[] | null }>(`select proname, proconfig as config from pg_proc where proname in
      ('appointment_transition_ok','guard_appointment','guard_kit_template','mark_appointment_done')`)
    expect(fns).toHaveLength(4)
    for (const f of fns) expect(f.config ?? [], f.proname).toContain('search_path=public')
    expect(await rows(`select table_name from information_schema.tables where table_schema = 'public' and table_name ilike '%tray%'`)).toEqual([])
    for (const t of ['appointments', 'kit_templates', 'appointment_logs', 'shelf_checks', 'kit_suggestions']) {
      expect((await one<{ rls: boolean }>(`select relrowsecurity as rls from pg_class where relname = $1`, [t]))!.rls, t).toBe(true)
    }
  })

  it('no enum value is added and used in the same file (the 0003 problem)', () => {
    const sql = readFileSync(resolve(process.cwd(), 'supabase/migrations/0006_chairside_flow.sql'), 'utf8')
    expect(sql).not.toMatch(/alter type .* add value/i)
  })
})
