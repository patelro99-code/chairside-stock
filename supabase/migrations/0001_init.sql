-- Chairside Stock: initial schema. Multi-tenant with row-level security on every table.
-- Apply to a UK-region (eu-west-2) Supabase project. Not applied yet: the pilot runs in demo mode.

create extension if not exists pgcrypto;

create type role as enum ('nurse','dentist','associate','manager','owner');
create type location_kind as enum ('practice','site','room','cupboard','shelf');
create type movement_type as enum ('count','receive','use','transfer_out','transfer_in','adjust','waste');
create type order_status as enum ('draft','awaiting_approval','approved','placed','received','rejected');

create table practices (id text primary key, name text not null, created_at timestamptz default now(), updated_at timestamptz default now());

create table memberships (
  practice_id text references practices(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  role role not null,
  site_ids text[] not null default '{}',
  primary key (practice_id, user_id)
);

-- Helpers used by policies. security definer so they can read memberships under RLS.
create or replace function is_member(p text) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from memberships where practice_id = p and user_id = auth.uid()) $$;
create or replace function has_role(p text, roles role[]) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from memberships where practice_id = p and user_id = auth.uid() and role = any(roles)) $$;

create table locations (id text primary key, practice_id text not null references practices(id), parent_id text references locations(id),
  kind location_kind not null, name text not null, code text not null, updated_at timestamptz default now(), unique (practice_id, code));
create table products (id text primary key, practice_id text not null references practices(id), name text not null, brand text,
  category text not null, gtin text, unit text not null, track_batch boolean not null default false, coshh jsonb, archived boolean default false,
  updated_at timestamptz default now());
create index on products (practice_id, gtin);
-- Suppliers are per practice so each practice keeps its own account details and tiers.
create table suppliers (id text, practice_id text not null references practices(id), name text not null, tier text not null check (tier in ('A','B','C')),
  website text not null, order_email text, search_url_template text, basket_url_template text, notes text, updated_at timestamptz default now(),
  primary key (practice_id, id));
create table supplier_items (id text primary key, practice_id text not null references practices(id), product_id text not null references products(id),
  supplier_id text not null, sku text not null, price_pence integer not null check (price_pence >= 0), pack_qty integer not null default 1,
  product_url text, price_updated_at timestamptz, updated_at timestamptz default now());
create table stock_level_rules (id text primary key, practice_id text not null references practices(id), location_id text not null references locations(id),
  product_id text not null references products(id), min integer not null, max integer not null, updated_at timestamptz default now(), check (max >= min));
create table batches (id text primary key, practice_id text not null references practices(id), product_id text not null references products(id),
  lot text not null, expiry date, serial text, udi text, quarantined boolean not null default false, quarantine_reason text, updated_at timestamptz default now());
-- Append-only ledger. No update or delete policy: corrections are new movements.
create table movements (id text primary key, practice_id text not null references practices(id), location_id text not null references locations(id),
  product_id text not null references products(id), batch_id text references batches(id), type movement_type not null, qty integer not null,
  group_id text, photo_id text, user_id text not null, at timestamptz not null, note text, updated_at timestamptz default now());
create index on movements (practice_id, location_id, product_id);
create table orders (id text primary key, practice_id text not null references practices(id), site_id text not null, status order_status not null,
  lines jsonb not null, strategy text not null, ticked_supplier_ids text[] not null, created_by text not null, created_at timestamptz not null,
  approved_by text, approved_at timestamptz, placed_at timestamptz, rejected_reason text, updated_at timestamptz default now());
-- Pseudonymised case reference only; the check blocks 10-digit numbers (NHS numbers) and spaces (names).
create table implant_records (id text primary key, practice_id text not null references practices(id), site_id text not null,
  case_ref text not null check (case_ref ~ '^[A-Z0-9-]{3,20}$' and case_ref !~ '^[0-9]{10}$'),
  product_id text not null references products(id), batch_id text not null references batches(id), tooth text, clinician_id text not null,
  placed_at timestamptz not null, updated_at timestamptz default now());
create table audit_log (id text primary key, practice_id text not null references practices(id), user_id text not null, action text not null,
  entity text not null, entity_id text not null, detail text, at timestamptz not null, updated_at timestamptz default now());

-- Order approval: only managers/owners may move an order to approved or placed.
create or replace function guard_order_status() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status in ('approved','placed','rejected') and (tg_op = 'INSERT' or old.status is distinct from new.status) then
    if not has_role(new.practice_id, array['manager','owner']::role[]) then
      raise exception 'Only a practice manager or owner can % an order', new.status;
    end if;
  end if;
  if new.status = 'placed' and (tg_op = 'INSERT' or old.status <> 'approved') then
    raise exception 'Only approved orders can be marked placed';
  end if;
  return new;
end $$;
create trigger orders_guard before insert or update on orders for each row execute function guard_order_status();

-- updated_at maintenance for incremental pulls
create or replace function touch() returns trigger language plpgsql as $$ begin new.updated_at = now(); return new; end $$;
do $$ declare t text; begin
  foreach t in array array['locations','products','suppliers','supplier_items','stock_level_rules','batches','movements','orders','implant_records','audit_log'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function touch()', t, t);
  end loop;
end $$;

-- Row-level security
alter table practices enable row level security;
alter table memberships enable row level security;
create policy "members read practice" on practices for select using (is_member(id));
create policy "read own memberships" on memberships for select using (user_id = auth.uid() or has_role(practice_id, array['manager','owner']::role[]));
create policy "owners manage memberships" on memberships for all using (has_role(practice_id, array['owner']::role[])) with check (has_role(practice_id, array['owner']::role[]));

do $$ declare t text; begin
  foreach t in array array['locations','products','suppliers','supplier_items','stock_level_rules','batches','orders','implant_records'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "members read" on %I for select using (is_member(practice_id))', t);
    execute format('create policy "members write" on %I for insert with check (is_member(practice_id))', t);
    execute format('create policy "members update" on %I for update using (is_member(practice_id)) with check (is_member(practice_id))', t);
  end loop;
end $$;
-- Catalogue, supplier and location edits restricted to managers/owners
drop policy "members write" on products; drop policy "members update" on products;
create policy "managers write products" on products for all using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));
drop policy "members write" on suppliers; drop policy "members update" on suppliers;
create policy "managers write suppliers" on suppliers for all using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));
drop policy "members write" on locations; drop policy "members update" on locations;
create policy "managers write locations" on locations for all using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));

-- Ledger and audit: insert-only for members, never updated or deleted by clients.
alter table movements enable row level security;
create policy "members read" on movements for select using (is_member(practice_id));
create policy "members append" on movements for insert with check (is_member(practice_id) and user_id = auth.uid()::text);
alter table audit_log enable row level security;
create policy "managers read audit" on audit_log for select using (has_role(practice_id, array['manager','owner']::role[]));
create policy "members append audit" on audit_log for insert with check (is_member(practice_id) and user_id = auth.uid()::text);

-- Shelf photos bucket (private), path prefix = practice id
insert into storage.buckets (id, name, public) values ('shelf-photos', 'shelf-photos', false) on conflict do nothing;
create policy "members photos" on storage.objects for all
  using (bucket_id = 'shelf-photos' and is_member((storage.foldername(name))[1]))
  with check (bucket_id = 'shelf-photos' and is_member((storage.foldername(name))[1]));
