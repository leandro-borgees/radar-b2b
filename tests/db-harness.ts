/**
 * Postgres em memória (PGlite) com os stubs mínimos do Supabase, para testar migrações e RLS
 * sem tocar em nenhum projeto real. Não cobre PostgREST nem supabase-js.
 */
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const STUBS = `
  create role anon; create role authenticated; create role service_role bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  create schema auth; grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage; grant usage on schema storage to authenticated, service_role;
  create table storage.buckets (id text primary key, name text, public boolean default false,
    file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as
    $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
`;

export const MIGRATIONS = join(__dirname, "..", "supabase", "migrations");

export async function freshDb() {
  const pg = new PGlite();
  await pg.exec(STUBS);
  for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) {
    try {
      await pg.exec(readFileSync(join(MIGRATIONS, file), "utf8"));
    } catch (e) {
      throw new Error(`${file}: ${(e as Error).message}`);
    }
  }
  return pg;
}

/** Executa como um usuário logado (RLS vale). */
export async function asUser<T>(pg: PGlite, userId: string, fn: () => Promise<T>) {
  await pg.exec(`set request.jwt.claim.sub = '${userId}'; set role authenticated;`);
  try { return await fn(); }
  finally { await pg.exec("reset role; set request.jwt.claim.sub = '';"); }
}

/** Cria operação, etapas e um usuário com o papel pedido. */
export async function seedWorkspace(pg: PGlite, slug: string, role = "owner") {
  const org = (await pg.query<{ id: string }>("insert into organizations (name) values ($1) returning id", [slug])).rows[0].id;
  const ws = (await pg.query<{ id: string }>(
    "insert into workspaces (organization_id, name, slug) values ($1,$2,$2) returning id", [org, slug])).rows[0].id;
  const user = crypto.randomUUID();
  await pg.query("insert into auth.users (id, email) values ($1,$2)", [user, `${slug}-${role}@teste.invalid`]);
  await pg.query("insert into memberships (workspace_id, user_id, role) values ($1,$2,$3)", [ws, user, role]);
  return { ws, user };
}
