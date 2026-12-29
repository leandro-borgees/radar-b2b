-- R38-10 escrita opcional no Google (rascunho no Gmail e evento na própria agenda) e R38-18 origem da
-- referência manual. Somente aditiva: sem ela a leitura segue igual e nada é escrito no Google.
-- Reversão: drop table public.google_writes; apagar conexões google_gmail_write/google_calendar_write,
--   restaurar o check de connections como na 0060 e alter table public.processes drop column baseline_kind.

alter table public.connections drop constraint connections_provider_check;
alter table public.connections add constraint connections_provider_check check (provider in
  ('google_ads','instagram_ads','whatsapp','google_gmail','google_drive','google_calendar','meta_social','google_business',
   'google_gmail_write','google_calendar_write'));

-- Uma linha por objeto remoto (rascunho ou evento). Aprovação fixa o conteúdo pelo hash.
create table public.google_writes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null,
  kind text not null check (kind in ('gmail_draft','calendar_event')),
  action text not null default 'create' check (action in ('create','update','cancel')),
  payload jsonb not null default '{}',
  payload_hash text not null,
  state text not null default 'draft' check (state in ('draft','sending','uncertain','done','failed','cancelled')),
  remote_id text,
  error text,
  created_by uuid not null,
  approved_by uuid,
  approved_at timestamptz,
  confirmed_at timestamptz,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  check (state <> 'done' or remote_id is not null),
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade
);
create index on public.google_writes (workspace_id, created_at desc);
-- Só o servidor grava.
alter table public.google_writes enable row level security;
create policy google_writes_read on public.google_writes for select to authenticated
  using (private.has_role(workspace_id, '{owner,commercial_manager}'::public.member_role[]));

-- Sem marca, a referência vale como estimada.
alter table public.processes add column baseline_kind text check (baseline_kind in ('measured','estimated'));

-- R38-03: espelho somente leitura das campanhas criadas fora do Radar. Separado de campaigns de propósito:
-- nada aqui entra em verba, métricas ou mudanças. Reversão: drop table public.ad_external_campaigns.
create table public.ad_external_campaigns (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null,
  external_id text not null,
  name text not null,
  status text not null,
  currency text,
  daily_budget_cents bigint,
  seen_at timestamptz not null default now(),
  changed_at timestamptz not null default now(),
  removed_at timestamptz,
  primary key (workspace_id, connection_id, external_id),
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade
);
alter table public.ad_external_campaigns enable row level security;
create policy ad_external_campaigns_read on public.ad_external_campaigns for select to authenticated
  using (private.has_role(workspace_id, '{owner,commercial_manager}'::public.member_role[]));
