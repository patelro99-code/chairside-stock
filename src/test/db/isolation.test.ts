// @vitest-environment node
// Milestone 6: the database rules, run against real Postgres (PGlite) with migrations 0001-0004 applied unchanged.
// Every check runs as a non-superuser so row-level security applies.

import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { as, freshDb } from './harness'
import { PO_FLOW } from '../../lib/machine'

const U = {
  nurse: '00000000-0000-0000-0000-00000000000a', pm: '00000000-0000-0000-0000-00000000000b', pm2: '00000000-0000-0000-0000-00000000000c',
  owner: '00000000-0000-0000-0000-00000000000d', fin: '00000000-0000-0000-0000-00000000000e', dentist: '00000000-0000-0000-0000-00000000000f',
  nf: '00000000-0000-0000-0000-0000000000a1', ax: '00000000-0000-0000-0000-0000000000a2',
}

let db: PGlite
const one = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows[0]
const rows = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows
const fails = async (sql: string, params: unknown[] = []) => {
  try { await db.query(sql, params) } catch (e) { return (e as Error).message }
  throw new Error(`expected this to fail: ${sql}`)
}

const LINES = (item: string, product: string, packs: number, price: number) => JSON.stringify([{ productId: product, supplierItemId: item, supplierId: 'sup-nf', packs, unitPricePence: price, vatRate: 0.2 }])

/** Setup as superuser: insert a draft, then walk it to the wanted status (guard_po checks every step). */
async function po(id: string, opts: { status: string; supplier?: string; org?: string | null; route?: string; source?: string; createdBy?: string; lines?: string; total?: number }) {
  await as(db, null)
  const supplier = opts.supplier ?? 'sup-nf'
  const org = opts.org === undefined ? (supplier === 'sup-nf' ? 'org-nf' : 'org-ax') : opts.org
  const lines = opts.lines ?? LINES('si-gloves', 'prod-gloves', 10, 399)
  const sub = (JSON.parse(lines) as { packs: number; unitPricePence: number }[]).reduce((s, l) => s + l.packs * l.unitPricePence, 0)
  await db.query(`insert into purchase_orders (id, ref, practice_id, site_id, supplier_id, status, lines, subtotal_pence, delivery_pence, vat_pence, total_pence,
      approval_route, created_by, created_at, source, supplier_org_id)
    values ($1, $1, 'p1', 'site-n', $2, 'draft', $3::jsonb, $4, 0, $9, $10, $5, $6, now(), $7, $8)`,
  [id, supplier, lines, sub, opts.route ?? 'auto', opts.createdBy ?? 'system', opts.source ?? 'auto_reorder', org, Math.round(sub * 0.2), sub + Math.round(sub * 0.2)])
  const path: Record<string, string[]> = {
    draft: [], pending_approval: ['pending_approval'], approved: ['approved'], sent: ['approved', 'sending', 'sent'],
    acknowledged: ['approved', 'sending', 'sent', 'acknowledged'],
  }
  let v = 1
  for (const s of path[opts.status]) await db.query(`update purchase_orders set status = $2, version = $3 where id = $1`, [id, s, ++v])
}

beforeAll(async () => {
  db = await freshDb()
  await db.exec(`
    insert into auth.users (id) values ${Object.values(U).map((u) => `('${u}')`).join(', ')};
    insert into practices (id, name) values ('p1', 'Riverside Dental Group (demo)'), ('p2', 'Other practice (demo)');
    insert into memberships (practice_id, user_id, role) values
      ('p1', '${U.nurse}', 'nurse'), ('p1', '${U.pm}', 'manager'), ('p1', '${U.pm2}', 'manager'), ('p1', '${U.owner}', 'owner'),
      ('p1', '${U.fin}', 'finance'), ('p1', '${U.dentist}', 'dentist');
    insert into locations (id, practice_id, kind, name, code) values ('site-n', 'p1', 'site', 'Northgate', 'N');
    insert into products (id, practice_id, name, category, unit, track_batch) values
      ('prod-gloves', 'p1', 'Gloves M', 'consumable', 'box', false), ('prod-bibs', 'p1', 'Bibs', 'consumable', 'pack', false),
      ('prod-imp', 'p1', 'Apex implant (demo)', 'implant', 'each', true), ('prod-imp2', 'p1', 'Apex implant 11.5 (demo)', 'implant', 'each', true);
    insert into suppliers (id, practice_id, name, tier, website, delivery_pence, free_delivery_over_pence) values
      ('sup-nf', 'p1', 'Northfield Dental Supply (demo)', 'B', 'https://example.com', 395, 5000), ('sup-ax', 'p1', 'Apex Implant Co. (demo)', 'B', 'https://example.com', 0, null);
    insert into supplier_items (id, practice_id, product_id, supplier_id, sku, price_pence, pack_qty) values
      ('si-gloves', 'p1', 'prod-gloves', 'sup-nf', 'NF-1007', 399, 1), ('si-bibs', 'p1', 'prod-bibs', 'sup-nf', 'NF-1024', 1150, 1),
      ('si-imp', 'p1', 'prod-imp', 'sup-ax', 'AX-1', 15900, 1), ('si-imp2', 'p1', 'prod-imp2', 'sup-ax', 'AX-2', 15900, 1);
    insert into supplier_orgs (id, name, demo) values ('org-nf', 'Northfield Dental Supply (demo)', true), ('org-ax', 'Apex Implant Co. (demo)', true);
    insert into supplier_memberships (user_id, supplier_org_id, role) values ('${U.nf}', 'org-nf', 'supplier_rep'), ('${U.ax}', 'org-ax', 'supplier_rep');
    insert into practice_supplier_accounts (id, practice_id, supplier_id, supplier_org_id, account_number, portal) values
      ('acct-nf', 'p1', 'sup-nf', 'org-nf', 'NF-20418', 'active'), ('acct-ax', 'p1', 'sup-ax', 'org-ax', 'AX-7731', 'active');
  `)
}, 60_000)

describe('practice rules (0003, still holding after 0004)', () => {
  it('a nurse cannot approve an order', async () => {
    await po('po-a', { status: 'pending_approval', route: 'manager' })
    await as(db, U.nurse)
    expect(await fails(`update purchase_orders set status = 'approved', version = 3 where id = 'po-a'`)).toMatch(/Only a manager or owner can approve/)
    await as(db, U.pm)
    await db.query(`update purchase_orders set status = 'approved', version = 3 where id = 'po-a'`)
    expect((await one<{ status: string }>(`select status from purchase_orders where id = 'po-a'`))!.status).toBe('approved')
  })

  it('whoever raised a manual order cannot approve it', async () => {
    await po('po-b', { status: 'pending_approval', route: 'manager', source: 'manual', createdBy: U.pm })
    await as(db, U.pm)
    expect(await fails(`update purchase_orders set status = 'approved', version = 3 where id = 'po-b'`)).toMatch(/someone else must approve/)
    await as(db, U.pm2)
    await db.query(`update purchase_orders set status = 'approved', version = 3 where id = 'po-b'`)
  })

  it('only the service role can mark a payment succeeded', async () => {
    await po('po-c', { status: 'sent' })
    await as(db, null)
    await db.exec(`insert into invoices (id, practice_id, po_id, supplier_id, number, net_pence, vat_pence, total_pence, issued_at, due_at, status, approved_by, created_by, created_at)
      values ('inv-c', 'p1', 'po-c', 'sup-nf', 'NF-1', 3990, 798, 4788, current_date, current_date + 30, 'approved', '${U.pm}', '${U.pm}', now())`)
    await as(db, U.fin)
    await db.query(`insert into payments (id, practice_id, invoice_id, amount_pence, method, status, idempotency_key, by, at) values ('pay-c', 'p1', 'inv-c', 4788, 'bank_transfer', 'initiated', 'k-c', $1, now())`, [U.fin])
    // finance has no update policy at all: the row is invisible to an update
    expect((await db.query(`update payments set status = 'succeeded' where id = 'pay-c'`)).affectedRows ?? 0).toBe(0)
    await as(db, null)
    expect((await one<{ status: string }>(`select status from payments where id = 'pay-c'`))!.status).toBe('initiated')
    // and even a session that can see the row (no RLS) is stopped by the trigger unless it is the service role
    await db.query(`select set_config('request.jwt.claim.role', 'authenticated', false)`)
    expect(await fails(`update payments set status = 'succeeded' where id = 'pay-c'`)).toMatch(/Only the payment service/)
    await as(db, 'service_role')
    await db.query(`update payments set status = 'succeeded' where id = 'pay-c'`)
    expect((await one<{ status: string }>(`select status from payments where id = 'pay-c'`))!.status).toBe('succeeded')
  })

  it('po_transition_ok() in 0004 is exactly PO_FLOW in machine.ts', async () => {
    const statuses = Object.keys(PO_FLOW)
    await as(db, null)
    for (const f of statuses) for (const t of statuses) {
      const ok = (await one<{ ok: boolean }>(`select po_transition_ok($1, $2) as ok`, [f, t]))!.ok
      expect(ok, `${f} -> ${t}`).toBe((PO_FLOW as unknown as Record<string, string[]>)[f].includes(t))
    }
  })
})

describe('supplier isolation', () => {
  it('supplier org B gets nothing from supplier_list_orders for org A, and supplier_acknowledge refuses', async () => {
    await po('po-nf', { status: 'sent' })
    await as(db, U.nf)
    const mine = (await one<{ j: { id: string }[] }>(`select supplier_list_orders() as j`))!.j
    expect(mine.map((o) => o.id)).toContain('po-nf')
    await as(db, U.ax)
    const theirs = (await one<{ j: { id: string }[] }>(`select supplier_list_orders() as j`))!.j
    expect(theirs.map((o) => o.id)).not.toContain('po-nf')
    expect(await fails(`select supplier_acknowledge('po-nf', 4, current_date + 2)`)).toMatch(/Not found/)
  })

  it('the curated list leaves out who raised it, approval reasons and staff ids', async () => {
    await as(db, U.nf)
    const o = (await one<{ j: Record<string, unknown>[] }>(`select supplier_list_orders() as j`))!.j.find((x) => x.id === 'po-nf')!
    for (const k of ['created_by', 'approval_reasons', 'history', 'approved_by', 'rejected_reason']) expect(o[k]).toBeUndefined()
    expect(JSON.stringify(o)).not.toContain(U.pm)
  })

  it('a supplier cannot read or update clinic tables directly', async () => {
    await as(db, U.nf)
    for (const t of ['purchase_orders', 'products', 'movements', 'batches', 'memberships', 'invoices', 'chairside_requests', 'implant_records', 'supplier_items', 'practice_supplier_accounts', 'asns', 'notifications']) {
      expect((await rows(`select * from ${t}`)).length, t).toBe(0)
    }
    const r = await db.query(`update purchase_orders set status = 'acknowledged', version = 99 where id = 'po-nf'`)
    expect(r.affectedRows ?? 0).toBe(0)
    await as(db, null)
    expect((await one<{ status: string }>(`select status from purchase_orders where id = 'po-nf'`))!.status).toBe('sent')
  })

  it('an inactive account link shuts the door', async () => {
    await as(db, null)
    await db.exec(`update practice_supplier_accounts set portal = 'off' where id = 'acct-nf'`)
    await as(db, U.nf)
    expect((await one<{ j: unknown[] }>(`select supplier_list_orders() as j`))!.j).toEqual([])
    expect(await fails(`select supplier_acknowledge('po-nf', 4, current_date + 2)`)).toMatch(/Not found/)
    await as(db, null)
    await db.exec(`update practice_supplier_accounts set portal = 'active' where id = 'acct-nf'`)
  })

  it('the supplier works through the functions: accept (version checked), dispatch refuses http links and lot-less implants', async () => {
    await as(db, U.nf)
    expect(await fails(`select supplier_acknowledge('po-nf', 3, current_date + 2)`)).toMatch(/Stale write/)
    expect((await one<{ v: number }>(`select supplier_acknowledge('po-nf', 4, current_date + 2) as v`))!.v).toBe(5)
    expect(await fails(`select supplier_dispatch('po-nf', 5, $1::jsonb)`, [JSON.stringify({ tracking_url: 'http://x.example.com', expected_date: '2030-01-01', lines: [{ supplierItemId: 'si-gloves', units: 10 }] })])).toMatch(/https/)
    await db.query(`select supplier_dispatch('po-nf', 5, $1::jsonb)`, [JSON.stringify({ carrier: 'DPD', tracking_url: 'https://track.example.com/1', expected_date: '2030-01-01', lines: [{ supplierItemId: 'si-gloves', units: 10 }] })])
    await as(db, null)
    expect((await one<{ status: string }>(`select status from purchase_orders where id = 'po-nf'`))!.status).toBe('dispatched')
    expect((await one<{ actor_kind: string; user_id: string }>(`select actor_kind, user_id from audit_log where action = 'supplier_dispatched'`))).toMatchObject({ actor_kind: 'supplier', user_id: U.nf })

    await po('po-imp', { status: 'acknowledged', supplier: 'sup-ax', lines: JSON.stringify([{ productId: 'prod-imp', supplierItemId: 'si-imp', supplierId: 'sup-ax', packs: 2, unitPricePence: 15900, vatRate: 0.2 }]) })
    await as(db, U.ax)
    expect(await fails(`select supplier_dispatch('po-imp', 5, $1::jsonb)`, [JSON.stringify({ expected_date: '2030-01-01', lines: [{ supplierItemId: 'si-imp', units: 2 }] })])).toMatch(/lot and expiry/)
  })
})

describe('supplier changes', () => {
  it('lines cannot change outside practice_respond_to_changes; inside it they do, after the right sign-offs', async () => {
    await po('po-d', { status: 'sent', lines: JSON.stringify([
      { productId: 'prod-bibs', supplierItemId: 'si-bibs', supplierId: 'sup-nf', packs: 2, unitPricePence: 1150, vatRate: 0.2 },
      { productId: 'prod-gloves', supplierItemId: 'si-gloves', supplierId: 'sup-nf', packs: 10, unitPricePence: 399, vatRate: 0.2 },
    ]) })
    await as(db, U.pm)
    expect(await fails(`update purchase_orders set lines = '[]', version = 5 where id = 'po-d'`)).toMatch(/Lines cannot change after approval/)
    expect(await fails(`update purchase_orders set status = 'changes_proposed', version = 5 where id = 'po-d'`)).toMatch(/Only the supplier proposes changes/)

    await as(db, U.nf)
    // swap bibs for gloves (dearer per pack: manager sign-off), back-order the gloves line
    const v = (await one<{ v: number }>(`select supplier_propose_changes('po-d', 4, $1::jsonb) as v`, [JSON.stringify([
      { kind: 'substitute', lineIndex: 0, proposed: { supplierItemId: 'si-gloves', unitPricePence: 1200 }, reason: 'Bibs discontinued' },
      { kind: 'backorder', lineIndex: 1, proposed: { eta: '2030-02-01' }, reason: 'Back next week' },
    ])]))!.v
    await as(db, null)
    const p = (await one<{ status: string; amendments: { id: string; needs: string[] }[] }>(`select status, amendments from purchase_orders where id = 'po-d'`))!
    expect(p.status).toBe('changes_proposed')
    expect(p.amendments.map((a) => a.needs)).toEqual([['manager'], []])

    await as(db, U.nf)
    expect(await fails(`select supplier_dispatch('po-d', $1, '{"expected_date":"2030-01-01","lines":[]}'::jsonb)`, [v])).toMatch(/still deciding/)

    await as(db, U.nurse) // a nurse can answer the back-order (no sign-off needed) but not the dearer swap
    expect(await fails(`select practice_respond_to_changes('po-d', $1, $2::jsonb)`, [v, JSON.stringify([{ amendmentId: p.amendments[0].id, accept: true }])])).toMatch(/needs .*manager/)
    const v2 = (await one<{ v: number }>(`select practice_respond_to_changes('po-d', $1, $2::jsonb) as v`, [v, JSON.stringify([{ amendmentId: p.amendments[1].id, accept: true }])]))!.v
    await as(db, U.pm)
    await db.query(`select practice_respond_to_changes('po-d', $1, $2::jsonb)`, [v2, JSON.stringify([{ amendmentId: p.amendments[0].id, accept: true }])])
    await as(db, null)
    const done = (await one<{ status: string; lines: { supplierItemId: string; unitPricePence: number; backorderedUntil?: string }[]; subtotal_pence: number; delivery_pence: number; total_pence: number }>(`select * from purchase_orders where id = 'po-d'`))!
    expect(done.status).toBe('acknowledged')
    expect(done.lines.map((l) => [l.supplierItemId, l.unitPricePence, l.backorderedUntil ?? null])).toEqual([['si-gloves', 1200, null], ['si-gloves', 399, '2030-02-01']])
    expect(done.subtotal_pence).toBe(2 * 1200 + 10 * 399)
    expect(done.delivery_pence).toBe(0) // over £50: free delivery, same rule as totals() on the device
    expect(done.total_pence).toBe(6390 + Math.round(6390 * 0.2))
  })

  it('a swap of an implant is refused: the practice accepts no substitutes for implants', async () => {
    await po('po-e', { status: 'sent', supplier: 'sup-ax', lines: JSON.stringify([{ productId: 'prod-imp', supplierItemId: 'si-imp', supplierId: 'sup-ax', packs: 1, unitPricePence: 15900, vatRate: 0.2 }]) })
    await as(db, U.ax)
    expect(await fails(`select supplier_propose_changes('po-e', 4, $1::jsonb)`, [JSON.stringify([{ kind: 'substitute', lineIndex: 0, proposed: { supplierItemId: 'si-imp2' }, reason: 'x' }])])).toMatch(/doesn't accept swaps for implant/)
  })

  it('suppliers cannot call internal helpers or write audit rows directly', async () => {
    await as(db, U.nf)
    expect(await fails(`select supplier_audit('p1', 'x', 'y', 'z', 'w')`)).toMatch(/permission denied/)
    expect(await fails(`insert into audit_log (id, practice_id, user_id, action, entity, entity_id, at) values ('a1', 'p1', $1, 'x', 'y', 'z', now())`, [U.nf])).toMatch(/row-level security/)
  })

  it('invoice, return, credit note, stock and price list functions work for the right org only', async () => {
    // po-nf was dispatched above
    await as(db, U.ax)
    expect(await fails(`select supplier_submit_invoice('po-nf', '{"number":"X","net_pence":1,"vat_pence":0,"issued_at":"2030-01-01","due_at":"2030-02-01"}'::jsonb)`)).toMatch(/Not found/)
    expect(await fails(`select supplier_set_item_stock('si-gloves', false, 5)`)).toMatch(/Not found/)
    await as(db, U.nf)
    const inv = (await one<{ id: string }>(`select supplier_submit_invoice('po-nf', $1::jsonb) as id`, [JSON.stringify({ number: 'NF-INV-1', net_pence: 3990, vat_pence: 798, issued_at: '2030-01-01', due_at: '2030-02-01', lines: [{ sku: 'NF-1007', packs: 10, unitPricePence: 399 }] })]))!.id
    expect(await fails(`select supplier_submit_invoice('po-nf', $1::jsonb)`, [JSON.stringify({ number: ' nf-inv-1 ', net_pence: 1, vat_pence: 0, issued_at: '2030-01-01', due_at: '2030-02-01' })])).toMatch(/duplicate|unique/)
    await db.query(`select supplier_set_item_stock('si-gloves', false, 5)`)
    const pp = (await one<{ id: string }>(`select supplier_propose_prices('p1', 'sup-nf', $1::jsonb, '2030-01-01') as id`, [JSON.stringify([{ sku: 'NF-1007', pricePence: 420 }])]))!.id
    await as(db, U.nurse)
    await db.query(`insert into return_requests (id, practice_id, po_id, supplier_id, lines, status, requested_by, requested_at) values ('ret-1', 'p1', 'po-nf', 'sup-nf', '[]', 'requested', $1, now())`, [U.nurse])
    await as(db, U.nf)
    expect((await one<{ v: number }>(`select supplier_authorise_return('ret-1', 1, 'RMA-77') as v`))!.v).toBe(2)
    await db.query(`select supplier_submit_credit_note('po-nf', '{"number":"CN-1","net_pence":399,"vat_pence":80,"return_id":"ret-1"}'::jsonb)`)
    await as(db, null)
    expect((await one<{ status: string; created_by: string }>(`select status, created_by from invoices where id = $1`, [inv]))).toMatchObject({ status: 'received', created_by: U.nf })
    expect((await one<{ in_stock: boolean; lead_time_days: number; price_pence: number }>(`select in_stock, lead_time_days, price_pence from supplier_items where id = 'si-gloves'`))).toMatchObject({ in_stock: false, lead_time_days: 5, price_pence: 399 })
    expect((await one<{ rows: { supplierItemId: string }[]; status: string }>(`select rows, status from price_proposals where id = $1`, [pp]))).toMatchObject({ status: 'pending', rows: [{ supplierItemId: 'si-gloves' }] })
    expect((await one<{ status: string; rma_ref: string }>(`select status, rma_ref from return_requests where id = 'ret-1'`))).toMatchObject({ status: 'credited', rma_ref: 'RMA-77' })
    expect((await one<{ n: number }>(`select count(*)::int as n from audit_log where actor_kind = 'supplier'`))!.n).toBeGreaterThanOrEqual(6)
  })
})
