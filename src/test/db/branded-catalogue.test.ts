// @vitest-environment node
// v6 milestone 8: migration 0007 against real Postgres (PGlite), applied after 0001-0006 unchanged.
// Every check runs as a non-superuser so row-level security applies.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { as, freshDb } from './harness'
import { IMPORT_FLOW } from '../../lib/machine'

const U = {
  owner: '00000000-0000-0000-0000-0000000000d1', pm: '00000000-0000-0000-0000-00000000000b', nurse: '00000000-0000-0000-0000-00000000000a',
  dentist: '00000000-0000-0000-0000-00000000000c', finance: '00000000-0000-0000-0000-00000000000f',
}
const SQL0007 = readFileSync(resolve(process.cwd(), 'supabase/migrations/0007_branded_catalogue.sql'), 'utf8')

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
  await db.exec(SQL0007)
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated, service_role;`)
  await db.exec(`
    insert into auth.users (id) values ${Object.values(U).map((u) => `('${u}')`).join(', ')};
    insert into practices (id, name) values ('p1', 'Riverside Dental Group (demo)');
    insert into memberships (practice_id, user_id, role) values ('p1', '${U.owner}', 'owner'), ('p1', '${U.pm}', 'manager'),
      ('p1', '${U.nurse}', 'nurse'), ('p1', '${U.dentist}', 'dentist'), ('p1', '${U.finance}', 'finance');
    insert into locations (id, practice_id, parent_id, kind, name, code, store) values
      ('site-n', 'p1', null, 'site', 'Northgate', 'N', false), ('surg1', 'p1', 'site-n', 'room', 'Surgery 1', 'N-S1', false),
      ('c1', 'p1', 'surg1', 'cupboard', 'Cupboard 1', 'N-S1-C1', false);
    insert into generic_items (id, practice_id, name, category, default_substitution, clinical_unit) values
      ('g-comp', 'p1', 'Universal composite, A2', 'consumable', 'any_equivalent', 'compule');
    insert into products (id, practice_id, name, category, unit, track_batch, generic_id, ref, demo) values
      ('p-a', 'p1', 'Brand A composite A2 (demo)', 'consumable', 'compule', true, 'g-comp', 'demo-a.2/01', true),
      ('p-b', 'p1', 'Brand A composite A2 duplicate (demo)', 'consumable', 'compule', true, 'g-comp', 'DEMO A2 01', true);
    insert into batches (id, practice_id, product_id, lot, expiry) values ('b1', 'p1', 'p-b', 'LOT1', current_date + 200);
    insert into movements (id, practice_id, location_id, product_id, batch_id, type, qty, user_id, at) values
      ('m1', 'p1', 'c1', 'p-b', 'b1', 'count', 6, 'seed', now() - interval '2 days'),
      ('m2', 'p1', 'c1', 'p-b', 'b1', 'use', -2, 'seed', now() - interval '1 day');
    insert into supplier_items (id, practice_id, product_id, supplier_id, sku, price_pence, pack_qty, demo, confidential, price_source) values
      ('si-public', 'p1', 'p-a', 'nf', 'NF-1', 2600, 1, true, false, 'demo'),
      ('si-conf', 'p1', 'p-b', 'nf', 'NF-2', 2400, 1, true, true, 'supplier_file');
    insert into chairside_requests (id, practice_id, site_id, room_id, product_id, qty, status, requested_by, requested_at) values
      ('r1', 'p1', 'site-n', 'surg1', 'p-b', 1, 'requested', '${U.dentist}', now());
    insert into kit_templates (id, practice_id, treatment, discipline, lines) values
      ('kit-1', 'p1', 'Composite filling', 'restorative', '[{"productId":"p-b","perCase":2,"mode":"deduct"},{"match":"gloves","perCase":2,"mode":"deduct"}]');
    insert into data_sources (id, practice_id, kind, name, owner, real, status, created_by) values
      ('ds-real', 'p1', 'supplier_file', 'Henry Schein UK price file', 'Henry Schein UK', true, 'waiting_for_rohit', 'seed');
    insert into data_sources (id, practice_id, kind, name, owner, permission, permitted_uses, created_by, demo) values
      ('ds-demo', 'p1', 'demo', 'Northfield demo file', 'Northfield Dental Supply (demo)', 'Demo data made up for the demo', '{prices,catalogue}', 'seed', true);
  `)
}, 60_000)

describe('0007 branded catalogue', () => {
  it('stores the REF compared without spaces, dots, dashes and slashes', async () => {
    await as(db, null)
    expect(await rows(`select id, ref_norm from products where id in ('p-a','p-b') order by id`)).toEqual([
      { id: 'p-a', ref_norm: 'DEMOA201' }, { id: 'p-b', ref_norm: 'DEMOA201' },
    ])
  })

  it('C8: implants, components, biomaterials and medicines are always exact', async () => {
    await as(db, U.pm)
    for (const c of ['implant', 'component', 'biomaterial', 'medicine']) {
      expect(await fails(`insert into generic_items (id, practice_id, name, category, default_substitution) values ($1, 'p1', 'x', $2, 'any_equivalent')`, [`g-${c}`, c]))
        .toMatch(/check constraint/)
    }
    await db.query(`insert into generic_items (id, practice_id, name, category) values ('g-imp', 'p1', 'Implant fixture', 'implant')`)
    expect(await one(`select default_substitution from generic_items where id = 'g-imp'`)).toEqual({ default_substitution: 'exact' })
  })

  it('a GTIN has 14 digits and an "each" level is one unit', async () => {
    await as(db, U.pm)
    expect(await fails(`insert into product_gtins (practice_id, product_id, gtin14, level) values ('p1', 'p-a', '123', 'each')`)).toMatch(/check/)
    expect(await fails(`insert into product_gtins (practice_id, product_id, gtin14, level, units_per_level) values ('p1', 'p-a', '05099000000017', 'each', 5)`)).toMatch(/check/)
    await db.query(`insert into product_gtins (practice_id, product_id, gtin14, level, units_per_level) values ('p1', 'p-b', '15099000000014', 'case', 20)`)
    expect(await fails(`insert into product_gtins (practice_id, product_id, gtin14, level) values ('p1', 'p-a', '15099000000014', 'pack')`)).toMatch(/duplicate key/)
  })

  it('C4: a nurse and a dentist cannot read a confidential price; managers, owners and finance can', async () => {
    for (const who of [U.nurse, U.dentist]) {
      await as(db, who)
      expect((await rows(`select id from supplier_items order by id`)).map((r) => r.id)).toEqual(['si-public'])
    }
    for (const who of [U.pm, U.owner, U.finance]) {
      await as(db, who)
      expect((await rows(`select id from supplier_items order by id`)).map((r) => r.id)).toEqual(['si-conf', 'si-public'])
    }
  })

  it('C2: a real source cannot be approved by anyone, not even an owner; it waits for Rohit', async () => {
    await as(db, U.owner)
    expect(await fails(`update data_sources set status = 'approved', permission = 'x', permitted_uses = '{prices}' where id = 'ds-real'`))
      .toMatch(/Rohit|check constraint/)
    expect(await fails(`update data_sources set real = false where id = 'ds-real'`)).toMatch(/stays marked real|check constraint/)
    await as(db, null)
    expect(await one(`select status from data_sources where id = 'ds-real'`)).toEqual({ status: 'waiting_for_rohit' })
  })

  it('C2: a new source waits; only an owner approves, and only once permission is written down', async () => {
    await as(db, U.pm)
    expect(await fails(`insert into data_sources (id, practice_id, kind, name, owner, status, created_by) values ('ds-x', 'p1', 'manual', 'x', 'x', 'approved', $1)`, [U.pm]))
      .toMatch(/waits for approval/)
    await db.query(`insert into data_sources (id, practice_id, kind, name, owner, created_by) values ('ds-new', 'p1', 'manual', 'Own invoices (demo)', 'Practice', $1)`, [U.pm])
    expect(await fails(`update data_sources set status = 'approved' where id = 'ds-demo'`)).toMatch(/Only an owner/)
    await as(db, U.owner)
    expect(await fails(`update data_sources set status = 'approved' where id = 'ds-new'`)).toMatch(/permission/)
    await db.query(`update data_sources set status = 'approved' where id = 'ds-demo'`)
    expect(await one(`select status, approved_by from data_sources where id = 'ds-demo'`)).toEqual({ status: 'approved', approved_by: U.owner })
  })

  it('import transitions mirror IMPORT_FLOW in machine.ts', async () => {
    await as(db, null)
    const states = Object.keys(IMPORT_FLOW)
    for (const f of states) for (const t of states) {
      const ok = (await one<{ ok: boolean }>(`select import_transition_ok($1, $2) as ok`, [f, t]))!.ok
      expect([f, t, ok]).toEqual([f, t, (IMPORT_FLOW as unknown as Record<string, string[]>)[f].includes(t)])
    }
  })

  it('C2: an import from an unapproved source stays in staging; from an approved one it can be applied', async () => {
    await as(db, U.pm)
    const at = new Date().toISOString()
    for (const [id, src] of [['imp-real', 'ds-real'], ['imp-demo', 'ds-demo']]) {
      await db.query(`insert into catalogue_imports (id, practice_id, data_source_id, file_name, format, at, by) values ($1, 'p1', $2, 'f.csv', 'supplier_file', $3, $4)`, [id, src, at, U.pm])
      let v = 1
      for (const s of ['parsed', 'matched', 'reviewed']) await db.query(`update catalogue_imports set status = $2, version = $3 where id = $1`, [id, s, ++v])
    }
    expect(await fails(`update catalogue_imports set status = 'applied', version = 5 where id = 'imp-real'`)).toMatch(/Waiting for approval/)
    await db.query(`update catalogue_imports set status = 'applied', version = 5 where id = 'imp-demo'`)
    expect(await fails(`update catalogue_imports set status = 'matched', version = 6 where id = 'imp-demo'`)).toMatch(/cannot go from applied to matched/)
    expect(await fails(`update catalogue_imports set status = 'discarded', version = 4 where id = 'imp-real'`)).toMatch(/Stale write/)
    expect(await fails(`insert into catalogue_imports (id, practice_id, data_source_id, file_name, format, status, at, by) values ('imp-x', 'p1', 'ds-demo', 'f', 'supplier_file', 'applied', now(), 'x')`))
      .toMatch(/starts as uploaded/)
  })

  it('C5: a licensed picture needs an active licence; an ended licence hides the picture and deletes nothing', async () => {
    await as(db, U.pm)
    await db.query(`insert into image_licences (id, practice_id, grantor, scope, evidence, attribution_text, added_by, added_at, expires_at)
      values ('lic-1', 'p1', 'Northfield Dental Supply (demo)', '{"all":true}', '{"note":"Demo letter"}', 'Image © Northfield (demo)', $1, now(), current_date + 30)`, [U.pm])
    const add = `insert into image_assets (id, practice_id, product_id, origin, licence_id, attribution, hash, added_by, added_at) values ('img-1', 'p1', 'p-a', 'licensed', 'lic-1', 'Image © Northfield (demo)', 'h', '${U.pm}', now())`
    expect(await fails(add)).toMatch(/not active/)
    expect((await db.query(`update image_licences set status = 'active' where id = 'lic-1'`)).affectedRows).toBe(0) // only owners
    await as(db, U.owner)
    await db.query(`update image_licences set status = 'active' where id = 'lic-1'`)
    await as(db, U.pm)
    await db.query(add)
    await as(db, null)
    await db.query(`update image_licences set expires_at = current_date - 1 where id = 'lic-1'`)
    expect(await one(`select expire_image_licences() as n`)).toEqual({ n: 1 })
    expect(await one(`select hidden_at is not null as hidden, hidden_reason from image_assets where id = 'img-1'`)).toEqual({ hidden: true, hidden_reason: 'Image licence ended' })
    await as(db, U.pm)
    expect(await fails(`select expire_image_licences()`)).toMatch(/permission denied/)
  })

  it('a dentist sets their own usual product, not someone else\'s', async () => {
    await as(db, U.dentist)
    await db.query(`insert into clinician_preferences (id, practice_id, user_id, generic_id, product_id, substitution) values ('pref-1', 'p1', $1, 'g-comp', 'p-b', 'listed')`, [U.dentist])
    expect(await fails(`insert into clinician_preferences (id, practice_id, user_id, generic_id, product_id, substitution) values ('pref-2', 'p1', $1, 'g-comp', 'p-a', 'exact')`, [U.pm]))
      .toMatch(/row-level security/)
  })

  it('C7: only a manager or owner merges; the merge moves offers, requests, preferences, GTINs and kit lines, and appends to the ledger', async () => {
    await as(db, null)
    const before = await rows(`select * from movements order by id`)
    await as(db, U.nurse)
    expect(await fails(`select merge_products('p-a', 'p-b')`)).toMatch(/Only a manager or owner/)
    await as(db, U.pm)
    const mid = (await one<{ m: string }>(`select merge_products('p-a', 'p-b') as m`))!.m
    expect(mid).toMatch(/^[0-9a-f-]{36}$/)
    await as(db, null)
    expect(await one(`select product_id from supplier_items where id = 'si-conf'`)).toEqual({ product_id: 'p-a' })
    expect(await one(`select product_id from chairside_requests where id = 'r1'`)).toEqual({ product_id: 'p-a' })
    expect(await one(`select product_id from clinician_preferences where id = 'pref-1'`)).toEqual({ product_id: 'p-a' })
    expect(await one(`select product_id from product_gtins where gtin14 = '15099000000014'`)).toEqual({ product_id: 'p-a' })
    expect((await one<{ lines: { productId?: string }[] }>(`select lines from kit_templates where id = 'kit-1'`))!.lines[0].productId).toBe('p-a')
    expect(await one(`select merged_into, archived from products where id = 'p-b'`)).toEqual({ merged_into: 'p-a', archived: true })
    // the ledger: old rows untouched, stock moved by a transfer pair under a batch copy with the same lot and expiry
    const after = await rows(`select * from movements order by id`)
    for (const m of before) expect(after).toContainEqual(m)
    expect(await level('c1', 'p-b')).toBe(0)
    expect(await level('c1', 'p-a')).toBe(4)
    expect(await one(`select lot, product_id from batches where id = 'b1:m:p-a'`)).toEqual({ lot: 'LOT1', product_id: 'p-a' })
    expect(await one(`select count(*)::int as n from product_aliases where drop_id = 'p-b' and keep_id = 'p-a'`)).toEqual({ n: 1 })
    expect(await one(`select count(*)::int as n from audit_log where action = 'products_merged' and entity_id = 'p-b'`)).toEqual({ n: 1 })
    await as(db, U.pm)
    expect(await fails(`select merge_products('p-a', 'p-b')`)).toMatch(/already merged/)
  })

  it('every function in 0007 sets search_path, and 0007 adds no enum value', async () => {
    await as(db, null)
    const names = [...SQL0007.matchAll(/create or replace function (\w+)\(/g)].map((m) => m[1])
    expect(names.length).toBeGreaterThanOrEqual(8)
    const r = await rows<{ proname: string; proconfig: string[] | null }>(`select proname, proconfig from pg_proc where proname = any($1)`, [names])
    for (const n of names) {
      const f = r.find((x) => x.proname === n)
      expect([n, f?.proconfig?.some((c) => c.startsWith('search_path=')) ?? false]).toEqual([n, true])
    }
    expect(SQL0007).not.toMatch(/alter\s+type\s+\w+\s+add\s+value/i)
  })
})
