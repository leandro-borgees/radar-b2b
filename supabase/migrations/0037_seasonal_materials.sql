-- R3-14 campanhas sazonais e R3-17 materiais gratuitos. Somente aditiva.
-- Sem ela o calendário segue como antes; campanhas sazonais e materiais ficam indisponíveis.
-- Reversão: drop table public.material_downloads, public.materials, public.seasonal_steps, public.seasonal_plans;
--           drop function private.freeze_material();
-- Só o servidor grava (as telas conferem o papel).

create table public.seasonal_plans (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  calendar_event_id uuid,
  event_name text not null,
  edition smallint not null,
  -- Fotografia da data do calendário: se ela mudar, o plano é replanejado.
  target_date date not null,
  windows jsonb not null,
  production_days int check (production_days >= 0),
  revision int not null default 1 check (revision > 0),
  status text not null default 'planned' check (status in ('planned','approved','on_hold','cancelled')),
  status_reason text,
  category_id uuid,
  landing_slug text,
  budget_cents bigint check (budget_cents >= 0),
  process_run_id uuid,
  approved_by uuid,
  approved_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, calendar_event_id),
  foreign key (workspace_id, category_id) references public.categories(workspace_id, id) on delete set null (category_id),
  -- Excluir a data do calendário não apaga o histórico da campanha.
  foreign key (workspace_id, calendar_event_id) references public.calendar_events(workspace_id, id) on delete set null (calendar_event_id)
);

create table public.seasonal_steps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  plan_id uuid not null,
  key text not null,
  title text not null,
  position int not null,
  due_on date not null,
  done_at timestamptz,
  done_by uuid,
  unique (workspace_id, id),
  unique (workspace_id, plan_id, key),
  foreign key (workspace_id, plan_id) references public.seasonal_plans(workspace_id, id) on delete cascade
);
create index on public.seasonal_steps (workspace_id, due_on) where done_at is null;

create table public.materials (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  type text not null check (type in ('gift_guide','event_checklist','endomarketing_calendar','kit_catalog','budget_guide')),
  slug text not null check (slug ~ '^[a-z0-9-]{2,80}$'),
  version int not null check (version > 0),
  title text not null,
  -- Conteúdo congelado: o PDF é sempre desenhado a partir daqui.
  content jsonb not null,
  content_hash text not null,
  as_of date not null,
  expires_on date,
  interest text,
  status text not null default 'draft' check (status in ('draft','published','superseded','revoked')),
  checks jsonb not null default '{}',
  created_by uuid,
  approved_by uuid,
  approved_at timestamptz,
  published_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, slug, version)
);
create unique index materials_one_published on public.materials (workspace_id, slug) where status = 'published';

create table public.material_downloads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  material_id uuid not null,
  slug text not null,
  contact_id uuid,
  opportunity_id uuid,
  idempotency_key text not null,
  token_hash text,
  token_expires_at timestamptz,
  origin jsonb not null default '{"channel":"unknown"}',
  -- Autorização de ofertas é uma caixa separada; baixar não a marca.
  marketing_opt_in boolean not null default false,
  is_test boolean not null default false,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, idempotency_key),
  foreign key (workspace_id, material_id) references public.materials(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete set null (opportunity_id)
);
create index on public.material_downloads (workspace_id, slug, contact_id);
create index on public.material_downloads (token_hash) where token_hash is not null;

select private.apply_rls('seasonal_plans', '{owner,commercial_manager,sales,media}', null);
select private.apply_rls('seasonal_steps', '{owner,commercial_manager,sales,media}', null);
select private.apply_rls('materials', '{owner,commercial_manager,sales,media}', null);
select private.apply_rls('material_downloads', '{owner,commercial_manager,sales}', null);

-- Versão de material não muda de conteúdo: cria-se outra.
create function private.freeze_material() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.content is distinct from old.content or new.content_hash <> old.content_hash or new.title <> old.title
      or new.slug <> old.slug or new.version <> old.version or new.type <> old.type or new.as_of <> old.as_of then
    raise exception 'Versão imutável: gere uma nova versão.';
  end if;
  return new;
end $$;
create trigger freeze_material before update on public.materials for each row execute function private.freeze_material();

create trigger audit_seasonal_plans after insert or update on public.seasonal_plans for each row execute function private.audit();
create trigger audit_materials after insert or update on public.materials for each row execute function private.audit();
-- material_downloads fica fora da auditoria: é registro ligado a uma pessoa.
