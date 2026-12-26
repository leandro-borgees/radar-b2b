-- R3-02: briefing do diretor, plano do dia e decisões do operador. Somente aditiva; o app funciona sem ela.
-- Só o servidor grava; a leitura é da gestão (o conteúdo tem valores e nomes).
create table public.director_briefings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('daily','weekly')),
  period_start date not null,
  content jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, kind, period_start)
);
select private.apply_rls('director_briefings', '{owner,commercial_manager}', null);

create table public.director_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  day date not null,
  key text not null,
  title text not null,
  href text not null,
  opportunity_id uuid,
  agent_task_id uuid,
  score int not null,
  reasons jsonb not null default '[]',
  next_action text not null,
  dependency text,
  status text not null default 'suggested'
    check (status in ('suggested','approved','returned','rejected','taken_over','paused')),
  note text,
  round int not null default 0,
  crm_task_id uuid,
  -- Execução de Skill disparada pela aprovação.
  skill_task_id uuid,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, day, key)
);
select private.apply_rls('director_items', '{owner,commercial_manager}', null);
