// @vitest-environment node
// v4 milestone 8: installer access and the onboarding tables, run against real Postgres (PGlite) with 0001-0005
// applied unchanged. Every check runs as a non-superuser so row-level security applies.

import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { as, freshDb } from './harness'
import { INSTALL_FLOW } from '../../lib/machine'

const U = {
  pm: '00000000-0000-0000-0000-00000000000b', nurse: '00000000-0000-0000-0000-00000000000a',
  robin: '00000000-0000-0000-0000-0000000000b1', casey: '00000000-0000-0000-0000-0000000000b2',
  jo: '00000000-0000-0000-0000-0000000000b3', sam: '00000000-0000-0000-0000-0000000000b4',
}

let db: PGlite
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows
const fails = async (sql: string, params: unknown[] = []) => {
  try { await db.query(sql, params) } catch (e) { return (e as Error).message }
  throw new Error(`expected this to fail: ${sql}`)
}
let n = 0
const id = (p: string) => `${p}-${++n}`

const photo = (installer: string, opts: { site?: string; loc?: string } = {}) => db.query(
  `insert into capture_photos (id, practice_id, site_id, location_id, session_id, kind, quality, status, storage_path, taken_by, taken_at, delete_after)
   values ($1, 'p1', $2, $3, 'is-1', 'shelf', 'ok', 'queued', 'p1/is-1/' || $1 || '.jpg', $4, now(), now() + interval '90 days')`,
  [id('ph'), opts.site ?? 'site-n', opts.loc ?? 'shelf-n', installer])

beforeAll(async () => {
  db = await freshDb()
  await db.exec(`
    insert into auth.users (id) values ${Object.values(U).map((u) => `('${u}')`).join(', ')};
    insert into practices (id, name) values ('p1', 'Riverside Dental Group (demo)'), ('p2', 'Other practice (demo)');
    insert into memberships (practice_id, user_id, role) values ('p1', '${U.pm}', 'manager'), ('p1', '${U.nurse}', 'nurse');
    insert into locations (id, practice_id, parent_id, kind, name, code) values
      ('site-n', 'p1', null, 'site', 'Northgate', 'N'), ('room-n', 'p1', 'site-n', 'room', 'Surgery 1', 'N-S1'),
      ('cup-n', 'p1', 'room-n', 'cupboard', 'Cupboard 1', 'N-S1-C1'), ('shelf-n', 'p1', 'cup-n', 'shelf', 'Shelf 1', 'N-S1-C1-SH1'),
      ('site-s', 'p1', null, 'site', 'Southside', 'S'), ('room-s', 'p1', 'site-s', 'room', 'Surgery 1', 'S-S1'),
      ('site-x', 'p2', null, 'site', 'Elsewhere', 'X');
    insert into products (id, practice_id, name, category, unit, track_batch) values
      ('prod-gloves', 'p1', 'Gloves M', 'consumable', 'box', false), ('prod-imp', 'p1', 'Apex implant (demo)', 'implant', 'each', true);
    insert into suppliers (id, practice_id, name, tier, website) values ('sup-nf', 'p1', 'Northfield Dental Supply (demo)', 'B', 'https://example.com');
    insert into supplier_items (id, practice_id, product_id, supplier_id, sku, price_pence, pack_qty) values ('si-gloves', 'p1', 'prod-gloves', 'sup-nf', 'NF-1007', 399, 1);
    insert into purchase_orders (id, ref, practice_id, site_id, supplier_id, status, lines, subtotal_pence, delivery_pence, vat_pence, total_pence, approval_route, created_by, created_at, source)
      values ('po-1', 'PO-1', 'p1', 'site-n', 'sup-nf', 'draft', '[]', 399, 0, 80, 479, 'auto', 'system', now(), 'auto_reorder');
    insert into invoices (id, practice_id, po_id, supplier_id, number, net_pence, vat_pence, total_pence, issued_at, due_at, status, created_by, created_at)
      values ('inv-1', 'p1', 'po-1', 'sup-nf', 'INV-1', 399, 80, 479, current_date, current_date + 30, 'received', 'system', now());
    insert into installer_users (id, user_id, name, demo) values
      ('inst-robin', '${U.robin}', 'Robin Vale (demo installer)', true), ('inst-casey', '${U.casey}', 'Casey Moor (demo installer)', true),
      ('inst-jo', '${U.jo}', 'Jo Fenn (demo installer)', true), ('inst-sam', '${U.sam}', 'Sam Reed (demo installer)', true);
    insert into install_grants (id, practice_id, site_ids, installer_ids, scopes, granted_by, starts_at, expires_at, revoked_at) values
      ('g-day', 'p1', array['site-n'], array['inst-robin'], array['locations','capture','opening_counts'], '${U.pm}', now() - interval '1 hour', now() + interval '1 day', null),
      ('g-levels', 'p1', array['site-n'], array['inst-casey'], array['levels'], '${U.pm}', now() - interval '1 hour', now() + interval '1 day', null),
      ('g-old', 'p1', array['site-n'], array['inst-jo'], array['locations','capture','opening_counts','levels'], '${U.pm}', now() - interval '3 days', now() - interval '1 day', null),
      ('g-revoked', 'p1', array['site-n'], array['inst-sam'], array['capture','opening_counts'], '${U.pm}', now() - interval '1 hour', now() + interval '1 day', now() - interval '5 minutes');
    insert into install_sessions (id, practice_id, site_id, mode, status, grant_id, created_by, created_at) values
      ('is-1', 'p1', 'site-n', 'assisted', 'planned', 'g-day', '${U.pm}', now());
  `)
}, 60_000)

describe('installer access (0005)', () => {
  it('an installer with an active grant can take photos, count and add places at the granted site', async () => {
    await as(db, U.robin)
    await photo('inst-robin')
    await db.query(`insert into movements (id, practice_id, location_id, product_id, type, qty, group_id, user_id, at)
      values ('mv-ok', 'p1', 'shelf-n', 'prod-gloves', 'count', 4, 'is-1', 'inst-robin', now())`)
    await db.query(`insert into locations (id, practice_id, parent_id, kind, name, code) values ('cup-new', 'p1', 'room-n', 'cupboard', 'Cupboard 2', 'N-S1-C2')`)
    await db.query(`insert into locations (id, practice_id, parent_id, kind, name, code) values ('dr-new', 'p1', 'cup-new', 'drawer', 'Drawer 1', 'N-S1-C2-D1')`)
    expect((await rows(`select id from locations where practice_id = 'p1'`)).map((r) => r.id).sort())
      .toEqual(['cup-n', 'cup-new', 'dr-new', 'room-n', 'shelf-n', 'site-n'])
  })

  it('an expired grant blocks writes (and so does a revoked one)', async () => {
    for (const [who, inst] of [[U.jo, 'inst-jo'], [U.sam, 'inst-sam']] as const) {
      await as(db, who)
      expect(await fails(`insert into capture_photos (id, practice_id, site_id, location_id, session_id, kind, quality, status, taken_by, taken_at, delete_after)
        values ('${id('ph')}', 'p1', 'site-n', 'shelf-n', 'is-1', 'shelf', 'ok', 'queued', '${inst}', now(), now() + interval '90 days')`)).toMatch(/row-level security/)
      expect(await fails(`insert into movements (id, practice_id, location_id, product_id, type, qty, user_id, at)
        values ('${id('mv')}', 'p1', 'shelf-n', 'prod-gloves', 'count', 1, '${inst}', now())`)).toMatch(/row-level security/)
      expect(await fails(`insert into stock_level_rules (id, practice_id, location_id, product_id, min, max, source)
        values ('${id('r')}', 'p1', 'shelf-n', 'prod-gloves', 2, 6, 'installer')`)).toMatch(/row-level security/)
      expect(await rows(`select id from capture_photos`)).toEqual([])
      expect(await rows(`select id from locations`)).toEqual([])
    }
  })

  it('an installer cannot select purchase orders, invoices, prices or the audit log', async () => {
    await as(db, U.robin)
    for (const t of ['purchase_orders', 'invoices', 'supplier_items', 'payments', 'chairside_requests', 'implant_records', 'audit_log', 'vision_usage'])
      expect(await rows(`select * from ${t}`), t).toEqual([])
    // the data is there: the practice manager sees it
    await as(db, U.pm)
    expect(await rows(`select id from purchase_orders`)).toHaveLength(1)
    expect(await rows(`select id from invoices`)).toHaveLength(1)
  })

  it("an installer cannot insert a 'use' movement (or a receipt), only counts", async () => {
    await as(db, U.robin)
    for (const type of ['use', 'receive', 'transfer_out', 'waste', 'adjust'])
      expect(await fails(`insert into movements (id, practice_id, location_id, product_id, type, qty, user_id, at)
        values ('${id('mv')}', 'p1', 'shelf-n', 'prod-gloves', '${type}', -1, 'inst-robin', now())`), type).toMatch(/row-level security/)
    // a count signed as someone else is refused too
    expect(await fails(`insert into movements (id, practice_id, location_id, product_id, type, qty, user_id, at)
      values ('${id('mv')}', 'p1', 'shelf-n', 'prod-gloves', 'count', 1, 'inst-casey', now())`)).toMatch(/row-level security/)
  })

  it('rule writes need the levels scope', async () => {
    await as(db, U.robin) // capture + counts, no levels
    expect(await fails(`insert into stock_level_rules (id, practice_id, location_id, product_id, min, max, source)
      values ('r-no', 'p1', 'shelf-n', 'prod-gloves', 2, 6, 'installer')`)).toMatch(/row-level security/)
    await as(db, U.casey) // levels only
    await db.query(`insert into stock_level_rules (id, practice_id, location_id, product_id, min, max, source, set_by, set_at)
      values ('r-yes', 'p1', 'shelf-n', 'prod-gloves', 2, 6, 'installer', 'inst-casey', now())`)
    // an installer's level says so: it cannot be passed off as the practice's own
    expect(await fails(`update stock_level_rules set min = 3, source = 'practice' where id = 'r-yes'`)).toMatch(/row-level security/)
    // and levels only, so no photos
    expect(await fails(`insert into capture_photos (id, practice_id, site_id, location_id, session_id, kind, quality, status, taken_by, taken_at, delete_after)
      values ('${id('ph')}', 'p1', 'site-n', 'shelf-n', 'is-1', 'shelf', 'ok', 'queued', 'inst-casey', now(), now() + interval '90 days')`)).toMatch(/row-level security/)
    await as(db, U.pm)
    expect((await one<{ source: string; set_by: string }>(`select source, set_by from stock_level_rules where id = 'r-yes'`))).toEqual({ source: 'installer', set_by: 'inst-casey' })
  })

  it('the grant covers its sites only, and other practices not at all', async () => {
    await as(db, U.robin)
    expect(await fails(`insert into locations (id, practice_id, parent_id, kind, name, code) values ('cup-s', 'p1', 'room-s', 'cupboard', 'C', 'S-S1-C9')`)).toMatch(/row-level security/)
    expect(await fails(`insert into movements (id, practice_id, location_id, product_id, type, qty, user_id, at)
      values ('${id('mv')}', 'p1', 'room-s', 'prod-gloves', 'count', 1, 'inst-robin', now())`)).toMatch(/row-level security/)
    // sites themselves are not the installer's to add
    expect(await fails(`insert into locations (id, practice_id, parent_id, kind, name, code) values ('site-new', 'p1', null, 'site', 'New', 'NEW')`)).toMatch(/row-level security/)
    expect(await rows(`select id from practices`)).toEqual([{ id: 'p1' }])
  })

  it('an installer adds only draft items to the catalogue, and sees no supplier prices', async () => {
    await as(db, U.robin)
    expect(await fails(`insert into products (id, practice_id, name, category, unit) values ('prod-x', 'p1', 'X', 'consumable', 'box')`)).toMatch(/row-level security/)
    await db.query(`insert into products (id, practice_id, name, category, unit, draft) values ('prod-d', 'p1', 'Found on shelf', 'consumable', 'box', true)`)
    expect((await rows(`select id from products`)).length).toBe(3)
  })

  it('installers append their own audit entries and read none', async () => {
    await as(db, U.robin)
    await db.query(`insert into audit_log (id, practice_id, user_id, action, entity, entity_id, at, actor_kind)
      values ('au-1', 'p1', 'inst-robin', 'install_photo', 'capture_photo', 'x', now(), 'installer')`)
    expect(await fails(`insert into audit_log (id, practice_id, user_id, action, entity, entity_id, at, actor_kind)
      values ('au-2', 'p1', 'inst-robin', 'x', 'x', 'x', now(), 'practice')`)).toMatch(/row-level security/)
    expect(await rows(`select id from audit_log`)).toEqual([])
  })

  it('install photos: a private bucket, readable only inside the practice folder with an active grant', async () => {
    await as(db, U.robin)
    await db.query(`insert into storage.objects (bucket_id, name) values ('install-photos', 'p1/is-1/a.jpg')`)
    expect(await fails(`insert into storage.objects (bucket_id, name) values ('install-photos', 'p2/is-1/b.jpg')`)).toMatch(/row-level security/)
    expect(await fails(`insert into storage.objects (bucket_id, name) values ('install-photos', 'p1/no-session/c.jpg')`)).toMatch(/row-level security/)
    expect(await rows(`select name from storage.objects`)).toEqual([{ name: 'p1/is-1/a.jpg' }])
    await as(db, U.jo) // expired
    expect(await rows(`select name from storage.objects`)).toEqual([])
    await as(db, U.pm)
    expect(await rows(`select name from storage.objects where bucket_id = 'install-photos'`)).toHaveLength(1)
    await as(db, null)
    expect((await one<{ public: boolean }>(`select public from storage.buckets where id = 'install-photos'`))!.public).toBe(false)
  })

  it('a photo that may show a person or paperwork is never stored', async () => {
    await as(db, U.robin)
    expect(await fails(`insert into capture_photos (id, practice_id, site_id, location_id, session_id, kind, quality, status, storage_path, personal_data_suspected, taken_by, taken_at, delete_after)
      values ('${id('ph')}', 'p1', 'site-n', 'shelf-n', 'is-1', 'shelf', 'ok', 'excluded', 'p1/is-1/z.jpg', true, 'inst-robin', now(), now() + interval '90 days')`)).toMatch(/check constraint/)
    expect(await fails(`insert into capture_photos (id, practice_id, site_id, location_id, session_id, kind, quality, status, taken_by, taken_at, delete_after)
      values ('${id('ph')}', 'p1', 'site-n', 'shelf-n', 'is-1', 'shelf', 'ok', 'queued', 'inst-robin', now(), now() + interval '200 days')`)).toMatch(/check constraint/)
  })

  it('managers grant install access; nurses and installers cannot', async () => {
    const grant = (gid: string) => `insert into install_grants (id, practice_id, site_ids, installer_ids, scopes, granted_by, starts_at, expires_at)
      values ('${gid}', 'p1', array['site-s'], array['inst-robin'], array['capture'], 'x', now(), now() + interval '1 day')`
    await as(db, U.nurse)
    expect(await fails(grant('g-n'))).toMatch(/row-level security/)
    await as(db, U.robin)
    expect(await fails(grant('g-r'))).toMatch(/row-level security/)
    await as(db, U.pm)
    expect(await fails(grant('g-long').replace("interval '1 day'", "interval '30 days'"))).toMatch(/check constraint/)
    await db.query(grant('g-pm'))
    await db.query(`update install_grants set revoked_at = now(), revoked_by = $1 where id = 'g-pm'`, [U.pm])
  })
})

describe('install sessions (0005)', () => {
  it('the install state machine matches INSTALL_FLOW in src/lib/machine.ts', async () => {
    await as(db, null)
    const states = Object.keys(INSTALL_FLOW)
    for (const f of states) for (const t of states) {
      const r = await one<{ ok: boolean }>(`select install_transition_ok($1, $2) as ok`, [f, t])
      expect(r!.ok, `${f} -> ${t}`).toBe((INSTALL_FLOW as Record<string, readonly string[]>)[f].includes(t))
    }
  })

  it('an installer moves the session along the flow, with a version on every write', async () => {
    await as(db, U.robin)
    await db.query(`update install_sessions set status = 'capturing', version = 2 where id = 'is-1'`)
    expect(await fails(`update install_sessions set status = 'complete', version = 3 where id = 'is-1'`)).toMatch(/cannot go from capturing to complete/)
    expect(await fails(`update install_sessions set checklist = '{"wifi": true}', version = 2 where id = 'is-1'`)).toMatch(/Stale write/)
    expect(await fails(`update install_sessions set site_id = 'site-s', version = 3 where id = 'is-1'`)).toMatch(/keeps its practice, site and grant|row-level security/)
    // an installer cannot plan a new install; the practice does
    expect(await fails(`insert into install_sessions (id, practice_id, site_id, mode, status, created_by, created_at) values ('is-r', 'p1', 'site-n', 'self', 'planned', 'inst-robin', now())`)).toMatch(/row-level security/)
    await as(db, U.pm)
    expect(await fails(`insert into install_sessions (id, practice_id, site_id, mode, status, created_by, created_at) values ('is-2', 'p1', 'site-n', 'self', 'complete', 'x', now())`)).toMatch(/start as planned/)
  })
})

describe('level suggestions and metering (0005)', () => {
  it('levels for implants, components, biomaterials, medicines and emergency kit are never changed automatically (A1)', async () => {
    await as(db, U.pm)
    const ins = (sid: string, product: string, status: string) => db.query(`insert into level_suggestions (id, practice_id, site_id, product_id, origin, min, max, reason, status, created_at)
      values ($1, 'p1', 'site-n', $2, 'forecast', 2, 4, 'You use about 1 a week.', $3, now())`, [sid, product, status])
    await ins('ls-1', 'prod-gloves', 'auto_applied')
    await expect(ins('ls-2', 'prod-imp', 'auto_applied')).rejects.toThrow(/never changed automatically/)
    await ins('ls-3', 'prod-imp', 'open')
    await expect(ins('ls-4', 'prod-imp', 'open')).rejects.toThrow(/duplicate key/)
    await db.query(`update level_suggestions set status = 'accepted', decided_by = $1, decided_at = now() where id = 'ls-3'`, [U.pm])
  })

  it('photo-check usage: members append, only managers read, nobody edits', async () => {
    const row = (uid: string, by: string) => `insert into vision_usage (id, practice_id, month, photos, cost_units, provider, outcome, at, by)
      values ('${uid}', 'p1', '2026-12', 1, 1, 'demo', 'ok', now(), '${by}')`
    await as(db, U.nurse)
    await db.query(row('vu-1', U.nurse))
    expect(await rows(`select id from vision_usage`)).toEqual([])
    await as(db, U.robin)
    await db.query(row('vu-2', 'inst-robin'))
    await as(db, U.pm)
    expect(await rows(`select id from vision_usage order by id`)).toEqual([{ id: 'vu-1' }, { id: 'vu-2' }])
    await db.query(`update vision_usage set photos = 0`)
    await db.query(`delete from vision_usage`)
    expect(await rows(`select photos from vision_usage order by id`)).toEqual([{ photos: 1 }, { photos: 1 }])
  })
})
