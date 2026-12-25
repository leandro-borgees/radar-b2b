-- 0014: mídia, atribuição, canais e estúdio criativo. Somente aditiva.

create table public.channel_configs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null check (channel ~ '^[a-z_]{2,30}$'),
  status text not null default 'not_connected' check (status in ('not_connected','manual','partial','homologated')),
  entry_method text,
  monthly_cost_cents bigint not null default 0 check (monthly_cost_cents >= 0),
  link_url text check (link_url ~* '^https?://'),
  notes text,
  unique (workspace_id, id),
  unique (workspace_id, channel)
);

-- Interações posteriores. A primeira origem continua em opportunities.first_origin.
create table public.touchpoints (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null,
  channel text not null,
  kind text not null default 'interaction',
  origin jsonb not null default '{}',
  dedupe_key text not null,
  occurred_at timestamptz not null default now(),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);

create table public.ad_search_terms (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_external_id text not null,
  term text not null,
  day date not null,
  cost_cents bigint not null default 0,
  clicks bigint not null default 0,
  conversions numeric not null default 0,
  source text not null check (source in ('api','file','demo')),
  unique (workspace_id, campaign_external_id, term, day)
);

create table public.ad_authorizations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null,
  campaign_id uuid,
  actions text[] not null,
  max_daily_budget_cents bigint not null check (max_daily_budget_cents >= 0),
  max_changes_per_day int not null default 1 check (max_changes_per_day between 0 and 50),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade,
  foreign key (workspace_id, campaign_id) references public.campaigns(workspace_id, id) on delete cascade
);

create table public.ad_recommendations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid,
  kind text not null,
  title text not null,
  evidence jsonb not null default '{}',
  window_days int not null,
  sample_size int not null,
  risk text not null default 'medium' check (risk in ('low','medium','high')),
  confidence text not null default 'low' check (confidence in ('insufficient','low','medium','high')),
  status text not null default 'open' check (status in ('open','accepted','dismissed','applied')),
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, campaign_id) references public.campaigns(workspace_id, id) on delete cascade
);

create table public.creative_briefs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (length(name) between 3 and 160),
  objective text not null,
  audience text not null,
  product_id uuid,
  occasion text,
  channel text not null,
  campaign_id uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete cascade,
  foreign key (workspace_id, campaign_id) references public.campaigns(workspace_id, id) on delete set null (campaign_id)
);
create table public.creative_assets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  brief_id uuid,
  quote_id uuid,
  parent_id uuid,
  kind text not null check (kind in ('ad_text','email','post','script','carousel','landing','banner','catalog','image','video','mockup')),
  format text check (format in ('1:1','4:5','9:16','16:9')),
  version int not null default 1,
  body text,
  storage_path text,
  status text not null default 'draft' check (status in ('draft','in_review','approved','rejected','exported')),
  is_simulation boolean not null default false,
  source text not null check (source in ('ai','rules','upload')),
  prompt text,
  refs jsonb not null default '[]',
  provider text,
  model text,
  cost_micros bigint,
  license_note text,
  approved_by uuid,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  check (storage_path is null or (storage_path like workspace_id::text || '/%' and position('..' in storage_path) = 0)),
  -- Mockup é sempre identificado como simulação.
  check (kind <> 'mockup' or is_simulation),
  foreign key (workspace_id, brief_id) references public.creative_briefs(workspace_id, id) on delete cascade,
  foreign key (workspace_id, quote_id) references public.quotes(workspace_id, id) on delete cascade,
  foreign key (workspace_id, parent_id) references public.creative_assets(workspace_id, id) on delete cascade
);
create function private.guard_creative() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.status not in ('draft','in_review') or new.approved_by is not null then raise exception 'Material nasce como rascunho'; end if;
    return new;
  end if;
  -- Editar o conteúdo derruba a aprovação.
  if (new.body, new.storage_path, new.format) is distinct from (old.body, old.storage_path, old.format) then
    new.status := 'draft'; new.approved_by := null; new.approved_at := null;
  elsif new.status = 'approved' and old.status <> 'approved' then
    if not private.has_role(new.workspace_id, '{owner,commercial_manager,media}') then raise exception 'Sem permissão para aprovar'; end if;
    new.approved_by := auth.uid(); new.approved_at := now();
  elsif new.status = 'exported' and old.status not in ('approved','exported') then
    raise exception 'Só material aprovado é exportado';
  end if;
  return new;
end $$;
create trigger guard_creative before insert or update on public.creative_assets
  for each row execute function private.guard_creative();

alter table public.landing_pages add column intent text;

select private.apply_rls('channel_configs', '{owner,commercial_manager,media,sales,finance}', '{owner,commercial_manager,media}');
select private.apply_rls('touchpoints', '{owner,commercial_manager,sales,media}', null);
select private.apply_rls('ad_search_terms', '{owner,commercial_manager,media,finance}', '{owner,media}');
select private.apply_rls('ad_authorizations', '{owner,commercial_manager,media}', '{owner}');
drop policy ad_authorizations_delete on public.ad_authorizations;
select private.apply_rls('ad_recommendations', '{owner,commercial_manager,media}', '{owner,media}');
select private.apply_rls('creative_briefs', '{owner,commercial_manager,media,sales}', '{owner,commercial_manager,media,sales}');
select private.apply_rls('creative_assets', '{owner,commercial_manager,media,sales}', '{owner,commercial_manager,media,sales}');
create trigger audit_ad_authorizations after insert or update on public.ad_authorizations
  for each row execute function private.audit();
