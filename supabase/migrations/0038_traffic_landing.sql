-- R3-05: versões, publicação e teste A/B das páginas de campanha. Só acrescenta; landing_pages continua
-- sendo o que está no ar e o app funciona sem esta migração.
alter table public.landing_pages add column extras jsonb not null default '{}';
alter table public.landing_pages add column published_version_id uuid;
alter table public.landing_pages add constraint landing_pages_ws_id unique (workspace_id, id);

-- Imutável: não há política de alteração; cada edição é uma versão nova.
create table public.landing_page_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  page_id uuid not null,
  number int not null,
  content jsonb not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, page_id, id),
  unique (workspace_id, page_id, number),
  foreign key (workspace_id, page_id) references public.landing_pages(workspace_id, id) on delete cascade
);
select private.apply_rls('landing_page_versions', '{owner,commercial_manager,sales,media}', null);
create policy landing_page_versions_insert on public.landing_page_versions for insert to authenticated
  with check (private.has_role(workspace_id, '{owner,commercial_manager,media}') and created_by = (select auth.uid()));

-- Trilha de publicação, reversão e despublicação.
create table public.landing_publications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  page_id uuid not null,
  version_id uuid,
  action text not null check (action in ('publish','unpublish')),
  actor_id uuid default auth.uid(),
  created_at timestamptz not null default now(),
  foreign key (workspace_id, page_id) references public.landing_pages(workspace_id, id) on delete cascade
);
select private.apply_rls('landing_publications', '{owner,commercial_manager,sales,media}', null);
create policy landing_publications_insert on public.landing_publications for insert to authenticated
  with check (private.has_role(workspace_id, '{owner,commercial_manager,media}') and actor_id = (select auth.uid()));

create table public.landing_experiments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  page_id uuid not null,
  hypothesis text not null check (length(btrim(hypothesis)) >= 10),
  version_a uuid not null,
  version_b uuid not null,
  split_b int not null default 50 check (split_b between 10 and 90),
  min_sample int not null check (min_sample >= 50),
  min_days int not null default 7 check (min_days >= 1),
  max_days int not null default 30 check (max_days >= min_days),
  status text not null default 'running' check (status in ('running','stopped','interrupted')),
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  check (version_a <> version_b),
  unique (workspace_id, id),
  foreign key (workspace_id, page_id) references public.landing_pages(workspace_id, id) on delete cascade,
  foreign key (workspace_id, page_id, version_a) references public.landing_page_versions(workspace_id, page_id, id) on delete cascade,
  foreign key (workspace_id, page_id, version_b) references public.landing_page_versions(workspace_id, page_id, id) on delete cascade
);
create unique index landing_experiments_one_running on public.landing_experiments (workspace_id, page_id) where status = 'running';
select private.apply_rls('landing_experiments', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager,media}');

-- Visitas e leads por versão. Visitante é um identificador aleatório; só o servidor grava.
create table public.landing_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  page_id uuid not null,
  experiment_id uuid,
  variant text not null check (variant in ('a','b')),
  visitor text not null,
  kind text not null check (kind in ('view','lead')),
  quote_request_id uuid,
  created_at timestamptz not null default now(),
  -- Cada pedido conta (o pedido é nulo nas visitas, que continuam únicas por visitante).
  unique nulls not distinct (workspace_id, page_id, experiment_id, visitor, kind, quote_request_id),
  foreign key (workspace_id, page_id) references public.landing_pages(workspace_id, id) on delete cascade,
  foreign key (workspace_id, experiment_id) references public.landing_experiments(workspace_id, id) on delete cascade
);
create index landing_events_request on public.landing_events (workspace_id, quote_request_id);
select private.apply_rls('landing_events', '{owner,commercial_manager,sales,media}', null);

-- Publicar (ou reverter) copia a versão para o que está no ar, numa transação, com as permissões de quem chama.
create function public.publish_landing_version(p_ws uuid, p_page uuid, p_version uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare v public.landing_page_versions;
begin
  select * into v from public.landing_page_versions where workspace_id = p_ws and page_id = p_page and id = p_version;
  if v.id is null then raise exception 'Versão não encontrada.'; end if;
  if exists (select 1 from public.landing_experiments where workspace_id = p_ws and page_id = p_page and status = 'running') then
    raise exception 'Há um teste A/B em andamento. Encerre o teste antes de publicar.';
  end if;
  update public.landing_pages set title = v.content->>'title', body = v.content->>'body',
    category_id = nullif(v.content->>'category_id', '')::uuid, extras = v.content, published = true, published_version_id = v.id
  where workspace_id = p_ws and id = p_page;
  if not found then raise exception 'Sem permissão para publicar.'; end if;
  insert into public.landing_publications (workspace_id, page_id, version_id, action) values (p_ws, p_page, v.id, 'publish');
end $$;

create function public.unpublish_landing(p_ws uuid, p_page uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  update public.landing_pages set published = false where workspace_id = p_ws and id = p_page;
  if not found then raise exception 'Sem permissão para despublicar.'; end if;
  update public.landing_experiments set status = 'interrupted', ended_at = now()
  where workspace_id = p_ws and page_id = p_page and status = 'running';
  insert into public.landing_publications (workspace_id, page_id, action) values (p_ws, p_page, 'unpublish');
end $$;
revoke all on function public.publish_landing_version(uuid, uuid, uuid), public.unpublish_landing(uuid, uuid) from public, anon;
grant execute on function public.publish_landing_version(uuid, uuid, uuid), public.unpublish_landing(uuid, uuid) to authenticated, service_role;
