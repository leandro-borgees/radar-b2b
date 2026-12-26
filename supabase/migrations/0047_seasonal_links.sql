-- R3-14: o que cada campanha sazonal preparou ou precisa retirar (rascunhos, anúncio, publicações). Só acrescenta.
-- Sem ela a campanha segue funcionando, mas não prepara rascunhos nem acompanha anúncio e retirada de peças.
-- Reversão: drop table public.seasonal_links;
-- Só o servidor grava (as telas conferem o papel). Sem dado pessoal.
create table public.seasonal_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  plan_id uuid not null,
  kind text not null check (kind in ('campaign','brief','material','publication')),
  -- "draft" = o rascunho preparado pela campanha (um por tipo); nos demais, o próprio id ligado.
  key text not null,
  ref_id uuid,
  state text not null default 'linked' check (state in ('linked','pause_pending','paused','pause_uncertain','pause_failed','unpublish_pending','unpublished')),
  detail text,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (workspace_id, id),
  unique (workspace_id, plan_id, kind, key),
  foreign key (workspace_id, plan_id) references public.seasonal_plans(workspace_id, id) on delete cascade
);
select private.apply_rls('seasonal_links', '{owner,commercial_manager,sales,media}', null);
