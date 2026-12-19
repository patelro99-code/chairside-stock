-- Chairside Stock v8, part 1 of 2: scoped supplier staff roles.
-- On its own, with nothing else in the file, because Postgres will not let a new enum value be used in the
-- transaction that adds it, and the Supabase CLI runs each migration file in one transaction. (0003 made that
-- mistake with 'finance'; see docs/cutover-checklist.md.) 0009 uses these values.
alter type supplier_role add value if not exists 'order_desk';
alter type supplier_role add value if not exists 'dispatch';
alter type supplier_role add value if not exists 'billing';
