-- 0021: registro das pesquisas na web (pedido, consultas, resultados com URL/data/trecho, custo). Somente aditiva.
create table public.research_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  request text not null check (length(request) between 5 and 500),
  provider text not null,
  model text not null,
  status text not null check (status in ('done','error')),
  error text,
  queries jsonb not null default '[]',
  results jsonb not null default '[]',
  searches int not null default 0 check (searches >= 0),
  tokens int not null default 0 check (tokens >= 0),
  cost_micros bigint check (cost_micros >= 0),
  found int not null default 0,
  duplicates int not null default 0,
  added int not null default 0,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create index research_runs_list on public.research_runs (workspace_id, created_at desc);

select private.apply_rls('research_runs', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
-- Registro histórico: a API não altera nem apaga (a cota diária conta estas linhas).
drop policy research_runs_update on public.research_runs;
drop policy research_runs_delete on public.research_runs;
