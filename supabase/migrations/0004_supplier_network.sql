-- Chairside Stock v3: the supplier network.
-- Supplier users are a separate kind of user: they are never practice members, so every 0001-0003 policy
-- (all built on is_member / has_role) already gives them nothing. They get NO select or update policy on any
-- clinic table here either. Everything a supplier sees or does goes through the security-definer functions
-- below, each of which checks: membership of the supplier org, an active account link to that practice,
-- the order's state and version, and writes an audit_log row.
-- Not applied yet: the pilot runs in demo mode. Apply after 0001-0003 to a UK-region project.

-- ---------- types ----------
create type supplier_role as enum ('supplier_rep', 'supplier_admin');
alter type movement_type add value if not exists 'return_out';

-- ---------- supplier identity ----------
create table supplier_orgs (
  id text primary key, name text not null, contact_email text, demo boolean not null default false,
  -- set by us after checking the company (Companies House number etc.); suppliers cannot set it
  verified boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz default now());

create table supplier_memberships (
  id text primary key default gen_random_uuid()::text,
  user_id uuid not null references auth.users(id) on delete cascade,
  supplier_org_id text not null references supplier_orgs(id) on delete cascade,
  role supplier_role not null, name text, created_at timestamptz not null default now(), updated_at timestamptz default now(),
  unique (user_id, supplier_org_id));

-- The practice's account with a supplier, and whether that supplier's portal is switched on for it.
create table practice_supplier_accounts (
  id text primary key, practice_id text not null references practices(id), supplier_id text not null,
  supplier_org_id text references supplier_orgs(id), account_number text, credit_terms_days integer,
  portal text not null default 'off' check (portal in ('off', 'invited', 'active')),
  no_substitute_categories text[] not null default array['implant', 'component', 'biomaterial'],
  updated_at timestamptz default now(),
  unique (practice_id, supplier_id),
  foreign key (practice_id, supplier_id) references suppliers(practice_id, id));

-- Helpers. security definer so they can read memberships under RLS.
create or replace function is_supplier_member(p_org text) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from supplier_memberships where supplier_org_id = p_org and user_id = auth.uid()) $$;

create or replace function supplier_role_in(p_org text) returns supplier_role language sql stable security definer set search_path = public as
$$ select role from supplier_memberships where supplier_org_id = p_org and user_id = auth.uid() limit 1 $$;

create or replace function supplier_link_active(p_practice text, p_supplier text, p_org text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from practice_supplier_accounts a
    where a.practice_id = p_practice and a.supplier_id = p_supplier and a.supplier_org_id = p_org and a.portal = 'active')
$$;

-- Mirrors canSupplier() in src/lib/permissions.ts: reps do everything except manage reps.
create or replace function supplier_may(p_role supplier_role, p_action text) returns boolean language sql immutable set search_path = public as $$
  select p_role = 'supplier_admin' or (p_role = 'supplier_rep' and p_action <> 'manage_reps')
$$;

-- ---------- purchase orders gain the supplier side ----------
alter table purchase_orders
  add column if not exists supplier_org_id text references supplier_orgs(id),
  add column if not exists amendments jsonb not null default '[]',
  add column if not exists urgent boolean not null default false,
  add column if not exists needed_by date;
alter table purchase_orders drop constraint if exists purchase_orders_status_check;
alter table purchase_orders add constraint purchase_orders_status_check check (status in (
  'draft','pending_approval','approved','rejected','sending','send_failed','sent','acknowledged','changes_proposed',
  'dispatched','part_received','received','closed','cancelled'));

alter table supplier_items add column if not exists stock_updated_at timestamptz;
alter table invoices add column if not exists lines jsonb,
  -- 'Paid by Direct Debit or on account': closed without the payment adapter
  add column if not exists settled_offline jsonb;
alter table email_dispatches add column if not exists channel text not null default 'email' check (channel in ('email', 'portal'));
alter table audit_log add column if not exists actor_kind text not null default 'practice' check (actor_kind in ('practice', 'supplier'));

-- The PO state machine, mirrored from PO_FLOW in src/lib/machine.ts (a test compares the two).
create or replace function po_transition_ok(f text, t text) returns boolean language sql immutable set search_path = public as $$
  select (f, t) in (
    ('draft','pending_approval'),('draft','approved'),('draft','cancelled'),
    ('pending_approval','approved'),('pending_approval','rejected'),('pending_approval','cancelled'),
    ('rejected','draft'),('approved','sending'),('approved','cancelled'),
    ('sending','sent'),('sending','send_failed'),('send_failed','sending'),('send_failed','cancelled'),
    ('sent','acknowledged'),('sent','changes_proposed'),('sent','dispatched'),('sent','part_received'),('sent','received'),('sent','cancelled'),
    ('acknowledged','changes_proposed'),('acknowledged','dispatched'),('acknowledged','part_received'),('acknowledged','received'),('acknowledged','cancelled'),
    ('changes_proposed','acknowledged'),('changes_proposed','cancelled'),
    ('dispatched','part_received'),('dispatched','received'),
    ('part_received','part_received'),('part_received','received'),('part_received','closed'),('received','closed'))
$$;

-- guard_po as in 0003, plus: after approval, lines and amendments change only inside practice_respond_to_changes()
-- (which sets the transaction-local flag cs.amendment) or, for amendments only, supplier_propose_changes() (cs.supplier).
create or replace function guard_po() returns trigger language plpgsql security definer set search_path = public as $$
declare
  amending boolean := coalesce(current_setting('cs.amendment', true), '') = 'on';
  supplier boolean := coalesce(current_setting('cs.supplier', true), '') = 'on';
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
    if new.status = 'changes_proposed' and not supplier then raise exception 'Only the supplier proposes changes'; end if;
    if old.status = 'changes_proposed' and new.status = 'acknowledged' and not amending then raise exception 'Answer the changes first'; end if;
  end if;
  if new.amendments is distinct from old.amendments and not (amending or supplier) then
    raise exception 'Supplier changes are answered through practice_respond_to_changes';
  end if;
  -- lines and prices are frozen once approved, except deliveries booked in (0003) and answered supplier changes
  if old.status not in ('draft','rejected') and new.status not in ('part_received','received') and not amending
     and (new.lines is distinct from old.lines or new.total_pence <> old.total_pence) then
    raise exception 'Lines cannot change after approval';
  end if;
  if new.supplier_org_id is distinct from old.supplier_org_id and old.status not in ('draft','pending_approval','approved','sending','send_failed') then
    raise exception 'The supplier portal of a sent order cannot change';
  end if;
  return new;
end $$;

-- ---------- shipping notices, returns, credit notes, price lists, notifications ----------
create table asns (
  id text primary key, practice_id text not null references practices(id), po_id text not null references purchase_orders(id),
  supplier_org_id text not null references supplier_orgs(id), carrier text, tracking_ref text,
  tracking_url text check (tracking_url is null or tracking_url ~* '^https://'),
  expected_date date not null, lines jsonb not null, over_ship_reason text,
  status text not null default 'in_transit' check (status in ('in_transit', 'received')),
  sent_at timestamptz not null, sent_by text not null, updated_at timestamptz default now());
create index on asns (practice_id, po_id);

create table return_requests (
  id text primary key, practice_id text not null references practices(id), po_id text not null references purchase_orders(id),
  supplier_id text not null, lines jsonb not null,
  status text not null check (status in ('requested', 'authorised', 'rejected', 'collected', 'credited')),
  rma_ref text, rejected_reason text, requested_by text not null, requested_at timestamptz not null,
  authorised_at timestamptz, collected_at timestamptz, collected_by text, history jsonb not null default '[]',
  version integer not null default 1, updated_at timestamptz default now());
create index on return_requests (practice_id, po_id);

create table credit_notes (
  id text primary key, practice_id text not null references practices(id), supplier_id text not null,
  po_id text not null references purchase_orders(id), return_id text references return_requests(id), number text not null,
  net_pence integer not null check (net_pence > 0), vat_pence integer not null check (vat_pence >= 0), total_pence integer not null,
  status text not null default 'received' check (status in ('received', 'applied', 'void')),
  created_by text not null, created_at timestamptz not null, version integer not null default 1, updated_at timestamptz default now(),
  check (net_pence + vat_pence = total_pence));
create unique index credit_note_number_once on credit_notes (practice_id, supplier_id, lower(trim(number)));

create table price_proposals (
  id text primary key, practice_id text not null references practices(id), supplier_org_id text not null references supplier_orgs(id),
  supplier_id text not null, rows jsonb not null, effective_from date not null,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  submitted_by text not null, submitted_at timestamptz not null, decided_by text, decided_at timestamptz, updated_at timestamptz default now());

-- Timed stock-takes (pilot panel: median seconds per cupboard).
create table stocktake_sessions (
  id text primary key, practice_id text not null references practices(id), location_id text not null references locations(id),
  group_id text not null, lines integer not null, seconds integer not null check (seconds >= 0), user_id text not null,
  at timestamptz not null, updated_at timestamptz default now());

-- audience: 'org:<supplier org id>' or 'role:<practice role>'
create table notifications (
  id text primary key default gen_random_uuid()::text, practice_id text not null references practices(id),
  audience text not null check (audience ~ '^(org|role):'), kind text not null, text text not null, po_id text,
  action boolean not null default false, at timestamptz not null default now(), read_at timestamptz, updated_at timestamptz default now());
create index on notifications (practice_id, audience, at);

-- ---------- updated_at + RLS ----------
do $$ declare t text; begin
  foreach t in array array['supplier_orgs','supplier_memberships','practice_supplier_accounts','asns','return_requests','credit_notes','price_proposals','notifications','stocktake_sessions'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function touch()', t, t);
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Supplier users: their own org and memberships only. Admins manage their org's reps.
create policy "supplier reads own org" on supplier_orgs for select using (is_supplier_member(id));
create policy "practice reads linked orgs" on supplier_orgs for select using (exists (
  select 1 from practice_supplier_accounts a where a.supplier_org_id = supplier_orgs.id and is_member(a.practice_id)));
create policy "read own supplier memberships" on supplier_memberships for select
  using (user_id = auth.uid() or supplier_role_in(supplier_org_id) = 'supplier_admin');
create policy "admins manage reps" on supplier_memberships for all
  using (supplier_role_in(supplier_org_id) = 'supplier_admin') with check (supplier_role_in(supplier_org_id) = 'supplier_admin');

-- Practice side (no supplier policies on any of these).
create policy "members read" on practice_supplier_accounts for select using (is_member(practice_id));
create policy "managers write" on practice_supplier_accounts for all
  using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));
create policy "members read" on asns for select using (is_member(practice_id));
create policy "members book in" on asns for update using (is_member(practice_id)) with check (is_member(practice_id) and status = 'received');
create policy "members read" on return_requests for select using (is_member(practice_id));
create policy "members write" on return_requests for insert with check (has_role(practice_id, array['nurse','dentist','manager','owner']::role[]));
create policy "members update" on return_requests for update using (is_member(practice_id)) with check (is_member(practice_id));
create policy "money read" on credit_notes for select using (has_role(practice_id, array['manager','finance','owner']::role[]));
create policy "money write" on credit_notes for insert with check (has_role(practice_id, array['manager','finance','owner']::role[]));
create policy "money update" on credit_notes for update using (has_role(practice_id, array['manager','finance','owner']::role[])) with check (has_role(practice_id, array['manager','finance','owner']::role[]));
create policy "managers read" on price_proposals for select using (has_role(practice_id, array['manager','owner']::role[]));
create policy "managers decide" on price_proposals for update using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));
create policy "members read" on notifications for select using (is_member(practice_id) and audience like 'role:%');
create policy "members mark read" on notifications for update using (is_member(practice_id) and audience like 'role:%') with check (is_member(practice_id));
create policy "members notify" on notifications for insert with check (is_member(practice_id));
create policy "members read" on stocktake_sessions for select using (is_member(practice_id));
create policy "members append" on stocktake_sessions for insert with check (is_member(practice_id) and user_id = auth.uid()::text);

-- ---------- the supplier's only door: security-definer functions ----------

-- One place for the checks every supplier write makes. Unknown, other org's or unlinked orders all say "Not found".
create or replace function supplier_po_for(p_po text, p_action text, p_version integer) returns purchase_orders
language plpgsql security definer set search_path = public as $$
declare po purchase_orders; r supplier_role;
begin
  select * into po from purchase_orders where id = p_po for update;
  if not found or po.supplier_org_id is null or not is_supplier_member(po.supplier_org_id)
     or not supplier_link_active(po.practice_id, po.supplier_id, po.supplier_org_id) then
    raise exception 'Not found' using errcode = '42501';
  end if;
  r := supplier_role_in(po.supplier_org_id);
  if not supplier_may(r, p_action) then raise exception 'Your role cannot do that' using errcode = '42501'; end if;
  if p_version is not null and po.version <> p_version then raise exception 'Stale write: this order was changed on another device'; end if;
  return po;
end $$;

create or replace function supplier_audit(p_practice text, p_action text, p_entity text, p_entity_id text, p_detail text) returns void
language sql security definer set search_path = public as $$
  insert into audit_log (id, practice_id, user_id, action, entity, entity_id, detail, at, actor_kind)
  values (gen_random_uuid()::text, p_practice, auth.uid()::text, p_action, p_entity, p_entity_id, p_detail, now(), 'supplier')
$$;

create or replace function po_history(po purchase_orders, p_to text, p_note text) returns jsonb language sql stable set search_path = public as $$
  select po.history || jsonb_build_array(jsonb_build_object('at', now(), 'userId', auth.uid()::text, 'from', po.status, 'to', p_to, 'note', p_note))
$$;

-- A curated view: no created_by, history user ids, approval reasons, rejection reasons or internal notes.
create or replace function supplier_list_orders() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', po.id, 'ref', po.ref, 'practice_id', po.practice_id, 'site_id', po.site_id, 'status', po.status, 'version', po.version,
    'urgent', po.urgent, 'needed_by', po.needed_by, 'expected_by', po.expected_by, 'sent_at', po.sent_at,
    'subtotal_pence', po.subtotal_pence, 'delivery_pence', po.delivery_pence, 'vat_pence', po.vat_pence, 'total_pence', po.total_pence,
    'account_number', a.account_number,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
        'supplierItemId', l->>'supplierItemId', 'packs', (l->>'packs')::int, 'unitPricePence', (l->>'unitPricePence')::int,
        'receivedUnits', coalesce((l->>'receivedUnits')::int, 0), 'backorderedUntil', l->>'backorderedUntil')), '[]') from jsonb_array_elements(po.lines) l),
    'amendments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', m->>'id', 'kind', m->>'kind', 'lineIndex', (m->>'lineIndex')::int, 'proposed', m->'proposed', 'reason', m->>'reason', 'status', m->>'status')), '[]')
      from jsonb_array_elements(po.amendments) m),
    'timeline', (select coalesce(jsonb_agg(jsonb_build_object('at', h->>'at', 'to', h->>'to')), '[]') from jsonb_array_elements(po.history) h
      where h->>'to' in ('sent','acknowledged','changes_proposed','dispatched','part_received','received','closed','cancelled'))
  ) order by po.sent_at desc), '[]')
  from purchase_orders po
  join practice_supplier_accounts a on a.practice_id = po.practice_id and a.supplier_id = po.supplier_id and a.supplier_org_id = po.supplier_org_id and a.portal = 'active'
  where is_supplier_member(po.supplier_org_id)
    and po.status in ('sent','acknowledged','changes_proposed','dispatched','part_received','received','closed','cancelled')
$$;

create or replace function supplier_acknowledge(p_po text, p_version integer, p_expected_by date) returns integer
language plpgsql security definer set search_path = public as $$
declare po purchase_orders;
begin
  po := supplier_po_for(p_po, 'acknowledge_po', p_version);
  if po.status <> 'sent' then raise exception 'This order is %', replace(po.status, '_', ' '); end if;
  if p_expected_by is null or p_expected_by < current_date then raise exception 'Pick a delivery date from today on'; end if;
  update purchase_orders set status = 'acknowledged', expected_by = p_expected_by, acknowledged_at = now(), version = version + 1,
    history = po_history(po, 'acknowledged', 'Accepted by the supplier') where id = p_po;
  perform supplier_audit(po.practice_id, 'supplier_acknowledged', 'purchase_order', p_po, po.ref || ': arriving ' || p_expected_by);
  insert into notifications (practice_id, audience, kind, text, po_id) values (po.practice_id, 'role:manager', 'order_accepted', po.ref || ' accepted: arriving ' || p_expected_by, p_po);
  return po.version + 1;
end $$;

-- p_changes: [{ kind, lineIndex, proposed: { supplierItemId?, packs?, unitPricePence?, eta? }, reason }]
create or replace function supplier_propose_changes(p_po text, p_version integer, p_changes jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  po purchase_orders; c jsonb; line jsonb; acct practice_supplier_accounts; was_cat text; new_cat text; new_price integer;
  needs jsonb; out jsonb := '[]'; sub supplier_items;
begin
  po := supplier_po_for(p_po, 'propose_changes', p_version);
  if po.status not in ('sent','acknowledged') then raise exception 'Changes can only be proposed before dispatch'; end if;
  select * into acct from practice_supplier_accounts where practice_id = po.practice_id and supplier_id = po.supplier_id;
  for c in select * from jsonb_array_elements(p_changes) loop
    sub := null;
    if c->>'kind' not in ('substitute','backorder','quantity','price','cancel_line') then raise exception 'Unknown change'; end if;
    if coalesce(trim(c->>'reason'), '') = '' then raise exception 'Give the practice a reason'; end if;
    line := po.lines -> ((c->>'lineIndex')::int);
    if line is null then raise exception 'No such line'; end if;
    select category into was_cat from products where id = line->>'productId';
    new_cat := was_cat; new_price := (line->>'unitPricePence')::int;
    if c->>'kind' = 'substitute' then
      select * into sub from supplier_items where id = c->'proposed'->>'supplierItemId' and practice_id = po.practice_id and supplier_id = po.supplier_id;
      if not found then raise exception 'Swap to one of your own items'; end if;
      select category into new_cat from products where id = sub.product_id;
      if was_cat = any(acct.no_substitute_categories) or new_cat = any(acct.no_substitute_categories) then
        raise exception 'The practice doesn''t accept swaps for %. Offer a back-order or cancel the line instead.', was_cat;
      end if;
      new_price := coalesce((c->'proposed'->>'unitPricePence')::int, sub.price_pence);
    elsif c->>'kind' = 'price' then
      new_price := (c->'proposed'->>'unitPricePence')::int;
    end if;
    needs := '[]';
    if c->>'kind' = 'substitute' and (was_cat in ('implant','component','biomaterial','medicine') or new_cat in ('implant','component','biomaterial','medicine')) then
      needs := needs || '["clinician"]';
    end if;
    if new_price > (line->>'unitPricePence')::int then needs := needs || '["manager"]'; end if;
    -- Owner sign-off when a change crosses the owner limit is checked on the device (the limit lives in device settings).
    out := out || jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid()::text, 'kind', c->>'kind', 'lineIndex', (c->>'lineIndex')::int,
      'proposed', coalesce(c->'proposed', '{}') || case when sub.id is not null then jsonb_build_object('sku', sub.sku, 'unitPricePence', new_price) else '{}' end,
      'was', jsonb_build_object('supplierItemId', line->>'supplierItemId', 'packs', (line->>'packs')::int, 'unitPricePence', (line->>'unitPricePence')::int),
      'reason', trim(c->>'reason'), 'by', auth.uid()::text, 'at', now(), 'status', 'pending', 'needs', needs, 'signOffs', '[]'::jsonb));
  end loop;
  perform set_config('cs.supplier', 'on', true);
  update purchase_orders set status = 'changes_proposed', amendments = po.amendments || out, version = version + 1,
    history = po_history(po, 'changes_proposed', jsonb_array_length(out) || ' change(s) proposed') where id = p_po;
  perform set_config('cs.supplier', 'off', true);
  perform supplier_audit(po.practice_id, 'supplier_proposed_changes', 'purchase_order', p_po, jsonb_array_length(out) || ' change(s)');
  insert into notifications (practice_id, audience, kind, text, po_id, action) values (po.practice_id, 'role:manager', 'change_waiting', po.ref || ': the supplier proposed changes', p_po, true);
  return po.version + 1;
end $$;

-- The practice answers. Sign-off rules mirror respondToChanges() in src/lib/purchasing.ts.
-- p_decisions: [{ amendmentId, accept }]
create or replace function practice_respond_to_changes(p_po text, p_version integer, p_decisions jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  po purchase_orders; d jsonb; a jsonb; i integer; r text; my_roles text[]; allowed text[]; signed jsonb; amends jsonb;
  new_lines jsonb := '[]'; l jsonb; li integer; drop_line boolean; sub_product text; sup suppliers;
  subtotal integer := 0; vat integer := 0; delivery integer := 0; total_needed boolean;
begin
  select * into po from purchase_orders where id = p_po for update;
  if not found or not is_member(po.practice_id) then raise exception 'Not found' using errcode = '42501'; end if;
  if po.version <> p_version then raise exception 'Stale write: this order was changed on another device'; end if;
  if po.status <> 'changes_proposed' then raise exception 'There are no changes waiting on this order'; end if;
  amends := po.amendments;
  for d in select * from jsonb_array_elements(p_decisions) loop
    i := (select ord - 1 from jsonb_array_elements(amends) with ordinality e(v, ord) where v->>'id' = d->>'amendmentId');
    if i is null or amends->i->>'status' <> 'pending' then raise exception 'That change has already been decided'; end if;
    a := amends->i;
    my_roles := array[]::text[];
    foreach r in array array['clinician','manager','owner'] loop
      if a->'needs' ? r and not exists (select 1 from jsonb_array_elements(a->'signOffs') s where s->>'role' = r)
         and has_role(po.practice_id, case r when 'clinician' then array['dentist','associate','owner']::role[]
                                          when 'manager' then array['manager','owner']::role[] else array['owner']::role[] end) then
        my_roles := my_roles || r;
      end if;
    end loop;
    allowed := array(select x from unnest(my_roles) x where not (x in ('manager','owner') and po.source = 'manual' and po.created_by = auth.uid()::text));
    if coalesce(array_length(allowed, 1), 0) = 0 and not (jsonb_array_length(a->'needs') = 0 and is_member(po.practice_id)) then
      if coalesce(array_length(my_roles, 1), 0) > 0 then raise exception 'You raised this order, so someone else must sign off the extra cost'; end if;
      raise exception 'This change needs % sign-off', a->'needs';
    end if;
    if not (d->>'accept')::boolean then
      a := a || jsonb_build_object('status', 'rejected', 'decidedAt', now());
    else
      signed := a->'signOffs';
      foreach r in array allowed loop signed := signed || jsonb_build_array(jsonb_build_object('role', r, 'userId', auth.uid()::text, 'at', now())); end loop;
      a := a || jsonb_build_object('signOffs', signed);
      total_needed := not exists (select 1 from jsonb_array_elements_text(a->'needs') n where not exists (select 1 from jsonb_array_elements(signed) s where s->>'role' = n));
      if total_needed then a := a || jsonb_build_object('status', 'accepted', 'decidedAt', now()); end if;
    end if;
    amends := jsonb_set(amends, array[i::text], a);
  end loop;

  perform set_config('cs.amendment', 'on', true);
  if exists (select 1 from jsonb_array_elements(amends) m where m->>'status' = 'pending') then
    update purchase_orders set amendments = amends, version = version + 1 where id = p_po;
  else
    -- Apply the accepted changes and work the totals out again (same rules as totals() on the device).
    select * into sup from suppliers where practice_id = po.practice_id and id = po.supplier_id;
    for li in 0 .. jsonb_array_length(po.lines) - 1 loop
      l := po.lines->li; drop_line := false;
      for a in select v from jsonb_array_elements(amends) v where (v->>'lineIndex')::int = li and v->>'status' = 'accepted' loop
        case a->>'kind'
          when 'substitute' then
            select product_id into sub_product from supplier_items where id = a->'proposed'->>'supplierItemId';
            l := l || jsonb_build_object('supplierItemId', a->'proposed'->>'supplierItemId', 'productId', sub_product, 'unitPricePence', (a->'proposed'->>'unitPricePence')::int);
          when 'backorder' then l := l || jsonb_build_object('backorderedUntil', a->'proposed'->>'eta');
          when 'quantity' then l := l || jsonb_build_object('packs', (a->'proposed'->>'packs')::int); drop_line := (a->'proposed'->>'packs')::int <= 0;
          when 'price' then l := l || jsonb_build_object('unitPricePence', (a->'proposed'->>'unitPricePence')::int);
          when 'cancel_line' then drop_line := true;
        end case;
      end loop;
      if not drop_line then
        new_lines := new_lines || jsonb_build_array(l);
        subtotal := subtotal + (l->>'packs')::int * (l->>'unitPricePence')::int;
        vat := vat + round((l->>'packs')::int * (l->>'unitPricePence')::int * coalesce((l->>'vatRate')::numeric, 0.2));
      end if;
    end loop;
    delivery := case when jsonb_array_length(new_lines) = 0 or coalesce(sup.delivery_pence, 0) = 0 then 0
                     when sup.free_delivery_over_pence is not null and subtotal >= sup.free_delivery_over_pence then 0
                     else sup.delivery_pence end;
    vat := vat + round(delivery * 0.2);
    update purchase_orders set amendments = amends, lines = new_lines, subtotal_pence = subtotal, delivery_pence = delivery, vat_pence = vat,
      total_pence = subtotal + delivery + vat, status = 'acknowledged', acknowledged_at = coalesce(acknowledged_at, now()), version = version + 1,
      history = po_history(po, 'acknowledged', 'Changes answered') where id = p_po;
    insert into notifications (practice_id, audience, kind, text, po_id, action) values (po.practice_id, 'org:' || po.supplier_org_id, 'change_decided', po.ref || ': changes answered. Ready to dispatch.', p_po, true);
  end if;
  perform set_config('cs.amendment', 'off', true);
  insert into audit_log (id, practice_id, user_id, action, entity, entity_id, detail, at)
    values (gen_random_uuid()::text, po.practice_id, auth.uid()::text, 'po_changes_answered', 'purchase_order', p_po, p_decisions::text, now());
  return po.version + 1;
end $$;

-- p_asn: { carrier, tracking_ref, tracking_url, expected_date, over_ship_reason, lines: [{ supplierItemId, units, lot, expiry, serial, gtin }] }
create or replace function supplier_dispatch(p_po text, p_version integer, p_asn jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare po purchase_orders; l jsonb; it supplier_items; p products; v_id text := gen_random_uuid()::text; clean jsonb := '[]';
begin
  po := supplier_po_for(p_po, 'dispatch_po', p_version);
  if po.status = 'changes_proposed' or exists (select 1 from jsonb_array_elements(po.amendments) m where m->>'status' = 'pending') then
    raise exception 'The practice is still deciding on your proposed changes';
  end if;
  if po.status not in ('acknowledged','dispatched','part_received') then raise exception 'Accept the order with a delivery date first'; end if;
  if p_asn->>'tracking_url' is not null and p_asn->>'tracking_url' !~* '^https://' then raise exception 'The tracking link must start with https://'; end if;
  for l in select * from jsonb_array_elements(p_asn->'lines') loop
    if not exists (select 1 from jsonb_array_elements(po.lines) x where x->>'supplierItemId' = l->>'supplierItemId') then raise exception 'That item is not on this order'; end if;
    select * into it from supplier_items where id = l->>'supplierItemId';
    select * into p from products where id = it.product_id;
    if p.track_batch and (coalesce(trim(l->>'lot'), '') = '' or l->>'expiry' is null) then raise exception 'Add the lot and expiry for %: it is batch tracked', it.sku; end if;
    if l->>'expiry' is not null and (l->>'expiry')::date < current_date then raise exception '% lot % has expired', it.sku, l->>'lot'; end if;
    clean := clean || jsonb_build_array(l || jsonb_build_object('productId', it.product_id, 'sku', it.sku));
  end loop;
  insert into asns (id, practice_id, po_id, supplier_org_id, carrier, tracking_ref, tracking_url, expected_date, lines, over_ship_reason, sent_at, sent_by)
  values (v_id, po.practice_id, p_po, po.supplier_org_id, p_asn->>'carrier', p_asn->>'tracking_ref', p_asn->>'tracking_url', (p_asn->>'expected_date')::date,
          clean, p_asn->>'over_ship_reason', now(), auth.uid()::text);
  update purchase_orders set
    status = case when po.status = 'acknowledged' then 'dispatched' else po.status end,
    dispatched_at = coalesce(dispatched_at, now()), expected_by = (p_asn->>'expected_date')::date, version = version + 1,
    history = po_history(po, case when po.status = 'acknowledged' then 'dispatched' else po.status end, 'Shipped' || coalesce(' with ' || (p_asn->>'carrier'), ''))
  where id = p_po;
  perform supplier_audit(po.practice_id, 'supplier_dispatched', 'purchase_order', p_po, po.ref);
  insert into notifications (practice_id, audience, kind, text, po_id) values (po.practice_id, 'role:nurse', 'dispatched', po.ref || ' is on its way', p_po);
  return v_id;
end $$;

-- p_invoice: { number, net_pence, vat_pence, issued_at, due_at, lines }. Matching happens on the practice side.
create or replace function supplier_submit_invoice(p_po text, p_invoice jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare po purchase_orders; v_id text := gen_random_uuid()::text;
begin
  po := supplier_po_for(p_po, 'submit_invoice', null);
  if po.status not in ('dispatched','part_received','received','closed') then raise exception 'Invoice once the order has shipped'; end if;
  insert into invoices (id, practice_id, po_id, supplier_id, number, net_pence, vat_pence, total_pence, issued_at, due_at, status, lines, created_by, created_at)
  values (v_id, po.practice_id, p_po, po.supplier_id, trim(p_invoice->>'number'), (p_invoice->>'net_pence')::int, (p_invoice->>'vat_pence')::int,
          (p_invoice->>'net_pence')::int + (p_invoice->>'vat_pence')::int, (p_invoice->>'issued_at')::date, (p_invoice->>'due_at')::date,
          'received', p_invoice->'lines', auth.uid()::text, now());
  perform supplier_audit(po.practice_id, 'supplier_invoiced', 'invoice', v_id, p_invoice->>'number');
  insert into notifications (practice_id, audience, kind, text, po_id) values (po.practice_id, 'role:finance', 'invoice_in', 'Invoice ' || (p_invoice->>'number') || ' for ' || po.ref, p_po);
  return v_id;
end $$;

-- p_credit: { number, net_pence, vat_pence, return_id }
create or replace function supplier_submit_credit_note(p_po text, p_credit jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare po purchase_orders; v_id text := gen_random_uuid()::text;
begin
  po := supplier_po_for(p_po, 'submit_credit_note', null);
  if p_credit->>'return_id' is not null and not exists (select 1 from return_requests where id = p_credit->>'return_id' and po_id = p_po) then
    raise exception 'That return is not for this order';
  end if;
  insert into credit_notes (id, practice_id, supplier_id, po_id, return_id, number, net_pence, vat_pence, total_pence, created_by, created_at)
  values (v_id, po.practice_id, po.supplier_id, p_po, p_credit->>'return_id', trim(p_credit->>'number'), (p_credit->>'net_pence')::int,
          (p_credit->>'vat_pence')::int, (p_credit->>'net_pence')::int + (p_credit->>'vat_pence')::int, auth.uid()::text, now());
  if p_credit->>'return_id' is not null then
    update return_requests set status = 'credited', version = version + 1,
      history = history || jsonb_build_array(jsonb_build_object('at', now(), 'userId', auth.uid()::text, 'from', status, 'to', 'credited'))
    where id = p_credit->>'return_id' and status in ('authorised', 'collected');
  end if;
  perform supplier_audit(po.practice_id, 'supplier_credit_note', 'credit_note', v_id, p_credit->>'number');
  return v_id;
end $$;

create or replace function supplier_authorise_return(p_return text, p_version integer, p_rma text) returns integer
language plpgsql security definer set search_path = public as $$
declare rr return_requests; po purchase_orders;
begin
  select * into rr from return_requests where id = p_return for update;
  if not found then raise exception 'Not found' using errcode = '42501'; end if;
  po := supplier_po_for(rr.po_id, 'authorise_return', null);
  if rr.version <> p_version then raise exception 'Stale write: this return was changed on another device'; end if;
  if rr.status <> 'requested' then raise exception 'This return is already %', rr.status; end if;
  if coalesce(trim(p_rma), '') = '' then raise exception 'Give your returns number'; end if;
  update return_requests set status = 'authorised', rma_ref = trim(p_rma), authorised_at = now(), version = version + 1,
    history = history || jsonb_build_array(jsonb_build_object('at', now(), 'userId', auth.uid()::text, 'from', 'requested', 'to', 'authorised', 'note', 'RMA ' || trim(p_rma)))
  where id = p_return;
  perform supplier_audit(po.practice_id, 'supplier_authorised_return', 'return', p_return, trim(p_rma));
  return rr.version + 1;
end $$;

create or replace function supplier_set_item_stock(p_item text, p_in_stock boolean, p_lead_time_days integer) returns void
language plpgsql security definer set search_path = public as $$
declare it supplier_items; acct practice_supplier_accounts;
begin
  select * into it from supplier_items where id = p_item for update;
  select * into acct from practice_supplier_accounts where practice_id = it.practice_id and supplier_id = it.supplier_id;
  if it.id is null or acct.id is null or acct.portal <> 'active' or not is_supplier_member(acct.supplier_org_id) then
    raise exception 'Not found' using errcode = '42501';
  end if;
  if not supplier_may(supplier_role_in(acct.supplier_org_id), 'manage_catalogue') then raise exception 'Your role cannot do that' using errcode = '42501'; end if;
  update supplier_items set in_stock = p_in_stock, lead_time_days = coalesce(p_lead_time_days, lead_time_days), stock_updated_at = now() where id = p_item;
  perform supplier_audit(it.practice_id, 'supplier_stock_set', 'supplier_item', p_item, it.sku || ': ' || case when p_in_stock then 'in stock' else 'out of stock' end);
end $$;

-- p_rows: [{ sku, name, packQty, pricePence }]. Changes nothing until the practice accepts it.
create or replace function supplier_propose_prices(p_practice text, p_supplier text, p_rows jsonb, p_effective_from date) returns text
language plpgsql security definer set search_path = public as $$
declare acct practice_supplier_accounts; v_id text := gen_random_uuid()::text;
begin
  select * into acct from practice_supplier_accounts where practice_id = p_practice and supplier_id = p_supplier;
  if acct.id is null or acct.portal <> 'active' or not is_supplier_member(acct.supplier_org_id) then raise exception 'Not found' using errcode = '42501'; end if;
  if not supplier_may(supplier_role_in(acct.supplier_org_id), 'manage_catalogue') then raise exception 'Your role cannot do that' using errcode = '42501'; end if;
  if jsonb_array_length(p_rows) = 0 then raise exception 'The price list is empty'; end if;
  insert into price_proposals (id, practice_id, supplier_org_id, supplier_id, rows, effective_from, submitted_by, submitted_at)
  values (v_id, p_practice, acct.supplier_org_id, p_supplier,
          (select jsonb_agg(r || jsonb_build_object('supplierItemId', (select si.id from supplier_items si where si.practice_id = p_practice and si.supplier_id = p_supplier and si.sku = r->>'sku')))
             from jsonb_array_elements(p_rows) r),
          p_effective_from, auth.uid()::text, now());
  perform supplier_audit(p_practice, 'supplier_price_list', 'price_proposal', v_id, jsonb_array_length(p_rows) || ' row(s) from ' || p_effective_from);
  insert into notifications (practice_id, audience, kind, text, action) values (p_practice, 'role:manager', 'price_list', 'New prices from ' || p_effective_from, true);
  return v_id;
end $$;

-- ---------- who may call what ----------
do $$ declare f text; begin
  foreach f in array array[
    'supplier_list_orders()', 'supplier_acknowledge(text, integer, date)', 'supplier_propose_changes(text, integer, jsonb)',
    'practice_respond_to_changes(text, integer, jsonb)', 'supplier_dispatch(text, integer, jsonb)', 'supplier_submit_invoice(text, jsonb)',
    'supplier_submit_credit_note(text, jsonb)', 'supplier_authorise_return(text, integer, text)', 'supplier_set_item_stock(text, boolean, integer)',
    'supplier_propose_prices(text, text, jsonb, date)'] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  -- internal helpers are not callable from the API at all
  foreach f in array array['supplier_po_for(text, text, integer)', 'supplier_audit(text, text, text, text, text)', 'po_history(purchase_orders, text, text)'] loop
    execute format('revoke all on function %s from public', f);
  end loop;
end $$;
