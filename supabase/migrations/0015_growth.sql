-- 0015: catálogo comercial, kits, parcerias, compras públicas, retenção e aprendizado. Somente aditiva.

-- Custo e condições ficam fora de products, que alimenta o site público.
create table public.product_commercials (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  product_id uuid not null,
  cost_cents bigint check (cost_cents >= 0),
  -- [{"min_quantity":50,"unit_price_cents":1200}]
  price_tiers jsonb not null default '[]' check (jsonb_typeof(price_tiers) = 'array'),
  technique text,
  supplier_lead_days int check (supplier_lead_days >= 0),
  art_days int check (art_days >= 0),
  personalization_days int check (personalization_days >= 0),
  freight_note text,
  min_margin_bps int check (min_margin_bps between 0 and 10000),
  conditions text,
  reviewed_at timestamptz,
  unique (workspace_id, id),
  unique (workspace_id, product_id),
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete cascade
);
create table public.kits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  occasion text not null,
  tier text not null check (tier in ('economy','intermediate','premium')),
  -- [{"product_id":"…","per_kit":1}]
  items jsonb not null default '[]' check (jsonb_typeof(items) = 'array'),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name, tier)
);

create table public.partnerships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid,
  name text not null check (length(name) between 2 and 200),
  kind text not null check (kind in ('advertising','events','stands','print','buffet','hr','signage','congress','franchise','endomarketing','other')),
  area text,
  potential text not null default 'unknown' check (potential in ('unknown','low','medium','high')),
  recurring boolean,
  evidence_url text check (evidence_url ~* '^https?://'),
  evidence text,
  status text not null default 'prospect' check (status in ('prospect','contacted','negotiating','active','inactive','declined')),
  proposal text,
  terms text,
  commission_bps int check (commission_bps between 0 and 10000),
  commission_approved_by uuid,
  owner_id uuid references auth.users(id) on delete set null,
  next_action text,
  next_action_at timestamptz,
  history jsonb not null default '[]',
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete set null (company_id)
);
create function private.guard_commission() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then return new; end if;
  -- Mudar o percentual derruba a aprovação anterior.
  if tg_op = 'UPDATE' and new.commission_bps is distinct from old.commission_bps
     and new.commission_approved_by is not distinct from old.commission_approved_by then
    new.commission_approved_by := null;
  end if;
  if new.commission_approved_by is not null
     and (tg_op = 'INSERT' or new.commission_approved_by is distinct from old.commission_approved_by) then
    if not private.has_role(new.workspace_id, '{owner}') then raise exception 'Somente o proprietário aprova comissão'; end if;
    new.commission_approved_by := auth.uid();
  end if;
  return new;
end $$;
create trigger guard_commission before insert or update on public.partnerships
  for each row execute function private.guard_commission();
create table public.partnership_referrals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  partnership_id uuid not null,
  opportunity_id uuid not null,
  note text,
  created_at timestamptz not null default now(),
  unique (workspace_id, partnership_id, opportunity_id),
  foreign key (workspace_id, partnership_id) references public.partnerships(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);

create table public.public_tenders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  external_id text not null,
  kind text not null default 'edital' check (kind in ('pca','edital','aviso','ata','contrato')),
  agency text not null,
  object text not null,
  items jsonb not null default '[]',
  state text,
  city text,
  published_on date,
  closes_at timestamptz,
  estimated_cents bigint,
  url text not null check (url ~* '^https?://'),
  summary text,
  requirements jsonb not null default '[]',
  unknowns text[] not null default '{}',
  eligibility text not null default 'unknown' check (eligibility in ('unknown','estimated','verified')),
  eligibility_checked_by uuid,
  changes jsonb not null default '[]',
  status text not null default 'new' check (status in ('new','analyzing','pursuing','discarded','closed')),
  opportunity_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, external_id),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete set null (opportunity_id)
);
create function private.guard_tender() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is null then
    if new.eligibility = 'verified' and new.eligibility_checked_by is null then raise exception 'Elegibilidade verificada exige uma pessoa'; end if;
    return new;
  end if;
  if new.eligibility = 'verified' and old.eligibility <> 'verified' then new.eligibility_checked_by := auth.uid(); end if;
  return new;
end $$;
create trigger guard_tender before update on public.public_tenders for each row execute function private.guard_tender();

create table public.retention_actions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid,
  opportunity_id uuid,
  kind text not null check (kind in ('satisfaction','review_referral','repurchase','recovery','occasion')),
  due_on date not null,
  title text not null,
  message text,
  basis text not null,
  status text not null default 'open' check (status in ('open','done','dismissed','blocked')),
  outcome text,
  revenue_cents bigint check (revenue_cents >= 0),
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);

create table public.experiments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  hypothesis text not null,
  metric text not null check (metric in ('reply','qualified','proposal','won')),
  variants jsonb not null check (jsonb_typeof(variants) = 'array' and jsonb_array_length(variants) >= 2),
  min_sample int not null default 30 check (min_sample >= 1),
  status text not null default 'draft' check (status in ('draft','running','stopped','concluded')),
  version int not null default 1,
  result jsonb,
  started_at timestamptz,
  ended_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, name, version)
);
create function private.guard_experiment() returns trigger language plpgsql set search_path = '' as $$
begin
  if old.status <> 'draft' and (new.variants, new.metric, new.hypothesis, new.min_sample)
     is distinct from (old.variants, old.metric, old.hypothesis, old.min_sample) then
    raise exception 'Experimento iniciado não muda: crie uma nova versão';
  end if;
  return new;
end $$;
create trigger guard_experiment before update on public.experiments for each row execute function private.guard_experiment();
create table public.experiment_assignments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  experiment_id uuid not null,
  opportunity_id uuid not null,
  variant text not null,
  assigned_at timestamptz not null default now(),
  unique (workspace_id, experiment_id, opportunity_id),
  foreign key (workspace_id, experiment_id) references public.experiments(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);

-- Toda mudança material de estratégia fica registrada e reversível.
create table public.strategy_changes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  area text not null check (area in ('icp','score_weights','sources','cadence','other')),
  before jsonb not null,
  after jsonb not null,
  reason text not null,
  proposed_by text not null,
  status text not null default 'proposed' check (status in ('proposed','applied','rejected','reverted')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);

create table public.director_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('daily','weekly','monthly')),
  period_start date not null,
  content jsonb not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, kind, period_start)
);

select private.apply_rls('product_commercials', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager}');
select private.apply_rls('kits', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager,sales}');
select private.apply_rls('partnerships', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
drop policy partnerships_delete on public.partnerships;
select private.apply_rls('partnership_referrals', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('public_tenders', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
drop policy public_tenders_delete on public.public_tenders;
select private.apply_rls('retention_actions', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
drop policy retention_actions_delete on public.retention_actions;
select private.apply_rls('experiments', '{owner,commercial_manager,sales,media}', '{owner,commercial_manager}');
drop policy experiments_delete on public.experiments;
select private.apply_rls('experiment_assignments', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
drop policy experiment_assignments_delete on public.experiment_assignments;
select private.apply_rls('strategy_changes', '{owner,commercial_manager}', '{owner}');
drop policy strategy_changes_delete on public.strategy_changes;
select private.apply_rls('director_reports', '{owner,commercial_manager}', null);
create trigger audit_partnerships after insert or update on public.partnerships for each row execute function private.audit();
create trigger audit_strategy after insert or update on public.strategy_changes for each row execute function private.audit();
