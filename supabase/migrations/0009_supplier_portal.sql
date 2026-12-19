-- Chairside Stock v8, part 2 of 2: the supplier order portal.
--   * supplier staff roles get the smallest set of actions that fits the job (order desk, warehouse, billing);
--   * supplier staff join by invitation: a one-time token, tied to the invited email, that an admin issues;
--   * shipment_events: live tracking after dispatch, posted only through supplier_post_shipment_event();
--   * po_line_proposals: every proposed change to an order line as its own row, kept in step with
--     purchase_orders.amendments by trigger, so a decided proposal can never be edited or dropped;
--   * supplier_dispatch() answers a retried request with the first shipment instead of making a second;
--   * supplier_list_orders() hides prices from roles without view_prices and adds tracking and payment status.
-- As in 0004, suppliers get NO select, insert, update or delete policy on any table here. Their only door is the
-- security-definer functions, each of which checks org membership, the active account link and the role.
-- Not applied yet: the pilot runs in demo mode. Apply after 0001-0008 to a UK-region (London) project.

-- ---------- roles ----------
-- Mirrors SUPPLIER_MATRIX in src/lib/permissions.ts (a test compares the two, action by action).
create or replace function supplier_may(p_role supplier_role, p_action text) returns boolean language sql immutable set search_path = public as $$
  select case p_role::text
    when 'supplier_admin' then p_action in ('view_orders','view_prices','acknowledge_po','propose_changes','dispatch_po','track_shipment','submit_invoice','submit_credit_note','authorise_return','manage_catalogue','manage_reps')
    when 'supplier_rep'   then p_action in ('view_orders','view_prices','acknowledge_po','propose_changes','dispatch_po','track_shipment','submit_invoice','submit_credit_note','authorise_return','manage_catalogue')
    when 'order_desk'     then p_action in ('view_orders','view_prices','acknowledge_po','propose_changes','authorise_return','manage_catalogue')
    when 'dispatch'       then p_action in ('view_orders','dispatch_po','track_shipment')
    when 'billing'        then p_action in ('view_orders','view_prices','submit_invoice','submit_credit_note')
    else false end
$$;

-- A membership never moves to another org or another person, and an org always keeps one admin.
-- The service role and the dashboard (no auth.uid()) are not held to the last-admin rule, so we can off-board an org.
create or replace function guard_supplier_membership() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and (new.user_id <> old.user_id or new.supplier_org_id <> old.supplier_org_id) then
    raise exception 'A membership cannot move to another person or supplier';
  end if;
  if old.role::text = 'supplier_admin' and (tg_op = 'DELETE' or new.role::text <> 'supplier_admin')
     and auth.uid() is not null and auth.role() <> 'service_role'
     and exists (select 1 from supplier_orgs where id = old.supplier_org_id)
     and not exists (select 1 from supplier_memberships where supplier_org_id = old.supplier_org_id and role::text = 'supplier_admin' and id <> old.id) then
    raise exception 'Keep at least one admin. Make someone else an admin first.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
create trigger supplier_memberships_guard before update or delete on supplier_memberships for each row execute function guard_supplier_membership();

-- Admins no longer add people directly: joining takes the invited person's own sign-in (below).
-- They can still change a colleague's role or remove them.
drop policy if exists "admins manage reps" on supplier_memberships;
create policy "admins change roles" on supplier_memberships for update
  using (supplier_role_in(supplier_org_id) = 'supplier_admin') with check (supplier_role_in(supplier_org_id) = 'supplier_admin');
create policy "admins remove staff" on supplier_memberships for delete using (supplier_role_in(supplier_org_id) = 'supplier_admin');

-- ---------- invitations ----------
-- Only a hash of the token is stored. The token itself is returned once, to the admin who made it; sending it
-- (by email, from a server-side adapter) is outside the database and is not switched on.
create table supplier_invites (
  id text primary key default gen_random_uuid()::text,
  supplier_org_id text not null references supplier_orgs(id) on delete cascade,
  email text not null check (email = lower(trim(email)) and email like '%_@_%'),
  role supplier_role not null, token_hash text not null unique,
  invited_by uuid not null, created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz, accepted_by uuid, revoked_at timestamptz, updated_at timestamptz default now());
create index on supplier_invites (supplier_org_id, email);
create trigger supplier_invites_touch before insert or update on supplier_invites for each row execute function touch();
alter table supplier_invites enable row level security;
-- Admins see who has been invited (never the token: only its hash is in the table, and the column is not granted).
create policy "admins read invites" on supplier_invites for select using (supplier_role_in(supplier_org_id) = 'supplier_admin');

create or replace function supplier_invite_staff(p_org text, p_email text, p_role text) returns text
language plpgsql security definer set search_path = public as $$
declare v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''); v_email text := lower(trim(coalesce(p_email, '')));
begin
  if not is_supplier_member(p_org) or supplier_role_in(p_org)::text <> 'supplier_admin' then raise exception 'Not found' using errcode = '42501'; end if;
  if p_role not in ('supplier_rep','supplier_admin','order_desk','dispatch','billing') then raise exception 'Unknown role'; end if;
  if v_email not like '%_@_%' then raise exception 'Give the person''s work email'; end if;
  -- one open invitation per person: a new one replaces the old
  update supplier_invites set revoked_at = now() where supplier_org_id = p_org and email = v_email and accepted_at is null and revoked_at is null;
  insert into supplier_invites (supplier_org_id, email, role, token_hash, invited_by)
  values (p_org, v_email, p_role::supplier_role, encode(sha256(convert_to(v_token, 'utf8')), 'hex'), auth.uid());
  return v_token;
end $$;

-- The invited person, signed in with the invited email, joins the org with the invited role. One use.
create or replace function supplier_accept_invite(p_token text) returns text
language plpgsql security definer set search_path = public as $$
declare inv supplier_invites; v_email text;
begin
  if auth.uid() is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into inv from supplier_invites where token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'utf8')), 'hex') for update;
  select lower(trim(email)) into v_email from auth.users where id = auth.uid();
  -- Unknown, used, withdrawn, out of date or someone else's: one answer, so a token cannot be probed.
  if inv.id is null or inv.accepted_at is not null or inv.revoked_at is not null or inv.expires_at < now() or v_email is distinct from inv.email then
    raise exception 'This invitation is not valid. Ask your admin for a new one.' using errcode = '42501';
  end if;
  -- A supplier login is never also practice staff: the two kinds of account stay apart.
  if exists (select 1 from memberships where user_id = auth.uid()) then raise exception 'This sign-in belongs to a practice. Use a separate supplier sign-in.' using errcode = '42501'; end if;
  insert into supplier_memberships (user_id, supplier_org_id, role) values (auth.uid(), inv.supplier_org_id, inv.role)
    on conflict (user_id, supplier_org_id) do update set role = excluded.role;
  update supplier_invites set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
  return inv.supplier_org_id;
end $$;

-- ---------- proposals as rows ----------
create table po_line_proposals (
  id text primary key, practice_id text not null references practices(id), po_id text not null references purchase_orders(id) on delete cascade,
  supplier_org_id text references supplier_orgs(id), line_index integer not null check (line_index >= 0),
  kind text not null check (kind in ('substitute','backorder','quantity','price','cancel_line')),
  proposed jsonb not null default '{}', was jsonb, reason text not null,
  status text not null check (status in ('pending','accepted','rejected')),
  needs jsonb not null default '[]', sign_offs jsonb not null default '[]',
  proposed_by text, proposed_at timestamptz, decided_at timestamptz, updated_at timestamptz default now());
create index on po_line_proposals (practice_id, po_id);
create index on po_line_proposals (practice_id, status);
create trigger po_line_proposals_touch before insert or update on po_line_proposals for each row execute function touch();
alter table po_line_proposals enable row level security;
create policy "members read" on po_line_proposals for select using (is_member(practice_id));
-- no write policy for anyone: rows are written only by the trigger below

-- Once a proposal is answered it is history: it cannot be edited, re-opened or removed, by any route.
create or replace function guard_po_amendments() returns trigger language plpgsql security definer set search_path = public as $$
declare o jsonb;
begin
  if new.amendments is not distinct from old.amendments then return new; end if;
  for o in select v from jsonb_array_elements(old.amendments) v loop
    if not exists (select 1 from jsonb_array_elements(new.amendments) n where n->>'id' = o->>'id') then
      raise exception 'A proposed change cannot be removed from an order';
    end if;
    if o->>'status' <> 'pending' and not exists (select 1 from jsonb_array_elements(new.amendments) n where n = o) then
      raise exception 'A decided change cannot be altered';
    end if;
  end loop;
  return new;
end $$;
create trigger purchase_orders_amendments_guard before update of amendments on purchase_orders for each row execute function guard_po_amendments();

create or replace function sync_po_line_proposals() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into po_line_proposals (id, practice_id, po_id, supplier_org_id, line_index, kind, proposed, was, reason, status, needs, sign_offs, proposed_by, proposed_at, decided_at)
  select a->>'id', new.practice_id, new.id, new.supplier_org_id, (a->>'lineIndex')::int, a->>'kind', coalesce(a->'proposed', '{}'), a->'was', coalesce(a->>'reason', ''),
         a->>'status', coalesce(a->'needs', '[]'), coalesce(a->'signOffs', '[]'), a->>'by', (a->>'at')::timestamptz, (a->>'decidedAt')::timestamptz
  from jsonb_array_elements(new.amendments) a
  on conflict (id) do update set status = excluded.status, sign_offs = excluded.sign_offs, decided_at = excluded.decided_at
    where po_line_proposals.status = 'pending';
  return null;
end $$;
create trigger purchase_orders_proposals_sync after insert or update of amendments on purchase_orders for each row execute function sync_po_line_proposals();

-- ---------- shipment tracking ----------
alter table asns add column if not exists request_id text;
create unique index if not exists asn_request_once on asns (po_id, request_id) where request_id is not null;

create table shipment_events (
  id text primary key default gen_random_uuid()::text, seq bigint generated always as identity,
  practice_id text not null references practices(id), asn_id text not null references asns(id) on delete cascade,
  po_id text not null references purchase_orders(id), supplier_org_id text not null references supplier_orgs(id),
  kind text not null check (kind in ('dispatched','in_transit','out_for_delivery','delivered','delayed','failed_attempt')),
  at timestamptz not null default now(), eta date, note text check (note is null or length(note) <= 280),
  by text not null, request_id text not null, updated_at timestamptz default now(),
  unique (asn_id, request_id),
  check (kind <> 'delayed' or (eta is not null and note is not null)),
  check (kind <> 'failed_attempt' or note is not null));
create index on shipment_events (practice_id, po_id, at);
create trigger shipment_events_touch before insert or update on shipment_events for each row execute function touch();
alter table shipment_events enable row level security;
create policy "members read" on shipment_events for select using (is_member(practice_id));
-- no write policy: the supplier posts through supplier_post_shipment_event(); nobody edits a tracking event

create or replace function supplier_post_shipment_event(p_asn text, p_kind text, p_eta date, p_note text, p_request_id text) returns text
language plpgsql security definer set search_path = public as $$
declare
  a asns; po purchase_orders; v_id text; v_rank integer; v_last text; v_new integer;
  v_note text := nullif(left(trim(coalesce(p_note, '')), 280), ''); v_text text;
begin
  select * into a from asns where id = p_asn;
  if not found then raise exception 'Not found' using errcode = '42501'; end if;
  po := supplier_po_for(a.po_id, 'track_shipment', null);
  if a.supplier_org_id is distinct from po.supplier_org_id then raise exception 'Not found' using errcode = '42501'; end if;
  if coalesce(trim(p_request_id), '') = '' then raise exception 'Missing request id'; end if;
  -- a retried request gets the first answer
  select id into v_id from shipment_events where asn_id = p_asn and request_id = p_request_id;
  if found then return v_id; end if;
  if a.status = 'received' then raise exception 'The practice has already booked this delivery in'; end if;
  select coalesce(max(case kind when 'in_transit' then 1 when 'out_for_delivery' then 2 when 'delivered' then 3 else 0 end), 0) into v_rank from shipment_events where asn_id = p_asn;
  select kind into v_last from shipment_events where asn_id = p_asn order by seq desc limit 1;
  if v_rank = 3 then raise exception 'This shipment is already marked delivered'; end if;
  if v_last = 'failed_attempt' and v_rank = 2 then v_rank := 1; end if;
  v_new := case p_kind when 'in_transit' then 1 when 'out_for_delivery' then 2 when 'delivered' then 3 when 'delayed' then 99 when 'failed_attempt' then 99 end;
  if v_new is null then raise exception 'Unknown update'; end if;
  if v_new <> 99 and v_new <= v_rank then raise exception 'A shipment cannot go backwards'; end if;
  if p_eta is not null and p_eta < current_date then raise exception 'Give a delivery date from today on'; end if;
  if p_kind = 'delayed' and p_eta is null then raise exception 'Give the new delivery date'; end if;
  if p_kind in ('delayed', 'failed_attempt') and v_note is null then raise exception 'Say why, for the practice'; end if;
  if p_kind = 'delivered' and p_eta is not null then raise exception 'A delivered shipment has no new date'; end if;
  v_id := gen_random_uuid()::text;
  insert into shipment_events (id, practice_id, asn_id, po_id, supplier_org_id, kind, eta, note, by, request_id)
  values (v_id, po.practice_id, p_asn, po.id, po.supplier_org_id, p_kind, p_eta, v_note, auth.uid()::text, p_request_id);
  if p_eta is not null and p_eta <> a.expected_date then
    update asns set expected_date = p_eta where id = p_asn;
    if po.status not in ('received', 'closed', 'cancelled') then
      update purchase_orders set expected_by = p_eta, version = version + 1, history = po_history(po, po.status, 'Now arriving ' || p_eta) where id = po.id;
    end if;
  end if;
  perform supplier_audit(po.practice_id, 'supplier_shipment_event', 'asn', p_asn, po.ref || ': ' || p_kind || coalesce(' (' || p_eta || ')', ''));
  v_text := po.ref || case p_kind when 'delivered' then ' has been delivered. Book it in.' when 'out_for_delivery' then ' is out for delivery today'
    when 'delayed' then ' is delayed to ' || p_eta || ': ' || v_note when 'failed_attempt' then ': the courier could not deliver. ' || v_note else ' is in transit' end;
  insert into notifications (practice_id, audience, kind, text, po_id, action) values (po.practice_id, 'role:nurse', 'shipment_update', v_text, po.id, p_kind = 'delivered');
  if p_kind in ('delayed', 'failed_attempt') then
    insert into notifications (practice_id, audience, kind, text, po_id, action) values (po.practice_id, 'role:manager', 'shipment_update', v_text, po.id, po.urgent);
  end if;
  return v_id;
end $$;

-- supplier_dispatch as in 0004, plus: p_asn.request_id makes a retry return the first shipment, and the first
-- tracking event is written with the shipment.
create or replace function supplier_dispatch(p_po text, p_version integer, p_asn jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare po purchase_orders; l jsonb; it supplier_items; p products; v_id text := gen_random_uuid()::text; clean jsonb := '[]'; v_req text := nullif(trim(p_asn->>'request_id'), '');
begin
  if v_req is not null then
    po := supplier_po_for(p_po, 'dispatch_po', null);
    select id into v_id from asns where po_id = p_po and request_id = v_req;
    if found then return v_id; end if;
    v_id := gen_random_uuid()::text;
  end if;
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
  insert into asns (id, practice_id, po_id, supplier_org_id, carrier, tracking_ref, tracking_url, expected_date, lines, over_ship_reason, sent_at, sent_by, request_id)
  values (v_id, po.practice_id, p_po, po.supplier_org_id, p_asn->>'carrier', p_asn->>'tracking_ref', p_asn->>'tracking_url', (p_asn->>'expected_date')::date,
          clean, p_asn->>'over_ship_reason', now(), auth.uid()::text, v_req);
  insert into shipment_events (practice_id, asn_id, po_id, supplier_org_id, kind, eta, by, request_id)
  values (po.practice_id, v_id, p_po, po.supplier_org_id, 'dispatched', (p_asn->>'expected_date')::date, auth.uid()::text, coalesce(v_req, v_id));
  update purchase_orders set
    status = case when po.status = 'acknowledged' then 'dispatched' else po.status end,
    dispatched_at = coalesce(dispatched_at, now()), expected_by = (p_asn->>'expected_date')::date, version = version + 1,
    history = po_history(po, case when po.status = 'acknowledged' then 'dispatched' else po.status end, 'Shipped' || coalesce(' with ' || (p_asn->>'carrier'), ''))
  where id = p_po;
  perform supplier_audit(po.practice_id, 'supplier_dispatched', 'purchase_order', p_po, po.ref);
  insert into notifications (practice_id, audience, kind, text, po_id) values (po.practice_id, 'role:nurse', 'dispatched', po.ref || ' is on its way', p_po);
  return v_id;
end $$;

-- ---------- the curated order list, now role-aware ----------
-- As in 0004 (no created_by, staff ids, approval or rejection reasons, internal notes), plus:
--   * roles without view_prices (warehouse) get no prices, totals or invoices at all;
--   * shipments with their tracking events;
--   * invoices with a plain payment status and due date (never who approved, or why one is being checked).
create or replace function supplier_list_orders() returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', po.id, 'ref', po.ref, 'practice_id', po.practice_id, 'site_id', po.site_id, 'status', po.status, 'version', po.version,
    'urgent', po.urgent, 'needed_by', po.needed_by, 'expected_by', po.expected_by, 'sent_at', po.sent_at,
    'account_number', a.account_number, 'prices_hidden', not r.money,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
        'supplierItemId', l->>'supplierItemId', 'packs', (l->>'packs')::int,
        'receivedUnits', coalesce((l->>'receivedUnits')::int, 0), 'backorderedUntil', l->>'backorderedUntil')
        || case when r.money then jsonb_build_object('unitPricePence', (l->>'unitPricePence')::int) else '{}' end), '[]') from jsonb_array_elements(po.lines) l),
    'amendments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', m->>'id', 'kind', m->>'kind', 'lineIndex', (m->>'lineIndex')::int,
        'proposed', case when r.money then m->'proposed' else (m->'proposed') - 'unitPricePence' end, 'reason', m->>'reason', 'status', m->>'status')), '[]')
      from jsonb_array_elements(po.amendments) m),
    'timeline', (select coalesce(jsonb_agg(jsonb_build_object('at', h->>'at', 'to', h->>'to')), '[]') from jsonb_array_elements(po.history) h
      where h->>'to' in ('sent','acknowledged','changes_proposed','dispatched','part_received','received','closed','cancelled')),
    'shipments', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id, 'carrier', s.carrier, 'tracking_ref', s.tracking_ref, 'tracking_url', s.tracking_url, 'expected_date', s.expected_date, 'status', s.status,
        'events', (select coalesce(jsonb_agg(jsonb_build_object('kind', e.kind, 'at', e.at, 'eta', e.eta, 'note', e.note) order by e.seq), '[]') from shipment_events e where e.asn_id = s.id)
      ) order by s.sent_at), '[]') from asns s where s.po_id = po.id and s.supplier_org_id = po.supplier_org_id)
  ) || case when r.money then jsonb_build_object(
    'subtotal_pence', po.subtotal_pence, 'delivery_pence', po.delivery_pence, 'vat_pence', po.vat_pence, 'total_pence', po.total_pence,
    'invoices', (select coalesce(jsonb_agg(jsonb_build_object('number', i.number, 'total_pence', i.total_pence, 'due_at', i.due_at,
        'payment', case when i.settled_offline is not null then 'settled_offline' when i.status in ('paid','paying','approved','matched') then i.status
                        when i.status in ('mismatch','disputed') then 'being_checked' when i.status = 'payment_failed' then 'retrying' else 'received' end) order by i.created_at), '[]')
      from invoices i where i.po_id = po.id)) else '{}' end
  order by po.sent_at desc), '[]')
  from purchase_orders po
  join practice_supplier_accounts a on a.practice_id = po.practice_id and a.supplier_id = po.supplier_id and a.supplier_org_id = po.supplier_org_id and a.portal = 'active'
  cross join lateral (select supplier_may(supplier_role_in(po.supplier_org_id), 'view_prices') as money) r
  where is_supplier_member(po.supplier_org_id)
    and po.status in ('sent','acknowledged','changes_proposed','dispatched','part_received','received','closed','cancelled')
$$;

-- ---------- who may call what ----------
-- Supabase's default privileges give anon and authenticated EXECUTE on every new function in public, so
-- "revoke from public" (as 0004 did) is not enough there. Every supplier and practice RPC is taken away from
-- anon, and the internal helpers from both API roles, by name.
do $$ declare f text; begin
  foreach f in array array[
    'supplier_post_shipment_event(text, text, date, text, text)', 'supplier_invite_staff(text, text, text)', 'supplier_accept_invite(text)',
    'supplier_list_orders()', 'supplier_acknowledge(text, integer, date)', 'supplier_propose_changes(text, integer, jsonb)',
    'practice_respond_to_changes(text, integer, jsonb)', 'supplier_dispatch(text, integer, jsonb)', 'supplier_submit_invoice(text, jsonb)',
    'supplier_submit_credit_note(text, jsonb)', 'supplier_authorise_return(text, integer, text)', 'supplier_set_item_stock(text, boolean, integer)',
    'supplier_propose_prices(text, text, jsonb, date)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
  foreach f in array array['supplier_po_for(text, text, integer)', 'supplier_audit(text, text, text, text, text)', 'po_history(purchase_orders, text, text)',
    'guard_supplier_membership()', 'guard_po_amendments()', 'sync_po_line_proposals()'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
end $$;

-- Belt and braces under RLS: the API roles cannot write these tables even if a policy were added by mistake,
-- and nobody can read an invitation's token hash through the API.
revoke insert, update, delete on shipment_events, po_line_proposals, supplier_invites from anon, authenticated;
revoke select on supplier_invites from anon, authenticated;
grant select (id, supplier_org_id, email, role, invited_by, created_at, expires_at, accepted_at, revoked_at) on supplier_invites to authenticated;
revoke insert on supplier_memberships from anon, authenticated;
