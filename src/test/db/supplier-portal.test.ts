// @vitest-environment node
// v8: the supplier order portal's database rules, on real Postgres (PGlite) with migrations 0001-0009 applied
// unchanged and in order. Every check runs as a non-superuser, so row-level security and grants apply.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { as, freshDb } from './harness'
import { canSupplier, SUPPLIER_ACTIONS, SUPPLIER_ROLES } from '../../lib/permissions'

const id = (n: string) => `00000000-0000-0000-0000-0000000000${n}`
const U = {
  nurse: id('0a'), pm: id('0b'), owner: id('0d'), dentist: id('0f'), outsider: id('99'),
  nfAdmin: id('a0'), nfDesk: id('a1'), nfWh: id('a2'), nfBill: id('a3'), axRep: id('b1'), newbie: id('c1'), other: id('c2'),
}

let db: PGlite
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows
const fails = async (sql: string, params: unknown[] = []) => {
  try { await db.query(sql, params) } catch (e) { return (e as Error).message }
  throw new Error(`expected this to fail: ${sql}`)
}
const sqlFile = (f: string) => readFileSync(resolve(process.cwd(), 'supabase/migrations', f), 'utf8')
const LINES = JSON.stringify([
  { productId: 'prod-gloves', supplierItemId: 'si-gloves', supplierId: 'sup-nf', packs: 10, unitPricePence: 399, vatRate: 0.2 },
  { productId: 'prod-bibs', supplierItemId: 'si-bibs', supplierId: 'sup-nf', packs: 2, unitPricePence: 1150, vatRate: 0.2 },
])

/** Setup as superuser: a sent order for Northfield (or Apex), walked through guard_po step by step. */
async function sentPo(poId: string, supplier = 'sup-nf', org = 'org-nf') {
  await as(db, null)
  await db.query(`insert into purchase_orders (id, ref, practice_id, site_id, supplier_id, status, lines, subtotal_pence, delivery_pence, vat_pence, total_pence,
      approval_route, created_by, created_at, source, supplier_org_id)
    values ($1, $1, 'p1', 'site-n', $2, 'draft', $3::jsonb, 6290, 0, 1258, 7548, 'auto', 'system', now(), 'auto_reorder', $4)`, [poId, supplier, LINES, org])
  let v = 1
  for (const s of ['approved', 'sending', 'sent']) await db.query(`update purchase_orders set status = $2, version = $3, sent_at = now() where id = $1`, [poId, s, ++v])
}
// Test-only helper (security definer), so a version can be read while acting as a supplier, who has no read on the table.
const version = async (poId: string) => (await one<{ version: number }>(`select test_po_version($1) as version`, [poId]))!.version
const ASN = (req?: string) => JSON.stringify({ carrier: 'DPD', tracking_url: 'https://example.com/t/1', expected_date: '2099-01-10', lines: [{ supplierItemId: 'si-gloves', units: 10 }], ...(req ? { request_id: req } : {}) })

beforeAll(async () => {
  db = await freshDb()
  await db.exec(sqlFile('0006_chairside_flow.sql'))
  await db.exec(sqlFile('0007_branded_catalogue.sql'))
  // What a Supabase project does by default before our migrations run: API roles may use every table and function
  // in public. 0009 must take back what should not be reachable.
  await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
    grant execute on all functions in schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant select, insert, update, delete on tables to authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`)
  await db.exec(`create function test_po_version(p text) returns integer language sql security definer set search_path = public as $$ select version from purchase_orders where id = p $$`)
  await db.exec(`create function test_asn_id(p text) returns text language sql security definer set search_path = public as $$ select id from asns where po_id = p order by sent_at limit 1 $$`)
  await db.exec(sqlFile('0008_supplier_staff_roles.sql'))
  await db.exec(sqlFile('0009_supplier_portal.sql'))
  await db.exec(`
    insert into auth.users (id, email) values ${Object.entries(U).map(([k, u]) => `('${u}', '${k.toLowerCase()}@example.test')`).join(', ')};
    insert into practices (id, name) values ('p1', 'Riverside Dental Group (demo)');
    insert into memberships (practice_id, user_id, role) values ('p1', '${U.nurse}', 'nurse'), ('p1', '${U.pm}', 'manager'), ('p1', '${U.owner}', 'owner'), ('p1', '${U.dentist}', 'dentist');
    insert into locations (id, practice_id, kind, name, code) values ('site-n', 'p1', 'site', 'Northgate', 'N');
    insert into products (id, practice_id, name, category, unit, track_batch) values
      ('prod-gloves', 'p1', 'Gloves M', 'consumable', 'box', false), ('prod-bibs', 'p1', 'Bibs', 'consumable', 'pack', false), ('prod-imp', 'p1', 'Apex implant (demo)', 'implant', 'each', true);
    insert into suppliers (id, practice_id, name, tier, website, delivery_pence, free_delivery_over_pence) values
      ('sup-nf', 'p1', 'Northfield Dental Supply (demo)', 'B', 'https://example.com', 395, 5000), ('sup-ax', 'p1', 'Apex Implant Co. (demo)', 'B', 'https://example.com', 0, null);
    insert into supplier_items (id, practice_id, product_id, supplier_id, sku, price_pence, pack_qty) values
      ('si-gloves', 'p1', 'prod-gloves', 'sup-nf', 'NF-1007', 399, 1), ('si-bibs', 'p1', 'prod-bibs', 'sup-nf', 'NF-1024', 1150, 1), ('si-imp', 'p1', 'prod-imp', 'sup-ax', 'AX-1', 15900, 1);
    insert into supplier_orgs (id, name, demo) values ('org-nf', 'Northfield Dental Supply (demo)', true), ('org-ax', 'Apex Implant Co. (demo)', true);
    insert into supplier_memberships (user_id, supplier_org_id, role) values
      ('${U.nfAdmin}', 'org-nf', 'supplier_admin'), ('${U.nfDesk}', 'org-nf', 'order_desk'), ('${U.nfWh}', 'org-nf', 'dispatch'), ('${U.nfBill}', 'org-nf', 'billing'),
      ('${U.axRep}', 'org-ax', 'supplier_rep');
    insert into practice_supplier_accounts (id, practice_id, supplier_id, supplier_org_id, account_number, portal) values
      ('acct-nf', 'p1', 'sup-nf', 'org-nf', 'NF-20418', 'active'), ('acct-ax', 'p1', 'sup-ax', 'org-ax', 'AX-7731', 'active');
  `)
}, 90_000)

describe('scoped supplier staff roles', () => {
  it('supplier_may() in 0009 is exactly SUPPLIER_MATRIX in permissions.ts', async () => {
    await as(db, null)
    for (const role of SUPPLIER_ROLES) for (const action of [...SUPPLIER_ACTIONS, 'made_up_action']) {
      const r = await one<{ ok: boolean }>(`select supplier_may($1::supplier_role, $2) as ok`, [role, action])
      expect(r!.ok, `${role} / ${action}`).toBe(action === 'made_up_action' ? false : canSupplier(role, action as never))
    }
  })

  it('each role does its own step and is refused the others', async () => {
    await sentPo('po-1')
    await as(db, U.nfWh)
    expect(await fails(`select supplier_acknowledge('po-1', $1, '2099-01-09')`, [await version('po-1')])).toMatch(/Your role cannot do that/)
    await as(db, U.nfBill)
    expect(await fails(`select supplier_acknowledge('po-1', $1, '2099-01-09')`, [await version('po-1')])).toMatch(/Your role cannot do that/)
    expect(await fails(`select supplier_propose_changes('po-1', $1, '[{"kind":"backorder","lineIndex":0,"proposed":{"eta":"2099-02-01"},"reason":"x"}]')`, [await version('po-1')])).toMatch(/Your role cannot do that/)
    await as(db, U.nfDesk)
    await db.query(`select supplier_acknowledge('po-1', $1, '2099-01-09')`, [await version('po-1')])
    expect(await fails(`select supplier_dispatch('po-1', $1, $2::jsonb)`, [await version('po-1'), ASN()])).toMatch(/Your role cannot do that/)
    expect(await fails(`select supplier_submit_invoice('po-1', '{"number":"I1","net_pence":1,"vat_pence":0,"issued_at":"2099-01-01","due_at":"2099-02-01"}')`)).toMatch(/Your role cannot do that/)
    await as(db, U.nfWh)
    await db.query(`select supplier_dispatch('po-1', $1, $2::jsonb)`, [await version('po-1'), ASN('req-1')])
    expect(await fails(`select supplier_submit_invoice('po-1', '{"number":"I1","net_pence":1,"vat_pence":0,"issued_at":"2099-01-01","due_at":"2099-02-01"}')`)).toMatch(/Your role cannot do that/)
    expect(await fails(`select supplier_set_item_stock('si-gloves', false, 5)`)).toMatch(/Your role cannot do that/)
    await as(db, U.nfBill)
    await db.query(`select supplier_submit_invoice('po-1', '{"number":"NF-INV-9","net_pence":3990,"vat_pence":798,"issued_at":"2099-01-01","due_at":"2099-02-01"}')`)
    expect(await fails(`select supplier_post_shipment_event(test_asn_id('po-1'), 'in_transit', null, null, 'r-x')`)).toMatch(/Your role cannot do that/)
  })

  it('the warehouse sees the order with no prices, totals or invoices; billing sees them with a plain payment status', async () => {
    await as(db, U.nfWh)
    const wh = (await one<{ o: Record<string, unknown>[] }>(`select supplier_list_orders() as o`))!.o.find((o) => o.id === 'po-1')!
    expect(wh.prices_hidden).toBe(true)
    expect(JSON.stringify(wh)).not.toMatch(/unitPricePence|total_pence|subtotal_pence|invoices|NF-INV-9/)
    expect((wh.lines as { packs: number }[])[0].packs).toBe(10)
    expect((wh.shipments as { events: { kind: string }[] }[])[0].events.map((e) => e.kind)).toEqual(['dispatched'])
    await as(db, U.nfBill)
    const bill = (await one<{ o: Record<string, unknown>[] }>(`select supplier_list_orders() as o`))!.o.find((o) => o.id === 'po-1')!
    expect(bill).toMatchObject({ prices_hidden: false, total_pence: 7548, invoices: [{ number: 'NF-INV-9', payment: 'received' }] })
    expect(JSON.stringify(bill)).not.toMatch(/approved_by|match_notes|created_by|userId/)
  })

  it('nobody raises their own role, moves a membership, or adds themselves to an org', async () => {
    await as(db, U.nfDesk)
    await db.query(`update supplier_memberships set role = 'supplier_admin' where user_id = $1`, [U.nfDesk])
    await as(db, null)
    expect((await one<{ role: string }>(`select role from supplier_memberships where user_id = $1`, [U.nfDesk]))!.role).toBe('order_desk') // RLS: no row matched
    await as(db, U.outsider)
    expect(await fails(`insert into supplier_memberships (user_id, supplier_org_id, role) values ($1, 'org-nf', 'supplier_admin')`, [U.outsider])).toMatch(/permission denied|row-level security/)
    await as(db, U.axRep)
    expect(await fails(`insert into supplier_memberships (user_id, supplier_org_id, role) values ($1, 'org-nf', 'billing')`, [U.axRep])).toMatch(/permission denied|row-level security/)
    await as(db, U.nfAdmin)
    expect(await fails(`insert into supplier_memberships (user_id, supplier_org_id, role) values ($1, 'org-nf', 'billing')`, [U.outsider])).toMatch(/permission denied/) // joining takes an invitation
    expect(await fails(`update supplier_memberships set supplier_org_id = 'org-ax' where user_id = $1`, [U.nfWh])).toMatch(/cannot move|row-level security/)
    await db.query(`update supplier_memberships set role = 'supplier_rep' where user_id = $1`, [U.nfWh]) // an admin may change a colleague's role
    await db.query(`update supplier_memberships set role = 'dispatch' where user_id = $1`, [U.nfWh])
    expect(await fails(`update supplier_memberships set role = 'billing' where user_id = $1`, [U.nfAdmin])).toMatch(/Keep at least one admin/)
    expect(await fails(`delete from supplier_memberships where user_id = $1`, [U.nfAdmin])).toMatch(/Keep at least one admin/)
    await as(db, U.axRep) // another org's member cannot touch Northfield's people
    await db.query(`delete from supplier_memberships where supplier_org_id = 'org-nf'`)
    await as(db, null)
    expect((await one<{ n: number }>(`select count(*)::int as n from supplier_memberships where supplier_org_id = 'org-nf'`))!.n).toBe(4)
  })
})

describe('invitations', () => {
  it('only an admin of that org can invite; the token is stored hashed and is not readable', async () => {
    await as(db, U.nfDesk)
    expect(await fails(`select supplier_invite_staff('org-nf', 'newbie@example.test', 'billing')`)).toMatch(/Not found/)
    await as(db, U.axRep)
    expect(await fails(`select supplier_invite_staff('org-nf', 'newbie@example.test', 'supplier_admin')`)).toMatch(/Not found/)
    await as(db, U.nfAdmin)
    expect(await fails(`select supplier_invite_staff('org-nf', 'newbie@example.test', 'owner')`)).toMatch(/Unknown role/)
    const token = (await one<{ t: string }>(`select supplier_invite_staff('org-nf', ' Newbie@Example.test ', 'billing') as t`))!.t
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(await fails(`select token_hash from supplier_invites`)).toMatch(/permission denied/)
    expect((await rows(`select email, role from supplier_invites`))).toEqual([{ email: 'newbie@example.test', role: 'billing' }])
    await as(db, null)
    expect((await one<{ h: string }>(`select token_hash as h from supplier_invites`))!.h).not.toBe(token)

    // the wrong person, signed out, practice staff: all refused with the same words
    await as(db, U.other)
    expect(await fails(`select supplier_accept_invite($1)`, [token])).toMatch(/not valid/)
    await as(db, U.nurse)
    expect(await fails(`select supplier_accept_invite($1)`, [token])).toMatch(/not valid/)
    await as(db, U.newbie)
    expect(await fails(`select supplier_accept_invite('nope')`)).toMatch(/not valid/)
    expect((await one<{ o: string }>(`select supplier_accept_invite($1) as o`, [token]))!.o).toBe('org-nf')
    expect(await fails(`select supplier_accept_invite($1)`, [token])).toMatch(/not valid/) // one use
    await as(db, null)
    expect((await one<{ role: string }>(`select role from supplier_memberships where user_id = $1`, [U.newbie]))!.role).toBe('billing')
  })

  it('an expired or replaced invitation is dead, and practice staff cannot become supplier staff', async () => {
    await as(db, U.nfAdmin)
    const first = (await one<{ t: string }>(`select supplier_invite_staff('org-nf', 'other@example.test', 'dispatch') as t`))!.t
    const second = (await one<{ t: string }>(`select supplier_invite_staff('org-nf', 'other@example.test', 'dispatch') as t`))!.t
    await as(db, U.other)
    expect(await fails(`select supplier_accept_invite($1)`, [first])).toMatch(/not valid/) // replaced
    await as(db, null)
    await db.query(`update supplier_invites set expires_at = now() - interval '1 minute' where accepted_at is null and revoked_at is null`)
    await as(db, U.other)
    expect(await fails(`select supplier_accept_invite($1)`, [second])).toMatch(/not valid/) // out of date
    await as(db, U.nfAdmin)
    const forNurse = (await one<{ t: string }>(`select supplier_invite_staff('org-nf', 'nurse@example.test', 'order_desk') as t`))!.t
    await as(db, U.nurse)
    expect(await fails(`select supplier_accept_invite($1)`, [forNurse])).toMatch(/belongs to a practice/)
  })
})

describe('shipment tracking', () => {
  const asnId = async (po: string) => (await one<{ id: string }>(`select test_asn_id($1) as id`, [po]))!.id

  it('a retried dispatch makes one shipment; a retried update makes one event', async () => {
    await as(db, U.nfWh)
    const again = (await one<{ id: string }>(`select supplier_dispatch('po-1', 1, $1::jsonb) as id`, [ASN('req-1')]))!.id // stale version, same request: first answer
    expect(again).toBe(await asnId('po-1'))
    const a = await asnId('po-1')
    const e1 = (await one<{ id: string }>(`select supplier_post_shipment_event($1, 'in_transit', null, null, 'ev-1') as id`, [a]))!.id
    const e2 = (await one<{ id: string }>(`select supplier_post_shipment_event($1, 'in_transit', null, null, 'ev-1') as id`, [a]))!.id
    expect(e2).toBe(e1)
    await as(db, null)
    expect((await one<{ n: number }>(`select count(*)::int as n from asns where po_id = 'po-1'`))!.n).toBe(1)
    expect((await rows<{ kind: string }>(`select kind from shipment_events where po_id = 'po-1' order by seq`)).map((r) => r.kind)).toEqual(['dispatched', 'in_transit'])
  })

  it('tracking only moves forward; delays need a date and a reason and move the expected date', async () => {
    const a = await asnId('po-1')
    await as(db, U.nfWh)
    await db.query(`select supplier_post_shipment_event($1, 'out_for_delivery', null, null, 'ev-2')`, [a])
    expect(await fails(`select supplier_post_shipment_event($1, 'in_transit', null, null, 'ev-3')`, [a])).toMatch(/cannot go backwards/)
    expect(await fails(`select supplier_post_shipment_event($1, 'delayed', null, 'van broke down', 'ev-4')`, [a])).toMatch(/new delivery date/)
    expect(await fails(`select supplier_post_shipment_event($1, 'delayed', '2099-01-12', '  ', 'ev-4')`, [a])).toMatch(/Say why/)
    expect(await fails(`select supplier_post_shipment_event($1, 'delayed', '2001-01-01', 'late', 'ev-4')`, [a])).toMatch(/from today on/)
    expect(await fails(`select supplier_post_shipment_event($1, 'teleported', null, null, 'ev-4')`, [a])).toMatch(/Unknown update/)
    const before = await version('po-1')
    await db.query(`select supplier_post_shipment_event($1, 'failed_attempt', '2099-01-12', 'practice closed', 'ev-5')`, [a])
    await db.query(`select supplier_post_shipment_event($1, 'out_for_delivery', null, null, 'ev-6')`, [a]) // back out after a failed attempt
    await db.query(`select supplier_post_shipment_event($1, 'delivered', null, null, 'ev-7')`, [a])
    expect(await fails(`select supplier_post_shipment_event($1, 'delayed', '2099-01-20', 'late', 'ev-8')`, [a])).toMatch(/already marked delivered/)
    await as(db, null)
    expect(await one(`select expected_date::text as d from asns where id = $1`, [a])).toEqual({ d: '2099-01-12' })
    expect(await one(`select expected_by::text as d, status, version from purchase_orders where id = 'po-1'`)).toEqual({ d: '2099-01-12', status: 'dispatched', version: before + 1 })
    // "delivered" from the supplier never books stock in: that stays with the practice
    expect((await one<{ n: number }>(`select count(*)::int as n from goods_receipts where po_id = 'po-1'`))!.n).toBe(0)
    expect((await one<{ s: string }>(`select status as s from asns where id = $1`, [a]))!.s).toBe('in_transit')
    expect((await rows<{ audience: string }>(`select audience from notifications where kind = 'shipment_update' and text like '%could not deliver%'`)).map((r) => r.audience).sort()).toEqual(['role:manager', 'role:nurse'])
  })

  it('another supplier cannot post on, read or guess at this shipment; nobody writes events directly', async () => {
    const a = await asnId('po-1')
    await as(db, U.axRep)
    expect(await fails(`select supplier_post_shipment_event($1, 'delayed', '2099-01-20', 'ha', 'ev-9')`, [a])).toMatch(/Not found/)
    expect(await fails(`select supplier_post_shipment_event('no-such-asn', 'in_transit', null, null, 'ev-9')`)).toMatch(/Not found/)
    expect(await rows(`select * from shipment_events`)).toEqual([])
    expect(await rows(`select * from asns`)).toEqual([])
    expect(await rows(`select * from po_line_proposals`)).toEqual([])
    for (const who of [U.nfWh, U.nurse, U.pm]) {
      await as(db, who)
      expect(await fails(`insert into shipment_events (practice_id, asn_id, po_id, supplier_org_id, kind, by, request_id) values ('p1', $1, 'po-1', 'org-nf', 'delivered', 'x', 'direct')`, [a])).toMatch(/permission denied/)
      expect(await fails(`update shipment_events set kind = 'delivered'`)).toMatch(/permission denied/)
      expect(await fails(`delete from shipment_events`)).toMatch(/permission denied/)
    }
    await as(db, U.nurse) // the practice reads its own tracking
    expect((await rows(`select kind from shipment_events where po_id = 'po-1'`)).length).toBe(6)
  })

  it('once the practice has booked the delivery in, tracking is closed', async () => {
    await sentPo('po-2')
    await as(db, U.nfDesk)
    await db.query(`select supplier_acknowledge('po-2', $1, '2099-01-09')`, [await version('po-2')])
    await as(db, U.nfWh)
    await db.query(`select supplier_dispatch('po-2', $1, $2::jsonb)`, [await version('po-2'), ASN('req-2')])
    await as(db, U.nurse)
    await db.query(`update asns set status = 'received' where po_id = 'po-2'`)
    await as(db, U.nfWh)
    expect(await fails(`select supplier_post_shipment_event($1, 'delivered', null, null, 'ev-1')`, [await asnId('po-2')])).toMatch(/already booked this delivery in/)
  })
})

describe('proposals as rows', () => {
  it('a proposal appears as a row, follows the decision, and can never be edited or dropped afterwards', async () => {
    await sentPo('po-3')
    await as(db, U.nfDesk)
    await db.query(`select supplier_propose_changes('po-3', $1, $2::jsonb)`, [await version('po-3'), JSON.stringify([
      { kind: 'backorder', lineIndex: 0, proposed: { eta: '2099-02-01' }, reason: 'Out at the warehouse' },
      { kind: 'substitute', lineIndex: 1, proposed: { supplierItemId: 'si-gloves', unitPricePence: 1200 }, reason: 'Bibs discontinued' },
    ])])
    expect(await rows(`select * from po_line_proposals`)).toEqual([]) // the supplier has no read on the table
    await as(db, U.nurse)
    const open = await rows<{ id: string; kind: string; status: string; line_index: number; reason: string }>(`select id, kind, status, line_index, reason from po_line_proposals where po_id = 'po-3' order by line_index`)
    expect(open).toMatchObject([{ kind: 'backorder', status: 'pending', line_index: 0, reason: 'Out at the warehouse' }, { kind: 'substitute', status: 'pending', line_index: 1 }])
    expect(await fails(`update po_line_proposals set status = 'accepted'`)).toMatch(/permission denied/)
    expect(await fails(`delete from po_line_proposals`)).toMatch(/permission denied/)
    // the lines are frozen until the practice answers through the function
    await as(db, U.pm)
    expect(await fails(`update purchase_orders set lines = '[]'::jsonb, version = version + 1 where id = 'po-3'`)).toMatch(/Lines cannot change after approval|Answer the changes/)
    await db.query(`select practice_respond_to_changes('po-3', $1, $2::jsonb)`, [await version('po-3'), JSON.stringify([{ amendmentId: open[0].id, accept: true }, { amendmentId: open[1].id, accept: false }])])
    await as(db, U.nurse)
    expect(await rows(`select kind, status, decided_at is not null as decided from po_line_proposals where po_id = 'po-3' order by line_index`))
      .toEqual([{ kind: 'backorder', status: 'accepted', decided: true }, { kind: 'substitute', status: 'rejected', decided: true }])
    await as(db, null)
    const po = (await one<{ lines: { supplierItemId: string; unitPricePence: number; backorderedUntil?: string }[]; status: string }>(`select lines, status from purchase_orders where id = 'po-3'`))!
    expect(po.status).toBe('acknowledged')
    expect(po.lines[0].backorderedUntil).toBe('2099-02-01')
    expect(po.lines[1]).toMatchObject({ supplierItemId: 'si-bibs', unitPricePence: 1150 }) // the refused swap changed nothing

    // history is history, even for the functions' own flags and for a manager writing the row directly
    await as(db, U.pm)
    for (const flag of ['cs.amendment', 'cs.supplier']) {
      await db.exec('begin')
      await db.query(`select set_config($1, 'on', true)`, [flag])
      expect(await fails(`update purchase_orders set amendments = jsonb_set(amendments, '{1,status}', '"accepted"'), version = version + 1 where id = 'po-3'`)).toMatch(/decided change cannot be altered|current transaction is aborted/)
      await db.exec('rollback')
      await db.exec('begin')
      await db.query(`select set_config($1, 'on', true)`, [flag])
      expect(await fails(`update purchase_orders set amendments = '[]'::jsonb, version = version + 1 where id = 'po-3'`)).toMatch(/cannot be removed/)
      await db.exec('rollback')
    }
  })
})

describe('what the API roles can reach', () => {
  it('signed-out callers reach no supplier or practice function', async () => {
    await as(db, null)
    await db.exec('set role anon')
    for (const call of [`supplier_list_orders()`, `supplier_accept_invite('x')`, `supplier_invite_staff('org-nf', 'a@b.c', 'billing')`, `supplier_acknowledge('po-1', 1, '2099-01-01')`,
      `supplier_post_shipment_event('a', 'delivered', null, null, 'r')`, `supplier_dispatch('po-1', 1, '{}')`, `practice_respond_to_changes('po-3', 1, '[]')`, `supplier_submit_invoice('po-1', '{}')`]) {
      expect(await fails(`select ${call}`), call).toMatch(/permission denied/)
    }
    await db.exec('reset role')
  })

  it('signed-in callers cannot call the internal helpers that skip the checks', async () => {
    for (const who of [U.nfAdmin, U.pm]) {
      await as(db, who)
      expect(await fails(`select supplier_po_for('po-1', 'view_orders', null)`)).toMatch(/permission denied/)
      expect(await fails(`select supplier_audit('p1', 'forged', 'purchase_order', 'po-1', 'nothing to see')`)).toMatch(/permission denied/)
    }
  })

  it('a supplier still reads and writes no clinic table directly, with all nine migrations applied', async () => {
    await as(db, U.nfAdmin)
    for (const t of ['purchase_orders', 'products', 'supplier_items', 'movements', 'batches', 'implant_records', 'invoices', 'memberships', 'audit_log', 'notifications', 'chairside_requests', 'appointments']) {
      expect(await rows(`select * from ${t}`), t).toEqual([])
    }
    await db.query(`update purchase_orders set status = 'cancelled', version = version + 1`)
    await db.query(`update supplier_items set price_pence = 1`)
    await as(db, null)
    expect((await one<{ n: number }>(`select count(*)::int as n from purchase_orders where status = 'cancelled'`))!.n).toBe(0)
    expect((await one<{ n: number }>(`select count(*)::int as n from supplier_items where price_pence = 1`))!.n).toBe(0)
  })
})
