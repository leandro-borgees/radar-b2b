-- R3-18: central de processos. Somente aditiva. A execução é a fila de agent_tasks; aqui só ficam o
-- catálogo, as versões e o vínculo de cada execução. A situação da execução é derivada das tarefas.
-- Só o servidor grava (as telas conferem o papel).
create table public.processes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9-]{2,60}$'),
  state text not null default 'off' check (state in ('off','active','paused')),
  next_run_at timestamptz,
  activated_at timestamptz,
  -- Referência manual informada por pessoa; sem ela não se calcula tempo poupado.
  manual_minutes numeric check (manual_minutes > 0),
  intervention_minutes numeric check (intervention_minutes >= 0),
  hourly_cost_cents bigint check (hourly_cost_cents >= 0),
  baseline_source text,
  baseline_by uuid,
  baseline_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, slug)
);

create table public.process_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  process_id uuid not null,
  number int not null check (number > 0),
  status text not null default 'draft' check (status in ('draft','published','superseded')),
  content jsonb not null,
  content_hash text not null,
  author_id uuid,
  published_by uuid,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, process_id, number),
  foreign key (workspace_id, process_id) references public.processes(workspace_id, id) on delete cascade
);
create unique index process_versions_one_published on public.process_versions (workspace_id, process_id) where status = 'published';

create table public.process_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  process_id uuid not null,
  version_id uuid not null,
  task_id uuid,
  trigger text not null check (trigger in ('manual','schedule','event')),
  -- Chave do disparo: a mesma janela de agenda ou o mesmo evento não roda duas vezes.
  slot text not null,
  dry_run boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, process_id, slot),
  foreign key (workspace_id, process_id) references public.processes(workspace_id, id) on delete cascade,
  foreign key (workspace_id, version_id) references public.process_versions(workspace_id, id) on delete cascade,
  foreign key (workspace_id, task_id) references public.agent_tasks(workspace_id, id) on delete cascade
);
create index on public.process_runs (workspace_id, process_id, created_at desc);

select private.apply_rls('processes', '{owner,commercial_manager,sales}', null);
select private.apply_rls('process_versions', '{owner,commercial_manager,sales}', null);
select private.apply_rls('process_runs', '{owner,commercial_manager,sales}', null);

-- Versão publicada não muda de conteúdo: cria-se outra.
create function private.freeze_process_version() returns trigger language plpgsql set search_path = '' as $$
begin
  -- Única exceção: trocar o nome de um titular no conteúdo (LGPD), marcando o hash como anonimizado.
  if new.content_hash = 'anonimizado:' || old.content_hash
     and to_jsonb(new) - '{content,content_hash}'::text[] = to_jsonb(old) - '{content,content_hash}'::text[] then
    return new;
  end if;
  if old.status <> 'draft' and (new.content is distinct from old.content or new.content_hash <> old.content_hash
      or new.number <> old.number or new.process_id <> old.process_id or new.status = 'draft') then
    raise exception 'Versão imutável: crie uma nova versão.';
  end if;
  return new;
end $$;
create trigger freeze_process_version before update on public.process_versions
  for each row execute function private.freeze_process_version();
create trigger audit_processes after insert or update on public.processes
  for each row execute function private.audit();
create trigger audit_process_versions after insert or update on public.process_versions
  for each row execute function private.audit();

-- Início, condição, aprovação e tarefa de pessoa não usam IA nem agem: não gastam o teto diário do diretor
-- (senão poucas execuções de processo param o plano do dia). O resto da função é igual ao de 0011.
create or replace function public.claim_agent_task(p_task uuid, p_manual boolean default false)
returns text language plpgsql security invoker set search_path = '' as $$
declare t public.agent_tasks; c public.agent_configs; running int; today_runs int;
  control constant text[] := '{process.start,process.gate,process.approval,process.human}';
begin
  select * into t from public.agent_tasks where id = p_task;
  if t.id is null then return 'missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended(t.workspace_id::text || t.agent, 0));
  select * into t from public.agent_tasks where id = p_task for update;
  if t.status <> 'queued' then return 'not_queued'; end if;
  if exists (select 1 from public.radar_settings s where s.workspace_id = t.workspace_id and s.automations_paused) then
    return 'paused';
  end if;
  select * into c from public.agent_configs where workspace_id = t.workspace_id and agent = t.agent;
  if not p_manual and not coalesce(c.enabled, false) then return 'disabled'; end if;
  if exists (select 1 from unnest(t.depends_on) d(id) left join public.agent_tasks x
      on x.id = d.id and x.workspace_id = t.workspace_id where x.status is distinct from 'done') then
    return 'waiting_dependency';
  end if;
  select count(*) into running from public.agent_tasks
    where workspace_id = t.workspace_id and agent = t.agent and status = 'running'
      and started_at > now() - interval '10 minutes';
  if running >= coalesce(c.max_concurrency, 1) then return 'busy'; end if;
  if not (t.kind = any(control)) then
    select count(*) into today_runs from public.agent_runs r
      join public.agent_tasks k on k.id = r.task_id and k.workspace_id = r.workspace_id
      where r.workspace_id = t.workspace_id and r.agent = t.agent and r.started_at > now() - interval '24 hours'
        and not (k.kind = any(control));
    if today_runs >= coalesce(c.max_runs_per_day, 20) then return 'daily_limit'; end if;
  end if;
  update public.agent_tasks set status = 'running', started_at = now(), attempts = attempts + 1, error = null
    where id = p_task;
  return 'ok';
end $$;
revoke all on function public.claim_agent_task(uuid, boolean) from public, anon, authenticated;
grant execute on function public.claim_agent_task(uuid, boolean) to service_role;
