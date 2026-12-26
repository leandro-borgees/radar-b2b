-- R3-12: meta mensal em pedidos fechados e marcação do que não é receita. Só acrescenta; o app funciona sem ela.
create table public.revenue_goals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  target_cents bigint not null check (target_cents > 0),
  -- Hipóteses digitadas para o simulador; nulas usam o histórico, quando há amostra.
  ticket_cents bigint check (ticket_cents > 0),
  lead_to_proposal_bps int check (lead_to_proposal_bps between 1 and 10000),
  proposal_to_order_bps int check (proposal_to_order_bps between 1 and 10000),
  created_at timestamptz not null default now(),
  unique (workspace_id, month)
);
select private.apply_rls('revenue_goals', '{owner,commercial_manager,finance}', '{owner,commercial_manager}');

-- Pedido de teste, simulado ou duplicado não conta como receita. Apagar a linha desfaz.
create table public.revenue_exclusions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  opportunity_id uuid not null,
  reason text not null check (reason in ('test','simulation','duplicate')),
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, opportunity_id),
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
-- Quem vê relatórios precisa ler as exclusões, ou o número mudaria conforme o papel.
select private.apply_rls('revenue_exclusions', '{owner,commercial_manager,sales,finance,media}', '{owner,commercial_manager}');

-- Autoria é de quem está logado; a trilha fica no audit_log, gravada pelo servidor.
create function private.stamp_exclusion_author() returns trigger language plpgsql set search_path = '' as $$
begin
  if (select auth.uid()) is not null then new.created_by := (select auth.uid()); end if;
  return new;
end $$;
create trigger revenue_exclusions_author before insert or update on public.revenue_exclusions
  for each row execute function private.stamp_exclusion_author();
