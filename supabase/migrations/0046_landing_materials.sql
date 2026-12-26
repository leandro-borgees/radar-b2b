-- R3-05 e R3-17: blocos reutilizáveis, redirecionamentos, início de formulário, visitas e briefing de materiais.
-- Somente aditiva; sem ela o app segue como antes e esses recursos ficam indisponíveis.
-- Reversão: drop function public.rename_landing(uuid,uuid,text), public.count_material_visit(uuid,uuid,text,date);
--           drop table public.landing_blocks, public.landing_redirects, public.material_visits;
--           alter table public.materials drop column briefing;

-- "start" = o visitante começou a preencher o formulário. Nenhum dado digitado é guardado.
alter table public.landing_events drop constraint landing_events_kind_check;
alter table public.landing_events add constraint landing_events_kind_check check (kind in ('view','lead','start'));

-- Biblioteca de blocos. A página guarda uma cópia na versão: mudar a biblioteca não muda o que foi aprovado.
create table public.landing_blocks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  heading text not null default '',
  body text not null default '',
  created_at timestamptz not null default now(),
  unique (workspace_id, name)
);
select private.apply_rls('landing_blocks', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager,media}');

-- Destino é sempre uma página da própria operação (ou o início do site): não há como apontar para fora.
create table public.landing_redirects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  from_slug text not null check (from_slug ~ '^[a-z0-9-]{1,80}$'),
  to_page_id uuid,
  reason text not null check (reason in ('moved','removed')),
  created_at timestamptz not null default now(),
  unique (workspace_id, from_slug),
  foreign key (workspace_id, to_page_id) references public.landing_pages(workspace_id, id) on delete set null (to_page_id)
);
select private.apply_rls('landing_redirects', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager,media}');

create function public.rename_landing(p_ws uuid, p_page uuid, p_slug text)
returns void language plpgsql security invoker set search_path = '' as $$
declare old text;
begin
  select slug into old from public.landing_pages where workspace_id = p_ws and id = p_page for update;
  if old is null then raise exception 'Sem permissão para mudar o endereço.'; end if;
  if old = p_slug then return; end if;
  if p_slug is null or p_slug !~ '^[a-z0-9-]{1,80}$' then raise exception 'Endereço inválido.'; end if;
  update public.landing_pages set slug = p_slug where workspace_id = p_ws and id = p_page;
  delete from public.landing_redirects where workspace_id = p_ws and from_slug = p_slug;
  insert into public.landing_redirects (workspace_id, from_slug, to_page_id, reason) values (p_ws, old, p_page, 'moved')
  on conflict (workspace_id, from_slug) do update set to_page_id = excluded.to_page_id, reason = excluded.reason;
end $$;
revoke all on function public.rename_landing(uuid, uuid, text) from public, anon;
grant execute on function public.rename_landing(uuid, uuid, text) to authenticated, service_role;

-- Visitas agregadas por dia, sem identificar ninguém. Só o servidor grava.
create table public.material_visits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  material_id uuid not null,
  slug text not null,
  day date not null,
  visits int not null default 1 check (visits > 0),
  unique (workspace_id, material_id, day),
  foreign key (workspace_id, material_id) references public.materials(workspace_id, id) on delete cascade
);
select private.apply_rls('material_visits', '{owner,commercial_manager,sales,media}', null);

create function public.count_material_visit(p_ws uuid, p_material uuid, p_slug text, p_day date)
returns void language sql security invoker set search_path = '' as $$
  insert into public.material_visits as v (workspace_id, material_id, slug, day) values (p_ws, p_material, p_slug, p_day)
  on conflict (workspace_id, material_id, day) do update set visits = v.visits + 1;
$$;
revoke all on function public.count_material_visit(uuid, uuid, text, date) from public, anon, authenticated;
grant execute on function public.count_material_visit(uuid, uuid, text, date) to service_role;

-- Briefing interno (objetivo, segmento, recorte): não entra no PDF nem no site.
alter table public.materials add column briefing jsonb;
