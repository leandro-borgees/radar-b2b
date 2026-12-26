-- R3-01: Central de Skills comerciais versionadas. Somente aditiva.
-- Só o servidor grava (as telas conferem o papel): pela API ninguém publica nem altera histórico.
create table public.skills (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9-]{2,60}$'),
  suspended_at timestamptz,
  cloned_from uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, slug)
);

create table public.skill_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  skill_id uuid not null,
  number int not null check (number > 0),
  status text not null default 'draft'
    check (status in ('draft','testing','awaiting_approval','published','suspended','superseded')),
  content jsonb not null,
  content_hash text not null,
  test_result jsonb,
  author_id uuid,
  restored_from int,
  published_by uuid,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, skill_id, number),
  foreign key (workspace_id, skill_id) references public.skills(workspace_id, id) on delete cascade
);
create unique index skill_versions_one_published on public.skill_versions (workspace_id, skill_id) where status = 'published';

create table public.skill_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  skill_id uuid not null,
  version_id uuid not null,
  task_id uuid,
  dry_run boolean not null default false,
  status text not null check (status in ('ok','rejected','failed','no_ai')),
  model text,
  policies jsonb not null default '{}',
  input jsonb not null default '{}',
  output jsonb,
  error text,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, skill_id) references public.skills(workspace_id, id) on delete cascade,
  foreign key (workspace_id, version_id) references public.skill_versions(workspace_id, id) on delete cascade
);
create index on public.skill_runs (workspace_id, skill_id, created_at desc);

select private.apply_rls('skills', '{owner,commercial_manager,sales}', null);
select private.apply_rls('skill_versions', '{owner,commercial_manager,sales}', null);
select private.apply_rls('skill_runs', '{owner,commercial_manager,sales}', null);

-- Conteúdo só muda enquanto a versão não foi enviada para aprovação; execução passada não muda nunca.
create function private.freeze_skill_version() returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.content is distinct from old.content or new.content_hash <> old.content_hash
      or new.number <> old.number or new.skill_id <> old.skill_id)
     and not (old.status in ('draft','testing') and new.status = 'draft') then
    raise exception 'Versão imutável: crie uma nova versão.';
  end if;
  return new;
end $$;
create trigger freeze_skill_version before update on public.skill_versions
  for each row execute function private.freeze_skill_version();
create function private.freeze_skill_run() returns trigger language plpgsql set search_path = '' as $$
begin
  -- Única exceção: apagar o conteúdo pessoal (entrada, saída e erro) a pedido do titular.
  if new.input = '{}'::jsonb and new.output is null and new.error is null
     and to_jsonb(new) - '{input,output,error}'::text[] = to_jsonb(old) - '{input,output,error}'::text[] then
    return new;
  end if;
  raise exception 'Execução registrada não se altera.';
end $$;
create trigger freeze_skill_run before update on public.skill_runs
  for each row execute function private.freeze_skill_run();

create trigger audit_skills after insert or update on public.skills for each row execute function private.audit();
create trigger audit_skill_versions after insert or update on public.skill_versions for each row execute function private.audit();

-- Publicar = substituir a vigente e publicar a nova numa transação só.
create function public.publish_skill_version(p_ws uuid, p_version uuid, p_user uuid)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare v public.skill_versions;
begin
  select * into v from public.skill_versions where id = p_version and workspace_id = p_ws;
  if v.id is null then return false; end if;
  perform 1 from public.skills where id = v.skill_id and workspace_id = p_ws for update;
  select * into v from public.skill_versions where id = p_version for update;
  if v.status not in ('awaiting_approval','suspended') then return false; end if;
  update public.skill_versions set status = 'superseded'
    where workspace_id = p_ws and skill_id = v.skill_id and status in ('published','suspended') and id <> p_version;
  update public.skill_versions set status = 'published', published_by = p_user, published_at = now() where id = p_version;
  update public.skills set suspended_at = null where id = v.skill_id and workspace_id = p_ws;
  return true;
end $$;
revoke all on function public.publish_skill_version(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.publish_skill_version(uuid, uuid, uuid) to service_role;
