-- 0004: conexões, WhatsApp, anúncios, conversões, importação e IA
create table public.connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null check (provider in ('google_ads','instagram_ads','whatsapp')),
  external_account_id text not null,
  display_name text not null,
  status text not null default 'pending' check (status in ('pending','connected','error','disabled','demo')),
  api_version text,
  permissions text[] not null default '{}',
  config jsonb not null default '{}',
  last_checked_at timestamptz,
  last_error text,
  unique (workspace_id, id),
  unique (provider, external_account_id)
);
-- Tokens cifrados pela aplicação. Sem política: só o servidor (service_role) acessa.
create table public.connection_secrets (
  connection_id uuid primary key references public.connections(id) on delete cascade,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);
alter table public.connection_secrets enable row level security;

create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid,
  contact_id uuid,
  opportunity_id uuid,
  phone text not null,
  assignee_id uuid references auth.users(id) on delete set null,
  status text not null default 'open' check (status in ('open','needs_human','closed')),
  last_inbound_at timestamptz,
  referral jsonb,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, phone),
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null,
  direction text not null check (direction in ('in','out','note','manual_log')),
  body text,
  media jsonb,
  provider_message_id text,
  idempotency_key text,
  status text not null default 'recorded' check (status in ('recorded','queued','accepted','sent','delivered','read','failed','blocked','received')),
  status_detail text,
  template_id uuid,
  actor_id uuid,
  created_at timestamptz not null default now(),
  unique (workspace_id, provider_message_id),
  unique (workspace_id, idempotency_key),
  foreign key (workspace_id, conversation_id) references public.conversations(workspace_id, id) on delete cascade
);
create index on public.messages (workspace_id, conversation_id, created_at);
create table public.message_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  kind text not null default 'quick_reply' check (kind in ('quick_reply','provider_template')),
  category text not null default 'utility' check (category in ('utility','marketing','authentication')),
  language text not null default 'pt_BR',
  body text not null,
  internal_approved_at timestamptz,
  provider_status text,
  unique (workspace_id, id),
  unique (workspace_id, name, language)
);
create table public.automations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('briefing_ack','missing_info','proposal_followup','reactivation')),
  template_id uuid,
  delay_hours int not null default 24,
  max_steps int not null default 2,
  send_from_hour int not null default 9,
  send_to_hour int not null default 18,
  enabled boolean not null default false,
  unique (workspace_id, id),
  foreign key (workspace_id, template_id) references public.message_templates(workspace_id, id) on delete cascade
);
create table public.sequences (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  automation_id uuid not null,
  contact_id uuid not null,
  opportunity_id uuid,
  step int not null default 0,
  status text not null default 'active' check (status in ('active','paused','stopped','done')),
  stop_reason text,
  next_at timestamptz,
  dedupe_key text not null,
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, automation_id) references public.automations(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  dedupe_key text not null,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, dedupe_key)
);
alter table public.webhook_events enable row level security;

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid,
  channel text not null check (channel in ('google_search','instagram')),
  name text not null,
  status text not null default 'draft' check (status in ('draft','pending_approval','approved','publishing','active','paused','error')),
  daily_budget_cents bigint not null check (daily_budget_cents > 0),
  spec jsonb not null default '{}',
  spec_hash text,
  approved_hash text,
  approved_by uuid,
  approved_at timestamptz,
  external_id text,
  effective_config jsonb,
  last_error text,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade
);
create table public.campaign_changes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid not null,
  actor_id uuid default auth.uid(),
  change jsonb not null,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, campaign_id) references public.campaigns(workspace_id, id) on delete cascade
);
create table public.ad_metrics (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  channel text not null check (channel in ('google_search','instagram')),
  campaign_external_id text not null,
  creative_key text not null default '',
  day date not null,
  currency char(3) not null default 'BRL',
  timezone text not null default 'America/Sao_Paulo',
  cost_cents bigint not null default 0,
  impressions bigint not null default 0,
  clicks bigint not null default 0,
  source text not null check (source in ('api','file','demo')),
  unique (workspace_id, channel, campaign_external_id, creative_key, day)
);
create table public.conversion_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null,
  provider text not null check (provider in ('google','meta')),
  kind text not null check (kind in ('qualified_quote','sale_won')),
  event_id text not null,
  value_cents bigint,
  payload jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending','accepted','rejected','skipped')),
  detail text,
  occurred_at timestamptz not null,
  sent_at timestamptz,
  unique (workspace_id, provider, event_id),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
create table public.import_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null,
  file_name text not null,
  file_hash text not null,
  mapping jsonb not null default '{}',
  total_rows int not null default 0,
  ok_rows int not null default 0,
  errors jsonb not null default '[]',
  status text not null default 'preview' check (status in ('preview','done','failed')),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, kind, file_hash)
);
create table public.past_orders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid not null,
  contact_id uuid,
  batch_id uuid,
  ordered_on date not null,
  item text not null,
  quantity int,
  event_name text,
  art_reference text,
  amount_cents bigint,
  external_key text not null,
  unique (workspace_id, external_key),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, batch_id) references public.import_batches(workspace_id, id) on delete cascade
);
create table public.ai_usage (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  purpose text not null,
  tokens int not null default 0,
  created_at timestamptz not null default now()
);

-- Verba: aprovação só por quem pode, amarrada ao conteúdo aprovado.
create function private.guard_campaign() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null then
    if (new.approved_hash, new.approved_by, new.approved_at) is distinct from (old.approved_hash, old.approved_by, old.approved_at)
       and not private.has_role(new.workspace_id, '{owner}') then
      raise exception 'Somente o proprietário aprova verba';
    end if;
    if (new.status, new.external_id, new.effective_config) is distinct from (old.status, old.external_id, old.effective_config)
       and new.status in ('publishing','active') then
      raise exception 'Publicação é feita pelo servidor';
    end if;
  end if;
  if (new.spec, new.daily_budget_cents, new.channel) is distinct from (old.spec, old.daily_budget_cents, old.channel) then
    new.approved_hash := null; new.approved_by := null; new.approved_at := null;
    if new.status = 'approved' then new.status := 'draft'; end if;
  end if;
  return new;
end $$;
create trigger guard_campaign before update on public.campaigns for each row execute function private.guard_campaign();
create function private.guard_campaign_insert() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null and (new.status <> 'draft' or new.approved_hash is not null or new.external_id is not null) then
    raise exception 'Campanha nasce como rascunho';
  end if;
  return new;
end $$;
create trigger guard_campaign_insert before insert on public.campaigns for each row execute function private.guard_campaign_insert();

select private.apply_rls('connections', '{owner,commercial_manager,sales,media}', '{owner}');
select private.apply_rls('conversations', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('messages', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('message_templates', '{owner,commercial_manager,sales}', '{owner,commercial_manager}');
select private.apply_rls('automations', '{owner,commercial_manager,sales}', '{owner,commercial_manager}');
select private.apply_rls('sequences', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
select private.apply_rls('campaigns', '{owner,commercial_manager,media}', '{owner,media}');
select private.apply_rls('campaign_changes', '{owner,commercial_manager,media}', '{owner,media}');
select private.apply_rls('ad_metrics', '{owner,commercial_manager,media,finance}', '{owner,media}');
select private.apply_rls('conversion_events', '{owner,commercial_manager,media}', null);
select private.apply_rls('import_batches', '{owner,commercial_manager}', '{owner,commercial_manager}');
select private.apply_rls('past_orders', '{owner,commercial_manager,sales,finance}', '{owner,commercial_manager}');
select private.apply_rls('ai_usage', '{owner}', null);

create trigger audit_connections after insert or update or delete on public.connections for each row execute function private.audit();
create trigger audit_campaigns after insert or update or delete on public.campaigns for each row execute function private.audit();
