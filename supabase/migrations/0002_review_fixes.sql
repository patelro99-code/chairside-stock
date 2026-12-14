-- Fixes from the Gemini security review (13 Dec 2026).

-- 1. Keep when the server received each movement next to when it happened on the device.
--    Levels are still derived from the device time (that is when the stock really moved),
--    but a large gap between the two flags a device with a wrong clock.
alter table movements add column if not exists received_at timestamptz not null default now();
create index if not exists movements_clock_skew on movements (practice_id)
  where abs(extract(epoch from (received_at - at))) > 86400;

-- 2. A quarantined batch cannot be used or placed (moving it to a quarantine bin is still allowed), even by a direct API call.
create or replace function batch_is_quarantined(p_practice text, p_batch text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from batches b where b.id = p_batch and b.practice_id = p_practice and b.quarantined)
$$;
create or replace function guard_quarantined_movement() returns trigger language plpgsql as $$
begin
  if new.batch_id is not null and new.type::text = 'use'
     and batch_is_quarantined(new.practice_id, new.batch_id) then
    raise exception 'Batch % is quarantined', new.batch_id;
  end if;
  return new;
end $$;
create or replace function guard_quarantined_implant() returns trigger language plpgsql as $$
begin
  if batch_is_quarantined(new.practice_id, new.batch_id) then
    raise exception 'Batch % is quarantined', new.batch_id;
  end if;
  return new;
end $$;
create trigger movements_quarantine_guard before insert on movements
  for each row execute function guard_quarantined_movement();
create trigger implants_quarantine_guard before insert on implant_records
  for each row execute function guard_quarantined_implant();

-- 3. Once approved, an order's lines and suppliers cannot change.
create or replace function lock_approved_order() returns trigger language plpgsql as $$
begin
  if old.status in ('approved', 'placed') and
     (new.lines is distinct from old.lines or new.ticked_supplier_ids is distinct from old.ticked_supplier_ids) then
    raise exception 'An approved order cannot be edited; reject it and raise a new one';
  end if;
  if old.status = 'placed' and new.status <> 'placed' then
    raise exception 'A placed order cannot be reopened';
  end if;
  return new;
end $$;
create trigger orders_lock before update on orders for each row execute function lock_approved_order();
