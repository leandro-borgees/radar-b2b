-- 0011: fundação multiagentes. Somente aditiva. Reversão: docs/radar-2.0/OPERACAO.md.

-- Configuração comercial e de automação por operação.
create table public.radar_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  goals text,
  icp text,
  icp_confirmed_at timestamptz,
  segments text[] not null default '{}',
  regions text[] not null default '{}',
  priority_zones text[] not null default '{}',
  target_ticket_cents bigint check (target_ticket_cents >= 0),
  target_margin_bps int check (target_margin_bps between 0 and 10000),
  monthly_media_budget_cents bigint not null default 0 check (monthly_media_budget_cents >= 0),
  ai_monthly_token_limit int check (ai_monthly_token_limit >= 0),
  daily_capacity int not null default 20 check (daily_capacity between 1 and 1000),
  score_weights jsonb not null default
    '{"intent":30,"icp":20,"timing":15,"value":15,"contact":15,"region":5}',
  channels jsonb not null default '{}',
  -- Interruptor geral: com true, nenhum agente executa.
  automations_paused boolean not null default false,
  updated_at timestamptz not null default now()
);

create table public.agent_configs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  agent text not null check (agent ~ '^[a-z_]{3,30}$'),
  enabled boolean not null default false,
  autonomy text not null default 'suggest' check (autonomy in ('suggest','draft','execute')),
  disabled_tools text[] not null default '{}',
  model_tier text not null default 'standard' check (model_tier in ('economy','standard','advanced')),
  schedule_hours int check (schedule_hours between 1 and 720),
  max_runs_per_day int not null default 20 check (max_runs_per_day between 0 and 500),
  max_tokens_per_run int not null default 30000 check (max_tokens_per_run between 0 and 500000),
  timeout_seconds int not null default 120 check (timeout_seconds between 10 and 240),
  max_concurrency int not null default 1 check (max_concurrency between 1 and 5),
  version int not null default 1,
  next_run_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, agent)
);
create function private.bump_agent_version() returns trigger language plpgsql set search_path = '' as $$
begin
  if (new.enabled, new.autonomy, new.disabled_tools, new.model_tier, new.schedule_hours, new.max_runs_per_day,
      new.max_tokens_per_run, new.timeout_seconds, new.max_concurrency)
     is distinct from (old.enabled, old.autonomy, old.disabled_tools, old.model_tier, old.schedule_hours, old.max_runs_per_day,
      old.max_tokens_per_run, old.timeout_seconds, old.max_concurrency) then
    new.version := old.version + 1;
    new.updated_at := now();
  end if;
  return new;
end $$;
create trigger bump_agent_version before update on public.agent_configs
  for each row execute function private.bump_agent_version();

create table public.agent_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  agent text not null,
  kind text not null,
  title text not null check (length(title) between 3 and 200),
  input jsonb not null default '{}',
  status text not null default 'queued' check (status in
    ('queued','running','waiting_approval','waiting_human','done','failed','cancelled','rejected')),
  priority smallint not null default 50 check (priority between 0 and 100),
  depends_on uuid[] not null default '{}',
  parent_task_id uuid,
  dedupe_key text,
  output jsonb,
  summary text,
  error text,
  attempts int not null default 0,
  created_by uuid,
  review_note text,
  reviewed_at timestamptz,
  scheduled_for timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, parent_task_id) references public.agent_tasks(workspace_id, id) on delete cascade
);
create index on public.agent_tasks (workspace_id, status, created_at desc);

create table public.agent_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  task_id uuid not null,
  agent text not null,
  config_version int not null,
  status text not null default 'running' check (status in ('running','ok','error','cancelled')),
  provider text,
  model text,
  tokens int not null default 0,
  cost_micros bigint,
  -- 'ai' quando um modelo respondeu; 'rules' para o resultado determinístico.
  source text not null default 'rules' check (source in ('ai','rules')),
  summary text,
  evidence jsonb not null default '[]',
  actions jsonb not null default '[]',
  error text,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (workspace_id, id),
  foreign key (workspace_id, task_id) references public.agent_tasks(workspace_id, id) on delete cascade
);
create index on public.agent_runs (workspace_id, agent, started_at desc);

create table public.tool_calls (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  run_id uuid not null,
  tool text not null,
  ok boolean not null,
  detail text,
  created_at timestamptz not null default now(),
  foreign key (workspace_id, run_id) references public.agent_runs(workspace_id, id) on delete cascade
);
create index on public.tool_calls (workspace_id, run_id);

create table public.agent_memory (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  agent text not null,
  key text not null check (length(key) between 1 and 200),
  value jsonb not null,
  source text not null,
  updated_at timestamptz not null default now(),
  unique (workspace_id, agent, key)
);

-- Aprovações: conteúdo, valor e prazo exatos. Só o servidor grava; a decisão passa por decide_approval.
create table public.approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  action_kind text not null,
  subject text not null,
  title text not null,
  content jsonb not null,
  content_hash text not null,
  amount_cents bigint check (amount_cents >= 0),
  status text not null default 'pending' check (status in ('pending','approved','rejected','revoked','used')),
  task_id uuid,
  expires_at timestamptz not null,
  decided_by uuid,
  decided_at timestamptz,
  used_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  foreign key (workspace_id, task_id) references public.agent_tasks(workspace_id, id) on delete cascade
);
create index on public.approvals (workspace_id, status, created_at desc);

-- O proprietário aprova exatamente o que viu: o hash enviado tem de ser o atual.
create function public.decide_approval(p_id uuid, p_approve boolean, p_hash text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare a public.approvals;
begin
  select * into a from public.approvals where id = p_id for update;
  if a.id is null or not private.has_role(a.workspace_id, '{owner}') then return false; end if;
  if a.status <> 'pending' or a.expires_at <= now() or a.content_hash <> p_hash then return false; end if;
  update public.approvals set status = case when p_approve then 'approved' else 'rejected' end,
    decided_by = auth.uid(), decided_at = now() where id = p_id;
  insert into public.audit_log (workspace_id, actor_id, action, entity, entity_id, detail)
    values (a.workspace_id, auth.uid(), case when p_approve then 'approve' else 'reject' end, 'approvals', a.id::text,
      jsonb_build_object('hash', a.content_hash, 'amount_cents', a.amount_cents, 'action_kind', a.action_kind));
  return true;
end $$;
revoke all on function public.decide_approval(uuid, boolean, text) from public, anon;
grant execute on function public.decide_approval(uuid, boolean, text) to authenticated;

create function public.revoke_approvals(p_ws uuid)
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  if not private.has_role(p_ws, '{owner}') then return 0; end if;
  update public.approvals set status = 'revoked' where workspace_id = p_ws and status in ('pending','approved');
  get diagnostics n = row_count;
  insert into public.audit_log (workspace_id, actor_id, action, entity, detail)
    values (p_ws, auth.uid(), 'revoke_all', 'approvals', jsonb_build_object('count', n));
  return n;
end $$;
revoke all on function public.revoke_approvals(uuid) from public, anon;
grant execute on function public.revoke_approvals(uuid) to authenticated;

-- Usa a aprovação uma única vez, só com o mesmo conteúdo, valor dentro do aprovado e no prazo.
create function public.consume_approval(p_ws uuid, p_id uuid, p_hash text, p_amount bigint default null)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare n int;
begin
  update public.approvals set status = 'used', used_at = now()
  where id = p_id and workspace_id = p_ws and status = 'approved' and content_hash = p_hash
    and expires_at > now() and (p_amount is null or (amount_cents is not null and p_amount <= amount_cents));
  get diagnostics n = row_count;
  return n = 1;
end $$;
revoke all on function public.consume_approval(uuid, uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.consume_approval(uuid, uuid, text, bigint) to service_role;

-- Pega a tarefa para execução respeitando pausa, habilitação, dependências, concorrência e teto diário.
-- Devolve 'ok' ou o motivo. p_manual: pedido direto do operador dispensa "enabled", nunca a pausa geral.
create function public.claim_agent_task(p_task uuid, p_manual boolean default false)
returns text language plpgsql security invoker set search_path = '' as $$
declare t public.agent_tasks; c public.agent_configs; running int; today_runs int;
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
  select count(*) into today_runs from public.agent_runs
    where workspace_id = t.workspace_id and agent = t.agent and started_at > now() - interval '24 hours';
  if today_runs >= coalesce(c.max_runs_per_day, 20) then return 'daily_limit'; end if;
  update public.agent_tasks set status = 'running', started_at = now(), attempts = attempts + 1, error = null
    where id = p_task;
  return 'ok';
end $$;
revoke all on function public.claim_agent_task(uuid, boolean) from public, anon, authenticated;
grant execute on function public.claim_agent_task(uuid, boolean) to service_role;

-- Orçamento de IA: reserva antes de gastar, sem corrida entre execuções simultâneas.
alter table public.ai_usage add column agent text, add column provider text, add column model text,
  add column cost_micros bigint;
create function public.reserve_ai_tokens(p_ws uuid, p_purpose text, p_estimate int, p_limit int)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare used bigint; id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('ai:' || p_ws::text, 0));
  select coalesce(sum(tokens), 0) into used from public.ai_usage
    where workspace_id = p_ws
      and created_at >= date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  if used + p_estimate > p_limit then return null; end if;
  insert into public.ai_usage (workspace_id, purpose, tokens) values (p_ws, p_purpose, p_estimate) returning ai_usage.id into id;
  return id;
end $$;
revoke all on function public.reserve_ai_tokens(uuid, text, int, int) from public, anon, authenticated;
grant execute on function public.reserve_ai_tokens(uuid, text, int, int) to service_role;

-- Conversas com o assistente Radar IA.
create table public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null,
  role text not null check (role in ('user','assistant')),
  body text not null,
  sources jsonb not null default '[]',
  task_id uuid,
  created_at timestamptz not null default now()
);
create index on public.assistant_messages (workspace_id, user_id, created_at);

select private.apply_rls('radar_settings', '{owner,commercial_manager,sales,media,finance}', '{owner,commercial_manager}');
drop policy radar_settings_delete on public.radar_settings;
select private.apply_rls('agent_configs', '{owner,commercial_manager,sales}', '{owner}');
drop policy agent_configs_delete on public.agent_configs;
select private.apply_rls('agent_tasks', '{owner,commercial_manager,sales}', null);
select private.apply_rls('agent_runs', '{owner,commercial_manager,sales}', null);
select private.apply_rls('tool_calls', '{owner,commercial_manager}', null);
select private.apply_rls('agent_memory', '{owner,commercial_manager}', null);
select private.apply_rls('approvals', '{owner,commercial_manager}', null);
alter table public.assistant_messages enable row level security;
create policy assistant_own on public.assistant_messages for select to authenticated
  using (user_id = (select auth.uid()) and private.is_member(workspace_id));

create trigger audit_radar_settings after insert or update on public.radar_settings
  for each row execute function private.audit();
create trigger audit_agent_configs after insert or update on public.agent_configs
  for each row execute function private.audit();
