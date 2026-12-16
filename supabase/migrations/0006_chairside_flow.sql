-- v5: the chairside flow. Usage modes, appointments with a status, kits as practice data, end checks, weekly shelf
-- checks, kit suggestions, and a server-side "mark done" that deducts a kit exactly once.
--
-- Not applied to any Supabase project (no project is created or migrated by this change). Tested against PGlite with
-- 0001-0005 applied first (src/test/db/chairside-flow.test.ts).
--
-- No enum value is added and used in the same file (0003's problem): every new set of values here is a text column
-- with a check constraint. There is no table for tray photos, by design (A10): only the outcome of a tray check is
-- kept, in appointment_logs.

-- ---------- columns on existing tables ----------
alter table products add column if not exists usage_mode text check (usage_mode in ('top_up', 'kit', 'traceable', 'instrument'));
alter table products add column if not exists image text check (image is null or image ~ '^/[A-Za-z0-9/_.-]+$');
alter table locations add column if not exists top_up boolean not null default false;
alter table movements add column if not exists source text check (source in ('scan', 'kit', 'end_check', 'shelf_check', 'tray_confirmed', 'restock'));
alter table movements add column if not exists appointment_id text;
create index if not exists movements_appointment on movements (appointment_id) where appointment_id is not null;

-- ---------- appointments ----------
-- No patient name, date of birth or NHS number: a treatment, a time, a surgery and a clinician only.
create table if not exists appointments (
  id text primary key, practice_id text not null references practices(id), site_id text not null references locations(id),
  date date not null, time text check (time is null or time ~ '^[0-2][0-9]:[0-5][0-9]$'), room_id text references locations(id),
  treatment text not null, discipline text check (discipline in ('restorative', 'endodontic', 'prosthodontic', 'periodontal', 'oral_surgery')),
  clinician_id text, status text not null default 'booked' check (status in ('booked', 'in_chair', 'done', 'cancelled', 'no_show')),
  done_at timestamptz, done_by text, version integer not null default 1, updated_at timestamptz default now());
create index if not exists appointments_day on appointments (practice_id, site_id, date);

-- The appointment state machine, mirrored from APPOINTMENT_FLOW in src/lib/machine.ts (a test compares the two).
-- done -> booked is the manager's 24-hour "undo done" (the device checks the 24 hours and reverses the movements).
create or replace function appointment_transition_ok(f text, t text) returns boolean language sql immutable set search_path = public as $$
  select (f, t) in (('booked','in_chair'),('booked','done'),('booked','cancelled'),('booked','no_show'),('in_chair','done'),('done','booked'))
$$;

create or replace function guard_appointment() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.status not in ('booked', 'cancelled') then raise exception 'New appointments start as booked'; end if;
    return new;
  end if;
  if new.version <= old.version then raise exception 'Stale write: this appointment was changed on another device'; end if;
  if new.status is distinct from old.status and not appointment_transition_ok(old.status, new.status) then
    raise exception 'An appointment cannot go from % to %', old.status, new.status;
  end if;
  if new.status is distinct from old.status and old.status = 'done' and not has_role(new.practice_id, array['manager','owner']::role[]) then
    raise exception 'Only a practice manager can undo Done';
  end if;
  -- Done only through mark_appointment_done(), which deducts the kit in the same transaction.
  if new.status = 'done' and old.status <> 'done' and coalesce(current_setting('chairside.marking_done', true), '') <> 'on' then
    raise exception 'Use mark_appointment_done() to mark an appointment done';
  end if;
  if new.practice_id is distinct from old.practice_id then raise exception 'An appointment keeps its practice'; end if;
  return new;
end $$;
drop trigger if exists appointments_guard on appointments;
create trigger appointments_guard before insert or update on appointments for each row execute function guard_appointment();

-- ---------- kits as practice data ----------
create table if not exists kit_templates (
  id text primary key, practice_id text not null references practices(id), treatment text not null,
  discipline text not null check (discipline in ('restorative', 'endodontic', 'prosthodontic', 'periodontal', 'oral_surgery')),
  -- [{ "match": "paper point cell", "perCase": 2, "mode": "deduct" | "scan" | "check", "label"?: text, "category"?: text }]
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  edited_by text, edited_at timestamptz, version integer not null default 1, updated_at timestamptz default now(),
  unique (practice_id, treatment));

-- A person's edit records who and when (A11: an edited kit stays as the person left it).
create or replace function guard_kit_template() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.version <= old.version then raise exception 'Stale write: this kit was changed on another device'; end if;
    if new.lines is distinct from old.lines then
      new.edited_by := coalesce(auth.uid()::text, new.edited_by);
      new.edited_at := now();
    end if;
  end if;
  return new;
end $$;
drop trigger if exists kit_templates_guard on kit_templates;
create trigger kit_templates_guard before update on kit_templates for each row execute function guard_kit_template();

-- ---------- end checks and tray-check outcomes (no photos) ----------
create table if not exists appointment_logs (
  id text primary key, practice_id text not null references practices(id), appointment_id text not null references appointments(id),
  site_id text not null, treatment text not null, discipline text, kind text not null check (kind in ('end_check', 'tray_check')),
  at timestamptz not null, by text not null, seconds integer check (seconds is null or seconds >= 0), taps integer check (taps is null or taps >= 0),
  outcome text check (outcome in ('no_changes', 'changes', 'agreed', 'disagreed', 'nothing', 'retake', 'off')),
  deltas jsonb, traceable jsonb, suggested_treatment text, confidence numeric check (confidence is null or (confidence >= 0 and confidence <= 1)),
  chosen_treatment text, seen text[], undone_at timestamptz, updated_at timestamptz default now());
create index if not exists appointment_logs_appt on appointment_logs (appointment_id);

-- ---------- weekly shelf checks ----------
create table if not exists shelf_checks (
  id text primary key, practice_id text not null references practices(id), location_id text not null references locations(id), site_id text not null,
  at timestamptz not null, by text not null, method text not null check (method in ('photo', 'count')), lines integer not null check (lines >= 0),
  changed integer not null check (changed >= 0), seconds integer check (seconds is null or seconds >= 0), group_id text not null, updated_at timestamptz default now());

-- ---------- kit suggestions (never applied by themselves) ----------
create table if not exists kit_suggestions (
  id text primary key, practice_id text not null references practices(id), kit_template_id text, treatment text not null,
  kind text not null check (kind in ('per_case', 'drift', 'review')), match text not null, product_id text, current numeric not null,
  suggested numeric, cases integer, reason text not null, status text not null default 'open' check (status in ('open', 'accepted', 'changed', 'dismissed')),
  site_id text, created_at timestamptz not null, decided_by text, decided_at timestamptz, updated_at timestamptz default now());

-- ---------- mark done: the kit comes off stock once, in one transaction ----------
-- Pure SQL version of planDeduction (src/lib/backflush.ts): kit items only (A9), the appointment's surgery first, then
-- the site's store, first-expiry-first, never expired, recalled or quarantined lots, never below zero. A second call
-- is refused, so a retry can never deduct twice; kit movement ids are the same deterministic ids the device uses.
create or replace function mark_appointment_done(appointment_id text, version integer)
returns setof movements language plpgsql security definer set search_path = public as $$
declare
  a appointments%rowtype;
  k kit_templates%rowtype;
  line jsonb;
  need integer;
  lot record;
  take integer;
  mid text;
  me text := auth.uid()::text;
begin
  select * into a from appointments where id = mark_appointment_done.appointment_id for update;
  if not found then raise exception 'Appointment not found'; end if;
  if not has_role(a.practice_id, array['nurse','dentist','associate','manager','owner']::role[]) then
    raise exception 'Only practice staff can mark an appointment done';
  end if;
  if a.status = 'done' then raise exception 'This appointment is already done'; end if;
  if a.version <> mark_appointment_done.version then raise exception 'Stale write: this appointment was changed on another device'; end if;
  if not appointment_transition_ok(a.status, 'done') then raise exception 'An appointment cannot go from % to done', a.status; end if;

  select * into k from kit_templates where practice_id = a.practice_id and treatment = a.treatment;
  if found then
    for line in select * from jsonb_array_elements(k.lines) loop
      continue when coalesce(line->>'mode', 'deduct') <> 'deduct';
      need := coalesce((line->>'perCase')::integer, 0);
      continue when need <= 0;
      for lot in
        with recursive room(id) as (
          select a.room_id where a.room_id is not null
          union select l.id from locations l join room r on l.parent_id = r.id),
        site(id) as (
          select a.site_id union select l.id from locations l join site s on l.parent_id = s.id),
        store(id) as (
          select l.id from locations l where l.store and l.id in (select id from site)
          union select l.id from locations l join store s on l.parent_id = s.id),
        places as (
          select r.id, 1 as rank from room r
          union all select s.id, 2 from store s where s.id not in (select id from room)),
        items as (
          select p.id from products p
          where p.practice_id = a.practice_id and not coalesce(p.archived, false) and coalesce(p.usage_mode, 'kit') = 'kit'
            and p.category not in ('implant', 'component', 'biomaterial', 'emergency_drug', 'instrument')
            and (p.category <> 'medicine' or p.usage_mode = 'kit')
            and position(lower(line->>'match') in lower(p.name)) > 0),
        m as (
          select mv.* from movements mv join places pl on pl.id = mv.location_id
          where mv.practice_id = a.practice_id and mv.product_id in (select id from items)),
        last_count as (
          select distinct on (location_id, product_id, coalesce(batch_id, '')) location_id, product_id, batch_id, at, id, qty
          from m where type = 'count' order by location_id, product_id, coalesce(batch_id, ''), at desc, id desc),
        keys as (select distinct location_id, product_id, batch_id from m),
        lv as (
          select kk.location_id, kk.product_id, kk.batch_id,
            coalesce(lc.qty, 0) + coalesce((select sum(x.qty) from m x where x.location_id = kk.location_id and x.product_id = kk.product_id
              and coalesce(x.batch_id, '') = coalesce(kk.batch_id, '') and x.type <> 'count' and (lc.at is null or (x.at, x.id) > (lc.at, lc.id))), 0) as qty
          from keys kk left join last_count lc on lc.location_id = kk.location_id and lc.product_id = kk.product_id and coalesce(lc.batch_id, '') = coalesce(kk.batch_id, ''))
        select lv.*, pl.rank, b.expiry from lv join places pl on pl.id = lv.location_id left join batches b on b.id = lv.batch_id
        where lv.qty > 0 and (b.id is null or (not b.quarantined and not coalesce(b.recalled, false) and (b.expiry is null or b.expiry >= current_date)))
        order by pl.rank, b.expiry nulls last, lv.location_id, lv.product_id
      loop
        exit when need <= 0;
        take := least(need, lot.qty);
        mid := 'kit:' || a.id || ':' || lot.product_id || ':' || lot.location_id || ':' || coalesce(lot.batch_id, '');
        insert into movements (id, practice_id, location_id, product_id, batch_id, type, qty, group_id, user_id, at, note, source, appointment_id)
        values (mid, a.practice_id, lot.location_id, lot.product_id, lot.batch_id, 'use', -take, 'kit:' || a.id, me, now(), 'Kit: ' || a.treatment, 'kit', a.id)
        on conflict (id) do update set qty = movements.qty - take;
        need := need - take;
      end loop;
    end loop;
  end if;

  perform set_config('chairside.marking_done', 'on', true);
  update appointments set status = 'done', done_at = now(), done_by = me, version = appointments.version + 1 where id = a.id;
  perform set_config('chairside.marking_done', '', true);
  insert into audit_log (id, practice_id, user_id, action, entity, entity_id, detail, at)
  values (gen_random_uuid()::text, a.practice_id, me, 'appointment_done', 'appointment', a.id, a.treatment, now());
  return query select * from movements where movements.appointment_id = a.id and movements.source = 'kit' and movements.group_id = 'kit:' || a.id;
end $$;
revoke all on function mark_appointment_done(text, integer) from public, anon;
grant execute on function mark_appointment_done(text, integer) to authenticated;

-- ---------- updated_at + RLS ----------
do $$ declare t text; begin
  foreach t in array array['appointments','kit_templates','appointment_logs','shelf_checks','kit_suggestions'] loop
    execute format('drop trigger if exists %I_touch on %I', t, t);
    execute format('create trigger %I_touch before insert or update on %I for each row execute function touch()', t, t);
    execute format('alter table %I enable row level security', t);
  end loop;
end $$;

-- Appointments: practice members only. Installers and supplier users are not members, so they see none.
create policy "members read" on appointments for select using (is_member(practice_id));
create policy "members book" on appointments for insert with check (is_member(practice_id));
create policy "members update" on appointments for update using (is_member(practice_id)) with check (is_member(practice_id));

-- Kits: everyone in the practice reads them; dentists, managers and owners change them. Nurses use kits, they don't edit them.
create policy "members read" on kit_templates for select using (is_member(practice_id));
create policy "clinicians and managers edit" on kit_templates for insert with check (has_role(practice_id, array['dentist','manager','owner']::role[]));
create policy "clinicians and managers change" on kit_templates for update
  using (has_role(practice_id, array['dentist','manager','owner']::role[])) with check (has_role(practice_id, array['dentist','manager','owner']::role[]));

create policy "members read" on appointment_logs for select using (is_member(practice_id));
create policy "members log" on appointment_logs for insert with check (is_member(practice_id) and by = auth.uid()::text);
create policy "managers mark undone" on appointment_logs for update
  using (has_role(practice_id, array['manager','owner']::role[])) with check (has_role(practice_id, array['manager','owner']::role[]));

create policy "members read" on shelf_checks for select using (is_member(practice_id));
create policy "members check" on shelf_checks for insert with check (is_member(practice_id) and by = auth.uid()::text);

create policy "managers read" on kit_suggestions for select using (has_role(practice_id, array['dentist','manager','owner']::role[]));
create policy "members suggest" on kit_suggestions for insert with check (is_member(practice_id));
create policy "clinicians and managers decide" on kit_suggestions for update
  using (has_role(practice_id, array['dentist','manager','owner']::role[])) with check (has_role(practice_id, array['dentist','manager','owner']::role[]));
