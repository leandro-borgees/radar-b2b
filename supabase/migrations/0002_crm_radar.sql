-- 0002: CRM, carteira protegida e radar de eventos
create table public.companies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  document text check (document ~ '^[0-9]{11}$|^[0-9]{14}$'),
  domain text,
  aliases text[] not null default '{}',
  city text,
  state text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create unique index on public.companies (workspace_id, document) where document is not null;
create unique index on public.companies (workspace_id, lower(domain)) where domain is not null;
create index on public.companies (workspace_id, lower(name));

create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid,
  name text not null,
  job_title text,
  email text,
  phone text,
  source text not null,
  whatsapp_permission text not null default 'unknown' check (whatsapp_permission in ('unknown','transactional','marketing','opted_out')),
  permission_source text,
  permission_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade
);
create unique index on public.contacts (workspace_id, phone) where phone is not null;

create table public.protected_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  partner_id uuid,
  company_name text not null,
  document text,
  domain text,
  aliases text[] not null default '{}',
  rules text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, partner_id) references public.partners(workspace_id, id) on delete cascade
);
create table public.protection_exceptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid not null,
  justification text not null check (length(justification) >= 10),
  granted_by uuid default auth.uid(),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade
);
create table public.funnel_stages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  position int not null,
  kind text not null default 'open' check (kind in ('open','won','lost','repurchase')),
  unique (workspace_id, id),
  unique (workspace_id, name)
);
create table public.event_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('feed','api','public_list','manual','import')),
  url text,
  terms_url text,
  collection_allowed boolean not null default false,
  segment text,
  region text,
  frequency_hours int not null default 24 check (frequency_hours >= 1),
  config jsonb not null default '{}',
  last_run_at timestamptz,
  next_run_at timestamptz,
  health text not null default 'never_run' check (health in ('never_run','ok','error','disabled')),
  last_error text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create table public.source_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source_id uuid not null,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text not null default 'running' check (status in ('running','ok','error')),
  stats jsonb not null default '{}',
  error text,
  foreign key (workspace_id, source_id) references public.event_sources(workspace_id, id) on delete cascade
);
create table public.events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  source_id uuid,
  series_key text not null,
  edition text not null,
  name text not null,
  organizer text,
  city text,
  state text,
  segment text,
  starts_on date,
  ends_on date,
  url text,
  list_status text not null default 'unknown' check (list_status in ('unknown','not_published','published')),
  published_at date,
  verified_at timestamptz,
  date_changed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, series_key, edition),
  foreign key (workspace_id, source_id) references public.event_sources(workspace_id, id) on delete cascade
);
create table public.participations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  event_id uuid not null,
  company_id uuid not null,
  role text not null default 'expositor' check (role in ('expositor','organizador','agencia','patrocinador','outro')),
  booth text,
  evidence_url text,
  observed_at timestamptz not null default now(),
  verified_at timestamptz not null default now(),
  history jsonb not null default '[]',
  unique (workspace_id, id),
  unique (workspace_id, event_id, company_id),
  foreign key (workspace_id, event_id) references public.events(workspace_id, id) on delete cascade,
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade
);
create table public.match_reviews (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  incoming jsonb not null,
  candidate_id uuid not null,
  event_id uuid,
  status text not null default 'pending' check (status in ('pending','merged','distinct')),
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, candidate_id) references public.companies(workspace_id, id) on delete cascade
);
create table public.opportunities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid,
  contact_id uuid,
  event_id uuid,
  stage_id uuid not null,
  owner_id uuid references auth.users(id) on delete set null,
  title text not null,
  signal text not null default 'observed_participation' check (signal in
    ('observed_participation','public_request','confirmed_interest','quote_received')),
  signal_reason text not null,
  signal_quality text not null default 'medium' check (signal_quality in ('low','medium','high')),
  first_origin jsonb not null default '{"channel":"unknown"}',
  attributed_origin jsonb not null default '{"channel":"unknown"}',
  desired_delivery date,
  approach_by date,
  viability_note text,
  next_action text,
  next_action_at timestamptz,
  loss_reason text,
  needs_triage boolean not null default false,
  qualified_at timestamptz,
  won_at timestamptz,
  dedupe_key text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, event_id) references public.events(workspace_id, id) on delete cascade,
  foreign key (workspace_id, stage_id) references public.funnel_stages(workspace_id, id) on delete cascade
);
create unique index on public.opportunities (workspace_id, dedupe_key) where dedupe_key is not null;
create index on public.opportunities (workspace_id, stage_id);
create table public.activities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null,
  kind text not null,
  body text,
  actor_id uuid default auth.uid(),
  occurred_at timestamptz not null default now(),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
create index on public.activities (workspace_id, opportunity_id, occurred_at desc);
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid,
  assignee_id uuid references auth.users(id) on delete set null,
  title text not null,
  due_at timestamptz,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);

-- Carteira protegida: responde apenas bloqueado ou não, sem expor a carteira.
create function public.is_company_protected(ws uuid, company uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select case when (select auth.uid()) is not null and not private.is_member(ws) then null else
    exists (select 1 from public.companies c
      join public.protected_accounts p on p.workspace_id = c.workspace_id and p.active
      where c.workspace_id = ws and c.id = company and (
        (p.document is not null and p.document = c.document)
        or (p.domain is not null and lower(p.domain) = lower(c.domain))
        or exists (select 1 from unnest(p.aliases || p.company_name) a, unnest(c.aliases || c.name) b
                   where lower(a) = lower(b))))
    and not exists (select 1 from public.protection_exceptions e
      where e.workspace_id = ws and e.company_id = company and e.expires_at > now())
  end
$$;
revoke all on function public.is_company_protected(uuid, uuid) from public, anon;
grant execute on function public.is_company_protected(uuid, uuid) to authenticated, service_role;

select private.apply_rls('companies', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager,sales}');
select private.apply_rls('contacts', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('protected_accounts', '{owner,commercial_manager}', '{owner,commercial_manager}');
select private.apply_rls('protection_exceptions', '{owner,commercial_manager}', '{owner,commercial_manager}');
select private.apply_rls('funnel_stages', '{owner,commercial_manager,sales,finance,media}', '{owner,commercial_manager}');
select private.apply_rls('event_sources', '{owner,commercial_manager,sales}', '{owner,commercial_manager}');
select private.apply_rls('source_runs', '{owner,commercial_manager,sales}', null);
select private.apply_rls('events', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('participations', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('match_reviews', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('opportunities', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager,sales}');
select private.apply_rls('activities', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('tasks', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');

create trigger audit_protected after insert or update or delete on public.protected_accounts for each row execute function private.audit();
create trigger audit_exceptions after insert or update or delete on public.protection_exceptions for each row execute function private.audit();
