-- 0010: sinais (qualquer indício de que uma empresa pode precisar de brindes).
-- Somente aditiva: uma tabela nova, índice e RLS.
create table public.signals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in
    ('exhibiting','anniversary','inauguration','launch','campaign','public_purchase','ad_lead','other')),
  company_id uuid,
  company_name text not null check (length(company_name) between 2 and 200),
  description text not null check (length(description) between 3 and 1000),
  occurs_on date,
  city text,
  source_name text not null check (length(source_name) between 1 and 120),
  source_url text check (source_url ~* '^https?://'),
  evidence text check (length(evidence) <= 2000),
  score smallint check (score between 0 and 100),
  status text not null default 'new' check (status in ('new','accepted','dismissed')),
  opportunity_id uuid,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, dedupe_key),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade,
  foreign key (workspace_id, opportunity_id) references public.opportunities(workspace_id, id) on delete cascade
);
create index signals_list on public.signals (workspace_id, status, created_at desc);

select private.apply_rls('signals', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
-- Como na 0006: não se apaga pela API. Descartado fica guardado para não voltar na próxima coleta.
drop policy signals_delete on public.signals;
