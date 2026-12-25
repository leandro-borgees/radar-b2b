-- 0012: radar de inteligência, calendário, concorrência, empresas e contatos. Somente aditiva.

alter table public.signals drop constraint signals_kind_check;
alter table public.signals add constraint signals_kind_check check (kind in
  ('exhibiting','anniversary','inauguration','launch','campaign','public_purchase','ad_lead','other',
   'fair','sponsor','organizer','expansion','franchise','convention','endomarketing','enrollment',
   'university','hiring','news','inbound','repurchase','referral','partnership','seasonal'));
alter table public.signals drop constraint signals_status_check;
alter table public.signals add constraint signals_status_check
  check (status in ('new','accepted','dismissed','expired','needs_review'));
alter table public.signals
  add column company_document text,
  add column company_domain text,
  add column published_on date,
  add column collected_at timestamptz not null default now(),
  add column validated_at timestamptz,
  add column region text,
  add column zone text,
  add column confidence smallint check (confidence between 0 and 100),
  add column fact_level text not null default 'hypothesis' check (fact_level in ('confirmed','hypothesis','forecast')),
  add column approach_from date,
  add column deadline_on date,
  add column expires_on date,
  add column priority smallint check (priority between 0 and 100),
  add column dismiss_reason text,
  add column history jsonb not null default '[]';

-- Fontes de sinais (feeds, páginas permitidas, busca). Nascem desligadas.
create table public.signal_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('rss','page','pncp','search')),
  name text not null check (length(name) between 2 and 120),
  url text check (url ~* '^https?://'),
  terms_url text,
  collection_allowed boolean not null default false,
  enabled boolean not null default false,
  frequency_hours int not null default 24 check (frequency_hours >= 1),
  config jsonb not null default '{}',
  last_run_at timestamptz,
  next_run_at timestamptz,
  health text not null default 'never_run' check (health in ('never_run','ok','error','disabled')),
  last_error text,
  last_stats jsonb not null default '{}',
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
alter table public.signals add column source_id uuid,
  add constraint signals_source_fk foreign key (workspace_id, source_id)
    references public.signal_sources(workspace_id, id) on delete set null (source_id);

create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (length(name) between 2 and 160),
  year smallint not null check (year between 2024 and 2100),
  month smallint not null check (month between 1 and 12),
  starts_on date,
  ends_on date,
  category text not null default 'seasonal' check (category in ('seasonal','fair','corporate','civic','sports')),
  segment text,
  city text,
  source_name text not null,
  source_url text check (source_url ~* '^https?://'),
  verified_at timestamptz,
  -- Sem data conferida na fonte = estimado.
  date_status text not null default 'estimated' check (date_status in ('estimated','confirmed')),
  lead_days int not null default 75 check (lead_days between 0 and 365),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name, year),
  check (date_status <> 'confirmed' or starts_on is not null)
);

create table public.competitors (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (length(name) between 2 and 160),
  site_url text check (site_url ~* '^https?://'),
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name)
);
create table public.competitor_observations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  competitor_id uuid not null,
  kind text not null check (kind in ('product','price','offer','positioning','ad')),
  title text not null,
  -- Preço só quando publicado na fonte; ausente fica nulo, nunca estimado.
  price_cents bigint check (price_cents >= 0),
  source_url text not null check (source_url ~* '^https?://'),
  note text,
  observed_at timestamptz not null default now(),
  foreign key (workspace_id, competitor_id) references public.competitors(workspace_id, id) on delete cascade
);

alter table public.companies
  add column trade_name text,
  add column segment text,
  add column cnae text,
  add column site_url text,
  add column neighborhood text,
  add column zone text,
  add column size_band text,
  add column units int,
  add column enrichment_status text not null default 'pending' check (enrichment_status in
    ('pending','partial','complete','not_found','review')),
  add column enriched_at timestamptz,
  add column dossier jsonb;

alter table public.contacts
  add column kind text not null default 'general' check (kind in
    ('general','commercial_phone','department_email','decision_maker','whatsapp_confirmed')),
  add column department text check (department in ('marketing','compras','eventos','rh','administrativo','outro')),
  add column status text not null default 'discovered' check (status in
    ('discovered','probable','validated','invalid','outdated','ineligible')),
  add column confidence smallint check (confidence between 0 and 100),
  add column validated_at timestamptz,
  -- 'technical' = sintaxe/domínio; 'human' = confirmado que pertence à empresa.
  add column validation_level text check (validation_level in ('technical','human'));

create table public.contact_evidence (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid not null,
  field text not null check (field in ('email','phone','name','job_title','department')),
  value text not null,
  source_url text,
  method text not null,
  confidence smallint check (confidence between 0 and 100),
  observed_at timestamptz not null default now(),
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade
);
create index on public.contact_evidence (workspace_id, contact_id);

-- Supressão por canal. Vale mais que qualquer pontuação ou cadência.
create table public.suppressions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null check (channel in ('email','phone','whatsapp','any')),
  value text not null check (length(value) between 3 and 200),
  reason text not null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, channel, value)
);

select private.apply_rls('signal_sources', '{owner,commercial_manager,sales}', '{owner,commercial_manager}');
select private.apply_rls('calendar_events', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager}');
select private.apply_rls('competitors', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager}');
select private.apply_rls('competitor_observations', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager,sales}');
select private.apply_rls('contact_evidence', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('suppressions', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
-- Descadastro não é apagado nem reescrito pela API.
drop policy suppressions_delete on public.suppressions;
drop policy suppressions_update on public.suppressions;
