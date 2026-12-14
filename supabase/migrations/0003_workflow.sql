-- Chairside Stock v2: chairside requests, per-supplier purchase orders, email dispatch log,
-- goods-in receipts, invoices and payments, recalls, and a tamper-evident audit log.
-- Not applied yet: the pilot runs in demo mode. Apply after 0001 and 0002 to a UK-region project.

alter type role add value if not exists 'finance';

-- ---------- reference data additions ----------
alter table suppliers add column if not exists delivery_pence integer, add column if not exists free_delivery_over_pence integer,
  add column if not exists min_order_pence integer, add column if not exists lead_time_days integer, add column if not exists on_contract boolean default true;
alter table supplier_items add column if not exists in_stock boolean default true, add column if not exists lead_time_days integer,
  add column if not exists vat_rate numeric(4,3) default 0.200;
alter table locations add column if not exists store boolean default false;
alter table batches add column if not exists recalled boolean not null default false, add column if not exists recall_ref text;

-- A recalled batch is always quarantined, and only managers/owners can set or lift a recall.
create or replace function guard_recall() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.recalled is distinct from coalesce(old.recalled, false) and not has_role(new.practice_id, array['manager','owner']::role[]) then
    raise exception 'Only a practice manager or owner can change a recall';
  end if;
  if new.recalled then new.quarantined := true; end if;
  return new;
end $$;
create trigger batches_recall before insert or update on batches for each row execute function guard_recall();

-- ---------- chairside requests ----------
create table chairside_requests (
  id text primary key, practice_id text not null references practices(id), site_id text not null references locations(id),
  room_id text not null references locations(id), product_id text not null references products(id), qty integer not null check (qty > 0),
  urgent boolean not null default false,
  status text not null check (status in ('requested','checking_room','fulfilled_from_room','to_cupboard','fulfilled_from_cupboard','out_of_stock','cancelled')),
  requested_by text not null, requested_at timestamptz not null, assigned_to text, room_checked_at timestamptz,
  fulfilled_by text, fulfilled_at timestamptz, from_location_id text references locations(id), batch_id text references batches(id), note text,
  version integer not null default 1, updated_at timestamptz default now());
create index on chairside_requests (practice_id, site_id, status);

-- ---------- purchase orders ----------
create table purchase_orders (
  id text primary key, ref text not null, practice_id text not null references practices(id), site_id text not null references locations(id),
  supplier_id text not null,
  status text not null check (status in ('draft','pending_approval','approved','rejected','sending','send_failed','sent','acknowledged','dispatched','part_received','received','closed','cancelled')),
  lines jsonb not null, subtotal_pence integer not null, delivery_pence integer not null, vat_pence integer not null, total_pence integer not null,
  approval_route text not null check (approval_route in ('auto','manager','owner')), approval_reasons text[] not null default '{}',
  created_by text not null, created_at timestamptz not null, source text not null check (source in ('auto_reorder','manual')),
  approved_by text, approved_at timestamptz, rejected_reason text, sent_at timestamptz, acknowledged_at timestamptz, dispatched_at timestamptz,
  received_at timestamptz, closed_at timestamptz, expected_by date, history jsonb not null default '[]', version integer not null default 1,
  updated_at timestamptz default now(), unique (practice_id, ref));
create index on purchase_orders (practice_id, site_id, status);
-- At most one open draft per supplier per site: the database enforces the "no duplicate PO" rule too.
create unique index one_draft_per_supplier on purchase_orders (practice_id, site_id, supplier_id) where status = 'draft';

-- The PO state machine, mirrored from src/lib/machine.ts, plus who may make each move.
create or replace function po_transition_ok(f text, t text) returns boolean language sql immutable as $$
  select (f, t) in (
    ('draft','pending_approval'),('draft','approved'),('draft','cancelled'),
    ('pending_approval','approved'),('pending_approval','rejected'),('pending_approval','cancelled'),
    ('rejected','draft'),('approved','sending'),('approved','cancelled'),
    ('sending','sent'),('sending','send_failed'),('send_failed','sending'),('send_failed','cancelled'),
    ('sent','acknowledged'),('sent','dispatched'),('sent','part_received'),('sent','received'),('sent','cancelled'),
    ('acknowledged','dispatched'),('acknowledged','part_received'),('acknowledged','received'),('acknowledged','cancelled'),
    ('dispatched','part_received'),('dispatched','received'),
    ('part_received','part_received'),('part_received','received'),('part_received','closed'),('received','closed'))
$$;

create or replace function guard_po() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'draft' then raise exception 'New purchase orders start as drafts'; end if;
    return new;
  end if;
  if new.version <= old.version then raise exception 'Stale write: this order was changed on another device'; end if;
  if new.status is distinct from old.status then
    if not po_transition_ok(old.status, new.status) then raise exception 'A purchase order cannot go from % to %', old.status, new.status; end if;
    if new.status = 'approved' and old.status = 'pending_approval' then
      if not has_role(new.practice_id, array['manager','owner']::role[]) then raise exception 'Only a manager or owner can approve'; end if;
      if new.approval_route = 'owner' and not has_role(new.practice_id, array['owner']::role[]) then raise exception 'This order needs the owner'; end if;
      if new.source = 'manual' and new.created_by = auth.uid()::text then raise exception 'You raised this order, so someone else must approve it'; end if;
    end if;
    if new.status = 'approved' and old.status = 'draft' and new.approval_route <> 'auto' then raise exception 'Only auto-route orders skip approval'; end if;
  end if;
  -- lines and prices are frozen once approved (0002's lock_approved_order covers the legacy orders table)
  if old.status not in ('draft','rejected') and new.status not in ('part_received','received') and (new.lines is distinct from old.lines or new.total_pence <> old.total_pence) then
    raise exception 'Lines cannot change after approval';
  end if;
  return new;
end $$;
create trigger purchase_orders_guard before insert or update on purchase_orders for each row execute function guard_po();

create table email_dispatches (
  id text primary key, practice_id text not null references practices(id), po_id text not null references purchase_orders(id),
  "to" text not null, subject text not null, body text not null, attachment_name text not null,
  status text not null check (status in ('queued','sent','failed')), attempts integer not null, error text, provider_ref text,
  at timestamptz not null, by text not null, updated_at timestamptz default now());

create table goods_receipts (
  id text primary key, practice_id text not null references practices(id), po_id text not null references purchase_orders(id),
  site_id text not null, location_id text not null references locations(id), lines jsonb not null, received_by text not null,
  at timestamptz not null, updated_at timestamptz default now());

-- ---------- invoices and payments ----------
create table invoices (
  id text primary key, practice_id text not null references practices(id), po_id text not null references purchase_orders(id),
  supplier_id text not null, number text not null, net_pence integer not null, vat_pence integer not null, total_pence integer not null,
  issued_at date not null, due_at date not null,
  status text not null check (status in ('received','matched','mismatch','approved','paying','paid','payment_failed','disputed')),
  match_notes text[] not null default '{}', approved_by text, approved_at timestamptz, created_by text not null, created_at timestamptz not null,
  version integer not null default 1, updated_at timestamptz default now(),
  check (net_pence + vat_pence = total_pence));
create unique index invoice_number_once on invoices (practice_id, supplier_id, lower(trim(number)));

create table payments (
  id text primary key, practice_id text not null references practices(id), invoice_id text not null references invoices(id),
  amount_pence integer not null check (amount_pence > 0), method text not null check (method in ('card','bank_transfer')),
  status text not null check (status in ('initiated','succeeded','failed')), provider_ref text, error text,
  idempotency_key text not null unique, by text not null, at timestamptz not null, updated_at timestamptz default now());
-- One live or successful payment per invoice.
create unique index one_payment_in_flight on payments (invoice_id) where status in ('initiated','succeeded');

-- Approver can't pay; finance/owner only; owner above the limit. Payment outcomes are written by the
-- payment server function (service role), never set to 'succeeded' by a browser.
create or replace function guard_payment() returns trigger language plpgsql security definer set search_path = public as $$
declare inv invoices;
begin
  select * into inv from invoices where id = new.invoice_id;
  if tg_op = 'INSERT' then
    if new.status <> 'initiated' then raise exception 'Payments start as initiated'; end if;
    if not has_role(new.practice_id, array['finance','owner']::role[]) then raise exception 'Only finance or the owner can pay'; end if;
    if inv.approved_by = auth.uid()::text then raise exception 'The approver cannot also pay'; end if;
    if inv.status not in ('approved','paying','payment_failed') then raise exception 'Invoice is not approved for payment'; end if;
    if new.amount_pence <> inv.total_pence then raise exception 'Amount must equal the invoice total'; end if;
  elsif new.status is distinct from old.status and auth.role() <> 'service_role' then
    raise exception 'Only the payment service records the outcome';
  end if;
  return new;
end $$;
create trigger payments_guard before insert or update on payments for each row execute function guard_payment();

-- ---------- tamper-evident audit log ----------
alter table audit_log add column if not exists seq bigint, add column if not exists prev_hash text, add column if not exists hash text;
create or replace function audit_immutable() returns trigger language plpgsql as $$
begin raise exception 'The audit log is append-only'; end $$;
create trigger audit_log_no_update before update or delete on audit_log for each row execute function audit_immutable();

-- ---------- updated_at + RLS ----------
do $$ declare t text; begin
  foreach t in array array['chairside_requests','purchase_orders','email_dispatches','goods_receipts','invoices','payments'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function touch()', t, t);
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Floor staff: requests and goods-in for their practice.
create policy "members read" on chairside_requests for select using (is_member(practice_id));
create policy "members write" on chairside_requests for insert with check (is_member(practice_id));
create policy "members update" on chairside_requests for update using (is_member(practice_id)) with check (is_member(practice_id));
create policy "members read" on purchase_orders for select using (is_member(practice_id));
create policy "members draft" on purchase_orders for insert with check (is_member(practice_id));
create policy "members update" on purchase_orders for update using (is_member(practice_id)) with check (is_member(practice_id));
create policy "members read" on goods_receipts for select using (is_member(practice_id));
create policy "members write" on goods_receipts for insert with check (has_role(practice_id, array['nurse','dentist','manager','owner']::role[]));
create policy "managers read" on email_dispatches for select using (has_role(practice_id, array['manager','owner','finance']::role[]));
create policy "managers write" on email_dispatches for insert with check (has_role(practice_id, array['manager','owner']::role[]));
-- Money: managers, finance and owners only.
create policy "money read" on invoices for select using (has_role(practice_id, array['manager','finance','owner']::role[]));
create policy "money write" on invoices for insert with check (has_role(practice_id, array['manager','finance','owner']::role[]));
create policy "money update" on invoices for update using (has_role(practice_id, array['manager','finance','owner']::role[])) with check (has_role(practice_id, array['manager','finance','owner']::role[]));
create policy "money read" on payments for select using (has_role(practice_id, array['manager','finance','owner']::role[]));
create policy "pay" on payments for insert with check (has_role(practice_id, array['finance','owner']::role[]));
create policy "audit read finance" on audit_log for select using (has_role(practice_id, array['finance']::role[]));
