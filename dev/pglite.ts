// An in-memory Postgres that stands in for Supabase in tests and demo mode.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { DEMO_FAMILY } from "../src/people.ts";
import type { Db } from "../supabase/functions/_shared/server/db.ts";

// Migration 2 is left out: photo storage, live updates and the scheduler only exist on Supabase.
const MIGRATIONS = ["20261218000001_schema.sql", "20261218000003_push.sql"]
  .map((name) => new URL(`../supabase/migrations/${name}`, import.meta.url));

export const PEOPLE = [DEMO_FAMILY.child, ...DEMO_FAMILY.parents].map((p, i) => ({ ...p, id: `00000000-0000-4000-8000-00000000000${i + 1}` }));

export async function createDatabase() {
  const pg = await PGlite.create();
  await pg.exec(`
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable
      as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create role anon; create role authenticated; create role service_role;
    grant usage on schema auth, public to anon, authenticated, service_role;
    -- Mimic Supabase's old automatic grants, to prove the migration removes them.
    alter default privileges in schema public grant all on tables to anon, authenticated;
  `);
  for (const file of MIGRATIONS) await pg.exec(readFileSync(file, "utf8"));
  for (const p of PEOPLE) {
    await pg.query("insert into auth.users values ($1)", [p.id]);
    await pg.query("insert into profiles (id, username, display_name, role) values ($1,$2,$3,$4)", [p.id, p.username, p.display_name, p.role]);
  }
  return pg;
}

type Queryable = Pick<PGlite, "query">;
// Same value formats as the real driver: dates as text, timestamps as ISO strings.
export const wrap = (pg: Queryable): Db => ({
  query: async (sql, params = []) =>
    (await pg.query(sql, params, {
      parsers: { 1082: (v) => v, 1083: (v) => v, 1184: (v) => new Date(v).toISOString() },
    })).rows as never,
});
