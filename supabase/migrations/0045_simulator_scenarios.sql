-- R3-12: cenários salvos do simulador. Só acrescenta; sem ela o simulador funciona e não salva.
-- Reversão: drop table public.simulator_scenarios;
create table public.simulator_scenarios (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (length(name) between 2 and 80),
  kind text not null check (kind in ('weekly','goal')),
  -- Só as premissas; o resultado é recalculado na tela.
  inputs jsonb not null check (jsonb_typeof(inputs) = 'object'),
  from_history boolean not null default false,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  unique (workspace_id, id)
);
create index on public.simulator_scenarios (workspace_id, created_at desc);
select private.apply_rls('simulator_scenarios', '{owner,commercial_manager,finance}', '{owner,commercial_manager}');
create trigger audit_simulator_scenarios after insert or update or delete on public.simulator_scenarios
  for each row execute function private.audit();
