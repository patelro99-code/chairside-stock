-- v6: the branded catalogue. Generic items, branded products with REF and GTINs per pack level, supplier offers
-- with price provenance, data sources (C2), imports, suggestions, image licences and assets, dentists' usual
-- products, product aliases for merges, and saved column mappings.
--
-- Not applied to any Supabase project (no project is created or migrated by this change). Tested against PGlite with
-- 0001-0006 applied first (src/test/db/branded-catalogue.test.ts).
--
-- Rules kept here:
--  * No enum value is added and used in the same file (0003's problem): every new set of values is text + check.
--  * Every function sets search_path = public.
--  * C2: an import cannot reach 'applied' unless its data source is approved; a real (third-party) source cannot be
--    approved from SQL either: it waits for Rohit. Only owners approve sources.
--  * C4: supplier prices marked confidential are readable only by managers, owners and finance.
--  * C7: merge_products() is audited and appends movements; the ledger is never rewritten.
--  * Device-only staging (catalogue_entries) has no table: staged rows never leave the device until applied.

-- ---------- reference tables ----------
create table if not exists attribute_schemas (
  id text primary key, practice_id text not null references practices(id), name text not null,
  -- [{ "key": "shade", "label": "Shade", "type": "text"|"number"|"enum"|"bool", "clinical": true, "unit"?: "mm", "options"?: [] }]
  fields jsonb not null check (jsonb_typeof(fields) = 'array'), updated_at timestamptz default now());

create table if not exists manufacturers (
  id text primary key, practice_id text not null references practices(id), name text not null, aliases text[] not null default '{}',
  country text, demo boolean not null default false, updated_at timestamptz default now());

create table if not exists generic_items (
  id text primary key, practice_id text not null references practices(id), name text not null, category text not null,
  discipline text check (discipline in ('restorative', 'endodontic', 'prosthodontic', 'periodontal', 'oral_surgery')),
  attribute_schema_id text references attribute_schemas(id), attributes jsonb not null default '{}' check (jsonb_typeof(attributes) = 'object'),
  default_substitution text not null default 'exact' check (default_substitution in ('exact', 'listed', 'any_equivalent')),
  clinical_unit text, family text, demo boolean not null default false, updated_at timestamptz default now(),
  -- C8: implants, components, biomaterials and medicines are always exact
  check (category not in ('implant', 'component', 'biomaterial', 'medicine', 'emergency_drug') or default_substitution = 'exact'));

-- ---------- products: the branded variant ----------
alter table products add column if not exists generic_id text references generic_items(id);
alter table products add column if not exists manufacturer_id text references manufacturers(id);
alter table products add column if not exists product_line text;
alter table products add column if not exists variant_label text;
alter table products add column if not exists attributes jsonb check (attributes is null or jsonb_typeof(attributes) = 'object');
alter table products add column if not exists ref text;
alter table products add column if not exists ref_norm text;
alter table products add column if not exists image_id text;
alter table products add column if not exists provenance jsonb;
alter table products add column if not exists demo boolean not null default false;
alter table products add column if not exists merged_into text references products(id);
create index if not exists products_generic on products (practice_id, generic_id) where generic_id is not null;
create index if not exists products_ref on products (practice_id, manufacturer_id, ref_norm) where ref_norm is not null;

-- The REF is compared without spaces, dots, dashes, slashes or underscores, as normRef() does on the device.
create or replace function norm_ref(r text) returns text language sql immutable set search_path = public as $$
  select case when r is null then null else upper(regexp_replace(r, '[\s.\-/_]', '', 'g')) end
$$;
create or replace function products_ref_norm() returns trigger language plpgsql set search_path = public as $$
begin new.ref_norm := norm_ref(new.ref); return new; end $$;
drop trigger if exists products_ref_norm on products;
create trigger products_ref_norm before insert or update of ref on products for each row execute function products_ref_norm();

-- One row per GTIN and pack level: each, inner pack, box, case. A GTIN belongs to one product in a practice.
create table if not exists product_gtins (
  practice_id text not null references practices(id), product_id text not null references products(id), gtin14 text not null check (gtin14 ~ '^[0-9]{14}$'),
  level text not null check (level in ('each', 'inner', 'pack', 'case')), units_per_level integer not null default 1 check (units_per_level >= 1),
  updated_at timestamptz default now(), primary key (practice_id, gtin14),
  check (level <> 'each' or units_per_level = 1));
create index if not exists product_gtins_product on product_gtins (product_id);

-- ---------- supplier offers: provenance (C3) and confidentiality (C4) ----------
alter table supplier_items add column if not exists gtin14 text check (gtin14 is null or gtin14 ~ '^[0-9]{14}$');
alter table supplier_items add column if not exists manufacturer_ref text;
alter table supplier_items add column if not exists pack_description text;
alter table supplier_items add column if not exists units_per_pack integer check (units_per_pack is null or units_per_pack >= 1);
alter table supplier_items add column if not exists price_source text check (price_source in ('supplier_file', 'portal', 'invoice', 'manual', 'demo'));
alter table supplier_items add column if not exists price_source_id text;
alter table supplier_items add column if not exists list_price_pence integer check (list_price_pence is null or list_price_pence >= 0);
alter table supplier_items add column if not exists valid_from date;
alter table supplier_items add column if not exists valid_to date;
alter table supplier_items add column if not exists demo boolean not null default false;
alter table supplier_items add column if not exists last_paid_pence integer check (last_paid_pence is null or last_paid_pence >= 0);
alter table supplier_items add column if not exists last_paid_at date;
alter table supplier_items add column if not exists confidential boolean not null default false;

-- C4: a confidential customer price (a supplier's negotiated price file) is read by managers, owners and finance only.
-- Restrictive, so it narrows 0001's "members read" rather than widening it.
create policy "confidential prices: managers, owners, finance" on supplier_items as restrictive for select
  using (not confidential or has_role(practice_id, array['manager', 'owner', 'finance']::role[]));

-- ---------- chairside requests: the need and how strict the dentist is (C8) ----------
alter table chairside_requests add column if not exists generic_id text references generic_items(id);
alter table chairside_requests add column if not exists substitution text check (substitution in ('exact', 'listed', 'any_equivalent'));
alter table chairside_requests add column if not exists listed_product_ids text[];
alter table chairside_requests add column if not exists fulfilled_product_id text references products(id);

-- ---------- data sources (C2) ----------
create table if not exists data_sources (
  id text primary key, practice_id text not null references practices(id),
  kind text not null check (kind in ('supplier_file', 'portal', 'manufacturer_file', 'public_udi', 'invoice', 'manual', 'demo', 'licensed_feed')),
  name text not null, owner text not null, supplier_id text, permission text not null default '', permitted_uses text[] not null default '{}',
  attribution text, expires_at date, image_licence_id text, price_fresh_days integer check (price_fresh_days is null or price_fresh_days >= 0),
  real boolean not null default false, confidential boolean not null default false,
  status text not null default 'waiting_approval' check (status in ('waiting_for_rohit', 'waiting_approval', 'approved', 'withdrawn', 'expired')),
  approved_by text, approved_at timestamptz, notes text, created_by text not null, created_at timestamptz not null default now(),
  demo boolean not null default false, updated_at timestamptz default now(),
  check (not real or status in ('waiting_for_rohit', 'withdrawn')));

create or replace function guard_data_source() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.status = 'approved' and auth.role() <> 'service_role' then raise exception 'A new source waits for approval'; end if;
    return new;
  end if;
  if new.status = 'approved' and old.status <> 'approved' then
    if old.real or old.status = 'waiting_for_rohit' then raise exception 'This is real supplier or public data: it needs Rohit''s go-ahead'; end if;
    if not has_role(new.practice_id, array['owner']::role[]) then raise exception 'Only an owner can approve a data source'; end if;
    if coalesce(trim(new.permission), '') = '' or coalesce(array_length(new.permitted_uses, 1), 0) = 0 then
      raise exception 'Record how permission was given and what it allows first';
    end if;
    new.approved_by := auth.uid()::text; new.approved_at := now();
  end if;
  if new.real is distinct from old.real and not new.real then raise exception 'A real source stays marked real'; end if;
  if new.practice_id is distinct from old.practice_id then raise exception 'A source keeps its practice'; end if;
  return new;
end $$;
drop trigger if exists data_sources_guard on data_sources;
create trigger data_sources_guard before insert or update on data_sources for each row execute function guard_data_source();

-- ---------- imports: uploaded > parsed > matched > reviewed > applied | discarded (IMPORT_FLOW in machine.ts) ----------
create table if not exists catalogue_imports (
  id text primary key, practice_id text not null references practices(id), data_source_id text not null references data_sources(id),
  supplier_id text, file_name text not null, format text not null check (format in ('supplier_file', 'portal', 'invoice', 'gudid')),
  status text not null default 'uploaded' check (status in ('uploaded', 'parsed', 'matched', 'reviewed', 'applied', 'discarded')),
  rows integer not null default 0 check (rows >= 0), errors text[] not null default '{}', mapping_id text, report jsonb, chosen text[],
  at timestamptz not null, by text not null, history jsonb not null default '[]', seconds numeric, version integer not null default 1,
  updated_at timestamptz default now());

create or replace function import_transition_ok(f text, t text) returns boolean language sql immutable set search_path = public as $$
  select (f, t) in (('uploaded','parsed'),('uploaded','discarded'),('parsed','matched'),('parsed','discarded'),
    ('matched','reviewed'),('matched','matched'),('matched','discarded'),('reviewed','applied'),('reviewed','matched'),('reviewed','discarded'))
$$;

create or replace function guard_catalogue_import() returns trigger language plpgsql security definer set search_path = public as $$
declare s data_sources%rowtype;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'uploaded' then raise exception 'A new import starts as uploaded'; end if;
    return new;
  end if;
  if new.version <= old.version then raise exception 'Stale write: this import was changed on another device'; end if;
  if new.status is distinct from old.status or new.status = 'matched' then
    if not import_transition_ok(old.status, new.status) then raise exception 'An import cannot go from % to %', old.status, new.status; end if;
  end if;
  if new.status = 'applied' and old.status <> 'applied' then
    select * into s from data_sources where id = new.data_source_id;
    if not found or s.status <> 'approved' then raise exception 'Waiting for approval of this source'; end if;
  end if;
  if new.data_source_id is distinct from old.data_source_id then raise exception 'An import keeps its source'; end if;
  return new;
end $$;
drop trigger if exists catalogue_imports_guard on catalogue_imports;
create trigger catalogue_imports_guard before insert or update on catalogue_imports for each row execute function guard_catalogue_import();

-- ---------- "Catalogue changes to check" (C7: nothing merges by itself) ----------
create table if not exists match_suggestions (
  id text primary key, practice_id text not null references practices(id),
  kind text not null check (kind in ('fuzzy', 'conflict_gtin', 'conflict_ref', 'conflict_pack', 'conflict_price', 'merge')),
  status text not null default 'open' check (status in ('open', 'accepted', 'rejected', 'undone')),
  import_id text references catalogue_imports(id), entry_id text, product_id text references products(id), other_product_id text references products(id),
  score numeric check (score is null or (score >= 0 and score <= 1)), reasons text[] not null default '{}', text text not null,
  created_at timestamptz not null, decided_by text, decided_at timestamptz, updated_at timestamptz default now());

-- ---------- pictures and the right to show them (C5) ----------
create table if not exists image_licences (
  id text primary key, practice_id text not null references practices(id), grantor text not null,
  scope jsonb not null check (jsonb_typeof(scope) = 'object'), evidence jsonb not null check (jsonb_typeof(evidence) = 'object' and coalesce(evidence->>'note', '') <> ''),
  attribution_text text not null, expires_at date,
  status text not null default 'offered' check (status in ('active', 'withdrawn', 'expired', 'waiting_for_rohit', 'offered')),
  added_by text not null, added_at timestamptz not null, updated_at timestamptz default now());

create table if not exists image_assets (
  id text primary key, practice_id text not null references practices(id), product_id text not null references products(id),
  origin text not null check (origin in ('practice_photo', 'licensed', 'generated', 'monogram')), licence_id text references image_licences(id),
  attribution text, hash text not null, width integer not null default 0, height integer not null default 0,
  -- storage path in the product-images bucket: <practice_id>/<asset_id>.jpg
  storage_path text check (storage_path is null or storage_path ~ '^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$'), thumb_path text,
  added_by text not null, added_at timestamptz not null, hidden_at timestamptz, hidden_reason text, updated_at timestamptz default now(),
  check (origin <> 'licensed' or (licence_id is not null and attribution is not null)));

-- A licensed image needs a licence that is active and not past its end date, and stays hidden once it is not.
create or replace function guard_image_asset() returns trigger language plpgsql security definer set search_path = public as $$
declare l image_licences%rowtype;
begin
  if new.origin = 'licensed' and new.hidden_at is null then
    select * into l from image_licences where id = new.licence_id and practice_id = new.practice_id;
    if not found or l.status <> 'active' or (l.expires_at is not null and l.expires_at < current_date) then
      raise exception 'This image licence is not active';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists image_assets_guard on image_assets;
create trigger image_assets_guard before insert or update on image_assets for each row execute function guard_image_asset();

-- The daily check (a scheduled job, not deployed here): expire ended licences and hide their images. Never deletes.
create or replace function expire_image_licences() returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  update image_licences set status = 'expired' where status = 'active' and expires_at is not null and expires_at < current_date;
  update image_assets a set hidden_at = now(), hidden_reason = 'Image licence ended'
    from image_licences l where a.licence_id = l.id and a.origin = 'licensed' and a.hidden_at is null and l.status in ('expired', 'withdrawn');
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function expire_image_licences() from public, anon, authenticated;

-- An owner approving a source starts the image licence offered with it.
create or replace function activate_offered_licence() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'approved' and old.status <> 'approved' and new.image_licence_id is not null then
    update image_licences set status = 'active' where id = new.image_licence_id and status = 'offered';
  end if;
  if new.status = 'withdrawn' and old.status <> 'withdrawn' and new.image_licence_id is not null then
    update image_licences set status = 'withdrawn' where id = new.image_licence_id and status in ('active', 'offered');
  end if;
  return new;
end $$;
drop trigger if exists data_sources_licence on data_sources;
create trigger data_sources_licence after update on data_sources for each row execute function activate_offered_licence();

-- Private bucket for product pictures, folder per practice.
insert into storage.buckets (id, name, public) values ('product-images', 'product-images', false) on conflict do nothing;
create policy "members read product images" on storage.objects for select
  using (bucket_id = 'product-images' and is_member((storage.foldername(name))[1]));
create policy "managers add product images" on storage.objects for insert
  with check (bucket_id = 'product-images' and has_role((storage.foldername(name))[1], array['manager', 'owner']::role[]));

-- ---------- dentists' usual products ----------
create table if not exists clinician_preferences (
  id text primary key, practice_id text not null references practices(id), user_id text not null, generic_id text not null references generic_items(id),
  product_id text not null references products(id), substitution text not null check (substitution in ('exact', 'listed', 'any_equivalent')),
  listed_product_ids text[], updated_at timestamptz default now(), unique (practice_id, user_id, generic_id));

-- ---------- merges: aliases keep the dropped id readable ----------
create table if not exists product_aliases (
  id text primary key, practice_id text not null references practices(id), drop_id text not null references products(id), keep_id text not null references products(id),
  merge_id text not null, at timestamptz not null, by text not null, undone_at timestamptz, undone_by text, moved jsonb not null default '{}',
  updated_at timestamptz default now(), check (drop_id <> keep_id));

create table if not exists mapping_templates (
  id text primary key, practice_id text not null references practices(id), supplier_id text, data_source_id text not null references data_sources(id),
  headers text[] not null, mapping jsonb not null, delimiter text not null check (delimiter in (',', E'\t', '|')), prices_in_pence boolean,
  saved_by text not null, saved_at timestamptz not null, updated_at timestamptz default now());

-- ---------- merge_products(keep, drop): one transaction, audited, ledger appended not rewritten ----------
create or replace function merge_products(p_keep text, p_drop text) returns text language plpgsql security definer set search_path = public as $$
declare
  k products%rowtype; d products%rowtype; me text := auth.uid()::text; mid text := gen_random_uuid()::text;
  lv record; nb text; moved jsonb := '{}';
begin
  if p_keep = p_drop then raise exception 'Choose two different products'; end if;
  select * into k from products where id = p_keep for update;
  select * into d from products where id = p_drop for update;
  if k.id is null or d.id is null then raise exception 'Product not found'; end if;
  if k.practice_id <> d.practice_id then raise exception 'Both products must be in the same practice'; end if;
  if not has_role(k.practice_id, array['manager', 'owner']::role[]) then raise exception 'Only a manager or owner can merge products'; end if;
  if d.merged_into is not null or coalesce(d.archived, false) then raise exception 'That product was already merged or archived'; end if;
  if k.merged_into is not null then raise exception 'Keep a product that is still live'; end if;

  -- offers, open requests, preferences and GTINs point at the kept product
  with u as (update supplier_items set product_id = p_keep where product_id = p_drop returning id)
    select moved || jsonb_build_object('supplier_items', coalesce(jsonb_agg(id), '[]')) into moved from u;
  with u as (update chairside_requests set product_id = p_keep where product_id = p_drop and status in ('requested', 'checking_room', 'to_cupboard') returning id)
    select moved || jsonb_build_object('chairside_requests', coalesce(jsonb_agg(id), '[]')) into moved from u;
  with u as (update clinician_preferences set product_id = p_keep where product_id = p_drop returning id)
    select moved || jsonb_build_object('clinician_preferences', coalesce(jsonb_agg(id), '[]')) into moved from u;
  update product_gtins set product_id = p_keep where product_id = p_drop;
  -- kit lines that name the dropped product
  update kit_templates set lines = (
      select jsonb_agg(case when l->>'productId' = p_drop then jsonb_set(l, '{productId}', to_jsonb(p_keep)) else l end) from jsonb_array_elements(lines) l),
    version = version + 1
  where practice_id = k.practice_id and lines @> jsonb_build_array(jsonb_build_object('productId', p_drop));

  -- stock: for each place and batch with stock, transfer it out of the dropped product and into the kept one,
  -- under a copy of the batch (same lot and expiry) for the kept product. Past movements are not touched.
  for lv in
    with m as (select * from movements where practice_id = k.practice_id and product_id = p_drop),
    last_count as (
      select distinct on (location_id, coalesce(batch_id, '')) location_id, batch_id, at, id, qty
      from m where type = 'count' order by location_id, coalesce(batch_id, ''), at desc, id desc),
    keys as (select distinct location_id, batch_id from m)
    select kk.location_id, kk.batch_id,
      coalesce(lc.qty, 0) + coalesce((select sum(x.qty) from m x where x.location_id = kk.location_id and coalesce(x.batch_id, '') = coalesce(kk.batch_id, '')
        and x.type <> 'count' and (lc.at is null or (x.at, x.id) > (lc.at, lc.id))), 0) as qty
    from keys kk left join last_count lc on lc.location_id = kk.location_id and coalesce(lc.batch_id, '') = coalesce(kk.batch_id, '')
  loop
    continue when lv.qty <= 0;
    nb := null;
    if lv.batch_id is not null then
      nb := lv.batch_id || ':m:' || p_keep;
      insert into batches (id, practice_id, product_id, lot, expiry, serial, udi, quarantined, quarantine_reason)
        select nb, practice_id, p_keep, lot, expiry, serial, udi, quarantined, quarantine_reason from batches where id = lv.batch_id
        on conflict (id) do nothing;
    end if;
    insert into movements (id, practice_id, location_id, product_id, batch_id, type, qty, group_id, user_id, at, note) values
      (gen_random_uuid()::text, k.practice_id, lv.location_id, p_drop, lv.batch_id, 'transfer_out', -lv.qty, 'merge:' || mid, me, now(), 'Merged into ' || k.name),
      (gen_random_uuid()::text, k.practice_id, lv.location_id, p_keep, nb, 'transfer_in', lv.qty, 'merge:' || mid, me, now(), 'Merged from ' || d.name);
  end loop;

  update products set merged_into = p_keep, archived = true where id = p_drop;
  insert into product_aliases (id, practice_id, drop_id, keep_id, merge_id, at, by, moved) values (gen_random_uuid()::text, k.practice_id, p_drop, p_keep, mid, now(), me, moved);
  insert into audit_log (id, practice_id, user_id, action, entity, entity_id, detail, at)
  values (gen_random_uuid()::text, k.practice_id, me, 'products_merged', 'product', p_drop, d.name || ' into ' || k.name, now());
  return mid;
end $$;
revoke all on function merge_products(text, text) from public, anon;
grant execute on function merge_products(text, text) to authenticated;

-- ---------- updated_at + RLS ----------
do $$ declare t text; begin
  foreach t in array array['attribute_schemas','manufacturers','generic_items','product_gtins','data_sources','catalogue_imports','match_suggestions',
    'image_licences','image_assets','clinician_preferences','product_aliases','mapping_templates'] loop
    execute format('drop trigger if exists %I_touch on %I', t, t);
    execute format('create trigger %I_touch before insert or update on %I for each row execute function touch()', t, t);
    execute format('alter table %I enable row level security', t);
    execute format('create policy "members read" on %I for select using (is_member(practice_id))', t);
  end loop;
end $$;

-- Catalogue structure: managers and owners write (as products in 0001).
do $$ declare t text; begin
  foreach t in array array['attribute_schemas','manufacturers','generic_items','product_gtins','catalogue_imports','match_suggestions','image_assets','mapping_templates'] loop
    execute format('create policy "managers write" on %I for insert with check (has_role(practice_id, array[''manager'',''owner'']::role[]))', t);
    execute format('create policy "managers change" on %I for update using (has_role(practice_id, array[''manager'',''owner'']::role[])) with check (has_role(practice_id, array[''manager'',''owner'']::role[]))', t);
  end loop;
end $$;

-- Data sources and licences: managers record them; the guard trigger lets only owners approve.
create policy "managers record" on data_sources for insert with check (has_role(practice_id, array['manager', 'owner']::role[]) and created_by = auth.uid()::text);
create policy "managers and owners change" on data_sources for update
  using (has_role(practice_id, array['manager', 'owner']::role[])) with check (has_role(practice_id, array['manager', 'owner']::role[]));
create policy "managers record" on image_licences for insert with check (has_role(practice_id, array['manager', 'owner']::role[]));
create policy "owners change" on image_licences for update using (has_role(practice_id, array['owner']::role[])) with check (has_role(practice_id, array['owner']::role[]));

-- Usual products: each dentist their own.
create policy "dentists set their own" on clinician_preferences for insert
  with check (has_role(practice_id, array['dentist', 'associate', 'owner']::role[]) and user_id = auth.uid()::text);
create policy "dentists change their own" on clinician_preferences for update
  using (user_id = auth.uid()::text) with check (user_id = auth.uid()::text and has_role(practice_id, array['dentist', 'associate', 'owner']::role[]));

-- Aliases are written only by merge_products(); managers may mark one undone.
create policy "managers mark undone" on product_aliases for update
  using (has_role(practice_id, array['manager', 'owner']::role[])) with check (has_role(practice_id, array['manager', 'owner']::role[]));
