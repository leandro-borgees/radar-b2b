-- 0026: pausa de emergência por operação e canal. Somente aditiva.
-- Reversão: drop table public.emergency_stops; alter table public.jobs drop column held_at, drop column held_run_at;

create table public.emergency_stops (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  -- Vazio = sem emergência. 'all' bloqueia todos os canais.
  channels text[] not null default '{}'
    check (channels <@ array['all','whatsapp','email','ads','media','research','integrations']),
  reason text check (char_length(reason) <= 500),
  started_by uuid,
  started_at timestamptz,
  updated_at timestamptz not null default now()
);

-- Só o proprietário liga ou desliga; a equipe apenas enxerga.
select private.apply_rls('emergency_stops', '{owner,commercial_manager,sales,media,production,finance}', '{owner}');
drop policy emergency_stops_delete on public.emergency_stops;
create trigger audit_emergency_stops after insert or update on public.emergency_stops
  for each row execute function private.audit();

-- Job retido pela emergência: não volta sozinho, só pela retomada revisada. held_run_at = hora original.
alter table public.jobs add column held_at timestamptz, add column held_run_at timestamptz;
