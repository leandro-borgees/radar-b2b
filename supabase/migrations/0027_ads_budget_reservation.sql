-- Q22-04: reserva durável das mudanças em anúncios. Uma mudança por vez em cada conta de anúncios:
-- o executor reserva a conta antes de conferir limites, e o índice único é quem serializa.
-- Só o servidor (service_role) escreve.
create table public.ad_budget_reservations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  connection_id uuid not null,
  authorization_id uuid not null,
  campaign_id uuid not null,
  approval_id uuid not null,
  action text not null check (action in ('set_budget','pause','resume')),
  external_id text not null,
  new_daily_budget_cents bigint,
  previous_daily_budget_cents bigint,
  -- reserved: em andamento; uncertain: o envio pode ter acontecido e ninguém confirmou.
  status text not null default 'reserved' check (status in ('reserved','applied','failed','uncertain')),
  attempted_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (workspace_id, approval_id),
  foreign key (workspace_id, authorization_id) references public.ad_authorizations(workspace_id, id) on delete cascade,
  foreign key (workspace_id, connection_id) references public.connections(workspace_id, id) on delete cascade,
  foreign key (workspace_id, campaign_id) references public.campaigns(workspace_id, id) on delete cascade
);
create unique index ad_budget_reservations_one_running on public.ad_budget_reservations (workspace_id, connection_id)
  where status = 'reserved';
create index ad_budget_reservations_open on public.ad_budget_reservations (workspace_id, connection_id, status);
create index ad_budget_reservations_frequency on public.ad_budget_reservations (workspace_id, authorization_id, attempted_at);
select private.apply_rls('ad_budget_reservations', '{owner,commercial_manager,media}', null);

-- Encerra uma mudança incerta e grava na campanha o que foi lido, numa transação só: uma conferência
-- atrasada de uma reserva já encerrada não sobrescreve a verba de uma mudança mais nova.
create function public.settle_uncertain_ad_change(p_ws uuid, p_id uuid, p_status text, p_budget bigint, p_campaign_status text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare r public.ad_budget_reservations;
begin
  update public.ad_budget_reservations set status = p_status, resolved_at = now(),
    note = 'Conferido pela leitura na plataforma.'
  where id = p_id and workspace_id = p_ws and status = 'uncertain' and p_status in ('applied','failed')
  returning * into r;
  if r.id is null then return false; end if;
  if r.action = 'set_budget' then
    update public.campaigns set daily_budget_cents = p_budget where id = r.campaign_id and workspace_id = p_ws;
  else
    update public.campaigns set status = p_campaign_status where id = r.campaign_id and workspace_id = p_ws;
  end if;
  return true;
end $$;
revoke all on function public.settle_uncertain_ad_change(uuid, uuid, text, bigint, text) from public, anon, authenticated;
grant execute on function public.settle_uncertain_ad_change(uuid, uuid, text, bigint, text) to service_role;

-- Quando a métrica foi importada: um dia só conta como encerrado se a importação veio depois dele.
-- Linhas antigas ficam nulas (contam pela verba cheia até reimportar).
alter table public.ad_metrics add column imported_at timestamptz;
create function private.stamp_imported_at() returns trigger language plpgsql set search_path = '' as $$
begin
  new.imported_at := now();
  return new;
end $$;
create trigger stamp_ad_metrics before insert or update on public.ad_metrics
  for each row execute function private.stamp_imported_at();
