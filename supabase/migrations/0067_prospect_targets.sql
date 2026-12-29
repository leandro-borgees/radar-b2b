-- 0067: alvos de captação automática (CNAE+UF+cidade) e marcação de empresa achada pela varredura.
-- Aditiva. Sem rodar o job novo (Task 3), nada muda no comportamento atual.
create table public.prospect_targets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  segment text not null,
  priority text not null check (priority in ('A','B','C')),
  cnae text not null check (cnae ~ '^[0-9]{7}$'),
  uf text not null check (uf ~ '^[A-Z]{2}$'),
  city text not null,
  weight int not null default 0,
  active boolean not null default true,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, cnae, uf, city)
);
select private.apply_rls('prospect_targets', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');

alter table public.companies add column prospect_status text check (prospect_status in ('new','reviewed','dismissed'));
alter table public.companies add column prospect_score int;
alter table public.companies add column prospect_found_at timestamptz;
