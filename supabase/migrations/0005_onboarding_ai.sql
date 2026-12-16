-- Chairside Stock v4: onboarding and learning stock.
-- Start modes, levels with a source, install day (Chairside Stock's own installers under a time-limited grant),
-- shelf photos, photo-check results, the practice's reference library, level suggestions and photo-check metering.
--
-- Installers are a third kind of user. Like supplier users (0004) they are never practice members, so every
-- 0001-0004 policy (all built on is_member / has_role) gives them nothing: no prices, orders, invoices, payments,
-- chairside requests, implant records or audit reads. The policies below open only what an install needs, and
-- every one of them goes through installer_can(practice, site, scope), which checks for an active, unrevoked grant
-- that names this installer, the site and the scope.
--
-- Not applied yet: the pilot runs in demo mode. Apply after 0001-0004 to a UK-region project.
-- Migration runners apply each file in one transaction, so the new enum value 'drawer' is added here and NOT used
-- anywhere else in this file (Postgres refuses "unsafe use of new value" in the same transaction; 0003 trips on that).

-- ---------- types ----------
alter type location_kind add value if not exists 'drawer';

-- ---------- levels remember who set them (A4: a person-set level stays until a person accepts a change) ----------
alter table stock_level_rules
  add column if not exists source text not null default 'default' check (source in ('installer', 'practice', 'suggested', 'default')),
  add column if not exists set_by text,
  add column if not exists set_at timestamptz;

-- New items an installer adds during an install stay drafts until the practice checks them.
alter table products add column if not exists draft boolean not null default false;

-- Installers write their own audit entries.
alter table audit_log drop constraint if exists audit_log_actor_kind_check;
alter table audit_log add constraint audit_log_actor_kind_check check (actor_kind in ('practice', 'supplier', 'installer'));

-- ---------- how the practice chose to start ----------
create table practice_setup (
  id text primary key, practice_id text not null unique references practices(id),
  mode text not null check (mode in ('as_you_go', 'self', 'assisted')),
  levels_at_start text not null check (levels_at_start in ('defaults', 'set_now', 'learn')),
  status text not null default 'not_started' check (status in ('not_started', 'in_progress', 'live')),
  started_at timestamptz, live_at timestamptz, updated_by text, updated_at timestamptz default now());

-- ---------- installers and their grants ----------
-- Rows are created by us (service role); nobody can sign themselves up as an installer.
create table installer_users (
  id text primary key, user_id uuid not null unique references auth.users(id) on delete cascade,
  name text not null, demo boolean not null default false, active boolean not null default true,
  created_at timestamptz not null default now(), updated_at timestamptz default now());

create table install_grants (
  id text primary key, practice_id text not null references practices(id),
  site_ids text[] not null check (cardinality(site_ids) > 0),
  installer_ids text[] not null check (cardinality(installer_ids) > 0),
  scopes text[] not null check (cardinality(scopes) > 0 and scopes <@ array['locations', 'capture', 'opening_counts', 'levels']),
  granted_by text not null, starts_at timestamptz not null, expires_at timestamptz not null,
  revoked_at timestamptz, revoked_by text, updated_at timestamptz default now(),
  check (expires_at > starts_at),
  -- an install grant is for a visit, not a standing account: at most 14 days
  check (expires_at <= starts_at + interval '14 days'));
create index on install_grants (practice_id);

create or replace function installer_id() returns text language sql stable security definer set search_path = public as
$$ select id from installer_users where user_id = auth.uid() and active $$;

-- The site a location sits in (the location itself if it is a site). Walks up parent_id.
create or replace function site_of(p_location text) returns text language sql stable security definer set search_path = public as $$
  with recursive up as (
    select id, parent_id, kind::text as kind, 0 as depth from locations where id = p_location
    union all
    select l.id, l.parent_id, l.kind::text, up.depth + 1 from locations l join up on l.id = up.parent_id where up.depth < 10)
  select id from up where kind = 'site' limit 1
$$;

-- Mirrors grantActive() in src/lib/repo.ts. p_site null = any site in the grant; p_scope null = any scope.
create or replace function installer_can(p_practice text, p_site text, p_scope text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from install_grants g
    where g.practice_id = p_practice and installer_id() = any(g.installer_ids)
      and (p_site is null or p_site = any(g.site_ids))
      and (p_scope is null or p_scope = any(g.scopes))
      and g.revoked_at is null and g.starts_at <= now() and now() < g.expires_at)
$$;

-- ---------- install sessions ----------
create table install_sessions (
  id text primary key, practice_id text not null references practices(id), site_id text not null references locations(id),
  mode text not null check (mode in ('assisted', 'self')),
  status text not null default 'planned' check (status in ('planned', 'capturing', 'reviewing', 'complete')),
  assignments jsonb not null default '{}', locks jsonb not null default '{}', checklist jsonb not null default '{}',
  labels text[] not null default '{}', grant_id text references install_grants(id),
  created_by text not null, created_at timestamptz not null, started_at timestamptz, completed_at timestamptz,
  version integer not null default 1, updated_at timestamptz default now());
create index on install_sessions (practice_id, site_id);

-- The install state machine, mirrored from INSTALL_FLOW in src/lib/machine.ts (a test compares the two).
create or replace function install_transition_ok(f text, t text) returns boolean language sql immutable set search_path = public as $$
  select (f, t) in (('planned','capturing'),('capturing','reviewing'),('reviewing','capturing'),('reviewing','complete'))
$$;

create or replace function guard_install_session() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.status <> 'planned' then raise exception 'New installs start as planned'; end if;
    return new;
  end if;
  if new.version <= old.version then raise exception 'Stale write: this install was changed on another device'; end if;
  if new.status is distinct from old.status and not install_transition_ok(old.status, new.status) then
    raise exception 'An install cannot go from % to %', old.status, new.status;
  end if;
  if new.practice_id is distinct from old.practice_id or new.site_id is distinct from old.site_id or new.grant_id is distinct from old.grant_id
     or new.created_by is distinct from old.created_by then
    raise exception 'An install keeps its practice, site and grant';
  end if;
  if old.status = 'complete' then raise exception 'This install is finished'; end if;
  return new;
end $$;
create trigger install_sessions_guard before insert or update on install_sessions for each row execute function guard_install_session();

-- ---------- photos, photo-check results, references ----------
create table capture_photos (
  id text primary key, practice_id text not null references practices(id), site_id text not null references locations(id),
  location_id text not null references locations(id), session_id text references install_sessions(id),
  kind text not null check (kind in ('overview', 'shelf')), width integer, height integer, bytes integer,
  quality text not null check (quality in ('ok', 'blurry', 'dark', 'partial')),
  personal_data_suspected boolean not null default false,
  status text not null check (status in ('queued', 'uploaded', 'analysed', 'excluded')),
  -- <practice_id>/<session_id>/<id>.jpg in the install-photos bucket
  storage_path text check (storage_path is null or storage_path like practice_id || '/%'),
  taken_by text not null, taken_at timestamptz not null,
  -- A6: shelf photos are deleted after 90 days
  delete_after timestamptz not null check (delete_after <= taken_at + interval '90 days'),
  updated_at timestamptz default now(),
  -- A6: a photo that may show a person or patient paperwork is never stored
  check (not personal_data_suspected or storage_path is null));
create index on capture_photos (practice_id, session_id);
create index on capture_photos (delete_after);

create table detections (
  id text primary key, practice_id text not null references practices(id), photo_id text not null references capture_photos(id) on delete cascade,
  session_id text references install_sessions(id), location_id text not null references locations(id),
  product_id text references products(id), suggested_name text not null, brand text, ref text,
  packs_visible integer not null check (packs_visible >= 0), units_estimate integer not null check (units_estimate >= 0),
  units_are_estimate boolean not null default false, confidence real not null check (confidence between 0 and 1),
  box jsonb, lot text, expiry date,
  status text not null default 'draft' check (status in ('draft', 'confirmed', 'rejected')),
  confirmed_product_id text references products(id), confirmed_qty integer check (confirmed_qty is null or confirmed_qty >= 0),
  confirmed_by text, confirmed_at timestamptz, updated_at timestamptz default now(),
  -- A1: a detection becomes stock only when a person confirms it
  check (status <> 'confirmed' or (confirmed_by is not null and confirmed_at is not null and confirmed_product_id is not null and confirmed_qty is not null)));
create index on detections (practice_id, photo_id);

create table product_references (
  id text primary key, practice_id text not null references practices(id), product_id text not null references products(id),
  blob_path text check (blob_path is null or blob_path like practice_id || '/%'),
  embedding real[] not null, hash text not null, source_photo_id text,
  created_by text not null, created_at timestamptz not null, updated_at timestamptz default now(),
  unique (practice_id, hash));
create index on product_references (practice_id, product_id);

-- ---------- level suggestions ----------
create table level_suggestions (
  id text primary key, practice_id text not null references practices(id), site_id text not null references locations(id),
  product_id text not null references products(id), origin text not null check (origin in ('forecast', 'prompt')),
  current_min integer, current_max integer, min integer not null check (min >= 0), max integer not null, reason text not null,
  status text not null check (status in ('open', 'accepted', 'changed', 'dismissed', 'auto_applied', 'undone', 'skipped', 'set')),
  created_at timestamptz not null, decided_by text, decided_at timestamptz, rule_id text, previous jsonb,
  updated_at timestamptz default now(), check (max >= min));
create index on level_suggestions (practice_id, site_id, product_id);
-- one open suggestion per product and site
create unique index level_suggestions_one_open on level_suggestions (practice_id, site_id, product_id) where status = 'open';

-- A1: the only automatic change is the practice's "change small amounts automatically", and never for these.
create or replace function guard_level_suggestion() returns trigger language plpgsql security definer set search_path = public as $$
declare cat text;
begin
  if new.status = 'auto_applied' and (tg_op = 'INSERT' or old.status is distinct from 'auto_applied') then
    select category into cat from products where id = new.product_id;
    if cat in ('emergency_drug', 'emergency_kit', 'implant', 'component', 'biomaterial', 'medicine') then
      raise exception 'Levels for % are never changed automatically', cat;
    end if;
  end if;
  return new;
end $$;
create trigger level_suggestions_guard before insert or update on level_suggestions for each row execute function guard_level_suggestion();

-- ---------- photo-check metering (A7) ----------
-- Append-only: one row per call or refused call. The monthly cap is checked against this table by the server
-- function before any paid call (see api/vision.ts); the client check alone is not enough once a provider is on.
create table vision_usage (
  id text primary key, practice_id text not null references practices(id), month text not null check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  photos integer not null check (photos >= 0), cost_units integer not null check (cost_units >= 0), provider text not null,
  outcome text not null check (outcome in ('ok', 'invalid', 'error', 'refused_cap', 'off')),
  at timestamptz not null, by text not null, updated_at timestamptz default now());
create index on vision_usage (practice_id, month);

-- ---------- updated_at + RLS ----------
do $$ declare t text; begin
  foreach t in array array['practice_setup','installer_users','install_grants','install_sessions','capture_photos','detections',
                           'product_references','level_suggestions','vision_usage'] loop
    execute format('create trigger %I_touch before insert or update on %I for each row execute function touch()', t, t);
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- ---------- practice side ----------
create policy "members read" on practice_setup for select using (is_member(practice_id));
create policy "managers write" on practice_setup for all
  using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));

-- Granting install access is an owner or manager decision (manage_users in src/lib/permissions.ts).
create policy "managers manage grants" on install_grants for all
  using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));
create policy "members read installers named in grants" on installer_users for select using (exists (
  select 1 from install_grants g where installer_users.id = any(g.installer_ids) and has_role(g.practice_id, array['manager','owner']::role[])));

create policy "members read" on install_sessions for select using (is_member(practice_id));
create policy "managers plan" on install_sessions for insert with check (has_role(practice_id, array['manager','owner']::role[]));
create policy "members update" on install_sessions for update using (is_member(practice_id)) with check (is_member(practice_id));

create policy "members read" on capture_photos for select using (is_member(practice_id));
create policy "members write" on capture_photos for insert with check (is_member(practice_id));
create policy "members update" on capture_photos for update using (is_member(practice_id)) with check (is_member(practice_id));
create policy "managers delete" on capture_photos for delete using (has_role(practice_id, array['manager','owner']::role[]));

create policy "members read" on detections for select using (is_member(practice_id));
create policy "members write" on detections for insert with check (is_member(practice_id));
create policy "members update" on detections for update using (is_member(practice_id)) with check (is_member(practice_id));

create policy "members read" on product_references for select using (is_member(practice_id));
create policy "members write" on product_references for insert with check (is_member(practice_id));
create policy "managers delete" on product_references for delete using (has_role(practice_id, array['manager','owner']::role[]));

create policy "members read" on level_suggestions for select using (is_member(practice_id));
create policy "members write" on level_suggestions for insert with check (is_member(practice_id));
create policy "members update" on level_suggestions for update using (is_member(practice_id)) with check (is_member(practice_id));

-- usage is shown to managers (A7); any member's photo check appends a row
create policy "managers read" on vision_usage for select using (has_role(practice_id, array['manager','owner']::role[]));
create policy "members append" on vision_usage for insert with check (is_member(practice_id));

-- ---------- installer side: every policy needs an active grant for the site and scope ----------
create policy "installer reads self" on installer_users for select using (user_id = auth.uid());
create policy "installer reads own grants" on install_grants for select using (installer_id() = any(installer_ids));

create policy "installer reads practice" on practices for select using (installer_can(id, null, null));
create policy "installer reads granted sites" on locations for select using (installer_can(practice_id, site_of(id), null));
-- rooms, cupboards, shelves and drawers inside a granted site; never sites or the practice itself
create policy "installer adds places" on locations for insert
  with check (kind::text in ('room', 'cupboard', 'shelf', 'drawer') and parent_id is not null
              and installer_can(practice_id, site_of(parent_id), 'locations'));
create policy "installer edits places" on locations for update
  using (kind::text in ('room', 'cupboard', 'shelf', 'drawer') and installer_can(practice_id, site_of(id), 'locations'))
  with check (kind::text in ('room', 'cupboard', 'shelf', 'drawer') and installer_can(practice_id, site_of(parent_id), 'locations'));

-- the catalogue (names, units, pack sizes) but not prices: supplier_items stays closed
create policy "installer reads catalogue" on products for select using (installer_can(practice_id, null, null));
create policy "installer adds draft items" on products for insert with check (draft and installer_can(practice_id, null, 'opening_counts'));
create policy "installer reads batches" on batches for select using (installer_can(practice_id, null, 'opening_counts'));
create policy "installer records lots" on batches for insert with check (installer_can(practice_id, null, 'opening_counts'));
create policy "installer quarantines" on batches for update
  using (installer_can(practice_id, null, 'opening_counts')) with check (installer_can(practice_id, null, 'opening_counts'));

-- opening counts only: an installer never records use, receipts, transfers or waste
create policy "installer reads counts" on movements for select using (installer_can(practice_id, site_of(location_id), null));
create policy "installer counts" on movements for insert
  with check (type = 'count' and user_id = installer_id() and installer_can(practice_id, site_of(location_id), 'opening_counts'));

create policy "installer reads levels" on stock_level_rules for select using (installer_can(practice_id, site_of(location_id), null));
create policy "installer sets levels" on stock_level_rules for insert
  with check (source = 'installer' and installer_can(practice_id, site_of(location_id), 'levels'));
create policy "installer changes levels" on stock_level_rules for update
  using (installer_can(practice_id, site_of(location_id), 'levels'))
  with check (source = 'installer' and installer_can(practice_id, site_of(location_id), 'levels'));

create policy "installer reads session" on install_sessions for select using (installer_can(practice_id, site_id, null));
create policy "installer works session" on install_sessions for update
  using (installer_can(practice_id, site_id, null)) with check (installer_can(practice_id, site_id, null));

create policy "installer reads photos" on capture_photos for select using (installer_can(practice_id, site_id, 'capture'));
create policy "installer takes photos" on capture_photos for insert
  with check (taken_by = installer_id() and site_of(location_id) = site_id and installer_can(practice_id, site_id, 'capture'));
create policy "installer updates photos" on capture_photos for update
  using (installer_can(practice_id, site_id, 'capture')) with check (installer_can(practice_id, site_id, 'capture'));

create policy "installer reads detections" on detections for select
  using (installer_can(practice_id, site_of(location_id), 'capture') or installer_can(practice_id, site_of(location_id), 'opening_counts'));
create policy "installer adds detections" on detections for insert with check (installer_can(practice_id, site_of(location_id), 'capture'));
create policy "installer confirms detections" on detections for update
  using (installer_can(practice_id, site_of(location_id), 'opening_counts'))
  with check (installer_can(practice_id, site_of(location_id), 'opening_counts'));

create policy "installer reads references" on product_references for select using (installer_can(practice_id, null, 'capture'));
create policy "installer adds references" on product_references for insert with check (created_by = installer_id() and installer_can(practice_id, null, 'capture'));

create policy "installer meters" on vision_usage for insert with check (by = installer_id() and installer_can(practice_id, null, 'capture'));

-- installers append their own audit entries and read none
create policy "installer appends audit" on audit_log for insert
  with check (actor_kind = 'installer' and user_id = installer_id() and installer_can(practice_id, null, null));

-- ---------- install photos: private bucket, folder per practice ----------
insert into storage.buckets (id, name, public) values ('install-photos', 'install-photos', false) on conflict do nothing;

-- <practice_id>/<session_id>/<photo_id>.jpg: an installer reaches only sessions at sites in an active grant.
create or replace function install_photo_ok(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from install_sessions s
    where s.practice_id = (storage.foldername(p_name))[1] and s.id = (storage.foldername(p_name))[2]
      and installer_can(s.practice_id, s.site_id, 'capture'))
$$;

create policy "members install photos" on storage.objects for all
  using (bucket_id = 'install-photos' and is_member((storage.foldername(name))[1]))
  with check (bucket_id = 'install-photos' and is_member((storage.foldername(name))[1]));
create policy "installer install photos read" on storage.objects for select
  using (bucket_id = 'install-photos' and install_photo_ok(name));
create policy "installer install photos upload" on storage.objects for insert
  with check (bucket_id = 'install-photos' and install_photo_ok(name));

-- ---------- who may call what ----------
do $$ declare f text; begin
  foreach f in array array['installer_id()', 'site_of(text)', 'installer_can(text, text, text)', 'install_photo_ok(text)'] loop
    execute format('revoke all on function %s from public', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

-- ---------- 90-day photo retention (A6, DPIA) ----------
-- NOT deployed. Written here so it is reviewed with the schema; schedule it when the cloud goes live
-- (pg_cron is available on Supabase but must be enabled per project). Deleting the storage object must go
-- through the Storage API (a server function with the service role), not a SQL delete on storage.objects.
--
--   create or replace function expire_install_photos() returns integer language plpgsql security definer set search_path = public as $$
--   declare n integer;
--   begin
--     -- the server function reads this list, deletes each object from the install-photos bucket, then calls this
--     with gone as (delete from capture_photos where delete_after < now() returning id) select count(*) into n from gone;
--     return n;
--   end $$;
--   select cron.schedule('expire-install-photos', '15 3 * * *', $$ select expire_install_photos() $$);
