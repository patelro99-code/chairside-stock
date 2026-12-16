// A real Postgres (PGlite, in-process) with the bits of Supabase the migrations lean on stubbed:
// auth.users, auth.uid(), auth.role() (read from a session setting, like PostgREST's request.jwt.claim.*),
// storage.buckets / storage.objects / storage.foldername, and the anon / authenticated / service_role roles.
// Migrations 0001-0005 are applied unchanged, in order. Checks then run as a non-superuser so RLS applies.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'

const STUBS = `
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'anon') $$;
create schema storage;
create table storage.buckets (id text primary key, name text not null, public boolean default false);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text not null, owner uuid);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $$
  select (string_to_array(name, '/'))[1:greatest(array_length(string_to_array(name, '/'), 1) - 1, 0)] $$;
grant usage on schema auth, storage to anon, authenticated, service_role;
grant select, insert, update, delete on storage.objects to authenticated, service_role;
`

// What Supabase grants by default on the public schema. Function execute rights are left as the migrations set them.
const GRANTS = `
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated, service_role;
`

export const MIGRATIONS = ['0001_init.sql', '0002_review_fixes.sql', '0003_workflow.sql', '0004_supplier_network.sql', '0005_onboarding_ai.sql']

export async function freshDb(): Promise<PGlite> {
  const db = new PGlite({ extensions: { pgcrypto } })
  await db.exec(STUBS)
  for (const f of MIGRATIONS) {
    // 0003 adds the 'finance' role value and uses it in the same file. Postgres refuses that inside one transaction
    // ("unsafe use of new value"), and migration runners apply each file in one transaction. Harness-only workaround:
    // commit the new enum value first. 0003 itself is not edited; the fix is listed in docs/v3-supplier-network.md.
    if (f === '0003_workflow.sql') await db.exec(`alter type role add value if not exists 'finance'`)
    try {
      await db.exec(readFileSync(resolve(process.cwd(), 'supabase/migrations', f), 'utf8'))
    } catch (e) {
      throw new Error(`${f}: ${(e as Error).message}`)
    }
  }
  await db.exec(GRANTS)
  return db
}

/** Act as a signed-in user (RLS applies), as the service role, or go back to the superuser for setup. */
export async function as(db: PGlite, who: string | 'service_role' | null) {
  await db.exec('reset role')
  if (who === null) {
    await db.query(`select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false)`)
    return
  }
  if (who === 'service_role') {
    await db.query(`select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'service_role', false)`)
    await db.exec('set role service_role')
    return
  }
  await db.query(`select set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'authenticated', false)`, [who])
  await db.exec('set role authenticated')
}
