-- 0001: base multiempresa, papéis, auditoria, fila e inventário de testes
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;

create type public.member_role as enum
  ('owner','commercial_manager','sales','media','production','finance','partner');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);
create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  slug text not null unique check (slug ~ '^[a-z0-9-]{2,40}$'),
  timezone text not null default 'America/Sao_Paulo',
  currency char(3) not null default 'BRL',
  brand jsonb not null default '{}',
  commercial_rules jsonb not null default
    '{"min_margin_bps":3000,"quote_days":2,"art_days":3,"supply_days":7,"personalization_days":5,"shipping_days":5,"buffer_days":2}',
  created_at timestamptz not null default now()
);
create table public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
create table public.partners (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  notes text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null,
  partner_id uuid,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, user_id),
  foreign key (workspace_id, partner_id) references public.partners(workspace_id, id) on delete cascade,
  check ((role = 'partner') = (partner_id is not null))
);
create index on public.memberships (user_id) where revoked_at is null;
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null,
  role public.member_role not null,
  partner_id uuid,
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, partner_id) references public.partners(workspace_id, id) on delete cascade
);
-- Sem FK para workspaces: a trilha sobrevive à remoção de um workspace.
create table public.audit_log (
  id bigint generated always as identity primary key,
  workspace_id uuid,
  actor_id uuid,
  action text not null,
  entity text not null,
  entity_id text,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on public.audit_log (workspace_id, created_at desc);
create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  kind text not null,
  payload jsonb not null default '{}',
  dedupe_key text unique,
  status text not null default 'pending' check (status in ('pending','running','done','failed','cancelled')),
  attempts int not null default 0,
  max_attempts int not null default 5,
  run_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index on public.jobs (status, run_at);
create table public.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits int not null default 1,
  primary key (bucket, window_start)
);
create table public.test_runs (
  id text primary key,
  note text,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create table public.test_run_items (
  run_id text not null references public.test_runs(id),
  kind text not null,
  ref text not null,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  primary key (run_id, kind, ref)
);

create function private.has_role(ws uuid, roles public.member_role[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid())
      and m.revoked_at is null and m.role = any (roles))
$$;
create function private.is_member(ws uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.revoked_at is null)
$$;
create function private.partner_of(ws uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select m.partner_id from public.memberships m
  where m.workspace_id = ws and m.user_id = (select auth.uid())
    and m.revoked_at is null and m.role = 'partner'
$$;
create function private.apply_rls(tbl text, readers text, writers text)
returns void language plpgsql set search_path = '' as $$
begin
  execute format('alter table public.%I enable row level security', tbl);
  execute format('create policy %I on public.%I for select to authenticated using (private.has_role(workspace_id, %L::public.member_role[]))',
    tbl || '_read', tbl, readers);
  if writers is not null then
    execute format('create policy %I on public.%I for insert to authenticated with check (private.has_role(workspace_id, %L::public.member_role[]))',
      tbl || '_insert', tbl, writers);
    execute format('create policy %I on public.%I for update to authenticated using (private.has_role(workspace_id, %L::public.member_role[])) with check (private.has_role(workspace_id, %L::public.member_role[]))',
      tbl || '_update', tbl, writers, writers);
    execute format('create policy %I on public.%I for delete to authenticated using (private.has_role(workspace_id, %L::public.member_role[]))',
      tbl || '_delete', tbl, writers);
  end if;
end $$;
revoke all on function private.apply_rls(text,text,text) from public;
grant execute on function private.has_role(uuid, public.member_role[]), private.is_member(uuid), private.partner_of(uuid) to authenticated, service_role;

alter table public.organizations enable row level security;
alter table public.workspaces enable row level security;
alter table public.platform_admins enable row level security;
alter table public.memberships enable row level security;
alter table public.audit_log enable row level security;
alter table public.jobs enable row level security;
alter table public.rate_limits enable row level security;
alter table public.test_runs enable row level security;
alter table public.test_run_items enable row level security;

create policy workspaces_read on public.workspaces for select to authenticated using (private.is_member(id));
create policy workspaces_update on public.workspaces for update to authenticated
  using (private.has_role(id, '{owner}')) with check (private.has_role(id, '{owner}'));
create policy organizations_read on public.organizations for select to authenticated
  using (exists (select 1 from public.workspaces w where w.organization_id = organizations.id));
create policy platform_admins_self on public.platform_admins for select to authenticated using (user_id = (select auth.uid()));
create policy memberships_read on public.memberships for select to authenticated
  using (user_id = (select auth.uid()) or private.has_role(workspace_id, '{owner,commercial_manager}'));
create policy memberships_insert on public.memberships for insert to authenticated
  with check (private.has_role(workspace_id, '{owner}'));
create policy memberships_update on public.memberships for update to authenticated
  using (private.has_role(workspace_id, '{owner}')) with check (private.has_role(workspace_id, '{owner}'));
create policy audit_read on public.audit_log for select to authenticated using (private.has_role(workspace_id, '{owner}'));

select private.apply_rls('partners', '{owner,commercial_manager,sales,production,finance}', '{owner,commercial_manager}');
select private.apply_rls('invites', '{owner}', '{owner}');

create function private.audit() returns trigger language plpgsql security definer set search_path = '' as $$
declare r jsonb := to_jsonb(coalesce(new, old));
begin
  insert into public.audit_log (workspace_id, actor_id, action, entity, entity_id)
  values ((r->>'workspace_id')::uuid, (select auth.uid()), lower(tg_op), tg_table_name, r->>'id');
  return coalesce(new, old);
end $$;
create trigger audit_memberships after insert or update or delete on public.memberships for each row execute function private.audit();
create trigger audit_invites after insert or update on public.invites for each row execute function private.audit();

create function public.claim_jobs(batch int)
returns setof public.jobs language sql security invoker set search_path = '' as $$
  update public.jobs j set status = 'running', locked_at = now(), attempts = j.attempts + 1
  where j.id in (select id from public.jobs
    where (status = 'pending' and run_at <= now())
       or (status = 'running' and locked_at < now() - interval '10 minutes')
    order by run_at for update skip locked limit batch)
  returning j.*
$$;
revoke all on function public.claim_jobs(int) from public, anon, authenticated;
grant execute on function public.claim_jobs(int) to service_role;

create function public.hit_rate_limit(p_bucket text, p_max int, p_window_seconds int)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare n int; w timestamptz := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
begin
  insert into public.rate_limits as r (bucket, window_start) values (p_bucket, w)
  on conflict (bucket, window_start) do update set hits = r.hits + 1
  returning hits into n;
  return n <= p_max;
end $$;
revoke all on function public.hit_rate_limit(text,int,int) from public, anon, authenticated;
grant execute on function public.hit_rate_limit(text,int,int) to service_role;
