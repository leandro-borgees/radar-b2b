-- Rascunhos editáveis da fila de reativação (a fila em si é calculada).
create table public.reactivation_drafts (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  company_id uuid not null,
  body text not null check (length(body) <= 2000),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, company_id),
  foreign key (workspace_id, company_id) references public.companies(workspace_id, id) on delete cascade
);
select private.apply_rls('reactivation_drafts', '{owner,commercial_manager,sales}', '{owner,commercial_manager,sales}');
